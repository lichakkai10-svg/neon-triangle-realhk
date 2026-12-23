import * as THREE from 'three';
import type { CollisionWorld } from '../physics/CollisionWorld';
import type { PBRTextureFactory } from '../assets/PBRTextureFactory';
import { AssetRegistry } from '../assets/AssetRegistry';

export interface StreamedRoad {
  nameZh: string;
  nameEn: string;
  width: number;
  elev: number;
  isHighway: boolean;
  points: Array<[number, number]>; // world [x, z]
}

export interface StreamedLandmark {
  nameZh: string;
  nameEn: string;
  x: number;
  z: number;
  height: number;
}

interface ParsedChunkData {
  cx: number;
  cz: number;
  roads: StreamedRoad[];
  landmarks: StreamedLandmark[];
  buildings: Array<{
    style: number;
    height: number;
    pts: Array<[number, number]>;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  }>;
  landCells: Array<[number, number]>;
}

interface LoadedChunk {
  key: string;
  cx: number;
  cz: number;
  group: THREE.Group;
  colliderIds: string[];
  roads: StreamedRoad[];
  landmarks: StreamedLandmark[];
  buildingCount: number;
}

interface GridManifest {
  version: number;
  originE: number;
  originN: number;
  chunkSize: number;
  landCellRes: number;
  stats: {
    chunks: number;
    roads: number;
    buildings: number;
    totalKB: number;
  };
  chunks: string[];
}

interface GeoAccumulator {
  pos: number[];
  norm: number[];
  uv: number[];
  idx: number[];
}

function createAcc(): GeoAccumulator {
  return { pos: [], norm: [], uv: [], idx: [] };
}

function accToGeometry(acc: GeoAccumulator): THREE.BufferGeometry | null {
  if (acc.idx.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(acc.norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uv, 2));
  geo.setIndex(acc.idx);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Dynamic 1:1 Hong Kong Government Open-Data Spatial Grid Streamer (`地圖沿途自動載入`).
 * Streams compact binary 500m x 500m chunks containing:
 *  - Transport Dept real road centerlines (all 36,650 segments across HK Island, Kowloon, NT & Lantau)
 *  - LandsD CSDI real 1:1 extruded building footprints, roof heights & bilingual names
 *  - Urban land pads preserving open Victoria Harbour water
 * Merges geometry per material family per chunk to stay strictly within the <= 250 draw-call budget.
 */
export class RealHKGridStreamer {
  private parentGroup: THREE.Group;
  private collisions: CollisionWorld;
  private textures: PBRTextureFactory;
  private root: THREE.Group;

  private manifest: GridManifest | null = null;
  private availableChunks = new Set<string>();
  private loaded = new Map<string, LoadedChunk>();
  private inflight = new Set<string>();
  private disposed = false;

  private lastPlayerCX = Number.NaN;
  private lastPlayerCZ = Number.NaN;
  private streamRadius = 2; // 5x5 = 2.5km x 2.5km live view window across Victoria Harbour

  // Shared materials across all streamed chunks (zero duplicate shaders)
  private buildingMats: THREE.Material[];
  private roofMat: THREE.MeshStandardMaterial;
  private roadMat: THREE.Material;
  private highwayMat: THREE.MeshStandardMaterial;
  private landMat: THREE.MeshStandardMaterial;
  private neonTrimMat: THREE.MeshStandardMaterial;

  constructor(
    parentGroup: THREE.Group,
    collisions: CollisionWorld,
    textures: PBRTextureFactory
  ) {
    this.parentGroup = parentGroup;
    this.collisions = collisions;
    this.textures = textures;

    this.root = new THREE.Group();
    this.root.name = 'RealHKGridRoot';
    this.parentGroup.add(this.root);

    this.buildingMats = [
      this.textures.getFacadeMaterial('hk_glass'),
      this.textures.getFacadeMaterial('hk_tonglau'),
      this.textures.getFacadeMaterial('hk_hblock'),
      this.textures.getFacadeMaterial('hk_industrial'),
    ];
    this.roofMat = new THREE.MeshStandardMaterial({
      color: '#343c48',
      roughness: 0.86,
      metalness: 0.1,
    });
    this.roadMat = this.createHKRoadMaterial(false);
    this.highwayMat = this.createHKRoadMaterial(true);
    // Lighter HK concrete sidewalk pavers so every real road & junction pops crisply!
    this.landMat = new THREE.MeshStandardMaterial({
      color: '#464e5a',
      roughness: 0.88,
      metalness: 0.05,
    });
    this.neonTrimMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      emissive: '#3ae8ff',
      emissiveIntensity: 1.85,
      roughness: 0.2,
      vertexColors: true,
    });
  }

  private createHKRoadMaterial(isHighway: boolean): THREE.MeshStandardMaterial {
    if (typeof document === 'undefined') {
      return new THREE.MeshStandardMaterial({ color: '#1f242c', roughness: 0.55 });
    }
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');
    if (ctx) {
      // Dark Hong Kong asphalt base
      ctx.fillStyle = isHighway ? '#1c2129' : '#232933';
      ctx.fillRect(0, 0, 256, 256);

      // Subtle asphalt aggregate grain
      for (let i = 0; i < 420; i++) {
        const gx = (i * 73) % 256;
        const gy = (i * 137) % 256;
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.08)';
        ctx.fillRect(gx, gy, 2, 2);
      }

      // Hong Kong kerb edges + iconic Double Yellow Lines (雙黃線)
      ctx.fillStyle = '#5a6370';
      ctx.fillRect(0, 0, 8, 256);
      ctx.fillRect(248, 0, 8, 256);

      ctx.fillStyle = '#e5b82e';
      ctx.fillRect(11, 0, 3, 256);
      ctx.fillRect(16, 0, 3, 256);
      ctx.fillRect(237, 0, 3, 256);
      ctx.fillRect(242, 0, 3, 256);

      // Crisp white dashed lane markings
      ctx.fillStyle = 'rgba(242, 246, 252, 0.88)';
      if (isHighway) {
        // 4-lane expressway: double solid center + dashed lane dividers
        ctx.fillRect(124, 0, 3, 256);
        ctx.fillRect(129, 0, 3, 256);
        for (let y = 12; y < 256; y += 64) {
          ctx.fillRect(68, y, 4, 34);
          ctx.fillRect(184, y, 4, 34);
        }
      } else {
        // 2-lane HK street: white dashed center line
        for (let y = 16; y < 256; y += 64) {
          ctx.fillRect(126, y, 4, 34);
        }
      }
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;

    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.42,
      metalness: 0.14,
    });
  }

  async init(): Promise<void> {
    try {
      const resp = await fetch('./hk-grid/manifest.json');
      if (!resp.ok) return;
      const data = (await resp.json()) as GridManifest;
      if (this.disposed) return;
      this.manifest = data;
      this.availableChunks = new Set(data.chunks);
      // Force immediate load on next update
      this.lastPlayerCX = Number.NaN;
      this.lastPlayerCZ = Number.NaN;
    } catch {
      // Fallback safely if manifest not present (e.g., headless unit tests)
    }
  }

  setStreamRadius(radius: number): void {
    const next = Math.max(1, Math.min(2, radius));
    if (next !== this.streamRadius) {
      this.streamRadius = next;
      this.lastPlayerCX = Number.NaN;
    }
  }

  update(playerX: number, playerZ: number): void {
    if (!this.manifest || this.disposed) return;

    const cs = this.manifest.chunkSize;
    const cx = Math.floor(playerX / cs);
    const cz = Math.floor(playerZ / cs);

    if (cx === this.lastPlayerCX && cz === this.lastPlayerCZ) {
      return;
    }
    this.lastPlayerCX = cx;
    this.lastPlayerCZ = cz;

    const wanted = new Set<string>();
    const r = this.streamRadius;

    // Prioritize center chunks first so immediate surroundings stream in < 5ms
    const order: Array<[number, number, number]> = [];
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        const tx = cx + dx;
        const tz = cz + dz;
        const key = `${tx}_${tz}`;
        if (!this.availableChunks.has(key)) continue;
        wanted.add(key);
        order.push([dx * dx + dz * dz, tx, tz]);
      }
    }
    order.sort((a, b) => a[0] - b[0]);

    // Unload distant chunks (clean GPU disposal + collider removal)
    for (const [key, chunk] of this.loaded.entries()) {
      if (!wanted.has(key)) {
        this.unloadChunk(chunk);
        this.loaded.delete(key);
      }
    }

    // Stream missing chunks asynchronously
    for (const [, tx, tz] of order) {
      const key = `${tx}_${tz}`;
      if (!this.loaded.has(key) && !this.inflight.has(key)) {
        void this.loadChunk(tx, tz, key);
      }
    }
  }

  private async loadChunk(cx: number, cz: number, key: string): Promise<void> {
    this.inflight.add(key);
    try {
      const resp = await fetch(`./hk-grid/c_${cx}_${cz}.bin`);
      if (!resp.ok) return;
      const buf = await resp.arrayBuffer();
      if (this.disposed) return;

      // Re-check if player moved far away while fetching
      if (
        !Number.isNaN(this.lastPlayerCX) &&
        (Math.abs(cx - this.lastPlayerCX) > this.streamRadius + 1 ||
          Math.abs(cz - this.lastPlayerCZ) > this.streamRadius + 1)
      ) {
        return;
      }

      const parsed = this.parseChunkBinary(buf);
      if (!parsed) return;

      const chunk = this.buildChunkScene(parsed, key);
      this.root.add(chunk.group);
      this.loaded.set(key, chunk);
    } catch {
      // Ignore transient network errors
    } finally {
      this.inflight.delete(key);
    }
  }

  private parseChunkBinary(buf: ArrayBuffer): ParsedChunkData | null {
    const view = new DataView(buf);
    if (buf.byteLength < 18) return null;
    const magic = view.getUint32(0, true);
    if (magic !== 0x4b48544e) return null; // 'NTHK'

    const cx = view.getInt16(6, true);
    const cz = view.getInt16(8, true);
    const roadCount = view.getUint16(10, true);
    const bldgCount = view.getUint16(12, true);
    const landCount = view.getUint16(14, true);
    const strCount = view.getUint16(16, true);

    let off = 18;
    const decoder = new TextDecoder('utf-8');
    const strings: string[] = new Array(strCount);
    for (let i = 0; i < strCount; i++) {
      const len = view.getUint8(off++);
      const slice = new Uint8Array(buf, off, len);
      strings[i] = decoder.decode(slice);
      off += len;
    }

    const cs = this.manifest?.chunkSize ?? 500;
    const ox = cx * cs;
    const oz = cz * cs;

    const splitLabel = (idx: number): [string, string] => {
      if (idx === 0xffff || idx >= strings.length) return ['', ''];
      const raw = strings[idx];
      const bar = raw.indexOf('|');
      if (bar < 0) return [raw, raw];
      return [raw.slice(0, bar), raw.slice(bar + 1)];
    };

    const roads: StreamedRoad[] = [];
    for (let i = 0; i < roadCount; i++) {
      const nidx = view.getUint16(off, true);
      off += 2;
      const widthDm = view.getUint8(off++);
      const elev = view.getInt8(off++);
      const flags = view.getUint8(off++);
      const ptCount = view.getUint16(off, true);
      off += 2;
      const points: Array<[number, number]> = new Array(ptCount);
      for (let p = 0; p < ptCount; p++) {
        const dx = view.getInt16(off, true) * 0.1;
        const dz = view.getInt16(off + 2, true) * 0.1;
        off += 4;
        points[p] = [ox + dx, oz + dz];
      }
      const [nameZh, nameEn] = splitLabel(nidx);
      roads.push({
        nameZh,
        nameEn,
        width: widthDm * 0.1,
        elev,
        isHighway: (flags & 1) !== 0,
        points,
      });
    }

    const buildings: ParsedChunkData['buildings'] = [];
    const landmarks: StreamedLandmark[] = [];
    for (let i = 0; i < bldgCount; i++) {
      const style = view.getUint8(off++);
      off += 2; // base_dm (always flush on ground street level)
      const heightDm = view.getUint16(off, true);
      off += 2;
      const nidx = view.getUint16(off, true);
      off += 2;
      const ptCount = view.getUint8(off++);

      const pts: Array<[number, number]> = new Array(ptCount);
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let p = 0; p < ptCount; p++) {
        const wx = ox + view.getInt16(off, true) * 0.1;
        const wz = oz + view.getInt16(off + 2, true) * 0.1;
        off += 4;
        pts[p] = [wx, wz];
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
        if (wz < minZ) minZ = wz;
        if (wz > maxZ) maxZ = wz;
      }

      const height = heightDm * 0.1;
      buildings.push({ style, height, pts, minX, maxX, minZ, maxZ });

      if (nidx !== 0xffff) {
        const [nameZh, nameEn] = splitLabel(nidx);
        if (nameZh || nameEn) {
          landmarks.push({
            nameZh,
            nameEn,
            x: (minX + maxX) * 0.5,
            z: (minZ + maxZ) * 0.5,
            height,
          });
        }
      }
    }

    const landCells: Array<[number, number]> = new Array(landCount);
    for (let i = 0; i < landCount; i++) {
      const gx = view.getUint8(off++);
      const gz = view.getUint8(off++);
      landCells[i] = [gx, gz];
    }

    return { cx, cz, roads, landmarks, buildings, landCells };
  }

  private buildChunkScene(data: ParsedChunkData, key: string): LoadedChunk {
    const group = new THREE.Group();
    group.name = `HKChunk_${key}`;
    const cs = this.manifest?.chunkSize ?? 500;
    const cellRes = this.manifest?.landCellRes ?? 25;
    const ox = data.cx * cs;
    const oz = data.cz * cs;

    // 1. Merged Urban Land Ground Pads (preserves open Victoria Harbour water!)
    const landAcc = createAcc();
    for (const [gx, gz] of data.landCells) {
      const x0 = ox + gx * cellRes;
      const z0 = oz + gz * cellRes;
      const x1 = x0 + cellRes + 0.15;
      const z1 = z0 + cellRes + 0.15;
      const base = landAcc.pos.length / 3;
      const y = -0.05;
      landAcc.pos.push(x0, y, z0, x0, y, z1, x1, y, z1, x1, y, z0);
      landAcc.norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
      landAcc.uv.push(0, 0, 0, 1, 1, 1, 1, 0);
      landAcc.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const landGeo = accToGeometry(landAcc);
    if (landGeo) {
      const landMesh = new THREE.Mesh(landGeo, this.landMat);
      landMesh.receiveShadow = true;
      group.add(landMesh);
    }

    // 2. Merged Road Ribbons (standard streets + major arteries/expressways)
    const streetAcc = createAcc();
    const hwyAcc = createAcc();

    for (const road of data.roads) {
      const pts = road.points;
      if (pts.length < 2) continue;
      const acc = road.isHighway ? hwyAcc : streetAcc;
      const halfW = road.width * 0.5;
      const y = road.isHighway ? 0.11 : 0.06;
      let accLen = 0;

      for (let i = 0; i < pts.length - 1; i++) {
        const [x0, z0] = pts[i];
        const [x1, z1] = pts[i + 1];
        const dx = x1 - x0;
        const dz = z1 - z0;
        const segLen = Math.hypot(dx, dz);
        if (segLen < 0.25) continue;

        // Perpendicular right vector in XZ plane
        const rx = (-dz / segLen) * halfW;
        const rz = (dx / segLen) * halfW;

        const base = acc.pos.length / 3;
        const v0 = accLen / 16;
        const v1 = (accLen + segLen) / 16;
        accLen += segLen;

        // Slight overlap on endpoints so corners join cleanly without gaps
        const ex = (dx / segLen) * 0.35;
        const ez = (dz / segLen) * 0.35;

        acc.pos.push(
          x0 - ex - rx, y, z0 - ez - rz,
          x0 - ex + rx, y, z0 - ez + rz,
          x1 + ex + rx, y, z1 + ez + rz,
          x1 + ex - rx, y, z1 + ez - rz
        );
        acc.norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
        acc.uv.push(0, v0, 1, v0, 1, v1, 0, v1);
        acc.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }

    const streetGeo = accToGeometry(streetAcc);
    if (streetGeo) {
      const m = new THREE.Mesh(streetGeo, this.roadMat);
      m.receiveShadow = true;
      group.add(m);
    }
    const hwyGeo = accToGeometry(hwyAcc);
    if (hwyGeo) {
      const m = new THREE.Mesh(hwyGeo, this.highwayMat);
      m.receiveShadow = true;
      group.add(m);
    }

    // 3. Merged Extruded Real CSDI 3D Buildings (grouped into <= 4 style meshes + 1 roof mesh)
    const wallAccs: GeoAccumulator[] = [createAcc(), createAcc(), createAcc(), createAcc()];
    const roofAcc = createAcc();
    const neonPos: number[] = [];
    const neonNorm: number[] = [];
    const neonCol: number[] = [];
    const neonIdx: number[] = [];
    const neonPalette = [
      [0.15, 0.92, 1.0],  // HK Cyan
      [1.0, 0.25, 0.45],  // Crimson Neon
      [1.0, 0.78, 0.28],  // Warm Amber Gold
      [0.35, 1.0, 0.65],  // Jade Green
    ];

    const colliderIds: string[] = [];

    for (let bi = 0; bi < data.buildings.length; bi++) {
      const b = data.buildings[bi];
      const pts = b.pts;
      if (pts.length < 3) continue;

      // Ensure counter-clockwise orientation in 2D (x, z) for consistent outward normals
      let area2 = 0;
      for (let i = 0; i < pts.length; i++) {
        const [x0, z0] = pts[i];
        const [x1, z1] = pts[(i + 1) % pts.length];
        area2 += x0 * z1 - x1 * z0;
      }
      if (Math.abs(area2) < 12) continue; // skip slivers < 6 m^2

      const ring = area2 > 0 ? pts : [...pts].reverse();
      const acc = wallAccs[b.style & 3];
      const h = b.height;

      // Walls
      for (let i = 0; i < ring.length; i++) {
        const [x0, z0] = ring[i];
        const [x1, z1] = ring[(i + 1) % ring.length];
        const dx = x1 - x0;
        const dz = z1 - z0;
        const edgeLen = Math.hypot(dx, dz);
        if (edgeLen < 0.3) continue;

        // Outward normal for CCW ring in XZ (Y-up: right-hand rule)
        const nx = dz / edgeLen;
        const nz = -dx / edgeLen;

        const base = acc.pos.length / 3;
        const uRepeat = Math.max(0.5, edgeLen / 18);
        const vRepeat = Math.max(0.5, h / 26);

        acc.pos.push(
          x0, 0, z0,
          x1, 0, z1,
          x1, h, z1,
          x0, h, z0
        );
        acc.norm.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
        acc.uv.push(0, 0, uRepeat, 0, uRepeat, vRepeat, 0, vRepeat);
        acc.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);

        // Add subtle Hong Kong street-level glowing neon fascia strip on select facades
        if (edgeLen >= 7 && edgeLen <= 28 && ((bi + i) % 9 === 0)) {
          const nb = neonPos.length / 3;
          const ny0 = 4.2 + ((bi * 3) % 5);
          const ny1 = ny0 + 1.1;
          const offX = nx * 0.22;
          const offZ = nz * 0.22;
          const c = neonPalette[(bi + i) % neonPalette.length];
          const t0 = 0.18;
          const t1 = 0.82;
          const sx0 = x0 + dx * t0 + offX;
          const sz0 = z0 + dz * t0 + offZ;
          const sx1 = x0 + dx * t1 + offX;
          const sz1 = z0 + dz * t1 + offZ;
          neonPos.push(
            sx0, ny0, sz0,
            sx1, ny0, sz1,
            sx1, ny1, sz1,
            sx0, ny1, sz0
          );
          neonNorm.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
          for (let k = 0; k < 4; k++) neonCol.push(c[0], c[1], c[2]);
          neonIdx.push(nb, nb + 1, nb + 2, nb, nb + 2, nb + 3);
        }
      }

      // Roof cap (handles concave Hong Kong podiums/towers cleanly via Three.js ShapeUtils!)
      const contour = ring.map(([x, z]) => new THREE.Vector2(x, z));
      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      if (tris.length > 0) {
        const rBase = roofAcc.pos.length / 3;
        for (const [x, z] of ring) {
          roofAcc.pos.push(x, h, z);
          roofAcc.norm.push(0, 1, 0);
          roofAcc.uv.push((x - ox) * 0.05, (z - oz) * 0.05);
        }
        for (const [a, bIdx, c] of tris) {
          // Reverse winding so roof faces +Y
          roofAcc.idx.push(rBase + a, rBase + c, rBase + bIdx);
        }
      }

      // Register crisp collision AABB (inset slightly by 0.6m so sidewalks feel smooth)
      const w = b.maxX - b.minX;
      const d = b.maxZ - b.minZ;
      if (w >= 4 && d >= 4) {
        const pad = Math.min(0.8, Math.min(w, d) * 0.12);
        const cid = `hkb_${key}_${bi}`;
        this.collisions.addBox({
          id: cid,
          minX: b.minX + pad,
          maxX: b.maxX - pad,
          minY: 0,
          maxY: h,
          minZ: b.minZ + pad,
          maxZ: b.maxZ - pad,
          tag: 'building',
        });
        colliderIds.push(cid);
      }
    }

    for (let s = 0; s < 4; s++) {
      const geo = accToGeometry(wallAccs[s]);
      if (geo) {
        const mesh = new THREE.Mesh(geo, this.buildingMats[s]);
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        group.add(mesh);
      }
    }

    const roofGeo = accToGeometry(roofAcc);
    if (roofGeo) {
      const mesh = new THREE.Mesh(roofGeo, this.roofMat);
      group.add(mesh);
    }

    if (neonIdx.length > 0) {
      const nGeo = new THREE.BufferGeometry();
      nGeo.setAttribute('position', new THREE.Float32BufferAttribute(neonPos, 3));
      nGeo.setAttribute('normal', new THREE.Float32BufferAttribute(neonNorm, 3));
      nGeo.setAttribute('color', new THREE.Float32BufferAttribute(neonCol, 3));
      nGeo.setIndex(neonIdx);
      nGeo.computeBoundingSphere();
      group.add(new THREE.Mesh(nGeo, this.neonTrimMat));
    }

    return {
      key,
      cx: data.cx,
      cz: data.cz,
      group,
      colliderIds,
      roads: data.roads,
      landmarks: data.landmarks,
      buildingCount: data.buildings.length,
    };
  }

  private unloadChunk(chunk: LoadedChunk): void {
    this.root.remove(chunk.group);
    AssetRegistry.disposeObject3D(chunk.group);
    for (const cid of chunk.colliderIds) {
      this.collisions.removeBox(cid);
    }
  }

  /**
   * Returns the nearest real Hong Kong street name (TC + EN) within maxDist meters.
   */
  getNearestStreet(x: number, z: number, maxDist = 48): { nameZh: string; nameEn: string } | null {
    if (!this.manifest) return null;
    const cs = this.manifest.chunkSize;
    const cx = Math.floor(x / cs);
    const cz = Math.floor(z / cs);
    let bestD2 = maxDist * maxDist;
    let best: { nameZh: string; nameEn: string } | null = null;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const ch = this.loaded.get(`${cx + dx}_${cz + dz}`);
        if (!ch) continue;
        for (const r of ch.roads) {
          if (!r.nameZh && !r.nameEn) continue;
          if (r.nameEn === '-99' || r.nameZh === '–９９' || r.nameZh === '-99') continue;
          const pts = r.points;
          for (let i = 0; i < pts.length - 1; i++) {
            const d2 = distToSegSq(x, z, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
            if (d2 < bestD2) {
              bestD2 = d2;
              best = { nameZh: r.nameZh, nameEn: r.nameEn };
            }
          }
        }
      }
    }
    return best;
  }

  /**
   * Returns nearest named LandsD building landmark within maxDist meters.
   */
  getNearestLandmark(x: number, z: number, maxDist = 75): StreamedLandmark | null {
    if (!this.manifest) return null;
    const cs = this.manifest.chunkSize;
    const cx = Math.floor(x / cs);
    const cz = Math.floor(z / cs);
    let bestD2 = maxDist * maxDist;
    let best: StreamedLandmark | null = null;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const ch = this.loaded.get(`${cx + dx}_${cz + dz}`);
        if (!ch) continue;
        for (const lm of ch.landmarks) {
          const d2 = (lm.x - x) ** 2 + (lm.z - z) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2;
            best = lm;
          }
        }
      }
    }
    return best;
  }

  /**
   * Returns all loaded real HK road polylines near (x, z) for live Minimap radar rendering.
   */
  getNearbyRoads(x: number, z: number): StreamedRoad[] {
    if (!this.manifest) return [];
    const cs = this.manifest.chunkSize;
    const cx = Math.floor(x / cs);
    const cz = Math.floor(z / cs);
    const out: StreamedRoad[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const ch = this.loaded.get(`${cx + dx}_${cz + dz}`);
        if (ch) {
          for (const r of ch.roads) out.push(r);
        }
      }
    }
    return out;
  }

  getStats(): { loadedChunks: number; totalChunks: number; loadedBuildings: number; totalBuildings: number; totalRoads: number } {
    let loadedBuildings = 0;
    for (const ch of this.loaded.values()) {
      loadedBuildings += ch.buildingCount;
    }
    return {
      loadedChunks: this.loaded.size,
      totalChunks: this.manifest?.stats.chunks ?? 0,
      loadedBuildings,
      totalBuildings: this.manifest?.stats.buildings ?? 0,
      totalRoads: this.manifest?.stats.roads ?? 0,
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const ch of this.loaded.values()) {
      this.unloadChunk(ch);
    }
    this.loaded.clear();
    this.inflight.clear();
    this.parentGroup.remove(this.root);
    this.roofMat.dispose();
    this.highwayMat.dispose();
    this.landMat.dispose();
    this.neonTrimMat.dispose();
  }
}

function distToSegSq(
  px: number,
  pz: number,
  x1: number,
  z1: number,
  x2: number,
  z2: number
): number {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) return (px - x1) ** 2 + (pz - z1) ** 2;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / lenSq));
  const cx = x1 + t * dx;
  const cz = z1 + t * dz;
  return (px - cx) ** 2 + (pz - cz) ** 2;
}

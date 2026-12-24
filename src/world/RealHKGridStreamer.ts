import * as THREE from 'three';
import type { CollisionWorld } from '../physics/CollisionWorld';
import type { PBRTextureFactory } from '../assets/PBRTextureFactory';
import { AssetRegistry } from '../assets/AssetRegistry';

export type GridTheme = 'hk' | 'macau' | 'taiwan';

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
  buildingMeshes: THREE.Mesh[];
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
  col?: number[];
  idx: number[];
}

function createAcc(withColor = false): GeoAccumulator {
  return withColor
    ? { pos: [], norm: [], uv: [], col: [], idx: [] }
    : { pos: [], norm: [], uv: [], idx: [] };
}

function accToGeometry(acc: GeoAccumulator): THREE.BufferGeometry | null {
  if (acc.idx.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(acc.norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uv, 2));
  if (acc.col && acc.col.length > 0) {
    geo.setAttribute('color', new THREE.Float32BufferAttribute(acc.col, 3));
  }
  geo.setIndex(acc.idx);
  geo.computeBoundingSphere();
  return geo;
}

function pushBox(
  acc: GeoAccumulator,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  rgb?: [number, number, number]
): void {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const faces: Array<{ n: [number, number, number]; v: Array<[number, number, number]> }> = [
    { n: [0, 0, 1], v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { n: [1, 0, 0], v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
    { n: [0, 1, 0], v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
  ];
  for (const f of faces) {
    const base = acc.pos.length / 3;
    for (const [vx, vy, vz] of f.v) {
      acc.pos.push(cx + vx, cy + vy, cz + vz);
      acc.norm.push(f.n[0], f.n[1], f.n[2]);
      acc.uv.push(0, 0);
      if (acc.col && rgb) acc.col.push(rgb[0], rgb[1], rgb[2]);
    }
    acc.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

/**
 * Multi-Region 1:1 Open-Data Spatial Grid Streamer (`地圖沿途自動載入`).
 * Supports Hong Kong (LandsD CSDI + Transport Dept), Macau (OSM), and Taiwan 7 Cities (OSM).
 * Features:
 *  - Per-building architectural tint variation + dark ground-floor shopfront band (eliminates cloned wallpaper)
 *  - Authentic road lane markings (HK double-yellow kerbs, Macau cobblestone, Taiwan RHD yellow centerline)
 *  - Elevated flyover concrete viaduct parapets (`elev >= 1`)
 *  - Batched overhead streetlamps + dense perpendicular Mong Kok / HK / Ximending 3D neon signboards
 *  - Strict <= 250 draw-call compliance via per-chunk BufferGeometry merging
 */
export class RealHKGridStreamer {
  private parentGroup: THREE.Group;
  private collisions: CollisionWorld;
  private textures: PBRTextureFactory;
  private baseUrl: string;
  private theme: GridTheme;
  private root: THREE.Group;

  private manifest: GridManifest | null = null;
  private availableChunks = new Set<string>();
  private loaded = new Map<string, LoadedChunk>();
  private inflight = new Set<string>();
  private disposed = false;

  private lastPlayerCX = Number.NaN;
  private lastPlayerCZ = Number.NaN;
  private streamRadius = 2;
  private exclusionRects: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }> = [];
  private suppressBuildingMeshes = false;

  setSuppressBuildingMeshes(suppress: boolean): void {
    if (this.suppressBuildingMeshes === suppress) return;
    this.suppressBuildingMeshes = suppress;
    for (const ch of this.loaded.values()) {
      for (const m of ch.buildingMeshes) {
        m.visible = !suppress;
      }
    }
  }

  // Shared materials per streamer instance (owned & cleanly disposed on teardown)
  private buildingMats: THREE.MeshStandardMaterial[];
  private roofMat: THREE.MeshStandardMaterial;
  private roadMat: THREE.MeshStandardMaterial;
  private highwayMat: THREE.MeshStandardMaterial;
  private viaductMat: THREE.MeshStandardMaterial;
  private poleMat: THREE.MeshStandardMaterial;
  private landMat: THREE.MeshStandardMaterial;
  private neonSignMat: THREE.MeshStandardMaterial;
  private ownedTextures: THREE.Texture[] = [];

  constructor(
    parentGroup: THREE.Group,
    collisions: CollisionWorld,
    textures: PBRTextureFactory,
    baseUrl = './hk-grid',
    theme: GridTheme = 'hk'
  ) {
    this.parentGroup = parentGroup;
    this.collisions = collisions;
    this.textures = textures;
    this.baseUrl = baseUrl;
    this.theme = theme;

    this.root = new THREE.Group();
    this.root.name = `RealCityGridRoot_${theme}`;
    this.parentGroup.add(this.root);

    // Clone theme-appropriate PBR facade materials with vertexColors + balanced metallic reflections (no neon glare!)
    const styleNames =
      theme === 'macau'
        ? (['macau_gold', 'macau_colonial', 'hk_hblock', 'hk_industrial'] as const)
        : theme === 'taiwan'
          ? (['hk_glass', 'tw_tile', 'hk_hblock', 'hk_industrial'] as const)
          : (['hk_glass', 'hk_tonglau', 'hk_hblock', 'hk_industrial'] as const);

    this.buildingMats = styleNames.map((st, idx) => {
      const baseMat = this.textures.getFacadeMaterial(st);
      const m = baseMat.clone();
      m.vertexColors = true;
      // Keep architectural glass crisp & realistic (avoid screaming mirror glare)
      m.metalness = idx === 0 ? 0.32 : 0.08;
      m.roughness = idx === 0 ? 0.28 : 0.76;
      m.envMapIntensity = idx === 0 ? 0.85 : 0.45;
      m.emissiveIntensity = idx === 0 ? 0.55 : 0.35;
      return m;
    });

    this.roofMat = new THREE.MeshStandardMaterial({
      color: '#343c48',
      roughness: 0.86,
      metalness: 0.08,
    });
    this.roadMat = this.createThemedRoadMaterial(false);
    this.highwayMat = this.createThemedRoadMaterial(true);
    this.viaductMat = new THREE.MeshStandardMaterial({
      color: '#636c78',
      roughness: 0.82,
      metalness: 0.08,
    });
    this.poleMat = new THREE.MeshStandardMaterial({
      color: '#3c4450',
      roughness: 0.55,
      metalness: 0.55,
    });
    this.landMat = new THREE.MeshStandardMaterial({
      color: theme === 'macau' ? '#6b655c' : theme === 'taiwan' ? '#4f555e' : '#4a525e',
      roughness: 0.88,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    });
    this.neonSignMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      emissive: '#ffffff',
      emissiveIntensity: 1.55,
      roughness: 0.25,
      vertexColors: true,
    });
  }

  private createThemedRoadMaterial(isHighway: boolean): THREE.MeshStandardMaterial {
    if (typeof document === 'undefined') {
      return new THREE.MeshStandardMaterial({ color: '#1f242c', roughness: 0.55 });
    }
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');
    if (ctx) {
      if (this.theme === 'macau' && !isHighway) {
        // Macau historic Calçada wave cobblestone street
        ctx.fillStyle = '#4e4c49';
        ctx.fillRect(0, 0, 256, 256);
        for (let y = 0; y < 256; y += 16) {
          for (let x = 0; x < 256; x += 16) {
            const wave = Math.sin((x / 256) * Math.PI * 4) * 14;
            const light = ((y + Math.round(wave)) & 16) === 0;
            ctx.fillStyle = light ? '#8d877c' : '#32312f';
            ctx.fillRect(x + 1, y + 1, 14, 14);
          }
        }
        ctx.fillStyle = '#d4c9b2';
        ctx.fillRect(0, 0, 8, 256);
        ctx.fillRect(248, 0, 8, 256);
      } else {
        // Crisp urban asphalt base
        ctx.fillStyle = isHighway ? '#1d222a' : '#242a34';
        ctx.fillRect(0, 0, 256, 256);
        for (let i = 0; i < 420; i++) {
          const gx = (i * 73) % 256;
          const gy = (i * 137) % 256;
          ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.032)' : 'rgba(0,0,0,0.08)';
          ctx.fillRect(gx, gy, 2, 2);
        }

        // Raised granite kerb strips
        ctx.fillStyle = '#606976';
        ctx.fillRect(0, 0, 8, 256);
        ctx.fillRect(248, 0, 8, 256);

        if (this.theme === 'taiwan') {
          // Taiwan RHD road markings: solid white outer lines + double yellow center divider
          ctx.fillStyle = 'rgba(240, 245, 250, 0.85)';
          ctx.fillRect(14, 0, 4, 256);
          ctx.fillRect(238, 0, 4, 256);
          ctx.fillStyle = '#eab826';
          ctx.fillRect(123, 0, 3, 256);
          ctx.fillRect(129, 0, 3, 256);
          if (isHighway) {
            ctx.fillStyle = 'rgba(240, 245, 250, 0.82)';
            for (let y = 12; y < 256; y += 64) {
              ctx.fillRect(68, y, 4, 34);
              ctx.fillRect(184, y, 4, 34);
            }
          }
        } else {
          // Hong Kong / Macau expressway: iconic Double Yellow Lines (雙黃線) + white dashed lanes
          ctx.fillStyle = '#e5b82e';
          ctx.fillRect(11, 0, 3, 256);
          ctx.fillRect(16, 0, 3, 256);
          ctx.fillRect(237, 0, 3, 256);
          ctx.fillRect(242, 0, 3, 256);

          ctx.fillStyle = 'rgba(242, 246, 252, 0.88)';
          if (isHighway) {
            ctx.fillRect(124, 0, 3, 256);
            ctx.fillRect(129, 0, 3, 256);
            for (let y = 12; y < 256; y += 64) {
              ctx.fillRect(68, y, 4, 34);
              ctx.fillRect(184, y, 4, 34);
            }
          } else {
            for (let y = 16; y < 256; y += 64) {
              ctx.fillRect(126, y, 4, 34);
            }
          }
        }
      }
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    this.ownedTextures.push(tex);

    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.44,
      metalness: 0.12,
      polygonOffset: true,
      polygonOffsetFactor: isHighway ? -2 : -1,
      polygonOffsetUnits: isHighway ? -2 : -1,
    });
  }

  async init(): Promise<void> {
    try {
      const resp = await fetch(`${this.baseUrl}/manifest.json`);
      if (!resp.ok) return;
      const data = (await resp.json()) as GridManifest;
      if (this.disposed) return;
      this.manifest = data;
      this.availableChunks = new Set(data.chunks);
      this.lastPlayerCX = Number.NaN;
      this.lastPlayerCZ = Number.NaN;
    } catch {
      // Safe fallback in unit-test or offline mode
    }
  }

  setStreamRadius(radius: number): void {
    const next = Math.max(1, Math.min(2, radius));
    if (next !== this.streamRadius) {
      this.streamRadius = next;
      this.lastPlayerCX = Number.NaN;
    }
  }

  /**
   * Registers official photo-textured LandsD 3D GLB footprints so 2.5D box extrusions
   * are cleanly omitted where real 3D models stand (zero overlap or z-fighting!).
   */
  setExclusionRects(rects: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }>): void {
    this.exclusionRects = rects;
    if (this.loaded.size > 0) {
      // Unload already-built chunks overlapping any exclusion rect so they reload cleanly without duplicates
      const cs = this.manifest?.chunkSize ?? 500;
      for (const [key, ch] of this.loaded.entries()) {
        const cMinX = ch.cx * cs;
        const cMaxX = cMinX + cs;
        const cMinZ = ch.cz * cs;
        const cMaxZ = cMinZ + cs;
        const overlaps = rects.some(
          (r) => r.maxX >= cMinX && r.minX <= cMaxX && r.maxZ >= cMinZ && r.minZ <= cMaxZ
        );
        if (overlaps) {
          this.unloadChunk(ch);
          this.loaded.delete(key);
        }
      }
      this.lastPlayerCX = Number.NaN;
      this.lastPlayerCZ = Number.NaN;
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

    for (const [key, chunk] of this.loaded.entries()) {
      if (!wanted.has(key)) {
        this.unloadChunk(chunk);
        this.loaded.delete(key);
      }
    }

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
      const resp = await fetch(`${this.baseUrl}/c_${cx}_${cz}.bin`);
      if (!resp.ok) return;
      const buf = await resp.arrayBuffer();
      if (this.disposed) return;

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
      off += 2; // base_dm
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
    group.name = `CityChunk_${this.theme}_${key}`;
    const cs = this.manifest?.chunkSize ?? 500;
    const cellRes = this.manifest?.landCellRes ?? 25;
    const ox = data.cx * cs;
    const oz = data.cz * cs;

    // Detect dense neon commercial districts (Mong Kok, YMT, TST, Causeway Bay, Wan Chai, SSP, Ximending)
    const isDenseNeonDistrict =
      (this.theme === 'hk' &&
        ((ox >= -800 && ox <= 3800 && oz >= -6000 && oz <= 600))) ||
      (this.theme === 'taiwan' && Math.abs(ox) < 2500 && Math.abs(oz) < 2500) ||
      this.theme === 'macau';

    // 1. Merged Urban Land Sidewalk Pads (exact integer grid, zero overlap)
    const landAcc = createAcc();
    for (const [gx, gz] of data.landCells) {
      const x0 = ox + gx * cellRes;
      const z0 = oz + gz * cellRes;
      const x1 = x0 + cellRes;
      const z1 = z0 + cellRes;
      const base = landAcc.pos.length / 3;
      const y = -0.06;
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

    // 2. Merged Road Ribbons + Elevated Flyover Guardrail Parapets (`elev >= 1`) + Streetlamps
    const streetAcc = createAcc();
    const hwyAcc = createAcc();
    const viaductAcc = createAcc();
    const poleAcc = createAcc();
    const neonAcc = createAcc(true);

    let lampBudget = 28; // Cap streetlamp count per chunk for crisp silhouette & fast batching

    const chunkRoadBias = (((data.cx * 7 + data.cz * 13) & 3) * 0.004);
    for (let rIdx = 0; rIdx < data.roads.length; rIdx++) {
      const road = data.roads[rIdx];
      const pts = road.points;
      if (pts.length < 2) continue;
      const acc = road.isHighway ? hwyAcc : streetAcc;
      const halfW = road.width * 0.5;
      const isFlyover = road.elev >= 1;
      // Distinct per-road + alternating per-segment height stagger eliminates all Z-fighting at intersections & polyline joints!
      const microY = (rIdx % 16) * 0.007 + chunkRoadBias;
      const roadBaseY = (isFlyover ? 0.36 : road.isHighway ? 0.18 : 0.04) + microY;
      let accLen = 0;

      for (let i = 0; i < pts.length - 1; i++) {
        const [x0, z0] = pts[i];
        const [x1, z1] = pts[i + 1];
        const dx = x1 - x0;
        const dz = z1 - z0;
        const segLen = Math.hypot(dx, dz);
        if (segLen < 0.25) continue;

        const y = roadBaseY + (i & 1) * 0.0035;
        const rx = (-dz / segLen) * halfW;
        const rz = (dx / segLen) * halfW;

        const base = acc.pos.length / 3;
        const v0 = accLen / 16;
        const v1 = (accLen + segLen) / 16;
        accLen += segLen;

        const ex = (dx / segLen) * 0.18;
        const ez = (dz / segLen) * 0.18;

        acc.pos.push(
          x0 - ex - rx, y, z0 - ez - rz,
          x0 - ex + rx, y, z0 - ez + rz,
          x1 + ex + rx, y, z1 + ez + rz,
          x1 + ex - rx, y, z1 + ez - rz
        );
        acc.norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
        acc.uv.push(0, v0, 1, v0, 1, v1, 0, v1);
        acc.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);

        // Elevated Flyover Concrete Parapet Guardrails (天橋高架分層護欄)
        if (isFlyover && segLen >= 6) {
          for (const side of [-1, 1]) {
            const ox0 = x0 + rx * side * 1.03;
            const oz0 = z0 + rz * side * 1.03;
            const ox1 = x1 + rx * side * 1.03;
            const oz1 = z1 + rz * side * 1.03;
            const vb = viaductAcc.pos.length / 3;
            const nx = (rx / halfW) * side;
            const nz = (rz / halfW) * side;
            viaductAcc.pos.push(
              ox0, y, oz0,
              ox1, y, oz1,
              ox1, y + 1.05, oz1,
              ox0, y + 1.05, oz0
            );
            viaductAcc.norm.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
            viaductAcc.uv.push(0, 0, 1, 0, 1, 1, 0, 1);
            viaductAcc.idx.push(vb, vb + 1, vb + 2, vb, vb + 2, vb + 3);
          }
        }

        // Overhead Streetlamps along major roads (merged into chunk pole & light batch)
        if (lampBudget > 0 && segLen >= 28 && (road.isHighway || i % 2 === 0)) {
          lampBudget--;
          const mx = (x0 + x1) * 0.5 + rx * 1.08;
          const mz = (z0 + z1) * 0.5 + rz * 1.08;
          pushBox(poleAcc, mx, y + 3.8, mz, 0.22, 7.6, 0.22);
          // Cantilever arm reaching over lane
          const armX = mx - (rx / halfW) * 1.3;
          const armZ = mz - (rz / halfW) * 1.3;
          pushBox(poleAcc, (mx + armX) * 0.5, y + 7.55, (mz + armZ) * 0.5, 0.16, 0.14, 2.2);
          // Warm glowing LED fixture head
          pushBox(neonAcc, armX, y + 7.42, armZ, 0.65, 0.16, 0.45, [1.0, 0.88, 0.65]);
        }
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
    const viaductGeo = accToGeometry(viaductAcc);
    if (viaductGeo) {
      const m = new THREE.Mesh(viaductGeo, this.viaductMat);
      group.add(m);
    }
    const poleGeo = accToGeometry(poleAcc);
    if (poleGeo) {
      group.add(new THREE.Mesh(poleGeo, this.poleMat));
    }

    // 3. Merged Extruded Real Buildings with Per-Building Architectural Tint Variety + Shopfront Base + Mong Kok Neon!
    const wallAccs: GeoAccumulator[] = [
      createAcc(true),
      createAcc(true),
      createAcc(true),
      createAcc(true),
    ];
    const roofAcc = createAcc();

    // Realistic Hong Kong / Macau / Taiwan architectural color tint palettes (no garish clones!)
    const glassTints: Array<[number, number, number]> = [
      [0.74, 0.84, 0.96], // Cool Harbour Silver-Blue
      [0.64, 0.78, 0.86], // Steel Cyan-Grey Curtain Wall
      [0.86, 0.88, 0.90], // Clean Architectural Silver
      [0.82, 0.78, 0.72], // Warm Bronze Office Tower
      [0.68, 0.74, 0.82], // Deep Slate Financial Tower
    ];
    const urbanTints: Array<[number, number, number]> =
      this.theme === 'macau'
        ? [
            [0.98, 0.91, 0.74], // Senado Pastel Yellow
            [0.84, 0.92, 0.85], // Portuguese Mint
            [0.95, 0.82, 0.76], // Terracotta Rose
            [0.92, 0.90, 0.86], // Warm Limestone
          ]
        : [
            [0.92, 0.90, 0.84], // Aged HK Cream Concrete
            [0.80, 0.86, 0.82], // Classic Pale Jade Tong Lau
            [0.88, 0.82, 0.76], // Warm Terracotta Tile
            [0.84, 0.86, 0.90], // Clean Cool Urban Grey
            [0.95, 0.92, 0.86], // Sunlit Off-White Public Estate
          ];

    const neonPalette: Array<[number, number, number]> = [
      [0.16, 0.90, 1.0],  // HK Neon Cyan
      [1.0, 0.24, 0.36],  // Crimson Signboard
      [1.0, 0.78, 0.24],  // Gold Pawnshop / Seafood Sign
      [0.24, 0.96, 0.56], // Jade Green Pharmacy/Mahjong Sign
      [1.0, 0.45, 0.14],  // Warm Cha Chaan Teng Orange
    ];

    const colliderIds: string[] = [];
    let neonSignBudget = isDenseNeonDistrict ? 42 : 14;

    for (let bi = 0; bi < data.buildings.length; bi++) {
      const b = data.buildings[bi];
      const pts = b.pts;
      if (pts.length < 3) continue;

      if (this.exclusionRects.length > 0) {
        const bcx = (b.minX + b.maxX) * 0.5;
        const bcz = (b.minZ + b.maxZ) * 0.5;
        let replacedByHero = false;
        for (let ei = 0; ei < this.exclusionRects.length; ei++) {
          const ex = this.exclusionRects[ei];
          if (bcx >= ex.minX && bcx <= ex.maxX && bcz >= ex.minZ && bcz <= ex.maxZ) {
            replacedByHero = true;
            break;
          }
        }
        if (replacedByHero) continue;
      }

      let area2 = 0;
      for (let i = 0; i < pts.length; i++) {
        const [x0, z0] = pts[i];
        const [x1, z1] = pts[(i + 1) % pts.length];
        area2 += x0 * z1 - x1 * z0;
      }
      if (Math.abs(area2) < 12) continue;

      const ring = area2 > 0 ? pts : [...pts].reverse();
      const styleIdx = b.style & 3;
      const acc = wallAccs[styleIdx];
      const h = b.height;

      // Deterministic architectural tint per building
      const palette = styleIdx === 0 ? glassTints : urbanTints;
      const tint = palette[(bi * 7 + Math.abs(data.cx * 13 + data.cz * 17)) % palette.length];
      // Darker ground-floor shopfront shading so bottom podium grounds cleanly into the street!
      const baseTint: [number, number, number] = [tint[0] * 0.58, tint[1] * 0.58, tint[2] * 0.62];

      for (let i = 0; i < ring.length; i++) {
        const [x0, z0] = ring[i];
        const [x1, z1] = ring[(i + 1) % ring.length];
        const dx = x1 - x0;
        const dz = z1 - z0;
        const edgeLen = Math.hypot(dx, dz);
        if (edgeLen < 0.3) continue;

        const nx = dz / edgeLen;
        const nz = -dx / edgeLen;

        const base = acc.pos.length / 3;
        const uRepeat = Math.max(0.5, edgeLen / 18);
        const vRepeat = Math.max(0.5, h / 26);

        acc.pos.push(x0, 0, z0, x1, 0, z1, x1, h, z1, x0, h, z0);
        acc.norm.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
        acc.uv.push(0, 0, uRepeat, 0, uRepeat, vRepeat, 0, vRepeat);
        // Bottom vertices shaded darker (shopfront podium), upper vertices full architectural tint
        acc.col!.push(
          baseTint[0], baseTint[1], baseTint[2],
          baseTint[0], baseTint[1], baseTint[2],
          tint[0], tint[1], tint[2],
          tint[0], tint[1], tint[2]
        );
        acc.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);

        // Dense 3D Perpendicular Protruding Hong Kong / Mong Kok Neon Signboards (伸出式立體霓虹招牌)
        const stride = isDenseNeonDistrict ? 4 : 11;
        if (neonSignBudget > 0 && h >= 10 && edgeLen >= 6 && edgeLen <= 32 && (bi + i) % stride === 0) {
          neonSignBudget--;
          const midX = (x0 + x1) * 0.5;
          const midZ = (z0 + z1) * 0.5;
          const signY = 5.4 + ((bi * 5 + i * 3) % Math.max(3, Math.min(10, Math.floor(h - 6))));
          const proj = 2.4 + ((bi + i) % 3) * 0.6;
          const signH = 1.4 + ((bi * 3) % 3) * 0.65;
          const col = neonPalette[(bi + i) % neonPalette.length];

          // Double-sided perpendicular protruding signboard sticking out over the street!
          const sx0 = midX + nx * 0.35;
          const sz0 = midZ + nz * 0.35;
          const sx1 = midX + nx * proj;
          const sz1 = midZ + nz * proj;
          const sdx = dx / edgeLen;
          const sdz = dz / edgeLen;
          const nb = neonAcc.pos.length / 3;
          // Front & back faces of protruding signboard
          neonAcc.pos.push(
            sx0, signY, sz0,
            sx1, signY, sz1,
            sx1, signY + signH, sz1,
            sx0, signY + signH, sz0,
            sx1, signY, sz1,
            sx0, signY, sz0,
            sx0, signY + signH, sz0,
            sx1, signY + signH, sz1
          );
          neonAcc.norm.push(
            sdx, 0, sdz, sdx, 0, sdz, sdx, 0, sdz, sdx, 0, sdz,
            -sdx, 0, -sdz, -sdx, 0, -sdz, -sdx, 0, -sdz, -sdx, 0, -sdz
          );
          for (let k = 0; k < 8; k++) {
            neonAcc.uv.push(0, 0);
            neonAcc.col!.push(col[0], col[1], col[2]);
          }
          neonAcc.idx.push(
            nb, nb + 1, nb + 2, nb, nb + 2, nb + 3,
            nb + 4, nb + 5, nb + 6, nb + 4, nb + 6, nb + 7
          );
        }
      }

      // Roof cap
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
          roofAcc.idx.push(rBase + a, rBase + c, rBase + bIdx);
        }
      }

      // Collision AABB (skip low walkways/overpasses & giant courtyard bounding boxes so open streets stay passable)
      const w = b.maxX - b.minX;
      const d = b.maxZ - b.minZ;
      if (h >= 8 && w >= 4 && d >= 4 && w <= 90 && d <= 90) {
        const pad = Math.min(2.2, Math.min(w, d) * 0.18);
        const cid = `cb_${this.theme}_${key}_${bi}`;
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

    const buildingMeshes: THREE.Mesh[] = [];
    for (let s = 0; s < 4; s++) {
      const geo = accToGeometry(wallAccs[s]);
      if (geo) {
        const mesh = new THREE.Mesh(geo, this.buildingMats[s]);
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        mesh.visible = !this.suppressBuildingMeshes;
        group.add(mesh);
        buildingMeshes.push(mesh);
      }
    }

    const roofGeo = accToGeometry(roofAcc);
    if (roofGeo) {
      const roofMesh = new THREE.Mesh(roofGeo, this.roofMat);
      roofMesh.visible = !this.suppressBuildingMeshes;
      group.add(roofMesh);
      buildingMeshes.push(roofMesh);
    }

    const neonGeo = accToGeometry(neonAcc);
    if (neonGeo) {
      group.add(new THREE.Mesh(neonGeo, this.neonSignMat));
    }

    return {
      key,
      cx: data.cx,
      cz: data.cz,
      group,
      buildingMeshes,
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
    for (const m of this.buildingMats) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.ownedTextures = [];
    this.roofMat.dispose();
    this.roadMat.dispose();
    this.highwayMat.dispose();
    this.viaductMat.dispose();
    this.poleMat.dispose();
    this.landMat.dispose();
    this.neonSignMat.dispose();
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

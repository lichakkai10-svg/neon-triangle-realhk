import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { CollisionWorld } from '../physics/CollisionWorld';
import { AssetRegistry } from '../assets/AssetRegistry';

export interface LandsDLandmarkEntry {
  id: string;
  sheet: string;
  url: string;
  x: number;
  z: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
  kb: number;
}

interface LandsDManifest {
  version: number;
  attribution: string;
  stats: { count: number; totalMB: number };
  landmarks: LandsDLandmarkEntry[];
}

export interface FootprintRect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface LandsDPreloadResult {
  loaded: number;
  queued: number;
  pendingIds: string[];
  timedOut: boolean;
}

export interface LandsDDiagnostics {
  loaded: number;
  queued: number;
  pendingIds: string[];
}

/**
 * Dynamically streams official HKSAR Lands Department 3D Visualisation Map
 * photo-textured GLB buildings (`public/hk-3d/*.glb`) around the player in
 * Central, Admiralty, Tsim Sha Tsui & Mong Kok while maintaining strict mobile
 * draw-call & GPU memory budgets via distance culling and full GPU disposal.
 */
export class LandsDLandmarkStreamer {
  private parentGroup: THREE.Group;
  private collisions: CollisionWorld;
  private root: THREE.Group;
  private loader = new GLTFLoader();

  private entries: LandsDLandmarkEntry[] = [];
  private loaded = new Map<string, { entry: LandsDLandmarkEntry; group: THREE.Group; colliderId: string }>();
  private inflight = new Set<string>();
  private inflightPromises = new Map<string, Promise<void>>();
  private queuedIds = new Set<string>();
  private initPromise: Promise<void> | null = null;
  private disposed = false;

  private lastCheckX = Number.NaN;
  private lastCheckZ = Number.NaN;
  private maxRadius = 760;
  private maxConcurrentLoaded = 14;
  private nightFactorUniform = { value: 0.85 };
  private onLoadedBoxesChanged?: (boxes: FootprintRect[]) => void;

  constructor(
    parentGroup: THREE.Group,
    collisions: CollisionWorld,
    onLoadedBoxesChanged?: (boxes: FootprintRect[]) => void
  ) {
    this.parentGroup = parentGroup;
    this.collisions = collisions;
    this.onLoadedBoxesChanged = onLoadedBoxesChanged;

    this.root = new THREE.Group();
    this.root.name = 'LandsDPhotoTextured3DRoot';
    this.parentGroup.add(this.root);
  }

  setNightFactor(nightFactor: number): void {
    this.nightFactorUniform.value = Math.max(0, Math.min(1, nightFactor));
  }

  /**
   * Emits footprint exclusion rects STRICTLY for GLB buildings that are already loaded,
   * attached to `this.root`, and visibly rendered (never during init or while fetching).
   */
  private emitLoadedExclusionRects(): void {
    if (!this.onLoadedBoxesChanged) return;
    if (!this.root.visible) {
      this.onLoadedBoxesChanged([]);
      return;
    }
    const boxes: FootprintRect[] = [];
    for (const rec of this.loaded.values()) {
      if (!rec.group.visible || rec.group.parent !== this.root) continue;
      const e = rec.entry;
      boxes.push({
        minX: e.minX - 2.0,
        maxX: e.maxX + 2.0,
        minZ: e.minZ - 2.0,
        maxZ: e.maxZ + 2.0,
      });
    }
    this.onLoadedBoxesChanged(boxes);
  }

  async init(): Promise<void> {
    if (this.entries.length > 0) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      try {
        const resp = await fetch('./hk-3d/manifest.json');
        if (!resp.ok) return;
        const data = (await resp.json()) as LandsDManifest;
        if (this.disposed) return;
        // Include street-level heritage/podium real photo-textured Hong Kong buildings down to 8m tall!
        this.entries = (data.landmarks ?? []).filter((e) => e.height >= 8);
        this.lastCheckX = Number.NaN;
        this.lastCheckZ = Number.NaN;
        // Strictly DO NOT emit exclusion rects here — local fallback buildings stay intact until each GLB loads!
      } catch {
        // Safe fallback in headless unit tests
      }
    })();
    return this.initPromise;
  }

  setQualityCap(maxCount: number): void {
    this.maxConcurrentLoaded = Math.max(0, Math.min(24, maxCount));
    this.lastCheckX = Number.NaN;
    if (this.maxConcurrentLoaded === 0) {
      this.queuedIds.clear();
      if (this.loaded.size > 0) {
        for (const rec of this.loaded.values()) {
          this.root.remove(rec.group);
          AssetRegistry.disposeObject3D(rec.group);
          this.collisions.removeBox(rec.colliderId);
        }
        this.loaded.clear();
        this.emitLoadedExclusionRects();
      }
    }
  }

  setVisible(visible: boolean): void {
    if (this.root.visible === visible) return;
    this.root.visible = visible;
    // If hidden, clear exclusions immediately so local fallback buildings never have holes
    this.emitLoadedExclusionRects();
  }

  /**
   * Preloads priority GLB landmarks within `radius` meters of spawn (e.g. 220m) during the
   * Loading Screen gate. If any fail or time out, local procedural buildings remain visible with zero holes.
   */
  async preloadNear(
    playerX: number,
    playerZ: number,
    radius = 220,
    timeoutMs = 3400
  ): Promise<LandsDPreloadResult> {
    const deadline = Date.now() + timeoutMs;
    await Promise.race([
      this.init(),
      new Promise<void>((resolve) => setTimeout(resolve, Math.min(1800, timeoutMs))),
    ]);

    if (this.disposed || this.maxConcurrentLoaded === 0 || this.entries.length === 0) {
      return { loaded: this.loaded.size, queued: 0, pendingIds: [], timedOut: false };
    }

    this.lastCheckX = playerX;
    this.lastCheckZ = playerZ;

    const nearby: Array<{ dist: number; entry: LandsDLandmarkEntry }> = [];
    for (const e of this.entries) {
      const d = Math.hypot(e.x - playerX, e.z - playerZ);
      if (d <= radius) {
        nearby.push({ dist: d, entry: e });
      }
    }
    nearby.sort((a, b) => a.dist - b.dist);
    // Block loading screen on the closest 8 real photo-textured landmarks; stream remaining slots smoothly after
    const priorityCap = Math.min(8, this.maxConcurrentLoaded);
    const priorityList = nearby.slice(0, priorityCap);

    this.queuedIds.clear();
    const tasks: Promise<void>[] = [];
    for (const { entry } of priorityList) {
      this.queuedIds.add(entry.id);
      if (!this.loaded.has(entry.id)) {
        tasks.push(this.loadLandmark(entry));
      }
    }

    if (tasks.length > 0) {
      const remaining = Math.max(150, deadline - Date.now());
      await Promise.race([
        Promise.allSettled(tasks),
        new Promise<void>((resolve) => setTimeout(resolve, remaining)),
      ]);
    }

    // Kick off remaining real photo-textured GLBs around spawn asynchronously without blocking entrance
    const extraList = nearby.slice(priorityCap, this.maxConcurrentLoaded);
    for (const { entry } of extraList) {
      this.queuedIds.add(entry.id);
      if (!this.loaded.has(entry.id) && !this.inflight.has(entry.id)) {
        void this.loadLandmark(entry);
      }
    }

    const pendingIds = priorityList
      .map((p) => p.entry.id)
      .filter((id) => !this.loaded.has(id));
    const loadedInPriority = priorityList.length - pendingIds.length;
    return {
      loaded: loadedInPriority,
      queued: priorityList.length,
      pendingIds,
      timedOut: pendingIds.length > 0 && Date.now() >= deadline - 10,
    };
  }

  update(playerX: number, playerZ: number): void {
    if (this.entries.length === 0 || this.disposed || this.maxConcurrentLoaded === 0) return;

    // Re-evaluate every 45m of player travel
    if (
      !Number.isNaN(this.lastCheckX) &&
      Math.hypot(playerX - this.lastCheckX, playerZ - this.lastCheckZ) < 45
    ) {
      return;
    }
    this.lastCheckX = playerX;
    this.lastCheckZ = playerZ;

    // Pick closest iconic LandsD photo-textured buildings within maxRadius
    const nearby: Array<{ dist: number; entry: LandsDLandmarkEntry }> = [];
    for (const e of this.entries) {
      const d = Math.hypot(e.x - playerX, e.z - playerZ);
      if (d <= this.maxRadius) {
        nearby.push({ dist: d, entry: e });
      }
    }
    nearby.sort((a, b) => a.dist - b.dist);

    const wanted = new Set<string>();
    const targetList = nearby.slice(0, this.maxConcurrentLoaded);
    for (const item of targetList) {
      wanted.add(item.entry.id);
    }
    this.queuedIds = wanted;

    // Dispose distant LandsD models cleanly
    let removedAny = false;
    for (const [id, rec] of this.loaded.entries()) {
      if (!wanted.has(id)) {
        this.root.remove(rec.group);
        AssetRegistry.disposeObject3D(rec.group);
        this.collisions.removeBox(rec.colliderId);
        this.loaded.delete(id);
        removedAny = true;
      }
    }
    if (removedAny) {
      this.emitLoadedExclusionRects();
    }

    // Stream missing real photo-textured GLB buildings
    for (const { entry } of targetList) {
      if (!this.loaded.has(entry.id) && !this.inflight.has(entry.id)) {
        void this.loadLandmark(entry);
      }
    }
  }

  private injectPhotoNightShader(mat: THREE.MeshStandardMaterial): void {
    const nightU = this.nightFactorUniform;
    mat.customProgramCacheKey = () => 'landsd-real-hk-photo-night-v1';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uLandsDNight = nightU;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vLdWorldPos;
varying vec3 vLdWorldNormal;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
vLdWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vLdWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uLandsDNight;
varying vec3 vLdWorldPos;
varying vec3 vLdWorldNormal;
float ldHash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}`
        )
        .replace(
          '#include <dithering_fragment>',
          `if (uLandsDNight > 0.02) {
  // Keep vertical real HKSAR photo facades crisp at night while illuminating natural window bands
  float isWall = 1.0 - smoothstep(0.45, 0.72, abs(vLdWorldNormal.y));
  float wy = max(0.0, vLdWorldPos.y);
  float fIdx = floor(wy / 3.4);
  float fFrac = fract(wy / 3.4);
  float cCoord = (vLdWorldPos.x * abs(vLdWorldNormal.z) + vLdWorldPos.z * abs(vLdWorldNormal.x)) * 0.48;
  float cIdx = floor(cCoord);
  float cFrac = fract(cCoord);
  float winMask = step(0.24, fFrac) * step(fFrac, 0.76) * step(0.16, cFrac) * step(cFrac, 0.84);
  float rnd = ldHash21(vec2(cIdx, fIdx));
  float lit = step(0.50, rnd) * step(4.5, wy);
  vec3 winCol = rnd > 0.84 ? vec3(0.76, 0.88, 1.0) : vec3(1.0, 0.86, 0.62);
  // Subtle lobby glow near street entrance
  float lobby = (1.0 - smoothstep(3.5, 5.5, wy)) * 0.16;
  gl_FragColor.rgb += (winCol * winMask * lit * 0.46 + vec3(0.95, 0.82, 0.64) * lobby) * isWall * uLandsDNight;
}
#include <dithering_fragment>`
        );
    };
  }

  private loadLandmark(entry: LandsDLandmarkEntry): Promise<void> {
    const existing = this.inflightPromises.get(entry.id);
    if (existing) return existing;

    this.inflight.add(entry.id);
    const task = new Promise<void>((resolve) => {
      this.loader.load(
        entry.url,
        (gltf) => {
          this.inflight.delete(entry.id);
          this.inflightPromises.delete(entry.id);
          if (this.disposed || this.maxConcurrentLoaded === 0) {
            AssetRegistry.disposeObject3D(gltf.scene);
            resolve();
            return;
          }
          // Discard if player already drove far away while loading
          if (
            !Number.isNaN(this.lastCheckX) &&
            Math.hypot(entry.x - this.lastCheckX, entry.z - this.lastCheckZ) > this.maxRadius + 90
          ) {
            AssetRegistry.disposeObject3D(gltf.scene);
            resolve();
            return;
          }

          const grp = gltf.scene;
          grp.name = `LandsD_${entry.id}`;
          grp.position.set(entry.x, 0, entry.z);
          grp.visible = true;

          // Preserve real HKSAR LandsD facade photos cleanly with architectural night window glow
          grp.traverse((obj) => {
            if (obj instanceof THREE.Mesh) {
              obj.castShadow = false;
              obj.receiveShadow = true;
              const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
              for (const m of mats) {
                if (m instanceof THREE.MeshStandardMaterial) {
                  m.metalness = 0.12;
                  m.roughness = 0.72;
                  m.envMapIntensity = 0.58;
                  if (m.map) {
                    m.map.colorSpace = THREE.SRGBColorSpace;
                    m.map.anisotropy = 8;
                    m.emissive = new THREE.Color('#283342');
                    m.emissiveMap = m.map;
                    m.emissiveIntensity = 0.42;
                  }
                  this.injectPhotoNightShader(m);
                }
              }
            }
          });

          // Strictly add to scene and mark visible BEFORE emitting per-building footprint exclusion!
          this.root.add(grp);
          const colliderId = `landsd_${entry.id}`;
          const bw = entry.maxX - entry.minX;
          const bd = entry.maxZ - entry.minZ;
          // Use a tight inner core collider so L-shaped/diagonal HK towers never block adjacent streets!
          if (entry.height >= 12 && bw >= 8 && bd >= 8 && bw <= 95 && bd <= 95) {
            const padX = Math.max(2.2, bw * 0.22);
            const padZ = Math.max(2.2, bd * 0.22);
            this.collisions.addBox({
              id: colliderId,
              minX: entry.minX + padX,
              maxX: entry.maxX - padX,
              minY: 0,
              maxY: entry.height,
              minZ: entry.minZ + padZ,
              maxZ: entry.maxZ - padZ,
              tag: 'building',
            });
          }
          this.loaded.set(entry.id, { entry, group: grp, colliderId });
          this.emitLoadedExclusionRects();
          resolve();
        },
        undefined,
        () => {
          this.inflight.delete(entry.id);
          this.inflightPromises.delete(entry.id);
          resolve();
        }
      );
    });

    this.inflightPromises.set(entry.id, task);
    return task;
  }

  getLoadedCount(): number {
    return this.loaded.size;
  }

  getQueuedCount(): number {
    return Math.max(this.loaded.size, this.queuedIds.size);
  }

  getDiagnostics(): LandsDDiagnostics {
    const pendingIds: string[] = [];
    for (const id of this.queuedIds) {
      if (!this.loaded.has(id)) pendingIds.push(id);
    }
    return {
      loaded: this.loaded.size,
      queued: Math.max(this.loaded.size, this.queuedIds.size),
      pendingIds,
    };
  }

  getTotalCount(): number {
    return this.entries.length;
  }

  dispose(): void {
    this.disposed = true;
    for (const rec of this.loaded.values()) {
      this.root.remove(rec.group);
      AssetRegistry.disposeObject3D(rec.group);
      this.collisions.removeBox(rec.colliderId);
    }
    this.loaded.clear();
    this.inflight.clear();
    this.inflightPromises.clear();
    this.queuedIds.clear();
    this.parentGroup.remove(this.root);
  }
}

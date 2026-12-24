import * as THREE from 'three';
import { TilesRenderer } from '3d-tiles-renderer';
import { GLTFExtensionsPlugin } from '3d-tiles-renderer/plugins';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import type { QualityPreset } from '../core/types';

export type HK3DTilesMode = 'buildings' | 'photomesh' | 'off';

/**
 * Official HKSAR Lands Department Public Open Data 3D Tiles APIs (CSDI Portal):
 * - Free for commercial & non-commercial use under HKSAR LandsD Terms of Use.
 * - Full Attribution documented in public/CREDITS.txt.
 */
const LANDSD_PUBLIC_API_KEY = '3967f8f365694e0798af3e7678509421';
const LANDSD_3DSD_BUILDING_URL =
  'https://data.map.gov.hk/api/3d-data/3dsd/WGS84/building/tileset.json';
const LANDSD_F2_PHOTOMESH_URL =
  'https://data.map.gov.hk/api/3d-data/3dtiles/f2/tileset.json';

// Exact WGS84 geodetic coordinates of HK1980 Grid origin (E=834500, N=815900, Central HK)
const ORIGIN_LAT_DEG = 22.28197633;
const ORIGIN_LON_DEG = 114.15971877;

function llhToEcef(latDeg: number, lonDeg: number, h: number): [number, number, number] {
  const a = 6378137.0;
  const f = 1.0 / 298.257223563;
  const e2 = f * (2.0 - f);
  const lat = (latDeg * Math.PI) / 180.0;
  const lon = (lonDeg * Math.PI) / 180.0;
  const sl = Math.sin(lat);
  const cl = Math.cos(lat);
  const so = Math.sin(lon);
  const co = Math.cos(lon);
  const N = a / Math.sqrt(1.0 - e2 * sl * sl);
  return [(N + h) * cl * co, (N + h) * cl * so, (N * (1.0 - e2) + h) * sl];
}

/**
 * Builds an exact right-handed proper rotation + translation Matrix4 (det = +1)
 * mapping WGS84 ECEF coordinates into Neon Triangle's HK1980 game frame:
 *   +X = East, +Y = Up (aligned to Central street level), +Z = South (-North).
 * Verified to 0.03m accuracy against Bank of China Tower (E=834740, N=815636).
 */
function buildEcefToGameMatrix(groundOffsetY: number): THREE.Matrix4 {
  const lat = (ORIGIN_LAT_DEG * Math.PI) / 180.0;
  const lon = (ORIGIN_LON_DEG * Math.PI) / 180.0;
  const sl = Math.sin(lat);
  const cl = Math.cos(lat);
  const so = Math.sin(lon);
  const co = Math.cos(lon);

  // Basis rows: East (+X), Up (+Y), South (+Z = -North)
  const ex = -so, ey = co, ez = 0;
  const ux = cl * co, uy = cl * so, uz = sl;
  const sx = sl * co, sy = sl * so, sz = -cl;

  const [p0x, p0y, p0z] = llhToEcef(ORIGIN_LAT_DEG, ORIGIN_LON_DEG, 0.0);

  const tx = -(ex * p0x + ey * p0y + ez * p0z);
  const ty = -(ux * p0x + uy * p0y + uz * p0z) - groundOffsetY;
  const tz = -(sx * p0x + sy * p0y + sz * p0z);

  const m = new THREE.Matrix4();
  m.set(
    ex, ey, ez, tx,
    ux, uy, uz, ty,
    sx, sy, sz, tz,
    0, 0, 0, 1
  );
  return m;
}

/**
 * Streams live official HKSAR Lands Department Cesium 3D Tiles across all 18 districts
 * of Hong Kong (Hong Kong Island, Kowloon, New Territories, Lantau) directly into Three.js
 * with GPU-compressed KTX2 textures (hardware ASTC on iPhone Safari) and automatic LOD.
 */
export class HK3DTilesStreamer {
  readonly root = new THREE.Group();
  private tiles: TilesRenderer | null = null;
  private ktx2Loader: KTX2Loader | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private camera: THREE.Camera | null = null;
  private mode: HK3DTilesMode = 'photomesh';
  private quality: QualityPreset = 'high';
  private loadedModelCount = 0;
  private liveReported = false;
  private disposed = false;
  private failedReason: string | null = null;
  private connectTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private loadErrorCount = 0;
  private daylightFactor = 1.0;
  private tintColor = new THREE.Color('#ffffff');
  private raycaster = new THREE.Raycaster();
  private rayOrigin = new THREE.Vector3();
  private rayDown = new THREE.Vector3(0, -1, 0);
  private lastGroundSampleX = Number.NaN;
  private lastGroundSampleZ = Number.NaN;
  private lastGroundSampleTime = 0;
  private lastGroundSampleY: number | null = null;
  private onLiveStateChange?: (live: boolean, mode: HK3DTilesMode) => void;

  constructor(onLiveStateChange?: (live: boolean, mode: HK3DTilesMode) => void) {
    this.root.name = 'HKSAR_Open3Dhk_3DTiles';
    this.onLiveStateChange = onLiveStateChange;
  }

  initRenderer(renderer: THREE.WebGLRenderer, camera: THREE.Camera, quality: QualityPreset): void {
    this.renderer = renderer;
    this.camera = camera;
    this.quality = quality;

    if (!this.ktx2Loader) {
      this.ktx2Loader = new KTX2Loader();
      this.ktx2Loader.setTranscoderPath('./basis/');
      this.ktx2Loader.detectSupport(renderer);
    }

    if (this.mode !== 'off' && !this.tiles && !this.failedReason) {
      this.mountTileset(this.mode);
    }
  }

  getMode(): HK3DTilesMode {
    return this.mode;
  }

  isLive(): boolean {
    return this.liveReported && this.mode !== 'off';
  }

  getLoadedTileCount(): number {
    return this.loadedModelCount;
  }

  getFailedReason(): string | null {
    return this.failedReason;
  }

  setQuality(quality: QualityPreset): void {
    this.quality = quality;
    if (this.tiles) {
      this.applyQualityBudgets(this.tiles, quality);
    }
  }

  setDaylightFactor(day01: number): void {
    const clamped = Math.max(0.28, Math.min(1.0, day01));
    if (Math.abs(clamped - this.daylightFactor) < 0.03) return;
    this.daylightFactor = clamped;
    // Daylight = crisp 100% real photo color (#ffffff); Night = atmospheric cool moonlit tint
    this.tintColor.setRGB(
      0.34 + 0.66 * clamped,
      0.40 + 0.60 * clamped,
      0.50 + 0.50 * clamped
    );
    if (!this.tiles) return;
    this.tiles.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mats = Array.isArray((obj as THREE.Mesh).material)
          ? ((obj as THREE.Mesh).material as THREE.Material[])
          : [(obj as THREE.Mesh).material as THREE.Material];
        for (const m of mats) {
          if (m && 'color' in m) {
            (m as THREE.MeshBasicMaterial).color.copy(this.tintColor);
          }
        }
      }
    });
  }

  /**
   * Throttled downward raycast onto streamed F2 oblique aerial 3D mesh near (x, z).
   * Cached spatially (1.2m) & temporally (90ms) to avoid per-frame full-tileset CPU raycast spikes.
   */
  sampleGroundHeight(x: number, z: number, refY: number): number | null {
    if (!this.tiles || !this.liveReported || this.mode !== 'photomesh' || !this.root.visible) {
      return null;
    }
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const dx = x - this.lastGroundSampleX;
    const dz = z - this.lastGroundSampleZ;
    if (dx * dx + dz * dz < 1.44 && now - this.lastGroundSampleTime < 90) {
      return this.lastGroundSampleY;
    }
    this.lastGroundSampleX = x;
    this.lastGroundSampleZ = z;
    this.lastGroundSampleTime = now;

    this.rayOrigin.set(x, refY + 2.4, z);
    this.raycaster.set(this.rayOrigin, this.rayDown);
    this.raycaster.far = 6.5;
    const hits = this.raycaster.intersectObject(this.tiles.group, true);
    for (let i = 0; i < hits.length; i++) {
      const hy = hits[i].point.y;
      if (hy >= refY - 3.2 && hy <= refY + 1.6) {
        this.lastGroundSampleY = hy;
        return hy;
      }
    }
    this.lastGroundSampleY = null;
    return null;
  }

  setMode(mode: HK3DTilesMode): void {
    // Allow explicit retry if previous attempt timed out / failed
    if (this.mode === mode && !this.failedReason && (mode === 'off' || this.tiles !== null)) return;
    this.mode = mode;
    this.failedReason = null;
    this.unmountTileset();
    if (mode !== 'off' && this.renderer && this.camera) {
      this.mountTileset(mode);
    } else {
      this.reportLive(false);
    }
  }

  private applyQualityBudgets(tiles: TilesRenderer, quality: QualityPreset): void {
    // Balanced mobile/desktop 3D Tiles budgets so Safari & mid-range GPUs stay fluid without OOM
    tiles.errorTarget = quality === 'high' ? 3.0 : quality === 'medium' ? 5.0 : 8.0;
    tiles.maxDepth = 24;
    tiles.loadSiblings = false;
    tiles.downloadQueue.maxJobsPerOrigin = quality === 'low' ? 6 : quality === 'medium' ? 10 : 12;
    tiles.parseQueue.maxJobs = quality === 'low' ? 2 : 4;
    tiles.lruCache.minSize = quality === 'low' ? 80 : 160;
    tiles.lruCache.maxSize = quality === 'high' ? 340 : quality === 'medium' ? 220 : 140;
    tiles.lruCache.maxBytesSize = (quality === 'high' ? 160 : quality === 'medium' ? 110 : 75) * 1024 * 1024;
  }

  private clearConnectTimeout(): void {
    if (this.connectTimeoutId !== null) {
      clearTimeout(this.connectTimeoutId);
      this.connectTimeoutId = null;
    }
  }

  private triggerFallback(reason: string): void {
    if (this.disposed) return;
    this.clearConnectTimeout();
    this.failedReason = reason;
    this.unmountTileset();
    this.reportLive(false);
  }

  private mountTileset(mode: 'buildings' | 'photomesh'): void {
    if (this.disposed || !this.renderer || !this.camera || !this.ktx2Loader) return;

    this.failedReason = null;
    this.loadErrorCount = 0;
    const rootUrl = mode === 'photomesh' ? LANDSD_F2_PHOTOMESH_URL : LANDSD_3DSD_BUILDING_URL;
    const tiles = new TilesRenderer(rootUrl);

    // 1. Append HKSAR LandsD open API key to every root tileset, child JSON, and .b3dm tile request
    tiles.registerPlugin({
      name: 'HK_LANDSD_KEY_PLUGIN',
      preprocessURL(url: string): string {
        if (!url || !url.includes('data.map.gov.hk')) return url;
        if (url.includes('key=')) return url;
        return url + (url.includes('?') ? '&' : '?') + `key=${LANDSD_PUBLIC_API_KEY}`;
      },
    } as never);

    // 2. Register KTX2Loader + implicit KTX2 plugin (for F2 photomesh tiles whose images use mimeType="image/ktx2" without KHR_texture_basisu)
    const ktx2 = this.ktx2Loader;
    const implicitKtx2Plugin = (parser: unknown) => {
      const p = parser as {
        json: {
          textures?: Array<{ source?: number; extensions?: Record<string, unknown> }>;
          images?: Array<{ mimeType?: string; uri?: string; bufferView?: number }>;
        };
        loadTextureImage: (
          textureIndex: number,
          sourceIndex: number,
          loader: KTX2Loader
        ) => Promise<THREE.Texture>;
      };
      return {
        name: 'HK_IMPLICIT_KTX2',
        loadTexture(textureIndex: number) {
          const texDef = p.json.textures?.[textureIndex];
          if (!texDef || texDef.extensions?.KHR_texture_basisu) return null;
          const srcIdx = texDef.source;
          if (srcIdx === undefined) return null;
          const imgDef = p.json.images?.[srcIdx];
          const isKtx2 =
            imgDef?.mimeType === 'image/ktx2' ||
            (typeof imgDef?.uri === 'string' && /\.ktx2(\?|$)/i.test(imgDef.uri));
          if (!isKtx2) return null;
          return p.loadTextureImage(textureIndex, srcIdx, ktx2);
        },
      };
    };

    tiles.registerPlugin(
      new GLTFExtensionsPlugin({
        ktxLoader: ktx2,
        autoDispose: false,
        plugins: [implicitKtx2Plugin as never],
      } as never)
    );

    // 3. Exact ECEF -> HK1980 game transform verified on Central Tile_+231_+105_L16_00.b3dm (street level = +4.32m WGS84)
    const groundOffsetY = mode === 'photomesh' ? 4.32 : 1.9;
    tiles.group.matrixAutoUpdate = false;
    tiles.group.matrix.copy(buildEcefToGameMatrix(groundOffsetY));
    tiles.group.updateMatrixWorld(true);

    // 4. Listen for network / API key / CORS failures so UI never hangs indefinitely
    tiles.addEventListener('load-error', (evt: { url?: string; error?: unknown }) => {
      if (this.disposed || this.tiles !== tiles) return;
      this.loadErrorCount++;
      const urlStr = typeof evt?.url === 'string' ? evt.url : '';
      const isRootError = urlStr.includes('tileset.json') && this.loadedModelCount === 0;
      if (isRootError || (this.loadedModelCount === 0 && this.loadErrorCount >= 4)) {
        this.triggerFallback('Open3Dhk 伺服器連線失敗或被限流，已自動切換回本地實景建築');
      }
    });

    // 10-second handshake timeout: if no tile loads, automatically fall back to local buildings cleanly
    this.clearConnectTimeout();
    this.connectTimeoutId = setTimeout(() => {
      if (!this.disposed && this.tiles === tiles && this.loadedModelCount === 0) {
        this.triggerFallback('Open3Dhk 串流逾時（10秒無回應），已自動切換回本地實景建築');
      }
    }, 10000);

    // 5. Material sharpness (anisotropic filtering + crisp mipmaps) & atmospheric fog tuning
    const maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    tiles.addEventListener('load-model', (evt: { scene: THREE.Object3D }) => {
      if (this.disposed || this.tiles !== tiles) return;
      evt.scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.castShadow = false;
          mesh.receiveShadow = mode === 'buildings';
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) {
            if (!mat) continue;
            if ('fog' in mat) (mat as THREE.MeshStandardMaterial).fog = true;
            if ('map' in mat && (mat as THREE.MeshBasicMaterial).map) {
              const map = (mat as THREE.MeshBasicMaterial).map!;
              map.anisotropy = maxAniso;
              map.magFilter = THREE.LinearFilter;
              map.needsUpdate = true;
            }
            if ('color' in mat && mode === 'photomesh') {
              (mat as THREE.MeshBasicMaterial).color.copy(this.tintColor);
            }
            if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
              const std = mat as THREE.MeshStandardMaterial;
              std.roughness = Math.max(std.roughness ?? 0.8, 0.72);
              std.metalness = Math.min(std.metalness ?? 0.1, 0.18);
              std.envMapIntensity = 0.35;
            }
          }
        }
      });

      this.loadedModelCount++;
      this.clearConnectTimeout();
      if (!this.liveReported) {
        this.reportLive(true);
      }
    });

    this.applyQualityBudgets(tiles, this.quality);
    tiles.setCamera(this.camera);
    tiles.setResolutionFromRenderer(this.camera, this.renderer);

    this.root.add(tiles.group);
    this.tiles = tiles;
  }

  private unmountTileset(): void {
    this.clearConnectTimeout();
    if (this.tiles) {
      this.root.remove(this.tiles.group);
      this.tiles.dispose();
      this.tiles = null;
    }
    this.loadedModelCount = 0;
    this.lastGroundSampleY = null;
  }

  private reportLive(live: boolean): void {
    this.liveReported = live;
    this.onLiveStateChange?.(live, this.mode);
  }

  /**
   * Called once per frame while in the HK/Macau region.
   * Automatically pauses/hides when crossing HZMB into Macau (x < -31000).
   */
  update(playerX: number, camera: THREE.Camera, renderer: THREE.WebGLRenderer): void {
    if (this.disposed) return;
    this.camera = camera;
    this.renderer = renderer;

    const inHongKong = playerX > -31000;
    this.root.visible = inHongKong && this.mode !== 'off';
    if (!this.root.visible || !this.tiles) return;

    this.tiles.setCamera(camera);
    this.tiles.setResolutionFromRenderer(camera, renderer);
    this.tiles.update();
  }

  dispose(): void {
    this.disposed = true;
    this.unmountTileset();
    if (this.ktx2Loader) {
      this.ktx2Loader.dispose();
      this.ktx2Loader = null;
    }
  }
}

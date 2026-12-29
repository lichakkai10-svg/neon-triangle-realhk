import * as THREE from 'three';
import { TilesRenderer } from '3d-tiles-renderer';
import { GLTFExtensionsPlugin, TilesFadePlugin } from '3d-tiles-renderer/plugins';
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

export interface HK3DTilesTileQualityInput {
  distXZ: number;
  geometricError: number;
  isLeaf: boolean;
  texturesDecoded: boolean;
}

export interface HK3DTilesDiagnostics {
  nearFineCount: number;
  totalCount: number;
  skylineReady: boolean;
  mode: HK3DTilesMode;
}

interface LoadedTileRecord {
  scene: THREE.Object3D;
  geometricError: number;
  isLeaf: boolean;
  decoded: boolean;
  hasCenter: boolean;
  center: THREE.Vector3;
  pendingMeshes: Array<{ mesh: THREE.Mesh; maps: THREE.Texture[] }>;
}

/**
 * Pure LOD + distance gating evaluator (exported for unit tests).
 * Rejects coarse root/low-LOD tiles and undecoded meshes so melted blobs never trigger readiness.
 */
export function evaluateHK3DTilesQuality(
  tiles: ReadonlyArray<HK3DTilesTileQualityInput>,
  nearRadiusM = 150,
  maxFineGeometricError = 2.0
): { nearFineCount: number; midFineCount: number; skylineReady: boolean } {
  let nearFineCount = 0;
  let midFineCount = 0;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    if (!t.texturesDecoded) continue;
    const isFineLod = t.isLeaf || (Number.isFinite(t.geometricError) && t.geometricError <= maxFineGeometricError);
    if (t.distXZ <= nearRadiusM && isFineLod) {
      nearFineCount++;
    }
    const isMidFine = t.isLeaf || (Number.isFinite(t.geometricError) && t.geometricError <= 4.0);
    if (t.distXZ <= 360 && isMidFine) {
      midFineCount++;
    }
  }
  const skylineReady = nearFineCount >= 2 || (nearFineCount >= 1 && midFineCount >= 4);
  return { nearFineCount, midFineCount, skylineReady };
}

function isTextureDecoded(tex: THREE.Texture | null | undefined): boolean {
  if (!tex) return false;
  const img = tex.image as
    | { width?: number; height?: number; complete?: boolean; naturalWidth?: number }
    | null
    | undefined;
  if (!img) return false;
  if (typeof img.complete === 'boolean' && !img.complete) return false;
  if (typeof img.naturalWidth === 'number' && img.naturalWidth <= 0) return false;
  if (typeof img.width === 'number' && img.width <= 0) return false;
  return true;
}

/**
 * Streams live official HKSAR Lands Department Cesium 3D Tiles across all 18 districts
 * of Hong Kong (Hong Kong Island, Kowloon, New Territories, Lantau) directly into Three.js:
 * - Hybrid Street-Level Mode: strictly discards ALL 3D Tiles photomesh/3DSD fragments within
 *   0m–90m of the player (regardless of height) so crisp local procedural buildings, 0–6m HK
 *   modular storefronts, and high-detail LandsD GLB landmarks own the street view while refined
 *   3D Tiles provide the mid/far skyline (> 90m).
 * - Distance + LOD quality gating: never reveals tiles on coarse root tiles; requires near-field
 *   tiles within 150m to refine to fine LOD (geometricError <= 2.0 or leaf) with decoded textures.
 */
export class HK3DTilesStreamer {
  static readonly HYBRID_NEAR_RADIUS = 90.0;
  static readonly NEAR_FINE_CHECK_RADIUS = 150.0;
  static readonly MAX_FINE_GEOMETRIC_ERROR = 2.0;

  readonly root = new THREE.Group();
  private tiles: TilesRenderer | null = null;
  private ktx2Loader: KTX2Loader | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private camera: THREE.Camera | null = null;
  private mode: HK3DTilesMode = 'photomesh';
  private quality: QualityPreset = 'high';
  private loadedModelCount = 0;
  private nearFineCount = 0;
  private liveReported = false;
  private disposed = false;
  private failedReason: string | null = null;
  private connectTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private loadErrorCount = 0;
  private daylightFactor = 1.0;
  private tintColor = new THREE.Color('#ffffff');
  private loadedRecords = new Map<THREE.Object3D, LoadedTileRecord>();
  private tmpBox = new THREE.Box3();
  private lastGateEvalTime = 0;
  private hybridUniforms = {
    uPlayerPos: { value: new THREE.Vector3(242, 0, 29) },
    uHideRadius: { value: HK3DTilesStreamer.HYBRID_NEAR_RADIUS },
    uNightFactor: { value: 0.85 },
  };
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

  getNearFineTileCount(): number {
    return this.nearFineCount;
  }

  getDiagnostics(): HK3DTilesDiagnostics {
    return {
      nearFineCount: this.nearFineCount,
      totalCount: this.loadedModelCount,
      skylineReady: this.isLive(),
      mode: this.mode,
    };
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
    const clamped = Math.max(0.22, Math.min(1.0, day01));
    if (Math.abs(clamped - this.daylightFactor) < 0.025) return;
    this.daylightFactor = clamped;
    const night = Math.max(0, Math.min(1, (0.92 - clamped) / 0.65));
    this.hybridUniforms.uNightFactor.value = night;
    // Daylight = crisp 100% real photo color (#ffffff); Night = deep cool indigo base so synthesized HK window/neon lights pop
    this.tintColor.setRGB(
      0.20 + 0.80 * clamped,
      0.26 + 0.74 * clamped,
      0.40 + 0.60 * clamped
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
   * In Hybrid Street-Level Mode (0m–90m owned by crisp local roads/buildings), returns null
   * so vehicle/character grounding always follows crisp local streets with zero lump snapping.
   */
  sampleGroundHeight(_x: number, _z: number, _refY: number): number | null {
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
    // Tight screen-space error target for mobile Safari so tiles refine cleanly before becoming visible
    tiles.errorTarget = quality === 'high' ? 1.5 : quality === 'medium' ? 2.0 : 2.6;
    tiles.maxDepth = 26;
    tiles.loadSiblings = true;
    tiles.downloadQueue.maxJobsPerOrigin = quality === 'low' ? 8 : quality === 'medium' ? 12 : 16;
    tiles.parseQueue.maxJobs = quality === 'low' ? 2 : 4;
    tiles.lruCache.minSize = quality === 'low' ? 110 : 180;
    tiles.lruCache.maxSize = quality === 'high' ? 420 : quality === 'medium' ? 280 : 200;
    tiles.lruCache.maxBytesSize = (quality === 'high' ? 185 : quality === 'medium' ? 135 : 105) * 1024 * 1024;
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

  private injectStrictNearDiscard(mat: THREE.Material, cacheKey: string): void {
    const uniforms = this.hybridUniforms;
    mat.customProgramCacheKey = () => cacheKey;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPlayerPos = uniforms.uPlayerPos;
      shader.uniforms.uHideRadius = uniforms.uHideRadius;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vHybridWorldPos;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
vHybridWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform vec3 uPlayerPos;
uniform float uHideRadius;
varying vec3 vHybridWorldPos;`
        )
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
if (length(vHybridWorldPos.xz - uPlayerPos.xz) < uHideRadius) discard;`
        );
    };
  }

  private convertPhotomeshMaterial(
    origMat: THREE.Material | undefined,
    hasVertexColors: boolean,
    maxAniso: number
  ): { mat: THREE.MeshBasicMaterial; map: THREE.Texture | null } {
    const src = origMat as THREE.MeshStandardMaterial | THREE.MeshBasicMaterial | undefined;
    const map = src && 'map' in src ? src.map ?? null : null;
    if (map) {
      map.anisotropy = maxAniso;
      map.magFilter = THREE.LinearFilter;
      map.needsUpdate = true;
    }

    // Photomesh photos already contain baked sunlight & shadows — use unlit MeshBasicMaterial
    const mat = new THREE.MeshBasicMaterial({
      map,
      color: this.tintColor.clone(),
      vertexColors: hasVertexColors,
      fog: true,
    });

    const uniforms = this.hybridUniforms;
    mat.customProgramCacheKey = () => 'hk-hybrid-photomesh-skyline-v3';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPlayerPos = uniforms.uPlayerPos;
      shader.uniforms.uHideRadius = uniforms.uHideRadius;
      shader.uniforms.uNightFactor = uniforms.uNightFactor;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vHybridWorldPos;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
vHybridWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform vec3 uPlayerPos;
uniform float uHideRadius;
uniform float uNightFactor;
varying vec3 vHybridWorldPos;
float hkHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}`
        )
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
// Hybrid Street-Level Mode: discard ALL 3D Tiles pixels inside 0m–90m regardless of height
// so coarse/melted photogrammetry lumps NEVER sit next to the road at street level!
if (length(vHybridWorldPos.xz - uPlayerPos.xz) < uHideRadius) discard;`
        )
        .replace(
          '#include <dithering_fragment>',
          `if (uNightFactor > 0.02) {
  // Synthesize crisp Hong Kong skyscraper night window bands on distant aerial skyline towers (> 90m)
  float wy = max(0.0, vHybridWorldPos.y);
  float floorIdx = floor(wy / 3.2);
  float floorFrac = fract(wy / 3.2);
  float colCoord = (vHybridWorldPos.x + vHybridWorldPos.z) * 0.42;
  float colIdx = floor(colCoord);
  float colFrac = fract(colCoord);
  float winMask = step(0.24, floorFrac) * step(floorFrac, 0.78) * step(0.18, colFrac) * step(colFrac, 0.82);
  float rnd = hkHash21(vec2(colIdx, floorIdx));
  float towerLit = step(0.46, rnd) * step(6.5, wy);
  vec3 winCol = rnd > 0.88
    ? vec3(0.76, 0.88, 1.0)
    : vec3(1.0, 0.88, 0.66);
  float luma = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
  float facadeGate = smoothstep(0.05, 0.24, luma) * (1.0 - smoothstep(0.72, 0.96, luma));
  float crownBand = smoothstep(125.0, 195.0, wy) * (0.18 + 0.16 * sin(wy * 0.18));
  vec3 nightAdd =
    winCol * winMask * towerLit * facadeGate * 0.50 +
    vec3(0.32, 0.46, 0.64) * crownBand * 0.18;
  gl_FragColor.rgb += nightAdd * uNightFactor;
}
#include <dithering_fragment>`
        );
    };

    if (origMat && origMat !== mat) {
      origMat.dispose();
    }
    return { mat, map };
  }

  private mountTileset(mode: 'buildings' | 'photomesh'): void {
    if (this.disposed || !this.renderer || !this.camera || !this.ktx2Loader) return;

    this.failedReason = null;
    this.loadErrorCount = 0;
    this.loadedRecords.clear();
    this.loadedModelCount = 0;
    this.nearFineCount = 0;
    const rootUrl = mode === 'photomesh' ? LANDSD_F2_PHOTOMESH_URL : LANDSD_3DSD_BUILDING_URL;
    const tiles = new TilesRenderer(rootUrl);

    // Keep tileset group hidden until distance + LOD quality gating confirms fine tiles are ready
    tiles.group.visible = false;

    // 1. Append HKSAR LandsD open API key to every root tileset, child JSON, and .b3dm tile request
    tiles.registerPlugin({
      name: 'HK_LANDSD_KEY_PLUGIN',
      preprocessURL(url: string): string {
        if (!url || !url.includes('data.map.gov.hk')) return url;
        if (url.includes('key=')) return url;
        return url + (url.includes('?') ? '&' : '?') + `key=${LANDSD_PUBLIC_API_KEY}`;
      },
    } as never);

    // 2. Smooth LOD cross-fading to eliminate popping & floating triangle shards
    tiles.registerPlugin(
      new TilesFadePlugin({
        fadeDuration: 260,
        maximumFadeOutTiles: 48,
      }) as never
    );

    // 3. Register KTX2Loader + implicit KTX2 plugin (for F2 photomesh tiles whose images use mimeType="image/ktx2" without KHR_texture_basisu)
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

    // 4. Exact ECEF -> HK1980 game transform (F2 photomesh street level = +4.32m; 3D-BIT00 = +1.9m)
    const groundOffsetY = mode === 'photomesh' ? 4.32 : 1.9;
    tiles.group.matrixAutoUpdate = false;
    tiles.group.matrix.copy(buildEcefToGameMatrix(groundOffsetY));
    tiles.group.updateMatrixWorld(true);

    // 5. Listen for network / API key / CORS failures so UI never hangs indefinitely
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

    // 6. Process loaded tiles with strict texture-decode verification & 0m-90m near-zone discard
    const maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    tiles.addEventListener(
      'load-model',
      (evt: {
        scene: THREE.Object3D;
        tile?: { geometricError?: number; children?: unknown[] };
      }) => {
        if (this.disposed || this.tiles !== tiles) return;
        const pendingMeshes: Array<{ mesh: THREE.Mesh; maps: THREE.Texture[] }> = [];
        let allDecoded = true;

        evt.scene.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const mesh = obj as THREE.Mesh;
            mesh.castShadow = false;
            mesh.receiveShadow = mode === 'buildings';
            const hasVCol = Boolean(mesh.geometry?.getAttribute('color'));

            if (mode === 'photomesh') {
              const origList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
              const converted = origList.map((m) => this.convertPhotomeshMaterial(m, hasVCol, maxAniso));
              mesh.material = Array.isArray(mesh.material)
                ? converted.map((c) => c.mat)
                : converted[0].mat;

              const maps = converted.map((c) => c.map).filter((t): t is THREE.Texture => t !== null);
              const missingTexture = maps.length === 0 && !hasVCol;
              const hasUndecoded = maps.some((t) => !isTextureDecoded(t));
              if (missingTexture || hasUndecoded) {
                // Never show untextured or half-decoded photomesh blobs!
                mesh.visible = false;
                allDecoded = false;
                if (maps.length > 0) {
                  pendingMeshes.push({ mesh, maps });
                }
              }
            } else {
              // 3D-BIT00 / 3DSD architectural models (mid/far skyline > 90m only)
              const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
              for (const mat of mats) {
                if (!mat) continue;
                if ('fog' in mat) (mat as THREE.MeshStandardMaterial).fog = true;
                if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
                  const std = mat as THREE.MeshStandardMaterial;
                  std.color.set('#e5ebf3');
                  std.roughness = 0.68;
                  std.metalness = 0.12;
                  std.envMapIntensity = 0.65;
                }
                this.injectStrictNearDiscard(mat, 'hk-hybrid-3dbit00-skyline-v1');
              }
            }
          }
        });

        const tileRef = evt.tile;
        const geometricError =
          typeof tileRef?.geometricError === 'number' ? tileRef.geometricError : Infinity;
        const isLeaf = !tileRef?.children || tileRef.children.length === 0;

        this.loadedRecords.set(evt.scene, {
          scene: evt.scene,
          geometricError,
          isLeaf,
          decoded: allDecoded,
          hasCenter: false,
          center: new THREE.Vector3(),
          pendingMeshes,
        });
        this.loadedModelCount = this.loadedRecords.size;
        this.clearConnectTimeout();
        // Do NOT flip liveReported here on raw tile count; distance + LOD quality gating runs in update().
      }
    );

    tiles.addEventListener('dispose-model', (evt: { scene: THREE.Object3D }) => {
      if (this.disposed || this.tiles !== tiles) return;
      this.loadedRecords.delete(evt.scene);
      this.loadedModelCount = this.loadedRecords.size;
    });

    this.applyQualityBudgets(tiles, this.quality);
    tiles.setCamera(this.camera);
    tiles.setResolutionFromRenderer(this.camera, this.renderer);

    this.root.add(tiles.group);
    this.tiles = tiles;
  }

  private evaluateLoadedTilesQuality(playerX: number, playerZ: number): void {
    const inputs: HK3DTilesTileQualityInput[] = [];
    for (const rec of this.loadedRecords.values()) {
      // Check if previously undecoded photomesh textures have finished decoding
      if (!rec.decoded && rec.pendingMeshes.length > 0) {
        let nowReady = true;
        for (const item of rec.pendingMeshes) {
          if (item.maps.every((t) => isTextureDecoded(t))) {
            item.mesh.visible = true;
          } else {
            nowReady = false;
          }
        }
        if (nowReady) {
          rec.decoded = true;
          rec.pendingMeshes.length = 0;
        }
      }

      // Compute world-space center lazily once scene is parented under ECEF->HK1980 tiles.group
      if (!rec.hasCenter && rec.scene.parent) {
        rec.scene.updateWorldMatrix(true, true);
        this.tmpBox.setFromObject(rec.scene);
        if (!this.tmpBox.isEmpty()) {
          this.tmpBox.getCenter(rec.center);
          rec.hasCenter = true;
        }
      }

      const distXZ = rec.hasCenter
        ? Math.hypot(rec.center.x - playerX, rec.center.z - playerZ)
        : Infinity;

      inputs.push({
        distXZ,
        geometricError: rec.geometricError,
        isLeaf: rec.isLeaf,
        texturesDecoded: rec.decoded,
      });
    }

    const res = evaluateHK3DTilesQuality(
      inputs,
      HK3DTilesStreamer.NEAR_FINE_CHECK_RADIUS,
      HK3DTilesStreamer.MAX_FINE_GEOMETRIC_ERROR
    );
    this.nearFineCount = res.nearFineCount;

    if (res.skylineReady !== this.liveReported) {
      if (this.tiles) {
        this.tiles.group.visible = res.skylineReady;
      }
      this.reportLive(res.skylineReady);
    }
  }

  private unmountTileset(): void {
    this.clearConnectTimeout();
    if (this.tiles) {
      this.root.remove(this.tiles.group);
      this.tiles.dispose();
      this.tiles = null;
    }
    this.loadedRecords.clear();
    this.loadedModelCount = 0;
    this.nearFineCount = 0;
  }

  private reportLive(live: boolean): void {
    this.liveReported = live;
    this.onLiveStateChange?.(live, this.mode);
  }

  /**
   * Called once per frame while in the HK/Macau region.
   * Updates hybrid shader player origin, evaluates LOD quality gating, and pauses/hides in Macau (x < -31000).
   */
  update(
    playerX: number,
    camera: THREE.Camera,
    renderer: THREE.WebGLRenderer,
    playerY = 0,
    playerZ = 0
  ): void {
    if (this.disposed) return;
    this.camera = camera;
    this.renderer = renderer;
    this.hybridUniforms.uPlayerPos.value.set(playerX, playerY, playerZ);

    const inHongKong = playerX > -31000;
    this.root.visible = inHongKong && this.mode !== 'off';
    if (!this.root.visible || !this.tiles) return;

    this.tiles.setCamera(camera);
    this.tiles.setResolutionFromRenderer(camera, renderer);
    this.tiles.update();

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this.lastGateEvalTime >= 220) {
      this.lastGateEvalTime = now;
      this.evaluateLoadedTilesQuality(playerX, playerZ);
    }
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

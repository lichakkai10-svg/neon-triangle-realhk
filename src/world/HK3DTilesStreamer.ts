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

/**
 * Streams live official HKSAR Lands Department Cesium 3D Tiles across all 18 districts
 * of Hong Kong (Hong Kong Island, Kowloon, New Territories, Lantau) directly into Three.js:
 * - Hybrid rendering: discards blurry near-ground photomesh (< 3.8m within 88m of player) so
 *   crisp procedural roads, curbs, railings, lamps & 3D trees render at street level while
 *   keeping real aerial-scanned skyscrapers & distant skyline intact!
 * - Unlit MeshBasicMaterial for photomesh (photos already contain baked sunlight & shadows).
 * - TilesFadePlugin + loadSiblings=true to eliminate LOD pop-in & floating triangle shards.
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
  private hybridUniforms = {
    uPlayerPos: { value: new THREE.Vector3(242, 0, 29) },
    uHideRadius: { value: 82.0 },
    uHideHeight: { value: 5.6 },
    uFadeBand: { value: 16.0 },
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
    // Keep loadSiblings=true so coarse & fine tiles never leave floating triangle holes,
    // and keep mobile errorTarget <= 3.5 (ground below 3.8m is discarded near player, freeing GPU budget for buildings!)
    tiles.errorTarget = quality === 'high' ? 2.2 : quality === 'medium' ? 2.9 : 3.5;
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

  private convertPhotomeshMaterial(
    origMat: THREE.Material | undefined,
    hasVertexColors: boolean,
    maxAniso: number
  ): THREE.MeshBasicMaterial {
    const src = origMat as THREE.MeshStandardMaterial | THREE.MeshBasicMaterial | undefined;
    const map = src && 'map' in src ? src.map ?? null : null;
    if (map) {
      map.anisotropy = maxAniso;
      map.magFilter = THREE.LinearFilter;
      map.needsUpdate = true;
    }

    // Photomesh photos already contain baked sunlight & shadows — use unlit MeshBasicMaterial
    // so they never turn muddy gray/dark under MeshStandardMaterial roughness!
    const mat = new THREE.MeshBasicMaterial({
      map,
      color: this.tintColor.clone(),
      vertexColors: hasVertexColors,
      fog: true,
    });

    const uniforms = this.hybridUniforms;
    mat.customProgramCacheKey = () => 'hk-hybrid-photomesh-neon-v2';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPlayerPos = uniforms.uPlayerPos;
      shader.uniforms.uHideRadius = uniforms.uHideRadius;
      shader.uniforms.uHideHeight = uniforms.uHideHeight;
      shader.uniforms.uFadeBand = uniforms.uFadeBand;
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
uniform float uHideHeight;
uniform float uFadeBand;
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
{
  float dXZ = length(vHybridWorldPos.xz - uPlayerPos.xz);
  float relY = vHybridWorldPos.y - uPlayerPos.y;
  float radialKeep = smoothstep(uHideRadius - uFadeBand, uHideRadius, dXZ);
  float heightKeep = smoothstep(uHideHeight - 1.2, uHideHeight + 1.2, relY);
  if (max(radialKeep, heightKeep) < 0.35) discard;
}`
        )
        .replace(
          '#include <dithering_fragment>',
          `if (uNightFactor > 0.02) {
  // Synthesize crisp Hong Kong skyscraper night window bands & neon street bounce on streamed aerial facades
  float wy = max(0.0, vHybridWorldPos.y);
  float floorIdx = floor(wy / 3.2);
  float floorFrac = fract(wy / 3.2);
  float colCoord = (vHybridWorldPos.x + vHybridWorldPos.z) * 0.42;
  float colIdx = floor(colCoord);
  float colFrac = fract(colCoord);
  float winMask = step(0.24, floorFrac) * step(floorFrac, 0.78) * step(0.18, colFrac) * step(colFrac, 0.82);
  float rnd = hkHash21(vec2(colIdx, floorIdx));
  float towerLit = step(0.46, rnd) * step(6.5, wy);
  // Warm tungsten residential / cool office cyan / occasional Hong Kong neon pink-gold accents
  vec3 winCol = rnd > 0.88
    ? vec3(0.22, 0.92, 1.0)
    : rnd > 0.78
      ? vec3(1.0, 0.44, 0.68)
      : vec3(1.0, 0.84, 0.56);
  float luma = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
  // Avoid lighting flat bright roofs or dark trees; focus on vertical building surfaces
  float facadeGate = smoothstep(0.04, 0.22, luma) * (1.0 - smoothstep(0.75, 0.98, luma));
  // Street-level warm pink/cyan neon upward bounce on lower building podiums (5m–22m)
  float streetBounce = exp(-abs(wy - 11.0) * 0.095);
  float neonHue = hkHash21(floor(vHybridWorldPos.xz * 0.06));
  vec3 bounceCol = mix(vec3(0.08, 0.72, 0.95), vec3(0.95, 0.24, 0.55), neonHue);
  // Subtle skyline crown highlight on tall Central/Admiralty/Kowloon towers (> 110m)
  float crownBand = smoothstep(115.0, 185.0, wy) * (0.28 + 0.25 * sin(wy * 0.18));
  vec3 nightAdd =
    winCol * winMask * towerLit * facadeGate * 0.78 +
    bounceCol * streetBounce * 0.22 +
    vec3(0.26, 0.76, 1.0) * crownBand * 0.28;
  gl_FragColor.rgb += nightAdd * uNightFactor;
}
#include <dithering_fragment>`
        );
    };

    if (origMat && origMat !== mat) {
      origMat.dispose();
    }
    return mat;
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

    // 6. Apply unlit MeshBasicMaterial + hybrid ground-discard shader (photomesh) OR crisp architectural white model (buildings)
    const maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    tiles.addEventListener('load-model', (evt: { scene: THREE.Object3D }) => {
      if (this.disposed || this.tiles !== tiles) return;
      evt.scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.castShadow = false;
          mesh.receiveShadow = mode === 'buildings';
          const hasVCol = Boolean(mesh.geometry?.getAttribute('color'));

          if (mode === 'photomesh') {
            if (Array.isArray(mesh.material)) {
              mesh.material = mesh.material.map((m) =>
                this.convertPhotomeshMaterial(m, hasVCol, maxAniso)
              );
            } else {
              mesh.material = this.convertPhotomeshMaterial(mesh.material, hasVCol, maxAniso);
            }
          } else {
            // 3D-BIT00 / 3DSD architectural pure-white building models with crisp sunlit shading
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
            }
          }
        }
      });

      this.loadedModelCount++;
      this.clearConnectTimeout();
      // Keep crisp local procedural buildings visible until enough real 3D Tiles cover the view (no empty street flash!)
      if (!this.liveReported && this.loadedModelCount >= 8) {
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
   * Updates hybrid shader player origin & pauses/hides when crossing HZMB into Macau (x < -31000).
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

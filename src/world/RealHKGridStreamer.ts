import * as THREE from 'three';
import type { CollisionWorld } from '../physics/CollisionWorld';
import type { PBRTextureFactory } from '../assets/PBRTextureFactory';
import { buildHKFacadeAtlas, pickHKBuildingStyle } from '../assets/HKFacadeAtlasBuilder';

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

export interface GridPreloadResult {
  loaded: number;
  total: number;
  pendingKeys: string[];
  timedOut: boolean;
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

interface ChunkPropBatch {
  lampPoles: THREE.Matrix4[];
  lampHeads: THREE.Matrix4[];
  lampBeams: THREE.Matrix4[];
  railings: THREE.Matrix4[];
  treeTrunks: THREE.Matrix4[];
  treeCrowns: Array<{ matrix: THREE.Matrix4; color: [number, number, number] }>;
  neonSigns: Array<{ matrix: THREE.Matrix4; tileIdx: number }>;
  storefronts: Array<{ matrix: THREE.Matrix4; tileIdx: number }>;
  trashBins: THREE.Matrix4[];
  busStops: THREE.Matrix4[];
  trafficLamps: Array<{ matrix: THREE.Matrix4; color: [number, number, number] }>;
  coneBarriers: THREE.Matrix4[];
  rooftopBlocks: THREE.Matrix4[];
  acUnits: THREE.Matrix4[];
  propShadows: THREE.Matrix4[];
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
  props: ChunkPropBatch;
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
  style?: number[];
  meta?: number[];
  idx: number[];
}

function createAcc(withColor = false, withBuildingMeta = false): GeoAccumulator {
  const acc: GeoAccumulator = { pos: [], norm: [], uv: [], idx: [] };
  if (withColor) acc.col = [];
  if (withBuildingMeta) {
    acc.style = [];
    acc.meta = [];
  }
  return acc;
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
  if (acc.style && acc.style.length > 0) {
    geo.setAttribute('aBldgStyle', new THREE.Float32BufferAttribute(acc.style, 1));
  }
  if (acc.meta && acc.meta.length > 0) {
    geo.setAttribute('aBldgMeta', new THREE.Float32BufferAttribute(acc.meta, 3));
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
  private inflightPromises = new Map<string, Promise<void>>();
  private initPromise: Promise<void> | null = null;
  private disposed = false;

  private lastPlayerCX = Number.NaN;
  private lastPlayerCZ = Number.NaN;
  private streamRadius = 2;
  private quality: 'low' | 'medium' | 'high' = 'high';
  private exclusionRects: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }> = [];
  private suppressBuildingMeshes = false;
  private localPlayerPosUniform = { value: new THREE.Vector3(242, 0, 29) };
  private localMaxRadiusUniform = { value: 99999.0 };
  private lastRoadRoughness = 0.14;
  private lastWetReflect = 1.25;
  private lastNightFactor = 1.0;

  setSuppressBuildingMeshes(suppress: boolean): void {
    if (this.suppressBuildingMeshes === suppress) return;
    this.suppressBuildingMeshes = suppress;
    for (const ch of this.loaded.values()) {
      for (const m of ch.buildingMeshes) {
        m.visible = !suppress;
      }
    }
    if (this.rooftopInst) {
      this.rooftopInst.visible = !suppress;
    }
    if (this.acUnitInst) {
      this.acUnitInst.visible = !suppress;
    }
  }

  /**
   * Hybrid Street-Level Mode radial handoff:
   * - Pass 94.0 when refined 3D Tiles skyline (> 90m) is active so crisp local buildings own 0m–94m
   *   and hand off seamlessly to 3D Tiles skyline with zero z-fighting.
   * - Pass 99999.0 when 3D Tiles is off/unready so all local buildings render at every distance.
   */
  setNearOnlyMaxRadius(radius: number): void {
    this.localMaxRadiusUniform.value = radius;
  }

  setLocalPlayerPos(x: number, z: number): void {
    this.localPlayerPosUniform.value.set(x, 0, z);
  }

  isLocalBuildingsVisible(): boolean {
    return this.root.visible && !this.suppressBuildingMeshes;
  }

  setQualityPreset(quality: 'low' | 'medium' | 'high'): void {
    this.quality = quality;
    this.applyEnvironmentTuning(this.lastRoadRoughness, this.lastWetReflect, this.lastNightFactor);
  }

  /**
   * Hides ALL procedural visual meshes when explicitly requested, while keeping building colliders,
   * real street/building names, and minimap road polylines active.
   */
  setHideAllVisuals(hide: boolean): void {
    this.root.visible = !hide;
  }

  private injectHybridLocalRadiusCut(mat: THREE.MeshStandardMaterial, cacheKey: string): void {
    const posU = this.localPlayerPosUniform;
    const radU = this.localMaxRadiusUniform;
    mat.customProgramCacheKey = () => cacheKey;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uLocalPlayerPos = posU;
      shader.uniforms.uLocalMaxRadius = radU;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec3 vLocalBldgWorldPos;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
vLocalBldgWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform vec3 uLocalPlayerPos;
uniform float uLocalMaxRadius;
varying vec3 vLocalBldgWorldPos;`
        )
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
if (uLocalMaxRadius < 50000.0 && length(vLocalBldgWorldPos.xz - uLocalPlayerPos.xz) > uLocalMaxRadius) discard;`
        );
    };
  }

  // Shared materials per streamer instance (owned & cleanly disposed on teardown)
  private buildingAtlasMat: THREE.MeshStandardMaterial;
  private bldgNightUniform = { value: 0.78 };
  private roofMat: THREE.MeshStandardMaterial;
  private roadMat: THREE.MeshPhysicalMaterial;
  private highwayMat: THREE.MeshPhysicalMaterial;
  private intersectionMat: THREE.MeshPhysicalMaterial;
  private sidewalkMat: THREE.MeshStandardMaterial;
  private railingMat: THREE.MeshStandardMaterial;
  private viaductMat: THREE.MeshStandardMaterial;
  private poleMat: THREE.MeshStandardMaterial;
  private landMat: THREE.MeshStandardMaterial;
  private lampHeadMat: THREE.MeshBasicMaterial;
  private lampBeamMat: THREE.ShaderMaterial;
  private lampBeamOpacityUniform = { value: 0.16 };
  private neonBoardMat: THREE.MeshBasicMaterial;
  private neonNightUniform = { value: 1.48 };
  private treeTrunkMat: THREE.MeshStandardMaterial;
  private treeCrownMat: THREE.MeshStandardMaterial;
  private propShadowMat: THREE.MeshBasicMaterial;
  private storefrontMat: THREE.MeshStandardMaterial;
  private trashBinMat: THREE.MeshStandardMaterial;
  private busStopMat: THREE.MeshStandardMaterial;
  private trafficLampMat: THREE.MeshBasicMaterial;
  private coneBarrierMat: THREE.MeshStandardMaterial;
  private acUnitMat: THREE.MeshStandardMaterial;
  private asphaltNormalTex: THREE.Texture | null = null;
  private asphaltRoughTex: THREE.Texture | null = null;
  private ownedTextures: THREE.Texture[] = [];

  // Global InstancedMesh prop batches across ALL loaded chunks (keeps total prop draw calls minimal!)
  private instancedPropsGroup = new THREE.Group();
  private lampPoleInst: THREE.InstancedMesh | null = null;
  private lampHeadInst: THREE.InstancedMesh | null = null;
  private lampBeamInst: THREE.InstancedMesh | null = null;
  private railingInst: THREE.InstancedMesh | null = null;
  private treeTrunkInst: THREE.InstancedMesh | null = null;
  private treeCrownInst: THREE.InstancedMesh | null = null;
  private neonSignInst: THREE.InstancedMesh | null = null;
  private storefrontInst: THREE.InstancedMesh | null = null;
  private trashBinInst: THREE.InstancedMesh | null = null;
  private busStopInst: THREE.InstancedMesh | null = null;
  private trafficLampInst: THREE.InstancedMesh | null = null;
  private coneBarrierInst: THREE.InstancedMesh | null = null;
  private rooftopInst: THREE.InstancedMesh | null = null;
  private acUnitInst: THREE.InstancedMesh | null = null;
  private propShadowInst: THREE.InstancedMesh | null = null;
  private sharedUnitBox = new THREE.BoxGeometry(1, 1, 1);
  private sharedBeamGeo = new THREE.ConeGeometry(2.65, 7.2, 10, 1, true);
  private sharedNeonGeo = new THREE.BoxGeometry(1, 1, 0.12);
  private sharedStorefrontGeo = new THREE.BoxGeometry(1, 1, 1);
  private sharedTrashBinGeo = new THREE.CylinderGeometry(0.24, 0.22, 0.92, 8);
  private sharedConeGeo = new THREE.ConeGeometry(0.22, 0.68, 7);
  private sharedTrunkGeo = new THREE.CylinderGeometry(0.14, 0.2, 1, 6);
  private sharedCrownGeo = new THREE.IcosahedronGeometry(0.5, 1);
  private sharedShadowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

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
    this.instancedPropsGroup.name = `InstancedStreetProps_${theme}`;
    this.root.add(this.instancedPropsGroup);

    // 8-Style Authentic Hong Kong PBR Facade Atlas (Albedo + Normal + Roughness + Emissive)
    // with per-building seed, unique night window illumination, podium, fire refuge floor & parapet!
    this.buildingAtlasMat = this.createHKBuildingAtlasMaterial();

    this.roofMat = new THREE.MeshStandardMaterial({
      color: '#252c36',
      roughness: 0.90,
      metalness: 0.04,
    });
    this.injectHybridLocalRadiusCut(this.roofMat, `realhk-local-roof-${theme}`);

    this.initAsphaltPBRMaps();
    this.roadMat = this.createThemedRoadMaterial(false);
    this.highwayMat = this.createThemedRoadMaterial(true);
    this.intersectionMat = new THREE.MeshPhysicalMaterial({
      color: theme === 'macau' ? '#4a4845' : '#1b2029',
      normalMap: this.asphaltNormalTex,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: this.asphaltRoughTex,
      roughness: 0.65,
      metalness: 0.08,
      clearcoat: 0,
      clearcoatRoughness: 0.14,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.sidewalkMat = this.createSidewalkPaverMaterial();
    this.railingMat = new THREE.MeshStandardMaterial({
      color: '#c8d2dc',
      roughness: 0.52,
      metalness: 0.38,
    });
    this.viaductMat = new THREE.MeshStandardMaterial({
      color: '#525b68',
      roughness: 0.88,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    this.poleMat = new THREE.MeshStandardMaterial({
      color: '#2d3540',
      roughness: 0.62,
      metalness: 0.48,
    });
    this.landMat = this.createSidewalkPaverMaterial(true);
    // High-luminance HDR streetlamp heads (> 1.12 triggers tight selective Bloom!)
    this.lampHeadMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.62, 1.38, 0.96),
      toneMapped: false,
    });
    // Soft Fresnel-faded volumetric light cones in the rain mist (+1 draw call for all streetlamps!)
    this.lampBeamMat = this.createVolumetricLampBeamMaterial();
    // Crisp, sharp InstancedMesh Hong Kong / Macau / Taiwan neon shop signboard atlas (per-instance UV tile!)
    this.neonBoardMat = this.createHKNeonAtlasMaterial();
    // Crisp modular 0m–6m Hong Kong ground-floor storefronts (shutters, convenience stores, cha chaan teng, pharmacies)
    this.storefrontMat = this.createHKStorefrontAtlasMaterial();
    // Iconic HK orange street litter bin
    this.trashBinMat = new THREE.MeshStandardMaterial({
      color: '#e65a18',
      roughness: 0.58,
      metalness: 0.08,
    });
    // Iconic HK white/crimson bus stop sign plate
    this.busStopMat = new THREE.MeshStandardMaterial({
      color: '#d9382e',
      emissive: '#401210',
      emissiveIntensity: 0.45,
      roughness: 0.42,
      metalness: 0.25,
    });
    // Glowing traffic light signal heads (HDR color via instanceColor!)
    this.trafficLampMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      toneMapped: false,
    });
    // Orange road safety cones & barriers
    this.coneBarrierMat = new THREE.MeshStandardMaterial({
      color: '#f2651c',
      roughness: 0.48,
      metalness: 0.06,
    });
    // Exterior Hong Kong split-AC condenser unit casing (matte weathered off-white metal)
    this.acUnitMat = new THREE.MeshStandardMaterial({
      color: '#9ca09e',
      roughness: 0.72,
      metalness: 0.22,
    });
    this.injectHybridLocalRadiusCut(this.acUnitMat, `realhk-local-ac-${theme}`);
    this.treeTrunkMat = new THREE.MeshStandardMaterial({
      color: '#4e3e30',
      roughness: 0.94,
      metalness: 0.02,
    });
    this.treeCrownMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.90,
      metalness: 0.02,
    });
    this.propShadowMat = this.textures.createContactShadowMaterial();
  }

  private createVolumetricLampBeamMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: this.lampBeamOpacityUniform,
        uColor: { value: new THREE.Color('#ffcf86') },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;
        void main() {
          vUv = uv;
          #ifdef USE_INSTANCING
            vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
            vWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
          #else
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldNormal = normalize(mat3(modelMatrix) * normal);
          #endif
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        uniform vec3 uColor;
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;
        void main() {
          if (uOpacity <= 0.005) discard;
          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          // Soft Fresnel edge falloff eliminates hard cone silhouettes
          float edgeSoft = pow(abs(dot(normalize(vWorldNormal), viewDir)), 1.75);
          // Smooth vertical fog beam fade from lamp head (vUv.y = 1) down to wet street (vUv.y = 0)
          float verticalFade = smoothstep(0.0, 0.78, vUv.y) * (1.0 - smoothstep(0.92, 1.0, vUv.y) * 0.35);
          // Gentle distance fade so distant cones merge cleanly into night mist
          float distFade = 1.0 - smoothstep(75.0, 175.0, length(cameraPosition - vWorldPos));
          float alpha = uOpacity * edgeSoft * verticalFade * distFade;
          if (alpha <= 0.003) discard;
          gl_FragColor = vec4(uColor * (0.85 + vUv.y * 0.4), alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
  }

  /**
   * Builds the single merged 8-style authentic Hong Kong PBR facade material with:
   * - Synchronized 2048x1024 Albedo + Normal + Roughness + Emissive 4x2 atlas
   * - Mip-safe `textureGrad` sampling (zero tile-wrap seam lines!)
   * - Per-building seed horizontal offset/flip + unique per-window night illumination
   * - Ground-floor podium recess, HK fire refuge floor band, roof parapet & hybrid 0–94m near cut
   */
  private createHKBuildingAtlasMaterial(): THREE.MeshStandardMaterial {
    const suite = buildHKFacadeAtlas(this.theme, 8);
    if (!suite) {
      return new THREE.MeshStandardMaterial({
        color: '#525a66',
        vertexColors: true,
        roughness: 0.75,
        metalness: 0.14,
      });
    }

    this.ownedTextures.push(suite.albedoMap, suite.normalMap, suite.roughnessMap, suite.emissiveMap);

    const mat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      map: suite.albedoMap,
      normalMap: suite.normalMap,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: suite.roughnessMap,
      emissiveMap: suite.emissiveMap,
      emissive: new THREE.Color('#ffffff'),
      emissiveIntensity: 0.78,
      vertexColors: true,
      roughness: 1.0,
      metalness: 0.18,
      envMapIntensity: 0.65,
    });

    const posU = this.localPlayerPosUniform;
    const radU = this.localMaxRadiusUniform;
    const nightU = this.bldgNightUniform;

    mat.customProgramCacheKey = () => `realhk-8style-atlas-v1-${this.theme}`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uLocalPlayerPos = posU;
      shader.uniforms.uLocalMaxRadius = radU;
      shader.uniforms.uBldgNightFactor = nightU;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
attribute float aBldgStyle;
attribute vec3 aBldgMeta;
varying float vBldgStyle;
varying vec3 vBldgMeta;
varying vec2 vBldgRawUv;
varying vec3 vLocalBldgWorldPos;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
vBldgStyle = aBldgStyle;
vBldgMeta = aBldgMeta;
vBldgRawUv = uv;
vLocalBldgWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform vec3 uLocalPlayerPos;
uniform float uLocalMaxRadius;
uniform float uBldgNightFactor;
varying float vBldgStyle;
varying vec3 vBldgMeta;
varying vec2 vBldgRawUv;
varying vec3 vLocalBldgWorldPos;
float hkBldgHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}`
        )
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
if (uLocalMaxRadius < 50000.0 && length(vLocalBldgWorldPos.xz - uLocalPlayerPos.xz) > uLocalMaxRadius) discard;
float bStyle = floor(vBldgStyle + 0.5);
float bCol = mod(bStyle, 4.0);
float bRow = floor(bStyle * 0.25);
float bSeed = vBldgMeta.x;
float bHeight = vBldgMeta.y;
float flipU = bSeed > 0.5 ? -1.0 : 1.0;
vec2 bRawUv = vec2(vBldgRawUv.x * flipU + vBldgMeta.z, vBldgRawUv.y);
vec2 bGradDx = dFdx(bRawUv) * vec2(0.246, 0.492);
vec2 bGradDy = dFdy(bRawUv) * vec2(0.246, 0.492);
vec2 bCellUv = vec2(0.008 + fract(bRawUv.x) * 0.984, 0.008 + fract(bRawUv.y) * 0.984);
vec2 bAtlasUv = vec2((bCol + bCellUv.x) * 0.25, (1.0 - bRow) * 0.5 + bCellUv.y * 0.5);
float bWy = vLocalBldgWorldPos.y;
float bIsPodium = 1.0 - smoothstep(3.6, 4.6, bWy);
float bIsParapet = smoothstep(max(4.0, bHeight - 1.5), max(4.5, bHeight - 0.7), bWy);
float bIsRefuge = step(62.0, bHeight) * step(30.0, bWy) * step(bWy, bHeight - 8.0) * (1.0 - step(3.2, mod(bWy - 36.0, 50.0)));`
        )
        .replace(
          '#include <map_fragment>',
          `#ifdef USE_MAP
  vec4 sampledDiffuseColor = textureGrad( map, bAtlasUv, bGradDx, bGradDy );
  diffuseColor *= sampledDiffuseColor;
  diffuseColor.rgb *= mix(1.0, 0.48, bIsPodium);
  diffuseColor.rgb *= mix(1.0, 0.36, bIsRefuge);
  diffuseColor.rgb *= mix(1.0, 0.52, bIsParapet);
#endif`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  vec4 texelRoughness = textureGrad( roughnessMap, bAtlasUv, bGradDx, bGradDy );
  roughnessFactor *= texelRoughness.g;
  roughnessFactor = mix(roughnessFactor, 0.88, max(bIsParapet, bIsRefuge));
#endif`
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#ifdef USE_NORMALMAP_TANGENTSPACE
  vec3 mapN = textureGrad( normalMap, bAtlasUv, bGradDx, bGradDy ).xyz * 2.0 - 1.0;
  mapN.xy *= normalScale;
  normal = normalize( tbn * mapN );
#endif`
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#ifdef USE_EMISSIVEMAP
  vec4 emissiveColor = textureGrad( emissiveMap, bAtlasUv, bGradDx, bGradDy );
  float wFloor = floor(max(0.0, bWy) / 3.2);
  float wBay = floor(bRawUv.x * 6.0);
  float occRnd = hkBldgHash21(vec2(wBay + floor(bSeed * 97.0), wFloor + floor(bSeed * 53.0)));
  float bandRnd = hkBldgHash21(vec2(floor(bSeed * 41.0), wFloor));
  float isTower = step(bStyle, 2.5);
  float occThresh = isTower > 0.5 ? 0.52 : 0.62;
  float litWindow = max(step(occThresh, occRnd), isTower * step(0.84, bandRnd) * step(0.28, occRnd));
  vec3 tempTint = occRnd > 0.86
    ? vec3(0.82, 0.92, 1.05)
    : (occRnd > 0.68 ? vec3(1.04, 0.94, 0.78) : vec3(1.08, 0.86, 0.60));
  float podiumLit = bIsPodium * step(0.42, hkBldgHash21(vec2(wBay, floor(bSeed * 31.0)))) * 0.42;
  float winFactor = max(litWindow * (1.0 - bIsPodium), podiumLit) * (1.0 - bIsRefuge) * (1.0 - bIsParapet);
  totalEmissiveRadiance *= emissiveColor.rgb * tempTint * winFactor * uBldgNightFactor;
#endif`
        );
    };

    return mat;
  }

  /**
   * Generates seamless tiled wet-asphalt Normal Map & Roughness Map (glossy wet puddle patches
   * mixed naturally with matte asphalt grains) so neon & streetlights reflect realistically without SSR.
   */
  private initAsphaltPBRMaps(): void {
    if (typeof document === 'undefined') return;
    const size = 256;

    // 1. Wet-puddle Roughness Map: dark (< 45) = glossy puddle reflection, bright (~205) = matte dry/damp asphalt
    const rCanvas = document.createElement('canvas');
    rCanvas.width = size;
    rCanvas.height = size;
    const rCtx = rCanvas.getContext('2d');
    if (rCtx) {
      rCtx.fillStyle = 'rgb(206, 206, 206)';
      rCtx.fillRect(0, 0, size, size);
      // Organic wet puddle patches
      const puddles: Array<[number, number, number, number]> = [
        [52, 64, 48, 28],
        [184, 118, 56, 36],
        [96, 198, 62, 30],
        [214, 38, 38, 26],
        [30, 152, 34, 42],
        [148, 224, 44, 24],
      ];
      for (const [px, py, rx, ry] of puddles) {
        const g = rCtx.createRadialGradient(px, py, 4, px, py, Math.max(rx, ry));
        g.addColorStop(0, 'rgba(22, 22, 22, 0.95)');
        g.addColorStop(0.55, 'rgba(58, 58, 58, 0.72)');
        g.addColorStop(1, 'rgba(206, 206, 206, 0)');
        rCtx.save();
        rCtx.translate(px, py);
        rCtx.scale(1, ry / rx);
        rCtx.translate(-px, -py);
        rCtx.fillStyle = g;
        rCtx.beginPath();
        rCtx.arc(px, py, rx, 0, Math.PI * 2);
        rCtx.fill();
        rCtx.restore();
      }
      // Fine asphalt micro-grain
      for (let i = 0; i < 1600; i++) {
        const gx = (i * 59 + (i >> 3) * 17) & 255;
        const gy = (i * 113 + (i >> 2) * 31) & 255;
        rCtx.fillStyle = i % 2 === 0 ? 'rgba(245,245,245,0.12)' : 'rgba(90,90,90,0.12)';
        rCtx.fillRect(gx, gy, 2, 2);
      }
    }
    const rTex = new THREE.CanvasTexture(rCanvas);
    rTex.wrapS = THREE.RepeatWrapping;
    rTex.wrapT = THREE.RepeatWrapping;
    rTex.anisotropy = 16;
    this.asphaltRoughTex = rTex;
    this.ownedTextures.push(rTex);

    // 2. Micro-grain Normal Map (tangent-space neutral #8080ff with subtle asphalt aggregate & puddle rim ripples)
    const nCanvas = document.createElement('canvas');
    nCanvas.width = size;
    nCanvas.height = size;
    const nCtx = nCanvas.getContext('2d');
    if (nCtx) {
      nCtx.fillStyle = 'rgb(128, 128, 255)';
      nCtx.fillRect(0, 0, size, size);
      for (let i = 0; i < 2400; i++) {
        const nx = (i * 71 + (i >> 4) * 29) & 255;
        const ny = (i * 139 + (i >> 3) * 19) & 255;
        const dx = ((i * 37) % 36) - 18;
        const dy = ((i * 53) % 36) - 18;
        nCtx.fillStyle = `rgb(${128 + dx}, ${128 + dy}, 246)`;
        nCtx.fillRect(nx, ny, 2, 2);
      }
    }
    const nTex = new THREE.CanvasTexture(nCanvas);
    nTex.wrapS = THREE.RepeatWrapping;
    nTex.wrapT = THREE.RepeatWrapping;
    nTex.anisotropy = 16;
    this.asphaltNormalTex = nTex;
    this.ownedTextures.push(nTex);
  }

  /**
   * Synchronizes real streamed PBR asphalt wetness, high-preset clearcoat reflections,
   * matte concrete vs glass facade glow, and selective-bloom neon sign luminance.
   */
  applyEnvironmentTuning(roadRoughness: number, wetReflect: number, nightFactor: number): void {
    this.lastRoadRoughness = roadRoughness;
    this.lastWetReflect = wetReflect;
    this.lastNightFactor = nightFactor;

    const isWet = roadRoughness < 0.35;
    // RoughnessMap carries glossy wet puddles (~0.09) mixed with matte asphalt (~0.80)
    const targetRoadRough = isWet ? 0.78 : 0.96;
    const targetRoadMetal = isWet ? 0.16 : 0.04;
    const targetEnv = isWet ? (this.quality === 'high' ? 1.35 : 0.96) : 0.34;
    // Crisp wet-mirror clearcoat sheen on medium & high during wet weather
    const targetClearcoat = isWet ? (this.quality === 'high' ? 0.92 : this.quality === 'medium' ? 0.55 : 0.0) : 0.0;

    for (const rm of [this.roadMat, this.highwayMat, this.intersectionMat]) {
      rm.roughness = targetRoadRough;
      rm.metalness = targetRoadMetal;
      rm.envMapIntensity = targetEnv;
      rm.clearcoat = targetClearcoat;
      rm.clearcoatRoughness = 0.10;
      rm.needsUpdate = true;
    }

    this.sidewalkMat.roughness = isWet ? 0.52 : 0.88;
    this.sidewalkMat.metalness = isWet ? 0.08 : 0.03;
    this.sidewalkMat.envMapIntensity = isWet ? 0.45 : 0.25;

    // Keep building window glow strictly below selective bloom threshold (1.12) so walls stay crisp & glare-free!
    this.bldgNightUniform.value = 0.08 + nightFactor * 0.78;
    this.buildingAtlasMat.emissiveIntensity = 0.14 + nightFactor * 0.76;
    this.buildingAtlasMat.envMapIntensity = 0.35 + (isWet ? 0.38 : 0.18);

    // Volumetric streetlamp fog beams glow softly in rainy night & typhoon mist; hidden in dry daylight
    const mistFactor = isWet ? 1.0 : 0.35;
    this.lampBeamOpacityUniform.value =
      this.quality === 'low' ? 0.0 : Math.max(0, (nightFactor - 0.18) * 0.20 * mistFactor);

    // Only bright neon tubes & streetlamp heads push past luminance 1.12 to trigger tight selective Bloom!
    this.neonNightUniform.value = 0.78 + nightFactor * 0.78;
    const lampBoost = 0.75 + nightFactor * 0.95;
    this.lampHeadMat.color.setRGB(lampBoost * 1.12, lampBoost * 0.95, lampBoost * 0.68);
  }

  /**
   * Generates a crisp 1024x1024 4x4 atlas of 16 sharp, realistic Hong Kong / Macau / Taiwan
   * vertical bent-tube neon shop signs with dark opaque steel backing & per-instance tile UVs.
   */
  private createHKNeonAtlasMaterial(): THREE.MeshBasicMaterial {
    if (typeof document === 'undefined') {
      return new THREE.MeshBasicMaterial({ color: '#ff5588' });
    }
    const size = 1024;
    const cell = 256;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');

    const signs: Array<{ chars: string; border: string; text: string; bg: string }> =
      this.theme === 'macau'
        ? [
            { chars: '娛樂場', border: '#ffd24a', text: '#fff2b8', bg: '#150c06' },
            { chars: '大押', border: '#ff3b78', text: '#ff9ac0', bg: '#16060d' },
            { chars: '葡國菜', border: '#24e6ff', text: '#b2f8ff', bg: '#05131c' },
            { chars: '海鮮坊', border: '#ff7034', text: '#ffd4ae', bg: '#160b06' },
            { chars: '金行', border: '#ffca38', text: '#fff2b0', bg: '#160f05' },
            { chars: '麻雀館', border: '#2cff94', text: '#beffdc', bg: '#06160e' },
            { chars: '夜總會', border: '#ff3898', text: '#ffb4de', bg: '#160511' },
            { chars: '大藥房', border: '#28dcff', text: '#baf4ff', bg: '#05121b' },
            { chars: '茶室', border: '#ff9036', text: '#ffe2bc', bg: '#140b05' },
            { chars: '桑拿', border: '#ff427c', text: '#ffa8c6', bg: '#15060e' },
            { chars: '酒家', border: '#ffd046', text: '#fff2b8', bg: '#160e05' },
            { chars: '錶行', border: '#20e8d8', text: '#b8fff8', bg: '#051513' },
            { chars: '霓虹街', border: '#ff44aa', text: '#ffbce6', bg: '#150612' },
            { chars: '冰室', border: '#24e0ff', text: '#b8f4ff', bg: '#06131c' },
            { chars: '飯店', border: '#ff5238', text: '#ffc6b8', bg: '#170706' },
            { chars: '濠江', border: '#38ff9c', text: '#c4ffe2', bg: '#06160f' },
          ]
        : this.theme === 'taiwan'
          ? [
              { chars: '西門夜市', border: '#ff4288', text: '#ffb4d2', bg: '#15060f' },
              { chars: '茶飲冰室', border: '#22e8ff', text: '#b4f6ff', bg: '#05131c' },
              { chars: '牛肉麵', border: '#ff9632', text: '#ffe4ba', bg: '#160c05' },
              { chars: '大藥局', border: '#2aff96', text: '#beffde', bg: '#06160e' },
              { chars: '鹽酥雞', border: '#ffd044', text: '#fff2b4', bg: '#160f05' },
              { chars: '漫畫王', border: '#28d8ff', text: '#baf2ff', bg: '#05121c' },
              { chars: '卡拉OK', border: '#ff3ca2', text: '#ffb8e0', bg: '#160512' },
              { chars: '熱炒店', border: '#ff5638', text: '#ffc6b6', bg: '#170806' },
              { chars: '海鮮碳烤', border: '#ffbe34', text: '#ffedb4', bg: '#160e05' },
              { chars: '撞球館', border: '#20f0d8', text: '#b6fff6', bg: '#051613' },
              { chars: '電玩城', border: '#ff44cc', text: '#ffc2f0', bg: '#150615' },
              { chars: '豆花冰', border: '#36e0ff', text: '#c0f4ff', bg: '#06121b' },
              { chars: '旅社', border: '#ff4874', text: '#ffb0c4', bg: '#15060c' },
              { chars: '百貨行', border: '#ffd44a', text: '#fff4c0', bg: '#160f05' },
              { chars: '霓虹街', border: '#26f0a0', text: '#bcffe4', bg: '#051610' },
              { chars: '夜市', border: '#ff6c30', text: '#ffd6b8', bg: '#160b05' },
            ]
          : [
              { chars: '大押', border: '#ff3472', text: '#ffa4c4', bg: '#14050b' },
              { chars: '海鮮酒家', border: '#ffbe32', text: '#fff0b4', bg: '#160e05' },
              { chars: '麻雀館', border: '#26ff92', text: '#bcffda', bg: '#05150d' },
              { chars: '茶餐廳', border: '#20e6ff', text: '#b4f6ff', bg: '#05131c' },
              { chars: '冰室', border: '#ff4898', text: '#ffb8dc', bg: '#160510' },
              { chars: '大藥房', border: '#28d8ff', text: '#baf2ff', bg: '#06121a' },
              { chars: '夜總會', border: '#ff36aa', text: '#ffb6e6', bg: '#160514' },
              { chars: '金行', border: '#ffd242', text: '#fff4ba', bg: '#160f05' },
              { chars: '香港飯店', border: '#ff5234', text: '#ffc4b4', bg: '#170705' },
              { chars: '桑拿', border: '#ff3e7e', text: '#ffacca', bg: '#15060e' },
              { chars: '錶行', border: '#20eed8', text: '#b8fff6', bg: '#051513' },
              { chars: '電器行', border: '#38c8ff', text: '#c2f0ff', bg: '#05111c' },
              { chars: '九龍冰室', border: '#ff7a30', text: '#ffddb8', bg: '#160b05' },
              { chars: '霓虹三角', border: '#1aeaff', text: '#ff78c4', bg: '#080c18' },
              { chars: '旺角夜市', border: '#ff3c88', text: '#fff0a4', bg: '#150610' },
              { chars: '大排檔', border: '#30ff98', text: '#c4ffe2', bg: '#06160f' },
            ];

    if (ctx) {
      ctx.fillStyle = '#070a10';
      ctx.fillRect(0, 0, size, size);

      signs.forEach((s, idx) => {
        const col = idx % 4;
        const row = Math.floor(idx / 4);
        const x0 = col * cell;
        const y0 = row * cell;

        // Crisp dark opaque metal backing (never washed out or milky!)
        ctx.fillStyle = s.bg;
        ctx.fillRect(x0 + 8, y0 + 8, cell - 16, cell - 16);

        // Tight sharp bent-tube neon frame
        ctx.save();
        ctx.strokeStyle = s.border;
        ctx.shadowColor = s.border;
        ctx.shadowBlur = 10;
        ctx.lineWidth = 7;
        ctx.strokeRect(x0 + 20, y0 + 18, cell - 40, cell - 36);

        ctx.shadowBlur = 4;
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#ffffff';
        ctx.globalAlpha = 0.78;
        ctx.strokeRect(x0 + 20, y0 + 18, cell - 40, cell - 36);
        ctx.globalAlpha = 1;

        // Sharp vertical Traditional Chinese neon calligraphy
        const chars = Array.from(s.chars);
        const fontSize = chars.length <= 2 ? 78 : chars.length === 3 ? 58 : 44;
        ctx.font = `900 ${fontSize}px "Noto Sans TC", "PingFang TC", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const padTop = 44;
        const usableH = cell - padTop * 2;
        const stepY = chars.length > 1 ? usableH / (chars.length - 1) : 0;

        chars.forEach((ch, ci) => {
          const cy = chars.length === 1 ? y0 + cell * 0.5 : y0 + padTop + ci * stepY;
          ctx.shadowColor = s.border;
          ctx.shadowBlur = 12;
          ctx.fillStyle = s.text;
          ctx.fillText(ch, x0 + cell * 0.5, cy);
          ctx.shadowBlur = 3;
          ctx.fillStyle = '#ffffff';
          ctx.globalAlpha = 0.65;
          ctx.fillText(ch, x0 + cell * 0.5, cy);
          ctx.globalAlpha = 1;
        });
        ctx.restore();
      });
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 16;
    tex.needsUpdate = true;
    this.ownedTextures.push(tex);

    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      color: new THREE.Color('#ffffff'),
      toneMapped: false,
      fog: true,
    });
    const nightUniform = this.neonNightUniform;
    mat.customProgramCacheKey = () => 'hk-instanced-neon-atlas-v1';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uNeonBoost = nightUniform;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
attribute float aTileIdx;
varying vec2 vAtlasUv;`
        )
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
{
  float col = mod(aTileIdx, 4.0);
  float row = floor(aTileIdx / 4.0);
  vAtlasUv = vec2((col + uv.x * 0.96 + 0.02) * 0.25, 1.0 - (row + (1.0 - uv.y) * 0.96 + 0.02) * 0.25);
}`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uNeonBoost;
varying vec2 vAtlasUv;`
        )
        .replace(
          '#include <map_fragment>',
          `#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vAtlasUv );
  // Boost only bright neon tube pixels above HDR bloom threshold (>1.05) while keeping dark iron frame crisp!
  float luma = dot(sampledDiffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  float tubeMask = smoothstep(0.28, 0.62, luma);
  sampledDiffuseColor.rgb *= mix(0.85, uNeonBoost, tubeMask);
  diffuseColor *= sampledDiffuseColor;
#endif`
        );
    };
    return mat;
  }

  /**
   * Builds a crisp 4x2 (8-shop) procedural Hong Kong ground-floor storefront texture atlas (0m–6m)
   * with metal shutters, lit convenience stores, cha chaan teng, pharmacies, and roast-meat shops
   * cleanly rendered in 1 InstancedMesh draw call to mask blurry photogrammetry building bases.
   */
  private createHKStorefrontAtlasMaterial(): THREE.MeshStandardMaterial {
    if (typeof document === 'undefined') {
      return new THREE.MeshStandardMaterial({ color: '#2b313c', roughness: 0.78 });
    }
    const W = 1024;
    const H = 512;
    const cw = W / 4;
    const ch = H / 2;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');

    const shops: Array<{
      title: string;
      sub: string;
      fascia: string;
      text: string;
      kind: 'lit_warm' | 'lit_cool' | 'shutter' | 'pharmacy';
    }> = [
      { title: '金龍冰室・茶餐廳', sub: 'CHA CHAAN TENG', fascia: '#0f4a44', text: '#ffe27a', kind: 'lit_warm' },
      { title: '8 仔便利士多 24H', sub: 'CONVENIENCE STORE', fascia: '#155c32', text: '#ffffff', kind: 'lit_cool' },
      { title: '九龍參茸大藥房', sub: 'DISPENSARY & HERBS', fascia: '#8c1a1f', text: '#ffd86b', kind: 'pharmacy' },
      { title: '永安五金・鐵閘', sub: 'CLOSED SHUTTER', fascia: '#2a303a', text: '#c2ccd8', kind: 'shutter' },
      { title: '明記燒臘麵家', sub: 'ROAST & NOODLES', fascia: '#9e2618', text: '#fff2b0', kind: 'lit_warm' },
      { title: '信誠大押・金行', sub: 'PAWN & JEWELLERY', fascia: '#1f232c', text: '#f4c44e', kind: 'lit_warm' },
      { title: '先鋒電器數碼城', sub: 'ELECTRONICS', fascia: '#133763', text: '#8eeaff', kind: 'lit_cool' },
      { title: '街坊茶記・麵食', sub: 'LOCAL CAFE', fascia: '#35482e', text: '#ffe99c', kind: 'shutter' },
    ];

    if (ctx) {
      ctx.fillStyle = '#1d222b';
      ctx.fillRect(0, 0, W, H);

      shops.forEach((sh, idx) => {
        const col = idx % 4;
        const row = Math.floor(idx / 4);
        const x0 = col * cw;
        const y0 = row * ch;

        // Dark concrete frame & ground-floor structural piers
        ctx.fillStyle = '#252b34';
        ctx.fillRect(x0, y0, cw, ch);
        ctx.fillStyle = '#181c23';
        ctx.fillRect(x0 + 6, y0 + 6, cw - 12, ch - 12);

        // Top signboard fascia (upper 30% of 5.2m shopfront)
        ctx.fillStyle = sh.fascia;
        ctx.fillRect(x0 + 10, y0 + 12, cw - 20, 62);
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 2;
        ctx.strokeRect(x0 + 10, y0 + 12, cw - 20, 62);

        ctx.fillStyle = sh.text;
        ctx.font = '900 22px "Noto Sans TC", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(sh.title, x0 + cw * 0.5, y0 + 36);
        ctx.font = '700 10px monospace';
        ctx.fillStyle = 'rgba(255,255,255,0.78)';
        ctx.fillText(sh.sub, x0 + cw * 0.5, y0 + 60);

        // Shopfront bay (lower 65%)
        const bx = x0 + 16;
        const by = y0 + 84;
        const bw = cw - 32;
        const bh = ch - 96;

        if (sh.kind === 'shutter') {
          // Corrugated steel HK roller shutter
          ctx.fillStyle = '#3d4552';
          ctx.fillRect(bx, by, bw, bh);
          for (let sy = by + 4; sy < by + bh; sy += 7) {
            ctx.fillStyle = sy % 14 === 0 ? '#2b313b' : '#525c6c';
            ctx.fillRect(bx, sy, bw, 2);
          }
          // Subtle shutter graffiti / lock bar
          ctx.fillStyle = '#1e242e';
          ctx.fillRect(bx, by + bh - 16, bw, 16);
        } else {
          // Crisp lit glass shopfront interior
          const grad = ctx.createLinearGradient(bx, by, bx, by + bh);
          if (sh.kind === 'lit_cool') {
            grad.addColorStop(0, '#c6e6f5');
            grad.addColorStop(0.55, '#6da2bd');
            grad.addColorStop(1, '#263a48');
          } else if (sh.kind === 'pharmacy') {
            grad.addColorStop(0, '#fff0cc');
            grad.addColorStop(0.5, '#d4a65a');
            grad.addColorStop(1, '#3d281c');
          } else {
            grad.addColorStop(0, '#ffe3a8');
            grad.addColorStop(0.55, '#b87d3c');
            grad.addColorStop(1, '#2c1f16');
          }
          ctx.fillStyle = grad;
          ctx.fillRect(bx, by, bw, bh);

          // Interior shelves / product rows
          ctx.fillStyle = 'rgba(24, 28, 36, 0.38)';
          for (let sy = by + 28; sy < by + bh - 24; sy += 26) {
            ctx.fillRect(bx + 8, sy, bw - 16, 4);
          }

          // Aluminum glass mullions & sliding entrance door
          ctx.strokeStyle = '#1f242c';
          ctx.lineWidth = 4;
          ctx.strokeRect(bx, by, bw, bh);
          ctx.beginPath();
          ctx.moveTo(bx + bw * 0.34, by);
          ctx.lineTo(bx + bw * 0.34, by + bh);
          ctx.moveTo(bx + bw * 0.68, by);
          ctx.lineTo(bx + bw * 0.68, by + bh);
          ctx.stroke();

          // Kickplate along pavement base
          ctx.fillStyle = '#202630';
          ctx.fillRect(bx, by + bh - 18, bw, 18);
        }
      });
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 16;
    tex.needsUpdate = true;
    this.ownedTextures.push(tex);

    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      emissiveMap: tex,
      emissive: new THREE.Color('#c8d4e0'),
      emissiveIntensity: 0.42,
      roughness: 0.68,
      metalness: 0.14,
    });
    mat.customProgramCacheKey = () => 'hk-instanced-storefront-atlas-v1';
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
attribute float aShopIdx;
varying vec2 vShopUv;`
        )
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
{
  float col = mod(aShopIdx, 4.0);
  float row = floor(aShopIdx / 4.0);
  vShopUv = vec2((col + uv.x * 0.96 + 0.02) * 0.25, 1.0 - (row + (1.0 - uv.y) * 0.96 + 0.02) * 0.5);
}`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec2 vShopUv;`
        )
        .replace(
          '#include <map_fragment>',
          `#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vShopUv );
  diffuseColor *= sampledDiffuseColor;
#endif`
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#ifdef USE_EMISSIVEMAP
  vec4 emissiveColor = texture2D( emissiveMap, vShopUv );
  totalEmissiveRadiance *= emissiveColor.rgb;
#endif`
        );
    };
    return mat;
  }

  private createSidewalkPaverMaterial(isBackgroundPad = false): THREE.MeshStandardMaterial {
    if (typeof document === 'undefined') {
      return new THREE.MeshStandardMaterial({ color: '#5c636e', roughness: 0.82 });
    }
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');
    if (ctx) {
      // Iconic Hong Kong interlocking Eco-Paver footpath tiles (行人路磚)
      ctx.fillStyle = this.theme === 'macau' ? '#7a7266' : isBackgroundPad ? '#4b525c' : '#6e7580';
      ctx.fillRect(0, 0, 256, 256);
      const bw = 32;
      const bh = 16;
      for (let row = 0; row < 256 / bh; row++) {
        const y = row * bh;
        const off = (row % 2) * (bw / 2);
        for (let col = -1; col <= 256 / bw; col++) {
          const x = col * bw + off;
          const h = ((row * 31 + col * 17) & 7);
          if (this.theme === 'macau') {
            ctx.fillStyle = h < 3 ? '#8c8376' : '#655e53';
          } else {
            const base = isBackgroundPad ? 78 : 114;
            const v = base + (h - 3) * 4;
            ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
          }
          ctx.fillRect(x + 1, y + 1, bw - 2, bh - 2);
        }
      }
      if (!isBackgroundPad) {
        // Subtle granite curb edge highlight along U=0
        ctx.fillStyle = '#9aa3ae';
        ctx.fillRect(0, 0, 14, 256);
        ctx.fillStyle = '#3f4650';
        ctx.fillRect(14, 0, 3, 256);
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    this.ownedTextures.push(tex);
    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.84,
      metalness: 0.06,
      polygonOffset: isBackgroundPad,
      polygonOffsetFactor: isBackgroundPad ? 2 : 0,
      polygonOffsetUnits: isBackgroundPad ? 2 : 0,
    });
  }

  private createThemedRoadMaterial(isHighway: boolean): THREE.MeshPhysicalMaterial {
    if (typeof document === 'undefined') {
      return new THREE.MeshPhysicalMaterial({ color: '#1f242c', roughness: 0.65 });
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
        ctx.fillRect(0, 0, 6, 256);
        ctx.fillRect(250, 0, 6, 256);
      } else {
        // Rich dark urban Hong Kong asphalt base with subtle aggregate speckle
        ctx.fillStyle = isHighway ? '#181d25' : '#1d222b';
        ctx.fillRect(0, 0, 256, 256);
        for (let i = 0; i < 650; i++) {
          const gx = (i * 73) % 256;
          const gy = (i * 137) % 256;
          ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.036)' : 'rgba(0,0,0,0.09)';
          ctx.fillRect(gx, gy, 2, 2);
        }

        if (this.theme === 'taiwan') {
          ctx.fillStyle = 'rgba(240, 245, 250, 0.82)';
          ctx.fillRect(10, 0, 4, 256);
          ctx.fillRect(242, 0, 4, 256);
          ctx.fillStyle = '#eab826';
          ctx.fillRect(123, 0, 3, 256);
          ctx.fillRect(129, 0, 3, 256);
          if (isHighway) {
            ctx.fillStyle = 'rgba(240, 245, 250, 0.78)';
            for (let y = 12; y < 256; y += 64) {
              ctx.fillRect(68, y, 4, 34);
              ctx.fillRect(184, y, 4, 34);
            }
          }
        } else if (isHighway) {
          ctx.fillStyle = 'rgba(235, 240, 248, 0.72)';
          ctx.fillRect(6, 0, 3, 256);
          ctx.fillRect(247, 0, 3, 256);
          ctx.fillStyle = 'rgba(242, 246, 252, 0.85)';
          for (let y = 12; y < 256; y += 64) {
            ctx.fillRect(86, y, 4, 34);
            ctx.fillRect(166, y, 4, 34);
          }
        } else {
          ctx.fillStyle = 'rgba(229, 184, 46, 0.75)';
          ctx.fillRect(6, 0, 2, 256);
          ctx.fillRect(10, 0, 2, 256);
          ctx.fillRect(244, 0, 2, 256);
          ctx.fillRect(248, 0, 2, 256);

          ctx.fillStyle = 'rgba(242, 246, 252, 0.82)';
          for (let y = 16; y < 256; y += 64) {
            ctx.fillRect(126, y, 4, 34);
          }
        }
      }
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 16;
    this.ownedTextures.push(tex);

    return new THREE.MeshPhysicalMaterial({
      map: tex,
      normalMap: this.asphaltNormalTex,
      normalScale: new THREE.Vector2(0.9, 0.9),
      roughnessMap: this.asphaltRoughTex,
      roughness: 0.84,
      metalness: 0.12,
      clearcoat: 0,
      clearcoatRoughness: 0.14,
      polygonOffset: true,
      polygonOffsetFactor: isHighway ? -2 : -1,
      polygonOffsetUnits: isHighway ? -2 : -1,
    });
  }

  async init(): Promise<void> {
    if (this.manifest) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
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
    })();
    return this.initPromise;
  }

  /**
   * Awaits manifest + all surrounding city chunks within `streamRadius` (3x3 or 5x5 grid)
   * of (playerX, playerZ) so buildings, roads, and neon props are fully built before hiding the Loading Screen.
   */
  async preloadArea(
    playerX: number,
    playerZ: number,
    onProgress?: (loaded: number, total: number) => void,
    timeoutMs = 6500
  ): Promise<GridPreloadResult> {
    this.setLocalPlayerPos(playerX, playerZ);
    const deadline = Date.now() + timeoutMs;
    const waitInit = Promise.race([
      this.init(),
      new Promise<void>((resolve) => setTimeout(resolve, Math.min(3500, timeoutMs))),
    ]);
    await waitInit;
    if (!this.manifest || this.disposed) {
      onProgress?.(1, 1);
      return {
        loaded: 0,
        total: 0,
        pendingKeys: this.disposed ? [] : ['manifest.json'],
        timedOut: !this.disposed && !this.manifest,
      };
    }

    // Force a fresh streaming pass around target coordinates
    this.lastPlayerCX = Number.NaN;
    this.lastPlayerCZ = Number.NaN;
    this.update(playerX, playerZ);

    const cs = this.manifest.chunkSize;
    const cx = Math.floor(playerX / cs);
    const cz = Math.floor(playerZ / cs);
    const r = this.streamRadius;

    const neededKeys: string[] = [];
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        const key = `${cx + dx}_${cz + dz}`;
        if (this.availableChunks.has(key)) {
          neededKeys.push(key);
        }
      }
    }

    const total = Math.max(1, neededKeys.length);
    let done = 0;
    const pending: Promise<void>[] = [];

    for (const key of neededKeys) {
      if (this.loaded.has(key)) {
        done++;
      } else {
        const p = this.inflightPromises.get(key);
        if (p) {
          pending.push(
            p.finally(() => {
              done++;
              onProgress?.(Math.min(done, total), total);
            })
          );
        } else {
          done++;
        }
      }
    }

    onProgress?.(Math.min(done, total), total);
    if (pending.length > 0) {
      const remainingMs = Math.max(250, deadline - Date.now());
      await Promise.race([
        Promise.allSettled(pending),
        new Promise<void>((resolve) => setTimeout(resolve, remainingMs)),
      ]);
    }

    const pendingKeys = neededKeys.filter((k) => !this.loaded.has(k));
    const loadedCount = neededKeys.length - pendingKeys.length;
    return {
      loaded: loadedCount,
      total: neededKeys.length,
      pendingKeys,
      timedOut: pendingKeys.length > 0 && Date.now() >= deadline - 10,
    };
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
    if (
      rects.length === this.exclusionRects.length &&
      rects.every((r, i) => {
        const prev = this.exclusionRects[i];
        return (
          prev.minX === r.minX &&
          prev.maxX === r.maxX &&
          prev.minZ === r.minZ &&
          prev.maxZ === r.maxZ
        );
      })
    ) {
      return;
    }
    const prevRects = this.exclusionRects;
    this.exclusionRects = rects;
    if (this.loaded.size > 0) {
      let unloadedAny = false;
      const cs = this.manifest?.chunkSize ?? 500;
      const affectedRects = rects.length > 0 ? rects : prevRects;
      for (const [key, ch] of this.loaded.entries()) {
        const cMinX = ch.cx * cs;
        const cMaxX = cMinX + cs;
        const cMinZ = ch.cz * cs;
        const cMaxZ = cMinZ + cs;
        const overlaps = affectedRects.some(
          (r) => r.maxX >= cMinX && r.minX <= cMaxX && r.maxZ >= cMinZ && r.minZ <= cMaxZ
        );
        if (overlaps) {
          this.unloadChunk(ch);
          this.loaded.delete(key);
          unloadedAny = true;
        }
      }
      if (unloadedAny) this.rebuildInstancedProps();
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

    let unloadedAny = false;
    for (const [key, chunk] of this.loaded.entries()) {
      if (!wanted.has(key)) {
        this.unloadChunk(chunk);
        this.loaded.delete(key);
        unloadedAny = true;
      }
    }
    if (unloadedAny) {
      this.rebuildInstancedProps();
    }

    for (const [, tx, tz] of order) {
      const key = `${tx}_${tz}`;
      if (!this.loaded.has(key) && !this.inflight.has(key)) {
        void this.loadChunk(tx, tz, key);
      }
    }
  }

  private loadChunk(cx: number, cz: number, key: string): Promise<void> {
    const existing = this.inflightPromises.get(key);
    if (existing) return existing;

    this.inflight.add(key);
    const task = (async () => {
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
        this.rebuildInstancedProps();
      } catch {
        // Ignore transient network errors
      } finally {
        this.inflight.delete(key);
        this.inflightPromises.delete(key);
      }
    })();

    this.inflightPromises.set(key, task);
    return task;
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
      const y = -0.04;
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

    // 2. Merged Surface Road Ribbons + Clean Intersection Caps + Raised HK Sidewalks + Instanced Street Props!
    const streetAcc = createAcc();
    const hwyAcc = createAcc();
    const junctionAcc = createAcc();
    const sidewalkAcc = createAcc();
    const viaductAcc = createAcc();
    const props: ChunkPropBatch = {
      lampPoles: [],
      lampHeads: [],
      lampBeams: [],
      railings: [],
      treeTrunks: [],
      treeCrowns: [],
      neonSigns: [],
      storefronts: [],
      trashBins: [],
      busStops: [],
      trafficLamps: [],
      coneBarriers: [],
      rooftopBlocks: [],
      acUnits: [],
      propShadows: [],
    };
    const propDummy = new THREE.Object3D();
    const pushInstMatrix = (
      arr: THREE.Matrix4[],
      px: number,
      py: number,
      pz: number,
      sx: number,
      sy: number,
      sz: number,
      ry = 0
    ): void => {
      propDummy.position.set(px, py, pz);
      propDummy.rotation.set(0, ry, 0);
      propDummy.scale.set(sx, sy, sz);
      propDummy.updateMatrix();
      arr.push(propDummy.matrix.clone());
    };

    // Narrow overly wide OSM road widths to authentic dense Hong Kong lane proportions
    // so streets feel lively and road quads never slice awkwardly into building bases!
    const getRoadHalfWidth = (road: StreamedRoad): number =>
      road.isHighway
        ? Math.min(7.4, Math.max(4.6, road.width * 0.4))
        : Math.min(5.1, Math.max(3.1, road.width * 0.36));

    // Filter out underground tunnel roads (e.g., Central-Wan Chai Bypass Tunnel) so they never slice across surface streets!
    // Keep cross-harbour sea tunnel corridors (Red/West Tunnel under Victoria Harbour) drivable.
    const surfaceRoads: Array<{ rIdx: number; road: StreamedRoad }> = [];
    const surfaceSegs: Array<{
      rIdx: number;
      x0: number;
      z0: number;
      x1: number;
      z1: number;
      halfW: number;
    }> = [];
    // Spatial hash (32m buckets) accelerates point-to-road clearance from O(S^2) to O(S)
    const SEG_BUCKET = 32;
    const segGrid = new Map<string, number[]>();

    for (let rIdx = 0; rIdx < data.roads.length; rIdx++) {
      const road = data.roads[rIdx];
      if (road.points.length < 2) continue;
      if (road.elev < 0) {
        const mid = road.points[Math.floor(road.points.length / 2)];
        const isHarbourTunnel = this.theme === 'hk' && mid[1] < -260 && mid[1] > -1480;
        if (!isHarbourTunnel) continue;
      }
      surfaceRoads.push({ rIdx, road });
      // Only ground-level roads block sidewalks & streetlamps (elevated flyovers pass overhead at 5.2m–8.8m)
      if (road.elev >= 1) continue;
      const hw = getRoadHalfWidth(road);
      for (let i = 0; i < road.points.length - 1; i++) {
        const [x0, z0] = road.points[i];
        const [x1, z1] = road.points[i + 1];
        if (Math.hypot(x1 - x0, z1 - z0) >= 0.25) {
          const segIdx = surfaceSegs.length;
          surfaceSegs.push({ rIdx, x0, z0, x1, z1, halfW: hw });
          const pad = hw + 3.0;
          const minBx = Math.floor((Math.min(x0, x1) - pad) / SEG_BUCKET);
          const maxBx = Math.floor((Math.max(x0, x1) + pad) / SEG_BUCKET);
          const minBz = Math.floor((Math.min(z0, z1) - pad) / SEG_BUCKET);
          const maxBz = Math.floor((Math.max(z0, z1) + pad) / SEG_BUCKET);
          for (let bx = minBx; bx <= maxBx; bx++) {
            for (let bz = minBz; bz <= maxBz; bz++) {
              const bk = `${bx}_${bz}`;
              let arr = segGrid.get(bk);
              if (!arr) {
                arr = [];
                segGrid.set(bk, arr);
              }
              arr.push(segIdx);
            }
          }
        }
      }
    }

    // Exact point-to-all-surface-roads clearance helper (O(1) spatial hash lookup; ZERO lamps/sidewalks on asphalt!)
    const isClearOfAllRoads = (px: number, pz: number, extraMargin: number): boolean => {
      const bx = Math.floor(px / SEG_BUCKET);
      const bz = Math.floor(pz / SEG_BUCKET);
      const bucket = segGrid.get(`${bx}_${bz}`);
      if (!bucket) return true;
      for (let k = 0; k < bucket.length; k++) {
        const seg = surfaceSegs[bucket[k]];
        const lim = seg.halfW + extraMargin;
        if (distToSegSq(px, pz, seg.x0, seg.z0, seg.x1, seg.z1) < lim * lim) {
          return false;
        }
      }
      return true;
    };

    // Detect multi-road junctions (2+ distinct roads meeting within 12m grid cell) to cap crossing lines cleanly
    const juncBuckets = new Map<string, { sumX: number; sumZ: number; count: number; maxHalfW: number; roadIds: Set<number> }>();
    for (const { rIdx, road } of surfaceRoads) {
      if (road.elev >= 1) continue;
      const hw = getRoadHalfWidth(road);
      const pts = road.points;
      for (let i = 0; i < pts.length; i++) {
        const [px, pz] = pts[i];
        const bx = Math.round(px / 12);
        const bz = Math.round(pz / 12);
        const bk = `${bx}_${bz}`;
        let b = juncBuckets.get(bk);
        if (!b) {
          b = { sumX: 0, sumZ: 0, count: 0, maxHalfW: hw, roadIds: new Set<number>() };
          juncBuckets.set(bk, b);
        }
        b.sumX += px;
        b.sumZ += pz;
        b.count++;
        if (hw > b.maxHalfW) b.maxHalfW = hw;
        b.roadIds.add(rIdx);
      }
    }

    // Stamp clean dark-asphalt circular junction pads + instanced Hong Kong traffic light poles at corners!
    const juncY = 0.04;
    let trafficLightBudget = 16;
    for (const b of juncBuckets.values()) {
      if (b.roadIds.size < 2) continue;
      const cxJ = b.sumX / b.count;
      const czJ = b.sumZ / b.count;
      const rad = Math.min(10.5, b.maxHalfW * 1.16);
      const segs = 12;
      const centerIdx = junctionAcc.pos.length / 3;
      junctionAcc.pos.push(cxJ, juncY, czJ);
      junctionAcc.norm.push(0, 1, 0);
      junctionAcc.uv.push(0.5, 0.5);
      for (let k = 0; k < segs; k++) {
        const a = (k / segs) * Math.PI * 2;
        junctionAcc.pos.push(cxJ + Math.cos(a) * rad, juncY, czJ + Math.sin(a) * rad);
        junctionAcc.norm.push(0, 1, 0);
        junctionAcc.uv.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
      }
      for (let k = 0; k < segs; k++) {
        const nxt = (k + 1) % segs;
        junctionAcc.idx.push(centerIdx, centerIdx + 1 + nxt, centerIdx + 1 + k);
      }

      // Place instanced HK traffic signal pole on a clear sidewalk corner of the junction
      if (trafficLightBudget > 0) {
        const offD = rad + 1.35;
        for (const [oxJ, ozJ] of [
          [offD, offD],
          [-offD, -offD],
          [offD, -offD],
          [-offD, offD],
        ]) {
          const lx = cxJ + oxJ;
          const lz = czJ + ozJ;
          if (isClearOfAllRoads(lx, lz, 0.9)) {
            trafficLightBudget--;
            pushInstMatrix(props.lampPoles, lx, 0.2 + 2.1, lz, 0.16, 4.2, 0.16, 0);
            pushInstMatrix(props.lampPoles, lx, 0.2 + 3.65, lz, 0.34, 0.92, 0.34, 0);
            pushInstMatrix(props.propShadows, lx, 0.22, lz, 0.9, 1, 0.9, 0);
            const isGreen = (trafficLightBudget & 1) === 0;
            propDummy.position.set(lx, 0.2 + (isGreen ? 3.4 : 3.9), lz);
            propDummy.rotation.set(0, 0, 0);
            propDummy.scale.set(0.38, 0.22, 0.38);
            propDummy.updateMatrix();
            props.trafficLamps.push({
              matrix: propDummy.matrix.clone(),
              color: isGreen ? [0.22, 1.55, 0.55] : [1.75, 0.24, 0.22],
            });
            break;
          }
        }
      }
    }

    let lampBudget = 24;
    let storefrontBudget = isDenseNeonDistrict ? 34 : 14;
    let clutterBudget = 32;
    const chunkRoadBias = ((data.cx * 7 + data.cz * 13) & 3) * 0.0012;
    for (const { rIdx, road } of surfaceRoads) {
      const pts = road.points;
      const acc = road.isHighway ? hwyAcc : streetAcc;
      const halfW = getRoadHalfWidth(road);
      const isFlyover = road.elev >= 1;
      // Surface streets stay within 0.002–0.036m so y=0 pedestrians & vehicle tires NEVER clip into asphalt!
      // Elevated expressways/flyovers (e.g. Tsing Kwai Highway elev=2) span overhead at real viaduct height (5.2m / 8.8m).
      const microY = (rIdx % 10) * 0.002 + chunkRoadBias;
      const roadBaseY = isFlyover
        ? (road.elev >= 2 ? 8.8 : 5.2) + microY
        : (road.isHighway ? 0.012 : 0.002) + microY;
      let accLen = 0;
      let nextPierDist = 18;

      for (let i = 0; i < pts.length - 1; i++) {
        const [x0, z0] = pts[i];
        const [x1, z1] = pts[i + 1];
        const dx = x1 - x0;
        const dz = z1 - z0;
        const segLen = Math.hypot(dx, dz);
        if (segLen < 0.25) continue;

        const y = roadBaseY + (i & 1) * 0.0015;
        const ux = dx / segLen;
        const uz = dz / segLen;
        const nx = -uz; // right-side unit normal
        const nz = ux;
        const rx = nx * halfW;
        const rz = nz * halfW;

        const base = acc.pos.length / 3;
        const v0 = accLen / 16;
        const v1 = (accLen + segLen) / 16;
        accLen += segLen;

        const ex = ux * 0.18;
        const ez = uz * 0.18;

        acc.pos.push(
          x0 - ex - rx, y, z0 - ez - rz,
          x0 - ex + rx, y, z0 - ez + rz,
          x1 + ex + rx, y, z1 + ez + rz,
          x1 + ex - rx, y, z1 + ez - rz
        );
        acc.norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
        acc.uv.push(0, v0, 1, v0, 1, v1, 0, v1);
        acc.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);

        // Elevated Flyover Concrete Parapet Guardrails + Deck Underside + Support Piers (天橋高架分層結構)
        if (isFlyover && segLen >= 5) {
          for (const side of [-1, 1]) {
            const ox0 = x0 + rx * side * 1.03;
            const oz0 = z0 + rz * side * 1.03;
            const ox1 = x1 + rx * side * 1.03;
            const oz1 = z1 + rz * side * 1.03;
            const vb = viaductAcc.pos.length / 3;
            const bnx = nx * side;
            const bnz = nz * side;
            if (side > 0) {
              viaductAcc.pos.push(
                ox0, y - 0.55, oz0,
                ox1, y - 0.55, oz1,
                ox1, y + 1.05, oz1,
                ox0, y + 1.05, oz0
              );
            } else {
              viaductAcc.pos.push(
                ox1, y - 0.55, oz1,
                ox0, y - 0.55, oz0,
                ox0, y + 1.05, oz0,
                ox1, y + 1.05, oz1
              );
            }
            viaductAcc.norm.push(bnx, 0, bnz, bnx, 0, bnz, bnx, 0, bnz, bnx, 0, bnz);
            viaductAcc.uv.push(0, 0, 1, 0, 1, 1, 0, 1);
            viaductAcc.idx.push(vb, vb + 1, vb + 2, vb, vb + 2, vb + 3);
          }
          if (accLen >= nextPierDist) {
            nextPierDist = accLen + 36;
            const pmx = (x0 + x1) * 0.5;
            const pmz = (z0 + z1) * 0.5;
            if (isClearOfAllRoads(pmx, pmz, 0.8)) {
              const pierH = Math.max(2, y - 0.4);
              pushBox(viaductAcc, pmx, pierH * 0.5, pmz, 1.5, pierH, 1.5);
            }
          }
          continue;
        }

        // Raised Hong Kong Interlocking-Brick Sidewalks (+0.18m curb) & Classic White Pedestrian Railings (行人路＋欄杆)
        if (segLen >= 7) {
          const swWidth = 2.6;
          const swY = 0.18;
          const trim = Math.min(2.2, segLen * 0.16);
          const sx0 = x0 + ux * trim;
          const sz0 = z0 + uz * trim;
          const sx1 = x1 - ux * trim;
          const sz1 = z1 - uz * trim;
          const swLen = segLen - trim * 2;

          if (swLen >= 4) {
            for (const side of [-1, 1]) {
              const testOff = halfW + 1.5;
              const tMidX = (sx0 + sx1) * 0.5 + nx * side * testOff;
              const tMidZ = (sz0 + sz1) * 0.5 + nz * side * testOff;
              const tStartX = sx0 + nx * side * testOff;
              const tStartZ = sz0 + nz * side * testOff;
              const tEndX = sx1 + nx * side * testOff;
              const tEndZ = sz1 + nz * side * testOff;

              // Only build sidewalk on true outer verge clear of ALL other lanes & junctions!
              if (
                isClearOfAllRoads(tMidX, tMidZ, 0.35) &&
                isClearOfAllRoads(tStartX, tStartZ, 0.25) &&
                isClearOfAllRoads(tEndX, tEndZ, 0.25)
              ) {
                const inOff = halfW + 0.12;
                const outOff = halfW + 0.12 + swWidth;
                const ix0 = sx0 + nx * side * inOff;
                const iz0 = sz0 + nz * side * inOff;
                const ix1 = sx1 + nx * side * inOff;
                const iz1 = sz1 + nz * side * inOff;
                const ox0 = sx0 + nx * side * outOff;
                const oz0 = sz0 + nz * side * outOff;
                const ox1 = sx1 + nx * side * outOff;
                const oz1 = sz1 + nz * side * outOff;

                // Top brick surface
                const sb = sidewalkAcc.pos.length / 3;
                const sv = swLen / 3.2;
                if (side > 0) {
                  sidewalkAcc.pos.push(
                    ix0, swY, iz0,
                    ox0, swY, oz0,
                    ox1, swY, oz1,
                    ix1, swY, iz1
                  );
                } else {
                  sidewalkAcc.pos.push(
                    ox0, swY, oz0,
                    ix0, swY, iz0,
                    ix1, swY, iz1,
                    ox1, swY, oz1
                  );
                }
                sidewalkAcc.norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
                sidewalkAcc.uv.push(0, 0, 1, 0, 1, sv, 0, sv);
                sidewalkAcc.idx.push(sb, sb + 1, sb + 2, sb, sb + 2, sb + 3);

                // Vertical granite curb face facing OUTWARD toward the roadway (correct CCW winding!)
                const cb = sidewalkAcc.pos.length / 3;
                const cnx = -nx * side;
                const cnz = -nz * side;
                if (side > 0) {
                  sidewalkAcc.pos.push(
                    ix1, 0.0, iz1,
                    ix0, 0.0, iz0,
                    ix0, swY, iz0,
                    ix1, swY, iz1
                  );
                } else {
                  sidewalkAcc.pos.push(
                    ix0, 0.0, iz0,
                    ix1, 0.0, iz1,
                    ix1, swY, iz1,
                    ix0, swY, iz0
                  );
                }
                sidewalkAcc.norm.push(cnx, 0, cnz, cnx, 0, cnz, cnx, 0, cnz, cnx, 0, cnz);
                sidewalkAcc.uv.push(0, 0, 0.05, 0, 0.05, sv, 0, sv);
                sidewalkAcc.idx.push(cb, cb + 1, cb + 2, cb, cb + 2, cb + 3);

                // Classic Hong Kong white steel pedestrian guardrails (InstancedMesh batched!)
                if (swLen >= 10 && (road.width >= 8 || road.isHighway)) {
                  const rOff = halfW + 0.52;
                  const rx0 = sx0 + nx * side * rOff;
                  const rz0 = sz0 + nz * side * rOff;
                  const rx1 = sx1 + nx * side * rOff;
                  const rz1 = sz1 + nz * side * rOff;
                  const rMidX = (rx0 + rx1) * 0.5;
                  const rMidZ = (rz0 + rz1) * 0.5;
                  const rYaw = Math.atan2(rx1 - rx0, rz1 - rz0);
                  pushInstMatrix(props.railings, rMidX, swY + 0.88, rMidZ, 0.06, 0.07, swLen, rYaw);
                  pushInstMatrix(props.railings, rMidX, swY + 0.48, rMidZ, 0.06, 0.06, swLen, rYaw);
                }

                // Crisp modular Hong Kong ground-floor storefronts (0m–5.4m) aligned cleanly to outer sidewalk edge
                // Masks blurry/melted photogrammetry building bases with shutters, convenience stores, cha chaan teng & pharmacies!
                if (!road.isHighway && storefrontBudget > 0 && swLen >= 10) {
                  const shopW = Math.min(8.2, Math.max(6.4, swLen * 0.42));
                  const sfOff = halfW + 0.12 + swWidth + 0.82;
                  const sfX = (sx0 + sx1) * 0.5 + nx * side * sfOff;
                  const sfZ = (sz0 + sz1) * 0.5 + nz * side * sfOff;
                  if (isClearOfAllRoads(sfX, sfZ, 1.5)) {
                    storefrontBudget--;
                    const faceYaw = Math.atan2(-nx * side, -nz * side);
                    propDummy.position.set(sfX, swY + 2.6, sfZ);
                    propDummy.rotation.set(0, faceYaw, 0);
                    propDummy.scale.set(shopW, 5.2, 1.6);
                    propDummy.updateMatrix();
                    props.storefronts.push({
                      matrix: propDummy.matrix.clone(),
                      tileIdx: (rIdx * 3 + i + (side > 0 ? 1 : 0)) & 7,
                    });
                  }
                }

                // Instanced Hong Kong sidewalk clutter: orange trash bins, bus stop poles, and road cones/barriers
                if (!road.isHighway && clutterBudget > 0 && swLen >= 9) {
                  const hash = (rIdx * 13 + i * 7 + (side > 0 ? 3 : 0)) & 7;
                  const curbOff = halfW + 0.82;
                  const px = sx0 + ux * Math.min(4.0, swLen * 0.35) + nx * side * curbOff;
                  const pz = sz0 + uz * Math.min(4.0, swLen * 0.35) + nz * side * curbOff;
                  if (isClearOfAllRoads(px, pz, 0.5)) {
                    clutterBudget--;
                    if (hash <= 2) {
                      // Iconic bright orange HK street litter bin + grey top cap
                      pushInstMatrix(props.trashBins, px, swY + 0.46, pz, 1, 1, 1, 0);
                      pushInstMatrix(props.lampPoles, px, swY + 0.96, pz, 0.44, 0.12, 0.44, 0);
                      pushInstMatrix(props.propShadows, px, swY + 0.03, pz, 0.72, 1, 0.72, 0);
                    } else if (hash <= 4) {
                      // HK bus stop pole + red/white route sign plate
                      const poleYaw = Math.atan2(-nx * side, -nz * side);
                      pushInstMatrix(props.lampPoles, px, swY + 1.45, pz, 0.09, 2.9, 0.09, 0);
                      pushInstMatrix(props.busStops, px, swY + 2.45, pz, 0.56, 0.72, 0.12, poleYaw);
                      pushInstMatrix(props.propShadows, px, swY + 0.03, pz, 0.65, 1, 0.65, 0);
                    } else if (hash === 5) {
                      // Twin orange road cones along curb
                      pushInstMatrix(props.coneBarriers, px, swY + 0.34, pz, 1, 1, 1, 0);
                      pushInstMatrix(props.coneBarriers, px + ux * 1.15, swY + 0.34, pz + uz * 1.15, 1, 1, 1, 0);
                    }
                  }
                }
              }
            }
          }
        }

        // Overhead Streetlamps & Lush 3D Street Trees with Grounded Contact Shadows (InstancedMesh batched!)
        if (lampBudget > 0 && segLen >= 26 && (road.isHighway || i % 2 === 0)) {
          const midX = (x0 + x1) * 0.5;
          const midZ = (z0 + z1) * 0.5;
          for (const side of [1, -1]) {
            const mx = midX + nx * side * (halfW + 1.35);
            const mz = midZ + nz * side * (halfW + 1.35);
            if (isClearOfAllRoads(mx, mz, 1.15)) {
              lampBudget--;
              const armX = mx - nx * side * 1.45;
              const armZ = mz - nz * side * 1.45;
              const armYaw = Math.atan2(armX - mx, armZ - mz);
              pushInstMatrix(props.lampPoles, mx, 0.18 + 3.8, mz, 0.2, 7.6, 0.2, 0);
              pushInstMatrix(props.lampPoles, (mx + armX) * 0.5, 0.18 + 7.55, (mz + armZ) * 0.5, 0.14, 0.12, 1.7, armYaw);
              pushInstMatrix(props.lampHeads, armX, 0.18 + 7.42, armZ, 0.56, 0.14, 0.38, armYaw);
              // Volumetric rain-mist light cone hanging from the streetlamp head down to wet pavement
              pushInstMatrix(props.lampBeams, armX, 0.18 + 3.82, armZ, 1.0, 1.0, 1.0, 0);
              // Grounded soft contact shadow under lamp base
              pushInstMatrix(props.propShadows, mx, 0.21, mz, 1.25, 1, 1.25, 0);

              // Urban banyan/ficus street tree with granite planter + contact shadow
              if (!road.isHighway && segLen >= 30 && (rIdx + i) % 2 === 0) {
                const tx = mx + ux * 5.2;
                const tz = mz + uz * 5.2;
                if (isClearOfAllRoads(tx, tz, 1.45)) {
                  const trunkH = 2.6 + ((rIdx + i) % 3) * 0.35;
                  pushInstMatrix(props.lampPoles, tx, 0.18 + 0.16, tz, 1.25, 0.32, 1.25, 0);
                  pushInstMatrix(props.treeTrunks, tx, 0.18 + 0.32 + trunkH * 0.5, tz, 1.0, trunkH, 1.0, 0);
                  pushInstMatrix(props.propShadows, tx, 0.21, tz, 3.2, 1, 3.2, 0);

                  const shade = 0.75 + ((rIdx * 3 + i) % 4) * 0.06;
                  const darkLeaf: [number, number, number] = [0.10 * shade, 0.28 * shade, 0.14 * shade];
                  const midLeaf: [number, number, number] = [0.15 * shade, 0.38 * shade, 0.19 * shade];
                  const baseY = 0.18 + 0.32 + trunkH;
                  propDummy.position.set(tx, baseY + 0.9, tz);
                  propDummy.rotation.set(0, (rIdx + i) * 0.9, 0);
                  propDummy.scale.set(3.2, 2.2, 2.9);
                  propDummy.updateMatrix();
                  props.treeCrowns.push({ matrix: propDummy.matrix.clone(), color: darkLeaf });
                  propDummy.position.set(tx + 0.38, baseY + 1.45, tz - 0.32);
                  propDummy.scale.set(2.3, 1.8, 2.2);
                  propDummy.updateMatrix();
                  props.treeCrowns.push({ matrix: propDummy.matrix.clone(), color: midLeaf });
                }
              }
              break;
            }
          }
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
    const juncGeo = accToGeometry(junctionAcc);
    if (juncGeo) {
      const m = new THREE.Mesh(juncGeo, this.intersectionMat);
      m.receiveShadow = true;
      group.add(m);
    }
    const swGeo = accToGeometry(sidewalkAcc);
    if (swGeo) {
      const m = new THREE.Mesh(swGeo, this.sidewalkMat);
      m.receiveShadow = true;
      group.add(m);
    }
    const viaductGeo = accToGeometry(viaductAcc);
    if (viaductGeo) {
      const m = new THREE.Mesh(viaductGeo, this.viaductMat);
      group.add(m);
    }

    // 3. Merged Extruded Real Buildings using 8-Style Authentic HK PBR Facade Atlas
    //    (1 draw call per chunk! District & height-aware style + unique per-building seed/windows + 3D AC units)
    const wallAcc = createAcc(true, true);
    const roofAcc = createAcc();

    const towerTints: Array<[number, number, number]> = [
      [0.86, 0.92, 0.98], // cool steel curtain wall
      [0.78, 0.88, 0.94], // harbour slate blue glass
      [0.95, 0.93, 0.89], // warm champagne granite
      [0.88, 0.89, 0.91], // brushed silver alucobond
      [0.82, 0.86, 0.84], // deep emerald-teal glass
      [0.90, 0.85, 0.79], // bronze stone commercial
    ];
    const urbanTints: Array<[number, number, number]> =
      this.theme === 'macau'
        ? [
            [0.98, 0.91, 0.76],
            [0.86, 0.92, 0.85],
            [0.95, 0.84, 0.78],
            [0.92, 0.90, 0.86],
          ]
        : [
            [0.92, 0.90, 0.86], // warm off-white ceramic tile
            [0.85, 0.84, 0.80], // weathered HK limestone concrete
            [0.88, 0.82, 0.76], // muted dusty terracotta plaster
            [0.82, 0.86, 0.84], // muted pale sage estate tile
            [0.84, 0.86, 0.90], // cool urban grey concrete
            [0.94, 0.90, 0.82], // cream sandstone mosaic
          ];

    const colliderIds: string[] = [];
    let neonSignBudget = isDenseNeonDistrict ? 42 : 14;
    let acUnitBudget = isDenseNeonDistrict ? 68 : 28;

    for (let bi = 0; bi < data.buildings.length; bi++) {
      const b = data.buildings[bi];
      const pts = b.pts;
      if (pts.length < 3) continue;

      const bcx = (b.minX + b.maxX) * 0.5;
      const bcz = (b.minZ + b.maxZ) * 0.5;

      if (this.exclusionRects.length > 0) {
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
      const h = b.height;
      const styleIdx = pickHKBuildingStyle(bcx, bcz, h, bi, b.style, this.theme);

      // Deterministic per-building seed (0..1) + U offset so no two neighbours align identically
      const rawHash = Math.abs((bi * 73856093 ^ Math.round(bcx * 7) * 19349663 ^ Math.round(bcz * 7) * 83492791) | 0);
      const bldgSeed = ((rawHash % 997) + 0.5) / 997;
      const uPhase = ((rawHash >> 5) % 100) / 100;

      const palette = styleIdx <= 2 ? towerTints : urbanTints;
      const tint = palette[rawHash % palette.length];
      // Subtle ambient occlusion gradient toward street level
      const baseTint: [number, number, number] = [tint[0] * 0.72, tint[1] * 0.72, tint[2] * 0.76];

      for (let i = 0; i < ring.length; i++) {
        const [x0, z0] = ring[i];
        const [x1, z1] = ring[(i + 1) % ring.length];
        const dx = x1 - x0;
        const dz = z1 - z0;
        const edgeLen = Math.hypot(dx, dz);
        if (edgeLen < 0.3) continue;

        const nx = dz / edgeLen;
        const nz = -dx / edgeLen;

        const base = wallAcc.pos.length / 3;
        // Exact world-space UV tiling: 16m per tile = 5 authentic 3.2m HK floors per tile!
        const uRepeat = edgeLen / 16.0;
        const vRepeat = h / 16.0;

        wallAcc.pos.push(x0, 0, z0, x1, 0, z1, x1, h, z1, x0, h, z0);
        wallAcc.norm.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
        wallAcc.uv.push(0, 0, uRepeat, 0, uRepeat, vRepeat, 0, vRepeat);
        wallAcc.col!.push(
          baseTint[0], baseTint[1], baseTint[2],
          baseTint[0], baseTint[1], baseTint[2],
          tint[0], tint[1], tint[2],
          tint[0], tint[1], tint[2]
        );
        wallAcc.style!.push(styleIdx, styleIdx, styleIdx, styleIdx);
        wallAcc.meta!.push(
          bldgSeed, h, uPhase,
          bldgSeed, h, uPhase,
          bldgSeed, h, uPhase,
          bldgSeed, h, uPhase
        );
        wallAcc.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);

        // Ground-floor shopfront canopy / arcade awning (騎樓/簷篷) on dense urban streets
        if (isDenseNeonDistrict && h >= 9 && edgeLen >= 6 && (bi + i) % 3 === 0) {
          const midX = (x0 + x1) * 0.5;
          const midZ = (z0 + z1) * 0.5;
          const awX = midX + nx * 0.65;
          const awZ = midZ + nz * 0.65;
          if (isClearOfAllRoads(awX, awZ, 0.35)) {
            const awB = roofAcc.pos.length / 3;
            const cx0 = x0 + dx * 0.12 + nx * 0.05;
            const cz0 = z0 + dz * 0.12 + nz * 0.05;
            const cx1 = x0 + dx * 0.88 + nx * 0.05;
            const cz1 = z0 + dz * 0.88 + nz * 0.05;
            const ox0 = cx0 + nx * 1.25;
            const oz0 = cz0 + nz * 1.25;
            const ox1 = cx1 + nx * 1.25;
            const oz1 = cz1 + nz * 1.25;
            roofAcc.pos.push(cx0, 3.6, cz0, cx1, 3.6, cz1, ox1, 3.42, oz1, ox0, 3.42, oz0);
            roofAcc.norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
            roofAcc.uv.push(0, 0, 1, 0, 1, 1, 0, 1);
            roofAcc.idx.push(awB, awB + 2, awB + 1, awB, awB + 3, awB + 2);
          }
        }

        // Instanced 3D exterior split-AC condenser units (冷氣機室外機) on HK mid/low-rise facades
        if (acUnitBudget > 0 && styleIdx >= 3 && styleIdx <= 6 && h >= 11 && edgeLen >= 8 && (bi + i) % 3 === 0) {
          const wallYaw = Math.atan2(nx, nz);
          const floorsToTag = Math.min(3, Math.floor((h - 6) / 3.2));
          for (let fi = 0; fi < floorsToTag && acUnitBudget > 0; fi++) {
            const frac = 0.25 + ((bi + i + fi * 2) % 3) * 0.24;
            const ax = x0 + dx * frac + nx * 0.22;
            const az = z0 + dz * frac + nz * 0.22;
            const ay = 5.6 + fi * 3.2;
            pushInstMatrix(props.acUnits, ax, ay, az, 0.82, 0.56, 0.36, wallYaw);
            acUnitBudget--;
          }
        }

        // Sharp, properly scaled Hong Kong vertical Chinese neon shop signs (InstancedMesh batched, compact scale!)
        const stride = isDenseNeonDistrict ? 4 : 10;
        if (neonSignBudget > 0 && h >= 10 && edgeLen >= 6 && edgeLen <= 36 && (bi + i) % stride === 0) {
          neonSignBudget--;
          const midX = (x0 + x1) * 0.5;
          const midZ = (z0 + z1) * 0.5;
          const signY = 4.6 + ((bi * 5 + i * 3) % Math.max(3, Math.min(9, Math.floor(h - 6))));
          // Compact realistic HK shopfront sign scale (never oversized glare planes jutting into traffic!)
          const signW = 0.95 + ((bi + i) % 3) * 0.2;
          const signH = 1.95 + ((bi * 3 + i) % 3) * 0.42;
          const centerOff = 0.26 + signW * 0.5;
          const scx = midX + nx * centerOff;
          const scz = midZ + nz * centerOff;
          const signYaw = Math.atan2(-nz, nx);

          // Twin compact metal wall brackets connecting wall to sign frame
          const brkX = midX + nx * 0.16;
          const brkZ = midZ + nz * 0.16;
          pushInstMatrix(props.lampPoles, brkX, signY + signH * 0.25, brkZ, 0.34, 0.06, 0.06, signYaw);
          pushInstMatrix(props.lampPoles, brkX, signY + signH * 0.75, brkZ, 0.34, 0.06, 0.06, signYaw);

          propDummy.position.set(scx, signY + signH * 0.5, scz);
          propDummy.rotation.set(0, signYaw, 0);
          propDummy.scale.set(signW, signH, 1.0);
          propDummy.updateMatrix();
          props.neonSigns.push({
            matrix: propDummy.matrix.clone(),
            tileIdx: (bi * 7 + i * 3) & 15,
          });
        }
      }

      // Roof cap + InstancedMesh rooftop mechanical penthouse / water tank block
      const w = b.maxX - b.minX;
      const d = b.maxZ - b.minZ;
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
        if (h >= 12 && w >= 9 && d >= 9 && bi % 2 === 0) {
          const pw = Math.min(7.5, w * 0.36);
          const pd = Math.min(6.5, d * 0.36);
          const ph = 2.4 + (bi % 3) * 0.7;
          pushInstMatrix(props.rooftopBlocks, bcx, h + ph * 0.5, bcz, pw, ph, pd, 0);
        }
      }

      // Collision AABB (skip low walkways/overpasses & giant courtyard bounding boxes so open streets stay passable)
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
    const wallGeo = accToGeometry(wallAcc);
    if (wallGeo) {
      const mesh = new THREE.Mesh(wallGeo, this.buildingAtlasMat);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.visible = !this.suppressBuildingMeshes;
      group.add(mesh);
      buildingMeshes.push(mesh);
    }

    const roofGeo = accToGeometry(roofAcc);
    if (roofGeo) {
      const roofMesh = new THREE.Mesh(roofGeo, this.roofMat);
      roofMesh.visible = !this.suppressBuildingMeshes;
      group.add(roofMesh);
      buildingMeshes.push(roofMesh);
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
      props,
    };
  }

  /**
   * Rebuilds the global InstancedMesh batches across all loaded chunks (streetlights, lamp heads,
   * guardrails, trees, sharp neon shop signs, 0m–6m HK ground-floor storefronts, orange trash bins,
   * bus stops, traffic signal heads, road cones, rooftop blocks, and grounded prop contact shadows).
   */
  private rebuildInstancedProps(): void {
    const clearInst = (inst: THREE.InstancedMesh | null, disposeGeo = false) => {
      if (!inst) return;
      this.instancedPropsGroup.remove(inst);
      if (disposeGeo) inst.geometry.dispose();
    };
    clearInst(this.lampPoleInst);
    clearInst(this.lampHeadInst);
    clearInst(this.lampBeamInst);
    clearInst(this.railingInst);
    clearInst(this.treeTrunkInst);
    clearInst(this.treeCrownInst);
    clearInst(this.neonSignInst, true);
    clearInst(this.storefrontInst, true);
    clearInst(this.trashBinInst);
    clearInst(this.busStopInst);
    clearInst(this.trafficLampInst);
    clearInst(this.coneBarrierInst);
    clearInst(this.rooftopInst);
    clearInst(this.acUnitInst);
    clearInst(this.propShadowInst);

    this.lampPoleInst = null;
    this.lampHeadInst = null;
    this.lampBeamInst = null;
    this.railingInst = null;
    this.treeTrunkInst = null;
    this.treeCrownInst = null;
    this.neonSignInst = null;
    this.storefrontInst = null;
    this.trashBinInst = null;
    this.busStopInst = null;
    this.trafficLampInst = null;
    this.coneBarrierInst = null;
    this.rooftopInst = null;
    this.acUnitInst = null;
    this.propShadowInst = null;

    if (this.disposed || this.loaded.size === 0) return;

    const lampPoles: THREE.Matrix4[] = [];
    const lampHeads: THREE.Matrix4[] = [];
    const lampBeams: THREE.Matrix4[] = [];
    const railings: THREE.Matrix4[] = [];
    const treeTrunks: THREE.Matrix4[] = [];
    const treeCrowns: Array<{ matrix: THREE.Matrix4; color: [number, number, number] }> = [];
    const neonSigns: Array<{ matrix: THREE.Matrix4; tileIdx: number }> = [];
    const storefronts: Array<{ matrix: THREE.Matrix4; tileIdx: number }> = [];
    const trashBins: THREE.Matrix4[] = [];
    const busStops: THREE.Matrix4[] = [];
    const trafficLamps: Array<{ matrix: THREE.Matrix4; color: [number, number, number] }> = [];
    const coneBarriers: THREE.Matrix4[] = [];
    const rooftopBlocks: THREE.Matrix4[] = [];
    const acUnits: THREE.Matrix4[] = [];
    const propShadows: THREE.Matrix4[] = [];

    for (const ch of this.loaded.values()) {
      lampPoles.push(...ch.props.lampPoles);
      lampHeads.push(...ch.props.lampHeads);
      lampBeams.push(...ch.props.lampBeams);
      railings.push(...ch.props.railings);
      treeTrunks.push(...ch.props.treeTrunks);
      treeCrowns.push(...ch.props.treeCrowns);
      neonSigns.push(...ch.props.neonSigns);
      storefronts.push(...ch.props.storefronts);
      trashBins.push(...ch.props.trashBins);
      busStops.push(...ch.props.busStops);
      trafficLamps.push(...ch.props.trafficLamps);
      coneBarriers.push(...ch.props.coneBarriers);
      rooftopBlocks.push(...ch.props.rooftopBlocks);
      acUnits.push(...ch.props.acUnits);
      propShadows.push(...ch.props.propShadows);
    }

    const buildSimple = (
      mats: THREE.Matrix4[],
      geo: THREE.BufferGeometry,
      mat: THREE.Material
    ): THREE.InstancedMesh | null => {
      if (mats.length === 0) return null;
      const inst = new THREE.InstancedMesh(geo, mat, mats.length);
      for (let i = 0; i < mats.length; i++) inst.setMatrixAt(i, mats[i]);
      inst.instanceMatrix.needsUpdate = true;
      inst.frustumCulled = false;
      this.instancedPropsGroup.add(inst);
      return inst;
    };

    this.lampPoleInst = buildSimple(lampPoles, this.sharedUnitBox, this.poleMat);
    this.lampHeadInst = buildSimple(lampHeads, this.sharedUnitBox, this.lampHeadMat);
    this.lampBeamInst = buildSimple(lampBeams, this.sharedBeamGeo, this.lampBeamMat);
    if (this.lampBeamInst) this.lampBeamInst.renderOrder = 3;
    this.railingInst = buildSimple(railings, this.sharedUnitBox, this.railingMat);
    this.treeTrunkInst = buildSimple(treeTrunks, this.sharedTrunkGeo, this.treeTrunkMat);
    this.trashBinInst = buildSimple(trashBins, this.sharedTrashBinGeo, this.trashBinMat);
    this.busStopInst = buildSimple(busStops, this.sharedUnitBox, this.busStopMat);
    this.coneBarrierInst = buildSimple(coneBarriers, this.sharedConeGeo, this.coneBarrierMat);
    this.rooftopInst = buildSimple(rooftopBlocks, this.sharedUnitBox, this.roofMat);
    if (this.rooftopInst) this.rooftopInst.visible = !this.suppressBuildingMeshes;
    this.acUnitInst = buildSimple(acUnits, this.sharedUnitBox, this.acUnitMat);
    if (this.acUnitInst) this.acUnitInst.visible = !this.suppressBuildingMeshes;
    this.propShadowInst = buildSimple(propShadows, this.sharedShadowGeo, this.propShadowMat);

    if (treeCrowns.length > 0) {
      const inst = new THREE.InstancedMesh(this.sharedCrownGeo, this.treeCrownMat, treeCrowns.length);
      const c = new THREE.Color();
      for (let i = 0; i < treeCrowns.length; i++) {
        inst.setMatrixAt(i, treeCrowns[i].matrix);
        c.setRGB(treeCrowns[i].color[0], treeCrowns[i].color[1], treeCrowns[i].color[2]);
        inst.setColorAt(i, c);
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.frustumCulled = false;
      this.instancedPropsGroup.add(inst);
      this.treeCrownInst = inst;
    }

    if (trafficLamps.length > 0) {
      const inst = new THREE.InstancedMesh(this.sharedUnitBox, this.trafficLampMat, trafficLamps.length);
      const c = new THREE.Color();
      for (let i = 0; i < trafficLamps.length; i++) {
        inst.setMatrixAt(i, trafficLamps[i].matrix);
        c.setRGB(trafficLamps[i].color[0], trafficLamps[i].color[1], trafficLamps[i].color[2]);
        inst.setColorAt(i, c);
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.frustumCulled = false;
      this.instancedPropsGroup.add(inst);
      this.trafficLampInst = inst;
    }

    if (storefronts.length > 0) {
      const geo = this.sharedStorefrontGeo.clone();
      const shopArr = new Float32Array(storefronts.length);
      for (let i = 0; i < storefronts.length; i++) {
        shopArr[i] = storefronts[i].tileIdx;
      }
      geo.setAttribute('aShopIdx', new THREE.InstancedBufferAttribute(shopArr, 1));
      const inst = new THREE.InstancedMesh(geo, this.storefrontMat, storefronts.length);
      for (let i = 0; i < storefronts.length; i++) {
        inst.setMatrixAt(i, storefronts[i].matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.frustumCulled = false;
      this.instancedPropsGroup.add(inst);
      this.storefrontInst = inst;
    }

    if (neonSigns.length > 0) {
      const geo = this.sharedNeonGeo.clone();
      const tileArr = new Float32Array(neonSigns.length);
      for (let i = 0; i < neonSigns.length; i++) {
        tileArr[i] = neonSigns[i].tileIdx;
      }
      geo.setAttribute('aTileIdx', new THREE.InstancedBufferAttribute(tileArr, 1));
      const inst = new THREE.InstancedMesh(geo, this.neonBoardMat, neonSigns.length);
      for (let i = 0; i < neonSigns.length; i++) {
        inst.setMatrixAt(i, neonSigns[i].matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.frustumCulled = false;
      this.instancedPropsGroup.add(inst);
      this.neonSignInst = inst;
    }
  }

  private unloadChunk(chunk: LoadedChunk): void {
    this.root.remove(chunk.group);
    // Dispose ONLY per-chunk geometries; materials are owned & shared across all chunks until dispose()!
    chunk.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
      }
    });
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
    this.rebuildInstancedProps();
    this.parentGroup.remove(this.root);
    this.sharedUnitBox.dispose();
    this.sharedBeamGeo.dispose();
    this.sharedNeonGeo.dispose();
    this.sharedStorefrontGeo.dispose();
    this.sharedTrashBinGeo.dispose();
    this.sharedConeGeo.dispose();
    this.sharedTrunkGeo.dispose();
    this.sharedCrownGeo.dispose();
    this.sharedShadowGeo.dispose();
    this.buildingAtlasMat.dispose();
    this.acUnitMat.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.ownedTextures = [];
    this.roofMat.dispose();
    this.roadMat.dispose();
    this.highwayMat.dispose();
    this.intersectionMat.dispose();
    this.sidewalkMat.dispose();
    this.railingMat.dispose();
    this.viaductMat.dispose();
    this.poleMat.dispose();
    this.landMat.dispose();
    this.lampHeadMat.dispose();
    this.lampBeamMat.dispose();
    this.neonBoardMat.dispose();
    this.storefrontMat.dispose();
    this.trashBinMat.dispose();
    this.busStopMat.dispose();
    this.trafficLampMat.dispose();
    this.coneBarrierMat.dispose();
    this.treeTrunkMat.dispose();
    this.treeCrownMat.dispose();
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

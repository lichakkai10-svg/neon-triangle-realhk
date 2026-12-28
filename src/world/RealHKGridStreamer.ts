import * as THREE from 'three';
import type { CollisionWorld } from '../physics/CollisionWorld';
import type { PBRTextureFactory } from '../assets/PBRTextureFactory';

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

  /**
   * Hides ALL procedural visual meshes (roads, sidewalks, lamps, walls) when live F2
   * photorealistic aerial 3D mesh is streaming, while keeping 100% of building colliders,
   * real street/building names, and minimap road polylines active!
   */
  setHideAllVisuals(hide: boolean): void {
    this.root.visible = !hide;
  }

  // Shared materials per streamer instance (owned & cleanly disposed on teardown)
  private buildingMats: THREE.MeshStandardMaterial[];
  private roofMat: THREE.MeshStandardMaterial;
  private roadMat: THREE.MeshStandardMaterial;
  private highwayMat: THREE.MeshStandardMaterial;
  private intersectionMat: THREE.MeshStandardMaterial;
  private sidewalkMat: THREE.MeshStandardMaterial;
  private railingMat: THREE.MeshStandardMaterial;
  private viaductMat: THREE.MeshStandardMaterial;
  private poleMat: THREE.MeshStandardMaterial;
  private landMat: THREE.MeshStandardMaterial;
  private neonSignMat: THREE.MeshBasicMaterial;
  private neonBoardMat: THREE.MeshBasicMaterial;
  private treeTrunkMat: THREE.MeshStandardMaterial;
  private treeCrownMat: THREE.MeshStandardMaterial;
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

    // Clone theme-appropriate PBR facade materials with vertexColors + balanced metallic reflections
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
      // Preserve crisp photographic facades with realistic glass/concrete roughness balance
      m.metalness = idx === 0 ? 0.34 : idx === 3 ? 0.28 : 0.08;
      m.roughness = idx === 0 ? 0.28 : idx === 3 ? 0.42 : 0.78;
      m.envMapIntensity = idx === 0 ? 0.85 : 0.45;
      m.emissiveIntensity = idx === 0 ? 0.28 : 0.2;
      return m;
    });

    this.roofMat = new THREE.MeshStandardMaterial({
      color: '#343c48',
      roughness: 0.86,
      metalness: 0.08,
    });
    this.roadMat = this.createThemedRoadMaterial(false);
    this.highwayMat = this.createThemedRoadMaterial(true);
    this.intersectionMat = new THREE.MeshStandardMaterial({
      color: theme === 'macau' ? '#4a4845' : '#202630',
      roughness: 0.46,
      metalness: 0.12,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.sidewalkMat = this.createSidewalkPaverMaterial();
    this.railingMat = new THREE.MeshStandardMaterial({
      color: '#d8e0e8',
      roughness: 0.42,
      metalness: 0.48,
      side: THREE.DoubleSide,
    });
    this.viaductMat = new THREE.MeshStandardMaterial({
      color: '#636c78',
      roughness: 0.82,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    this.poleMat = new THREE.MeshStandardMaterial({
      color: '#3c4450',
      roughness: 0.55,
      metalness: 0.55,
    });
    this.landMat = this.createSidewalkPaverMaterial(true);
    // Streetlamp glow heads (vertex-colored unlit)
    this.neonSignMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      vertexColors: true,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    // Authentic vertical Traditional Chinese bent-tube HK / Macau / Taiwan neon sign atlas!
    this.neonBoardMat = this.createHKNeonAtlasMaterial();
    this.treeTrunkMat = new THREE.MeshStandardMaterial({
      color: '#5a4636',
      roughness: 0.92,
      metalness: 0.02,
    });
    this.treeCrownMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.04,
    });
  }

  /**
   * Synchronizes real streamed asphalt wetness, env reflections, and building window night glow
   * with WeatherSystem transitions (clear daylight vs rainy neon night / typhoon).
   */
  applyEnvironmentTuning(roadRoughness: number, wetReflect: number, nightFactor: number): void {
    const isWet = roadRoughness < 0.35;
    const targetRoadRough = isWet ? Math.max(0.24, roadRoughness * 1.45) : Math.max(0.50, roadRoughness);
    const targetRoadMetal = isWet ? 0.16 : 0.08;
    const targetEnv = isWet ? 0.52 + wetReflect * 0.24 : 0.38;

    for (const rm of [this.roadMat, this.highwayMat, this.intersectionMat]) {
      rm.roughness = targetRoadRough;
      rm.metalness = targetRoadMetal;
      rm.envMapIntensity = targetEnv;
      rm.needsUpdate = true;
    }

    this.sidewalkMat.roughness = isWet ? 0.38 : 0.84;
    this.sidewalkMat.metalness = isWet ? 0.12 : 0.04;
    this.sidewalkMat.envMapIntensity = isWet ? 0.48 : 0.28;

    this.buildingMats.forEach((bm, idx) => {
      const baseGlow = idx === 0 ? 0.10 : 0.06;
      const nightGlow = idx === 0 ? 0.62 : 0.38;
      bm.emissiveIntensity = baseGlow + nightFactor * nightGlow;
    });

    // Brighten bent-tube HK neon signs at night to engage HDR Bloom, tame slightly in bright daylight
    const neonBoost = 0.72 + nightFactor * 0.56;
    this.neonBoardMat.color.setRGB(neonBoost, neonBoost, neonBoost);
  }

  /**
   * Generates a 1024x1024 4x4 atlas of 16 authentic Hong Kong / Macau / Taiwan
   * vertical bent-tube neon signs (warm rose-pink, electric cyan, amber gold, jade green).
   */
  private createHKNeonAtlasMaterial(): THREE.MeshBasicMaterial {
    if (typeof document === 'undefined') {
      return new THREE.MeshBasicMaterial({ color: '#ff5588', side: THREE.DoubleSide });
    }
    const size = 1024;
    const cell = 256;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');

    const signs: Array<{ chars: string; border: string; text: string; bg: string; badge?: string }> =
      this.theme === 'macau'
        ? [
            { chars: '娛樂場', border: '#ffd24a', text: '#fff0a8', bg: '#1e1008', badge: 'VIP' },
            { chars: '大押', border: '#ff3b78', text: '#ff96bc', bg: '#1b0710' },
            { chars: '葡國菜', border: '#24e6ff', text: '#a8f8ff', bg: '#071822' },
            { chars: '海鮮坊', border: '#ff7034', text: '#ffd2a8', bg: '#1e0e08' },
            { chars: '金行', border: '#ffca38', text: '#fff2b0', bg: '#1e1406' },
            { chars: '麻雀館', border: '#2cff94', text: '#b8ffd9', bg: '#071c12' },
            { chars: '夜總會', border: '#ff3898', text: '#ffb0dc', bg: '#1c0615' },
            { chars: '大藥房', border: '#28dcff', text: '#b6f4ff', bg: '#061620' },
            { chars: '茶室', border: '#ff9036', text: '#ffe0b8', bg: '#1a0e06' },
            { chars: '桑拿', border: '#ff427c', text: '#ffa6c4', bg: '#1a0812' },
            { chars: '酒家', border: '#ffd046', text: '#fff0b2', bg: '#1b1106' },
            { chars: '錶行', border: '#20e8d8', text: '#b4fff8', bg: '#061a18' },
            { chars: '霓虹街', border: '#ff44aa', text: '#ffb8e4', bg: '#1a0716' },
            { chars: '冰室', border: '#24e0ff', text: '#b4f4ff', bg: '#071722' },
            { chars: '飯店', border: '#ff5238', text: '#ffc2b4', bg: '#1d0908' },
            { chars: '濠江', border: '#38ff9c', text: '#c2ffe0', bg: '#071c13' },
          ]
        : this.theme === 'taiwan'
          ? [
              { chars: '西門夜市', border: '#ff4288', text: '#ffb0d0', bg: '#1a0712' },
              { chars: '茶飲冰室', border: '#22e8ff', text: '#b0f6ff', bg: '#061822' },
              { chars: '牛肉麵', border: '#ff9632', text: '#ffe2b6', bg: '#1c1006' },
              { chars: '大藥局', border: '#2aff96', text: '#baffdc', bg: '#071c12' },
              { chars: '鹽酥雞', border: '#ffd044', text: '#fff0b0', bg: '#1c1306' },
              { chars: '漫畫王', border: '#28d8ff', text: '#b6f2ff', bg: '#061622' },
              { chars: '卡拉OK', border: '#ff3ca2', text: '#ffb4de', bg: '#1c0616' },
              { chars: '熱炒店', border: '#ff5638', text: '#ffc4b4', bg: '#1d0a08' },
              { chars: '海鮮碳烤', border: '#ffbe34', text: '#ffebb0', bg: '#1b1206' },
              { chars: '撞球館', border: '#20f0d8', text: '#b2fff6', bg: '#061b18' },
              { chars: '電玩城', border: '#ff44cc', text: '#ffc0ee', bg: '#1a071a' },
              { chars: '豆花冰', border: '#36e0ff', text: '#bcf4ff', bg: '#071620' },
              { chars: '旅社', border: '#ff4874', text: '#ffacc2', bg: '#1a0810' },
              { chars: '百貨行', border: '#ffd44a', text: '#fff2bc', bg: '#1c1306' },
              { chars: '霓虹街', border: '#26f0a0', text: '#b8ffe2', bg: '#061c14' },
              { chars: '夜市', border: '#ff6c30', text: '#ffd4b4', bg: '#1c0e06' },
            ]
          : [
              { chars: '大押', border: '#ff3472', text: '#ff9ec0', bg: '#1a060e', badge: '當' },
              { chars: '海鮮酒家', border: '#ffbe32', text: '#ffefb0', bg: '#1c1206' },
              { chars: '麻雀館', border: '#26ff92', text: '#b8ffd8', bg: '#071b11' },
              { chars: '茶餐廳', border: '#20e6ff', text: '#aef6ff', bg: '#061722' },
              { chars: '冰室', border: '#ff4898', text: '#ffb4da', bg: '#1c0614' },
              { chars: '大藥房', border: '#28d8ff', text: '#b6f2ff', bg: '#071620' },
              { chars: '夜總會', border: '#ff36aa', text: '#ffb2e4', bg: '#1b0618' },
              { chars: '金行', border: '#ffd242', text: '#fff4b6', bg: '#1d1406' },
              { chars: '香港飯店', border: '#ff5234', text: '#ffc2b2', bg: '#1d0907' },
              { chars: '桑拿', border: '#ff3e7e', text: '#ffa8c8', bg: '#1b0711' },
              { chars: '錶行', border: '#20eed8', text: '#b4fff6', bg: '#061a18' },
              { chars: '電器行', border: '#38c8ff', text: '#c0eeff', bg: '#061522' },
              { chars: '九龍冰室', border: '#ff7a30', text: '#ffdab4', bg: '#1c0f06' },
              { chars: '霓虹三角', border: '#1aeaff', text: '#ff6ec0', bg: '#0a0e1d' },
              { chars: '旺角夜市', border: '#ff3c88', text: '#ffef9c', bg: '#1a0713' },
              { chars: '大排檔', border: '#30ff98', text: '#c0ffe0', bg: '#071c13' },
            ];

    if (ctx) {
      ctx.fillStyle = '#080b12';
      ctx.fillRect(0, 0, size, size);

      signs.forEach((s, idx) => {
        const col = idx % 4;
        const row = Math.floor(idx / 4);
        const x0 = col * cell;
        const y0 = row * cell;

        // Dark weathered steel backing
        ctx.fillStyle = s.bg;
        ctx.fillRect(x0 + 10, y0 + 10, cell - 20, cell - 20);

        // Outer glowing bent neon tube frame
        ctx.save();
        ctx.strokeStyle = s.border;
        ctx.shadowColor = s.border;
        ctx.shadowBlur = 18;
        ctx.lineWidth = 8;
        ctx.strokeRect(x0 + 22, y0 + 20, cell - 44, cell - 40);

        // Inner thin accent tube (classic HK double-tube neon border)
        ctx.shadowBlur = 8;
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#ffffff';
        ctx.globalAlpha = 0.72;
        ctx.strokeRect(x0 + 22, y0 + 20, cell - 44, cell - 40);
        ctx.globalAlpha = 1;

        // Vertical Traditional Chinese neon calligraphy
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
          // Outer neon bloom pass
          ctx.shadowColor = s.border;
          ctx.shadowBlur = 22;
          ctx.fillStyle = s.text;
          ctx.fillText(ch, x0 + cell * 0.5, cy);
          // Bright glass-tube core highlight
          ctx.shadowBlur = 6;
          ctx.fillStyle = '#ffffff';
          ctx.globalAlpha = 0.55;
          ctx.fillText(ch, x0 + cell * 0.5, cy);
          ctx.globalAlpha = 1;
        });
        ctx.restore();
      });
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    this.ownedTextures.push(tex);
    return new THREE.MeshBasicMaterial({
      map: tex,
      color: new THREE.Color(1.18, 1.18, 1.18),
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: true,
    });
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
        ctx.fillRect(0, 0, 6, 256);
        ctx.fillRect(250, 0, 6, 256);
      } else {
        // Sleek urban asphalt base
        ctx.fillStyle = isHighway ? '#1e242d' : '#232933';
        ctx.fillRect(0, 0, 256, 256);
        for (let i = 0; i < 420; i++) {
          const gx = (i * 73) % 256;
          const gy = (i * 137) % 256;
          ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.032)' : 'rgba(0,0,0,0.08)';
          ctx.fillRect(gx, gy, 2, 2);
        }

        if (this.theme === 'taiwan') {
          // Taiwan RHD road markings: crisp white outer lines + double yellow center divider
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
          // HK expressways (Harcourt Rd, Connaught Rd, Lung Wo Rd): sleek white edge lines + clean dashed lanes
          ctx.fillStyle = 'rgba(235, 240, 248, 0.72)';
          ctx.fillRect(6, 0, 3, 256);
          ctx.fillRect(247, 0, 3, 256);
          ctx.fillStyle = 'rgba(242, 246, 252, 0.85)';
          for (let y = 12; y < 256; y += 64) {
            ctx.fillRect(86, y, 4, 34);
            ctx.fillRect(166, y, 4, 34);
          }
        } else {
          // HK urban streets: subtle yellow no-stopping kerb lines + clean dashed white centerline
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

    // 2. Merged Surface Road Ribbons + Clean Intersection Caps + Raised HK Sidewalks + Pedestrian Railings + Road-Clear Streetlamps
    const streetAcc = createAcc();
    const hwyAcc = createAcc();
    const junctionAcc = createAcc();
    const sidewalkAcc = createAcc();
    const railingAcc = createAcc();
    const viaductAcc = createAcc();
    const poleAcc = createAcc();
    const neonAcc = createAcc(true);
    const neonBoardAcc = createAcc();
    const treeTrunkAcc = createAcc();
    const treeCrownAcc = createAcc(true);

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
      const hw = road.width * 0.5;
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
      const hw = road.width * 0.5;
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

    // Stamp clean dark-asphalt circular junction pads flush with y=0 roads (never burying tires/feet!)
    const juncY = 0.04;
    for (const b of juncBuckets.values()) {
      if (b.roadIds.size < 2) continue;
      const cxJ = b.sumX / b.count;
      const czJ = b.sumZ / b.count;
      const rad = Math.min(14, b.maxHalfW * 1.18);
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
    }

    let lampBudget = 24;
    const chunkRoadBias = ((data.cx * 7 + data.cz * 13) & 3) * 0.0012;
    for (const { rIdx, road } of surfaceRoads) {
      const pts = road.points;
      const acc = road.isHighway ? hwyAcc : streetAcc;
      const halfW = road.width * 0.5;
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

                // Classic Hong Kong white steel pedestrian guardrails (白色馬路欄杆) along wider thoroughfares
                if (swLen >= 10 && (road.width >= 9 || road.isHighway)) {
                  const rOff = halfW + 0.55;
                  const rx0 = sx0 + nx * side * rOff;
                  const rz0 = sz0 + nz * side * rOff;
                  const rx1 = sx1 + nx * side * rOff;
                  const rz1 = sz1 + nz * side * rOff;
                  // Top & mid horizontal rails (thin 2-sided quad strip)
                  for (const rH of [swY + 0.92, swY + 0.54]) {
                    const rb = railingAcc.pos.length / 3;
                    railingAcc.pos.push(
                      rx0, rH - 0.035, rz0,
                      rx1, rH - 0.035, rz1,
                      rx1, rH + 0.035, rz1,
                      rx0, rH + 0.035, rz0
                    );
                    railingAcc.norm.push(cnx, 0, cnz, cnx, 0, cnz, cnx, 0, cnz, cnx, 0, cnz);
                    railingAcc.uv.push(0, 0, 1, 0, 1, 1, 0, 1);
                    railingAcc.idx.push(rb, rb + 1, rb + 2, rb, rb + 2, rb + 3);
                  }
                  // Vertical stanchion posts every ~4.5m
                  const postCount = Math.min(8, Math.max(2, Math.floor(swLen / 4.5)));
                  for (let pk = 0; pk <= postCount; pk++) {
                    const t = pk / postCount;
                    pushBox(
                      railingAcc,
                      rx0 + (rx1 - rx0) * t,
                      swY + 0.48,
                      rz0 + (rz1 - rz0) * t,
                      0.07,
                      0.96,
                      0.07
                    );
                  }
                }
              }
            }
          }
        }

        // Overhead Streetlamps & Lush 3D Street Trees — strictly verified clear of EVERY road & junction
        if (lampBudget > 0 && segLen >= 26 && (road.isHighway || i % 2 === 0)) {
          const midX = (x0 + x1) * 0.5;
          const midZ = (z0 + z1) * 0.5;
          for (const side of [1, -1]) {
            const mx = midX + nx * side * (halfW + 1.35);
            const mz = midZ + nz * side * (halfW + 1.35);
            if (isClearOfAllRoads(mx, mz, 1.15)) {
              lampBudget--;
              pushBox(poleAcc, mx, 0.18 + 3.8, mz, 0.22, 7.6, 0.22);
              // Cantilever arm reaching cleanly over road edge
              const armX = mx - nx * side * 1.45;
              const armZ = mz - nz * side * 1.45;
              pushBox(poleAcc, (mx + armX) * 0.5, 0.18 + 7.55, (mz + armZ) * 0.5, 0.16, 0.14, 1.9);
              pushBox(neonAcc, armX, 0.18 + 7.42, armZ, 0.65, 0.16, 0.45, [1.0, 0.88, 0.65]);

              // Plant an urban banyan/ficus street tree with granite planter box 5.5m down the sidewalk (clear of roads)
              if (!road.isHighway && segLen >= 30 && (rIdx + i) % 2 === 0) {
                const tx = mx + ux * 5.2;
                const tz = mz + uz * 5.2;
                if (isClearOfAllRoads(tx, tz, 1.45)) {
                  const trunkH = 2.7 + ((rIdx + i) % 3) * 0.4;
                  // Granite sidewalk planter curb so tree is firmly grounded
                  pushBox(poleAcc, tx, 0.18 + 0.16, tz, 1.35, 0.32, 1.35);
                  // Trunk + upper fork
                  pushBox(treeTrunkAcc, tx, 0.18 + 0.32 + trunkH * 0.5, tz, 0.34, trunkH, 0.34);
                  const shade = 0.78 + ((rIdx * 3 + i) % 4) * 0.06;
                  const darkLeaf: [number, number, number] = [0.11 * shade, 0.30 * shade, 0.15 * shade];
                  const midLeaf: [number, number, number] = [0.16 * shade, 0.40 * shade, 0.20 * shade];
                  const topLeaf: [number, number, number] = [0.22 * shade, 0.48 * shade, 0.24 * shade];
                  const baseY = 0.18 + 0.32 + trunkH;
                  // Layered asymmetric organic canopy clusters (never crude cones)
                  pushBox(treeCrownAcc, tx, baseY + 0.65, tz, 3.1, 1.15, 2.7, darkLeaf);
                  pushBox(treeCrownAcc, tx + 0.45, baseY + 1.1, tz - 0.35, 2.4, 1.15, 2.6, midLeaf);
                  pushBox(treeCrownAcc, tx - 0.42, baseY + 1.05, tz + 0.38, 2.3, 1.05, 2.2, midLeaf);
                  pushBox(treeCrownAcc, tx + 0.12, baseY + 1.75, tz - 0.1, 1.85, 0.95, 1.85, topLeaf);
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
    const railGeo = accToGeometry(railingAcc);
    if (railGeo) {
      group.add(new THREE.Mesh(railGeo, this.railingMat));
    }
    const viaductGeo = accToGeometry(viaductAcc);
    if (viaductGeo) {
      const m = new THREE.Mesh(viaductGeo, this.viaductMat);
      group.add(m);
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

    const colliderIds: string[] = [];
    let neonSignBudget = isDenseNeonDistrict ? 56 : 18;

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
        // 3m-per-floor architectural UV scale (12m = 4 floors per texture tile, integer-rounded for crisp alignment!)
        const uRepeat = Math.max(1, Math.round(edgeLen / 12));
        const vRepeat = Math.max(1, Math.round(h / 12));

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
        // Outward CCW winding matching outward normal (nx, 0, nz) — fixes inside-out back-face culled facades!
        acc.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);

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
            const ox0 = cx0 + nx * 1.35;
            const oz0 = cz0 + nz * 1.35;
            const ox1 = cx1 + nx * 1.35;
            const oz1 = cz1 + nz * 1.35;
            roofAcc.pos.push(cx0, 3.6, cz0, cx1, 3.6, cz1, ox1, 3.42, oz1, ox0, 3.42, oz0);
            roofAcc.norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
            roofAcc.uv.push(0, 0, 1, 0, 1, 1, 0, 1);
            roofAcc.idx.push(awB, awB + 2, awB + 1, awB, awB + 3, awB + 2);
          }
        }

        // Dense 3D Perpendicular Protruding Hong Kong / Mong Kok Vertical Chinese Neon Signboards (伸出式直排中文霓虹招牌)
        const stride = isDenseNeonDistrict ? 3 : 9;
        if (neonSignBudget > 0 && h >= 10 && edgeLen >= 5.5 && edgeLen <= 38 && (bi + i) % stride === 0) {
          neonSignBudget--;
          const midX = (x0 + x1) * 0.5;
          const midZ = (z0 + z1) * 0.5;
          const signY = 5.2 + ((bi * 5 + i * 3) % Math.max(3, Math.min(11, Math.floor(h - 7))));
          const proj = 1.9 + ((bi + i) % 3) * 0.45;
          // Authentic tall vertical HK signboard proportions
          const signH = 3.2 + ((bi * 3 + i) % 3) * 0.85;

          const sx0 = midX + nx * 0.42;
          const sz0 = midZ + nz * 0.42;
          const sx1 = midX + nx * (0.42 + proj);
          const sz1 = midZ + nz * (0.42 + proj);
          const sdx = dx / edgeLen;
          const sdz = dz / edgeLen;

          // Twin steel wall-mount cantilever brackets connecting building wall to sign (zero floating!)
          const brkX = (midX + sx0) * 0.5;
          const brkZ = (midZ + sz0) * 0.5;
          pushBox(poleAcc, brkX, signY + 0.35, brkZ, Math.abs(nx) * 0.6 + 0.1, 0.08, Math.abs(nz) * 0.6 + 0.1);
          pushBox(poleAcc, brkX, signY + signH - 0.35, brkZ, Math.abs(nx) * 0.6 + 0.1, 0.08, Math.abs(nz) * 0.6 + 0.1);

          // Pick deterministic cell from 4x4 Vertical HK Neon Atlas
          const tileIdx = (bi * 7 + i * 3) & 15;
          const colIdx = tileIdx % 4;
          const rowIdx = Math.floor(tileIdx / 4);
          const u0 = colIdx * 0.25 + 0.012;
          const u1 = (colIdx + 1) * 0.25 - 0.012;
          // Canvas Y=0 is top; Three.js CanvasTexture flipY=true puts row 0 at V=[0.75, 1.0]
          const v1 = 1.0 - rowIdx * 0.25 - 0.012;
          const v0 = 1.0 - (rowIdx + 1) * 0.25 + 0.012;

          const nb = neonBoardAcc.pos.length / 3;
          // Front & back faces of protruding vertical Chinese neon signboard
          neonBoardAcc.pos.push(
            sx0, signY, sz0,
            sx1, signY, sz1,
            sx1, signY + signH, sz1,
            sx0, signY + signH, sz0,
            sx1, signY, sz1,
            sx0, signY, sz0,
            sx0, signY + signH, sz0,
            sx1, signY + signH, sz1
          );
          neonBoardAcc.norm.push(
            sdx, 0, sdz, sdx, 0, sdz, sdx, 0, sdz, sdx, 0, sdz,
            -sdx, 0, -sdz, -sdx, 0, -sdz, -sdx, 0, -sdz, -sdx, 0, -sdz
          );
          neonBoardAcc.uv.push(
            u0, v0, u1, v0, u1, v1, u0, v1,
            u0, v0, u1, v0, u1, v1, u0, v1
          );
          neonBoardAcc.idx.push(
            nb, nb + 1, nb + 2, nb, nb + 2, nb + 3,
            nb + 4, nb + 5, nb + 6, nb + 4, nb + 6, nb + 7
          );
        }
      }

      // Roof cap + authentic HK/Macau/TW rooftop mechanical penthouse / water tank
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
          pushBox(roofAcc, (b.minX + b.maxX) * 0.5, h + ph * 0.5, (b.minZ + b.maxZ) * 0.5, pw, ph, pd);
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

    const poleGeo = accToGeometry(poleAcc);
    if (poleGeo) {
      group.add(new THREE.Mesh(poleGeo, this.poleMat));
    }

    const neonGeo = accToGeometry(neonAcc);
    if (neonGeo) {
      group.add(new THREE.Mesh(neonGeo, this.neonSignMat));
    }
    const neonBoardGeo = accToGeometry(neonBoardAcc);
    if (neonBoardGeo) {
      group.add(new THREE.Mesh(neonBoardGeo, this.neonBoardMat));
    }

    const trunkGeo = accToGeometry(treeTrunkAcc);
    if (trunkGeo) {
      group.add(new THREE.Mesh(trunkGeo, this.treeTrunkMat));
    }
    const crownGeo = accToGeometry(treeCrownAcc);
    if (crownGeo) {
      group.add(new THREE.Mesh(crownGeo, this.treeCrownMat));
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
    this.parentGroup.remove(this.root);
    for (const m of this.buildingMats) m.dispose();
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
    this.neonSignMat.dispose();
    this.neonBoardMat.dispose();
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

import * as THREE from 'three';
import type { CollisionWorld } from '../../physics/CollisionWorld';
import type { PBRTextureFactory } from '../../assets/PBRTextureFactory';
import { ElevationField } from '../../world/ElevationField';
import { RealHKGridStreamer, type StreamedLandmark, type StreamedRoad } from '../../world/RealHKGridStreamer';
import { LandsDLandmarkStreamer } from '../../world/LandsDLandmarkStreamer';
import { HK3DTilesStreamer, type HK3DTilesMode } from '../../world/HK3DTilesStreamer';
import type { QualityPreset } from '../../core/types';
import type { IRegionDefinition } from '../IRegionDefinition';
import {
  HK_MACAU_CCTV,
  HK_MACAU_DISTRICTS,
  HK_MACAU_ROAD_NODES,
  HK_MACAU_STORY_HOOKS,
  HK_MACAU_VEHICLE_SPAWNS,
  HK_MACAU_ZONES,
  MACAU_OFFSET_X,
  MACAU_OFFSET_Z,
} from './HKMacauData';

interface MacauBuildingSpec {
  x: number;
  z: number;
  w: number;
  h: number;
  d: number;
  style: 'macau_gold' | 'macau_colonial';
  collider?: boolean;
}

/**
 * Full 1:1 Real Hong Kong (dynamic 500m binary spatial grid streaming ALL 36,171 real
 * Transport Dept roads & 143,673 real LandsD CSDI 3D building colliders + live HKSAR
 * Open3Dhk Cesium 3D Tiles across HK Island, Kowloon, NT & Lantau) + seamless HZMB
 * connection to ALL of Macau (Peninsula, Guia Circuit, Sai Van dual-deck, Cotai, Coloane).
 */
export class HKMacauRegion implements IRegionDefinition {
  readonly id = 'hk-macau' as const;
  readonly nameZh = '香港・澳門';
  readonly nameEn = 'HONG KONG & MACAU';
  readonly driveSide = 'left' as const;
  readonly defaultCurrency = 'HKD' as const;
  readonly worldBounds = { minX: -36000, maxX: 12000, minZ: -30000, maxZ: 9000 };
  readonly elevation = new ElevationField('hk-macau');
  readonly districts = HK_MACAU_DISTRICTS;
  readonly roadNodes = HK_MACAU_ROAD_NODES;
  readonly interactiveZones = HK_MACAU_ZONES;
  readonly cctvNodes = HK_MACAU_CCTV;
  readonly vehicleSpawns = HK_MACAU_VEHICLE_SPAWNS;
  readonly storyHooks = HK_MACAU_STORY_HOOKS;
  readonly defaultSpawn = { x: 242, y: 0, z: 29 }; // Real Connaught Rd Central / Statue Sq

  private textures: PBRTextureFactory;
  private hkStreamer: RealHKGridStreamer | null = null;
  private macauStreamer: RealHKGridStreamer | null = null;
  private landsdLandmarks: LandsDLandmarkStreamer | null = null;
  private hk3dTiles: HK3DTilesStreamer | null = null;
  private proceduralPropsGroup: THREE.Group | null = null;
  private waterMesh: THREE.Mesh | null = null;
  private macauGroup: THREE.Group | null = null;
  private saiVanUpperBarrier: THREE.Mesh | null = null;
  private fountainParticles: THREE.Points | null = null;
  private beaconInst: THREE.InstancedMesh | null = null;
  private tramMesh: THREE.Group | null = null;
  private ferryMesh: THREE.Group | null = null;
  private tramProgress = 0;
  private ferryProgress = 0;

  constructor(textures: PBRTextureFactory) {
    this.textures = textures;
  }

  getTramPosition(): THREE.Vector3 {
    return this.tramMesh ? this.tramMesh.position.clone() : new THREE.Vector3(220, 0, 100);
  }

  getFerryPosition(): THREE.Vector3 {
    return this.ferryMesh ? this.ferryMesh.position.clone() : new THREE.Vector3(750, -2.5, -820);
  }

  build(sceneRoot: THREE.Group, collisions: CollisionWorld): void {
    this.buildDynamicHarbourWater(sceneRoot);

    // 1. 1:1 Real Hong Kong Open-Data Spatial Grid Streamer (LandsD CSDI + Transport Dept)
    this.hkStreamer = new RealHKGridStreamer(sceneRoot, collisions, this.textures, './hk-grid', 'hk');
    void this.hkStreamer.init();

    // 1b. Official HKSAR LandsD Local Photo-Textured 3D GLB Fallback (used when offline or 3D Tiles = off)
    this.landsdLandmarks = new LandsDLandmarkStreamer(sceneRoot, collisions, (boxes) => {
      this.hkStreamer?.setExclusionRects(boxes);
    });
    void this.landsdLandmarks.init();

    // 1c. Live Official HKSAR Open3Dhk Full-Territory Photorealistic Cesium 3D Tiles (Google Earth class!)
    this.hk3dTiles = new HK3DTilesStreamer((live, mode) => {
      const isPhotoMesh = live && mode === 'photomesh';
      // In F2 Photomesh mode: hide ALL fake procedural roads/sidewalks/lamps/walls so ONLY real
      // aerial-scanned streets, buildings, trees & Victoria Peak show — while keeping 100% of
      // building colliders, real street names & minimap active!
      this.hkStreamer?.setHideAllVisuals(isPhotoMesh);
      this.hkStreamer?.setSuppressBuildingMeshes(live);
      this.landsdLandmarks?.setVisible(!live);
      if (this.proceduralPropsGroup) {
        this.proceduralPropsGroup.visible = !isPhotoMesh;
      }
    });
    sceneRoot.add(this.hk3dTiles.root);

    // 2. 1:1 Real Macau OpenStreetMap Spatial Grid Streamer (Peninsula, Guia, Taipa, Cotai, Coloane)
    this.macauStreamer = new RealHKGridStreamer(sceneRoot, collisions, this.textures, './macau-grid', 'macau');
    void this.macauStreamer.init();

    // 3. Macau Hero Landmarks (Ruins of St. Paul's, Macau Tower, Lotus Casino, HZMB & Sai Van Dual-Deck)
    this.buildMacauTerritory(sceneRoot, collisions);

    // 4. Physical 3D Hong Kong MTR Station Entrance Kiosks + Iconic Central BOC X-Bracing Spire
    this.proceduralPropsGroup = new THREE.Group();
    this.proceduralPropsGroup.name = 'HK_ProceduralProps';
    sceneRoot.add(this.proceduralPropsGroup);
    this.buildMTREntrancesAndHeroSpire(this.proceduralPropsGroup);

    // 5. Iconic slow-stealth HK Tram & Star Ferry + Subtle Curb Zone Markers
    this.buildSlowStealthTransit(sceneRoot);
    this.buildZoneMarkers(sceneRoot);
  }

  init3DTiles(renderer: THREE.WebGLRenderer, camera: THREE.Camera, quality: QualityPreset): void {
    this.hk3dTiles?.initRenderer(renderer, camera, quality);
  }

  update3DTiles(playerX: number, camera: THREE.Camera, renderer: THREE.WebGLRenderer): void {
    this.hk3dTiles?.update(playerX, camera, renderer);
  }

  set3DTilesMode(mode: HK3DTilesMode): void {
    this.hk3dTiles?.setMode(mode);
  }

  set3DTilesDaylight(day01: number): void {
    this.hk3dTiles?.setDaylightFactor(day01);
  }

  samplePhotomeshGroundY(x: number, z: number, refY: number): number | null {
    return this.hk3dTiles?.sampleGroundHeight(x, z, refY) ?? null;
  }

  get3DTilesMode(): HK3DTilesMode {
    return this.hk3dTiles?.getMode() ?? 'off';
  }

  is3DTilesLive(): boolean {
    return this.hk3dTiles?.isLive() ?? false;
  }

  get3DTilesLoadedCount(): number {
    return this.hk3dTiles?.getLoadedTileCount() ?? 0;
  }

  streamAround(playerX: number, playerZ: number): void {
    if (this.waterMesh) {
      const snapX = Math.round(playerX / 400) * 400;
      const snapZ = Math.round(playerZ / 400) * 400;
      const isPhotoMesh = this.hk3dTiles?.isLive() && this.hk3dTiles.getMode() === 'photomesh';
      this.waterMesh.position.set(snapX, isPhotoMesh ? -5.8 : -3.2, snapZ);
    }

    const inMacauArea = playerX < MACAU_OFFSET_X + 3600;
    if (this.macauGroup) {
      this.macauGroup.visible = inMacauArea;
    }

    if (inMacauArea) {
      this.macauStreamer?.update(playerX, playerZ);
    } else {
      this.hkStreamer?.update(playerX, playerZ);
      if (!this.hk3dTiles?.isLive()) {
        this.landsdLandmarks?.update(playerX, playerZ);
      }
    }
  }

  setStreamQualityRadius(radius: number, quality?: QualityPreset): void {
    this.hkStreamer?.setStreamRadius(radius);
    this.macauStreamer?.setStreamRadius(radius);
    this.landsdLandmarks?.setQualityCap(radius <= 1 ? 14 : 28);
    if (quality) {
      this.hk3dTiles?.setQuality(quality);
    }
  }

  getNearestStreet(x: number, z: number): { nameZh: string; nameEn: string } | null {
    if (x < MACAU_OFFSET_X + 3600) {
      return this.macauStreamer?.getNearestStreet(x, z) ?? null;
    }
    return this.hkStreamer?.getNearestStreet(x, z) ?? null;
  }

  getNearestLandmark(x: number, z: number): StreamedLandmark | null {
    if (x < MACAU_OFFSET_X + 3600) {
      return this.macauStreamer?.getNearestLandmark(x, z) ?? null;
    }
    return this.hkStreamer?.getNearestLandmark(x, z) ?? null;
  }

  getNearbyRealRoads(x: number, z: number): StreamedRoad[] {
    if (x < MACAU_OFFSET_X + 3600) {
      return this.macauStreamer?.getNearbyRoads(x, z) ?? [];
    }
    return this.hkStreamer?.getNearbyRoads(x, z) ?? [];
  }

  getStreamStats() {
    return (
      this.hkStreamer?.getStats() ?? {
        loadedChunks: 0,
        totalChunks: 0,
        loadedBuildings: 0,
        totalBuildings: 0,
        totalRoads: 0,
      }
    );
  }

  private buildDynamicHarbourWater(root: THREE.Group): void {
    const waterGeo = new THREE.PlaneGeometry(14000, 14000, 1, 1);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uDeepColor: { value: new THREE.Color('#071826') },
        uShallowColor: { value: new THREE.Color('#0e324a') },
        uGlowA: { value: new THREE.Color('#24d8ff') },
        uGlowB: { value: new THREE.Color('#ffb84d') },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uDeepColor;
        uniform vec3 uShallowColor;
        uniform vec3 uGlowA;
        uniform vec3 uGlowB;
        varying vec3 vWorldPos;
        void main() {
          vec2 p = vWorldPos.xz * 0.055;
          float w1 = sin(p.x * 1.6 + uTime * 1.5) * cos(p.y * 1.9 - uTime * 1.2);
          float w2 = sin(p.x * 3.8 - p.y * 2.7 + uTime * 2.4) * 0.5;
          float ripple = clamp((w1 + w2) * 0.5 + 0.5, 0.0, 1.0);
          vec3 base = mix(uDeepColor, uShallowColor, ripple * 0.65);
          float glintA = pow(max(0.0, sin(p.x * 5.2 + uTime * 2.1) * cos(p.y * 6.4 - uTime * 1.7)), 6.0);
          float glintB = pow(max(0.0, cos(p.x * 4.1 - uTime * 1.6) * sin(p.y * 5.5 + uTime * 2.2)), 7.0);
          vec3 col = base + uGlowA * glintA * 0.45 + uGlowB * glintB * 0.55;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.waterMesh = new THREE.Mesh(waterGeo, waterMat);
    this.waterMesh.position.set(0, -3.2, 0);
    root.add(this.waterMesh);
  }

  /**
   * Builds ALL of Macau (Peninsula, Guia Circuit, Sai Van Dual-Deck Bridge, Taipa/Cotai Strip,
   * Coloane Shipyard & HZMB west bridge deck) cleanly offset west of Chek Lap Kok Airport.
   */
  private buildMacauTerritory(root: THREE.Group, collisions: CollisionWorld): void {
    const mGroup = new THREE.Group();
    mGroup.name = 'MacauTerritoryGroup';
    root.add(mGroup);
    this.macauGroup = mGroup;

    const ox = MACAU_OFFSET_X;
    const oz = MACAU_OFFSET_Z;

    const concreteMat = new THREE.MeshStandardMaterial({ color: '#2d3138', roughness: 0.85, metalness: 0.08 });
    const greenHillMat = new THREE.MeshStandardMaterial({ color: '#25382a', roughness: 0.92, metalness: 0.02 });
    const macauCobble = this.textures.getRoadMaterial('macau_cobble');
    const hkRoad = this.textures.getRoadMaterial('hk_asphalt');
    const steelMat = new THREE.MeshStandardMaterial({ color: '#aeb8c6', metalness: 0.72, roughness: 0.32 });

    const addSlab = (lx: number, lz: number, w: number, d: number, mat: THREE.Material, y = -1.6) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 3.2, d), mat);
      m.position.set(ox + lx, y, oz + lz);
      m.receiveShadow = true;
      mGroup.add(m);
    };

    // Peninsula, Taipa/Cotai, Coloane landmasses
    addSlab(-1655, -135, 650, 620, concreteMat);
    addSlab(-1655, 520, 650, 430, concreteMat);
    addSlab(-1655, 930, 640, 390, greenHillMat, -1.7);
    addSlab(-1655, 910, 460, 260, concreteMat);

    const addRoad = (x1: number, z1: number, x2: number, z2: number, width: number, mat: THREE.Material) => {
      const dx = x2 - x1;
      const dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      const geo = new THREE.PlaneGeometry(width, len);
      geo.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(ox + (x1 + x2) / 2, 0.06, oz + (z1 + z2) / 2);
      m.rotation.y = Math.atan2(dx, dz);
      m.receiveShadow = true;
      mGroup.add(m);
    };

    // Macau Peninsula cobblestone arterials, Guia Circuit, Cotai Strip & Coloane
    addRoad(-1920, -120, -1360, -120, 18, macauCobble);
    addRoad(-1640, -380, -1640, 140, 20, macauCobble);
    addRoad(-1360, 100, -1640, 130, 18, hkRoad);
    addRoad(-1640, -260, -1450, -260, 14, macauCobble);
    addRoad(-1450, -260, -1450, -70, 14, macauCobble);
    addRoad(-1450, -70, -1640, -70, 14, macauCobble);
    addRoad(-1900, 540, -1380, 540, 24, hkRoad);
    addRoad(-1640, 340, -1640, 960, 22, hkRoad);

    // HZMB West Bridge & Sai Van Dual-Deck Bridge (Instanced)
    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    const dummy = new THREE.Object3D();
    const bridgeMats: THREE.Matrix4[] = [];
    const lowerMats: THREE.Matrix4[] = [];

    for (let i = 0; i < 36; i++) {
      const lx1 = -1350 + i * 29;
      const lx2 = lx1 + 30;
      const wx1 = ox + lx1;
      const wx2 = ox + lx2;
      const z1 = ElevationField.getHzmbCenterZ(wx1);
      const z2 = ElevationField.getHzmbCenterZ(wx2);
      const y1 = this.elevation.sample(wx1, z1).y;
      const y2 = this.elevation.sample(wx2, z2).y;
      const dx = wx2 - wx1;
      const dz = z2 - z1;
      const len = Math.hypot(dx, dz) + 0.6;
      dummy.position.set((wx1 + wx2) / 2, (y1 + y2) / 2 - 0.5, (z1 + z2) / 2);
      dummy.rotation.set(0, Math.atan2(dx, dz), 0);
      dummy.scale.set(22, 1.2, len);
      dummy.updateMatrix();
      bridgeMats.push(dummy.matrix.clone());
    }

    for (let i = 0; i < 16; i++) {
      const z1 = oz + 135 + i * 13.5;
      const z2 = z1 + 14;
      const yUp = this.elevation.sample(ox - 1640, (z1 + z2) / 2, 'clear').y;
      const yLow = this.elevation.sample(ox - 1640, (z1 + z2) / 2, 'typhoon_t8').y;
      dummy.position.set(ox - 1640, yUp - 0.4, (z1 + z2) / 2);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(20, 1.0, 14.5);
      dummy.updateMatrix();
      bridgeMats.push(dummy.matrix.clone());

      dummy.position.set(ox - 1640, yLow - 0.4, (z1 + z2) / 2);
      dummy.scale.set(16, 1.0, 14.5);
      dummy.updateMatrix();
      lowerMats.push(dummy.matrix.clone());
    }

    const bInst = new THREE.InstancedMesh(unitBox, hkRoad, bridgeMats.length);
    bridgeMats.forEach((m, i) => bInst.setMatrixAt(i, m));
    bInst.instanceMatrix.needsUpdate = true;
    mGroup.add(bInst);

    const lInst = new THREE.InstancedMesh(unitBox, steelMat, lowerMats.length);
    lowerMats.forEach((m, i) => lInst.setMatrixAt(i, m));
    lInst.instanceMatrix.needsUpdate = true;
    mGroup.add(lInst);

    // Sai Van T8 Upper Deck Barrier
    const barrierMat = new THREE.MeshStandardMaterial({ color: '#ff3b30', emissive: '#ff1e00', emissiveIntensity: 0.7 });
    this.saiVanUpperBarrier = new THREE.Mesh(new THREE.BoxGeometry(20, 3.2, 2.2), barrierMat);
    this.saiVanUpperBarrier.position.set(ox - 1640, 12, oz + 165);
    this.saiVanUpperBarrier.visible = false;
    mGroup.add(this.saiVanUpperBarrier);

    // Macau Peninsula & Cotai Instanced Urban Buildings
    const specs: MacauBuildingSpec[] = [];
    for (let x = -1940; x <= -1380; x += 62) {
      for (let z = -390; z <= 130; z += 56) {
        if (Math.abs(x - -1640) < 28 || Math.abs(z - -120) < 24) continue;
        if (Math.abs(x - -1600) < 55 && Math.abs(z - 45) < 55) continue;
        specs.push({ x: ox + x, z: oz + z, w: 32, h: 16 + Math.abs((x * 11 + z * 5) % 24), d: 28, style: 'macau_colonial', collider: true });
      }
    }
    for (let x = -1920; x <= -1380; x += 82) {
      for (let z = 370; z <= 690; z += 74) {
        if (Math.abs(x - -1640) < 34 || Math.abs(z - 540) < 30) continue;
        specs.push({ x: ox + x, z: oz + z, w: 54, h: 52 + Math.abs((x * 13) % 58), d: 44, style: 'macau_gold', collider: true });
      }
    }

    const byStyle: Record<'macau_gold' | 'macau_colonial', MacauBuildingSpec[]> = {
      macau_gold: [],
      macau_colonial: [],
    };
    specs.forEach((s, idx) => {
      byStyle[s.style].push(s);
      if (s.collider) {
        collisions.addBox({
          id: `mo_bldg_${idx}`,
          minX: s.x - s.w / 2,
          maxX: s.x + s.w / 2,
          minY: 0,
          maxY: s.h,
          minZ: s.z - s.d / 2,
          maxZ: s.z + s.d / 2,
          tag: 'building',
        });
      }
    });

    (['macau_gold', 'macau_colonial'] as const).forEach((st) => {
      const list = byStyle[st];
      if (!list.length) return;
      const inst = new THREE.InstancedMesh(unitBox, this.textures.getFacadeMaterial(st), list.length);
      list.forEach((b, i) => {
        dummy.position.set(b.x, b.h / 2, b.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(b.w, b.h, b.d);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      });
      inst.instanceMatrix.needsUpdate = true;
      mGroup.add(inst);
    });

    // Hero Macau Landmarks: New Lisboa Lotus Casino, Ruins of St. Paul's, Macau Tower & 3 Feng Shui Lions
    const goldMat = new THREE.MeshStandardMaterial({ color: '#d8aa46', metalness: 0.85, roughness: 0.22, emissive: '#593b08', emissiveIntensity: 0.45 });
    const lotusDome = new THREE.Mesh(new THREE.SphereGeometry(22, 16, 12), goldMat);
    lotusDome.position.set(ox - 1600, 14, oz + 45);
    mGroup.add(lotusDome);
    const lotusTower = new THREE.Mesh(new THREE.ConeGeometry(20, 118, 8), goldMat);
    lotusTower.position.set(ox - 1600, 74, oz + 45);
    mGroup.add(lotusTower);

    // Ruins of St. Paul's Facade
    const stoneMat = new THREE.MeshStandardMaterial({ color: '#c8b89b', roughness: 0.85 });
    const facade = new THREE.Mesh(new THREE.BoxGeometry(26, 28, 3.2), stoneMat);
    facade.position.set(ox - 1615, 14, oz - 235);
    mGroup.add(facade);

    // Macau Tower needle
    const towerMat = new THREE.MeshStandardMaterial({ color: '#9aa4b2', metalness: 0.65, roughness: 0.3 });
    const towerShaft = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 5.4, 155, 12), towerMat);
    towerShaft.position.set(ox - 1580, 77.5, oz + 120);
    mGroup.add(towerShaft);
    const obsDeck = new THREE.Mesh(new THREE.CylinderGeometry(14, 11, 12, 16), goldMat);
    obsDeck.position.set(ox - 1580, 120, oz + 120);
    mGroup.add(obsDeck);

    // 3 Feng Shui Stone Lions
    const lionGeo = new THREE.BoxGeometry(2.4, 3.0, 3.4);
    const lionMat = new THREE.MeshStandardMaterial({ color: '#c83e3e', roughness: 0.55 });
    for (const [lx, lz] of [[-1665, -145], [-1725, -75], [-1615, -220]]) {
      const lm = new THREE.Mesh(lionGeo, lionMat);
      lm.position.set(ox + lx, 1.5, oz + lz);
      mGroup.add(lm);
    }

    // Macau Fountain Shimmer
    const fpCount = 90;
    const fpPos = new Float32Array(fpCount * 3);
    for (let i = 0; i < fpCount; i++) {
      const a = (i / fpCount) * Math.PI * 2;
      const r = 6 + (i % 7) * 1.4;
      fpPos[i * 3] = Math.cos(a) * r;
      fpPos[i * 3 + 1] = 1 + (i % 5) * 1.8;
      fpPos[i * 3 + 2] = Math.sin(a) * r;
    }
    const fpGeo = new THREE.BufferGeometry();
    fpGeo.setAttribute('position', new THREE.BufferAttribute(fpPos, 3));
    this.fountainParticles = new THREE.Points(
      fpGeo,
      new THREE.PointsMaterial({ color: '#7ce8ff', size: 0.85, transparent: true, opacity: 0.78 })
    );
    this.fountainParticles.position.set(ox - 1600, 0.5, oz + 45);
    mGroup.add(this.fountainParticles);
  }

  private buildMTREntrancesAndHeroSpire(root: THREE.Group): void {
    // Physical 3D Hong Kong MTR Station Entrance Kiosks (batched into 3 draw calls total!)
    const mtrZones = this.interactiveZones.filter((z) => z.kind === 'mtr');
    const canopyGeo = new THREE.BoxGeometry(8.5, 1.1, 4.4);
    const glassGeo = new THREE.BoxGeometry(7.8, 3.2, 3.8);
    const fasciaGeo = new THREE.BoxGeometry(8.7, 0.52, 4.55);

    const canopyMat = new THREE.MeshStandardMaterial({ color: '#c8d2de', metalness: 0.72, roughness: 0.28 });
    const glassMat = new THREE.MeshStandardMaterial({
      color: '#1b3048',
      roughness: 0.16,
      metalness: 0.35,
      transparent: true,
      opacity: 0.72,
    });
    const fasciaMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      emissive: '#e2231a',
      emissiveIntensity: 1.45,
      roughness: 0.25,
    });

    const canopyInst = new THREE.InstancedMesh(canopyGeo, canopyMat, mtrZones.length);
    const glassInst = new THREE.InstancedMesh(glassGeo, glassMat, mtrZones.length);
    const fasciaInst = new THREE.InstancedMesh(fasciaGeo, fasciaMat, mtrZones.length);
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    mtrZones.forEach((z, idx) => {
      // Offset kiosk slightly beside the road curb so it never blocks cars!
      const kx = z.x + 8.5;
      const kz = z.z + 6.5;
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);

      dummy.position.set(kx, 1.6, kz);
      dummy.updateMatrix();
      glassInst.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(kx, 3.65, kz);
      dummy.updateMatrix();
      canopyInst.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(kx, 3.95, kz);
      dummy.updateMatrix();
      fasciaInst.setMatrixAt(idx, dummy.matrix);

      const lineHex = z.id.includes('shatin')
        ? '#53b7e8'
        : z.id.includes('tuenmun') || z.id.includes('yuenlong')
          ? '#923011'
          : z.id.includes('airport')
            ? '#00888a'
            : z.id.includes('hzmb')
              ? '#f7941d'
              : '#e2231a';
      col.set(lineHex);
      fasciaInst.setColorAt(idx, col);
    });
    canopyInst.instanceMatrix.needsUpdate = true;
    glassInst.instanceMatrix.needsUpdate = true;
    fasciaInst.instanceMatrix.needsUpdate = true;
    if (fasciaInst.instanceColor) fasciaInst.instanceColor.needsUpdate = true;
    root.add(canopyInst, glassInst, fasciaInst);

    // Iconic glowing twin rooftop antennas atop Bank of China Tower (190, 303m, 300)
    const spireMat = new THREE.MeshStandardMaterial({
      color: '#dce8f6',
      emissive: '#78d4ff',
      emissiveIntensity: 1.5,
      metalness: 0.7,
      roughness: 0.25,
    });
    for (const ox of [-7, 7]) {
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.9, 64, 8), spireMat);
      mast.position.set(190 + ox, 335, 300);
      root.add(mast);
    }
  }

  private buildSlowStealthTransit(root: THREE.Group): void {
    // Double-decker HK Tram ("叮叮") gliding along real Des Voeux Rd Central / Chater Rd corridor
    const tram = new THREE.Group();
    const greenMat = new THREE.MeshStandardMaterial({ color: '#145a38', roughness: 0.35, metalness: 0.4 });
    const creamMat = new THREE.MeshStandardMaterial({ color: '#f3ebd8', roughness: 0.4 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(2.1, 4.3, 8.8), greenMat);
    body.position.y = 2.2;
    tram.add(body);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.14, 0.85, 8.84), creamMat);
    stripe.position.y = 2.4;
    tram.add(stripe);
    tram.position.set(186, 0, 101);
    tram.rotation.y = Math.PI / 2;
    root.add(tram);
    this.tramMesh = tram;

    // Star Ferry gliding across real Victoria Harbour (Central Piers Z=-360 <-> TST Z=-1340)
    const ferry = new THREE.Group();
    const hull = new THREE.Mesh(new THREE.BoxGeometry(6.5, 2.2, 18), greenMat);
    hull.position.y = 1.0;
    ferry.add(hull);
    const upper = new THREE.Mesh(new THREE.BoxGeometry(6.2, 2.6, 15), creamMat);
    upper.position.y = 3.4;
    ferry.add(upper);
    ferry.position.set(750, -2.5, -820);
    root.add(ferry);
    this.ferryMesh = ferry;
  }

  private buildZoneMarkers(root: THREE.Group): void {
    const ringGeo = new THREE.RingGeometry(0.85, 1.18, 20);
    ringGeo.rotateX(-Math.PI / 2);

    const colorByKind: Record<string, string> = {
      mtr: '#29b6f6',
      m_burger: '#ffca28',
      chungking: '#ff8a65',
      garage: '#66bb6a',
      gas_illicit: '#ff5252',
      gas_legit: '#4dd0e1',
      mission_start: '#ffd54f',
      airport_gate: '#42a5f5',
      fengshui_lion: '#ff3d57',
      fight_club: '#ff7043',
      money_changer: '#ffd740',
      casino_boat: '#f5b041',
      apliu_tech: '#26c6da',
    };

    const mat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    });
    const inst = new THREE.InstancedMesh(ringGeo, mat, this.interactiveZones.length);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    this.interactiveZones.forEach((z, idx) => {
      const y = z.y !== 0 ? z.y : this.elevation.sample(z.x, z.z).y;
      dummy.position.set(z.x, y + 0.22, z.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
      color.set(colorByKind[z.kind] ?? '#e0e6ed');
      inst.setColorAt(idx, color);
    });
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    root.add(inst);
    this.beaconInst = inst;
  }

  update(dt: number, elapsed: number, typhoonT8: boolean): void {
    if (this.waterMesh && this.waterMesh.material instanceof THREE.ShaderMaterial) {
      this.waterMesh.material.uniforms.uTime.value = elapsed;
    }
    if (this.saiVanUpperBarrier) {
      this.saiVanUpperBarrier.visible = typhoonT8;
    }

    if (this.tramMesh) {
      this.tramProgress = (this.tramProgress + dt * 0.015) % 2;
      const t = this.tramProgress <= 1 ? this.tramProgress : 2 - this.tramProgress;
      this.tramMesh.position.x = 60 + t * 480;
    }

    if (this.ferryMesh) {
      this.ferryProgress = (this.ferryProgress + dt * 0.014) % 2;
      const t = this.ferryProgress <= 1 ? this.ferryProgress : 2 - this.ferryProgress;
      this.ferryMesh.position.z = -1320 + t * 940;
      this.ferryMesh.position.y = -2.5 + Math.sin(elapsed * 2.2) * 0.18;
    }

    if (this.fountainParticles) {
      this.fountainParticles.rotation.y = elapsed * 0.65;
    }
    if (this.beaconInst) {
      (this.beaconInst.material as THREE.MeshBasicMaterial).opacity =
        0.58 + Math.sin(elapsed * 3.5) * 0.22;
    }
  }

  getDistrictAt(x: number, z: number) {
    for (const d of this.districts) {
      if (x >= d.minX && x <= d.maxX && z >= d.minZ && z <= d.maxZ) {
        return d;
      }
    }
    return this.districts[0];
  }

  dispose(): void {
    this.hkStreamer?.dispose();
    this.hkStreamer = null;
    this.landsdLandmarks?.dispose();
    this.landsdLandmarks = null;
    this.hk3dTiles?.dispose();
    this.hk3dTiles = null;
    this.proceduralPropsGroup = null;
    this.macauStreamer?.dispose();
    this.macauStreamer = null;
    this.waterMesh = null;
    this.macauGroup = null;
    this.saiVanUpperBarrier = null;
    this.fountainParticles = null;
    this.beaconInst = null;
    this.tramMesh = null;
    this.ferryMesh = null;
  }
}

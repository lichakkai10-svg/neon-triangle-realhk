import * as THREE from 'three';
import type { CollisionWorld } from '../../physics/CollisionWorld';
import type { PBRTextureFactory } from '../../assets/PBRTextureFactory';
import { ElevationField } from '../../world/ElevationField';
import { RealHKGridStreamer, type StreamedLandmark, type StreamedRoad } from '../../world/RealHKGridStreamer';
import { LandsDLandmarkStreamer } from '../../world/LandsDLandmarkStreamer';
import { HK3DTilesStreamer, type HK3DTilesMode } from '../../world/HK3DTilesStreamer';
import type { QualityPreset } from '../../core/types';
import type {
  IRegionDefinition,
  RegionPreloadResult,
  RegionVisualDiagnostics,
} from '../IRegionDefinition';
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
  private skylineGlowMats: Array<{ mat: THREE.MeshBasicMaterial; baseColor: THREE.Color }> = [];
  private centerCrownMat: THREE.MeshBasicMaterial | null = null;
  private skylineNightFactor = 1.0;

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

    // 1b. Official HKSAR LandsD High-Detail Photo-Textured 3D GLB Landmarks (per-building replacement only after load)
    this.landsdLandmarks = new LandsDLandmarkStreamer(sceneRoot, collisions, (boxes) => {
      this.hkStreamer?.setExclusionRects(boxes);
    });
    void this.landsdLandmarks.init();

    // 1c. Live Official HKSAR Open3Dhk Full-Territory Cesium 3D Tiles (Hybrid Street + Skyline Mode)
    this.hk3dTiles = new HK3DTilesStreamer((live) => {
      // Hybrid Street-Level Mode: NEVER hide crisp local procedural buildings or high-detail GLBs
      // in the street-level near zone (0m–90m). When refined 3D Tiles skyline (> 90m) is live,
      // smoothly hand off local procedural buildings past 94m to 3D Tiles skyline with zero z-fighting!
      this.hkStreamer?.setHideAllVisuals(false);
      this.hkStreamer?.setSuppressBuildingMeshes(false);
      this.hkStreamer?.setNearOnlyMaxRadius(live ? HK3DTilesStreamer.HYBRID_NEAR_RADIUS + 4.0 : 99999.0);
      this.landsdLandmarks?.setVisible(true);
      if (this.proceduralPropsGroup) {
        this.proceduralPropsGroup.visible = true;
      }
    });
    sceneRoot.add(this.hk3dTiles.root);

    // 2. 1:1 Real Macau OpenStreetMap Spatial Grid Streamer (Peninsula, Guia, Taipa, Cotai, Coloane)
    this.macauStreamer = new RealHKGridStreamer(sceneRoot, collisions, this.textures, './macau-grid', 'macau');
    this.macauStreamer.setExclusionRects([
      { minX: MACAU_OFFSET_X - 1630, maxX: MACAU_OFFSET_X - 1570, minZ: MACAU_OFFSET_Z + 15, maxZ: MACAU_OFFSET_Z + 75 }, // Lotus Casino
      { minX: MACAU_OFFSET_X - 1635, maxX: MACAU_OFFSET_X - 1595, minZ: MACAU_OFFSET_Z - 252, maxZ: MACAU_OFFSET_Z - 218 }, // Ruins of St. Paul's
      { minX: MACAU_OFFSET_X - 1600, maxX: MACAU_OFFSET_X - 1560, minZ: MACAU_OFFSET_Z + 100, maxZ: MACAU_OFFSET_Z + 140 }, // Macau Tower
    ]);
    void this.macauStreamer.init();

    // 3. Macau Hero Landmarks (Ruins of St. Paul's, Macau Tower, Lotus Casino, HZMB & Sai Van Dual-Deck)
    this.buildMacauTerritory(sceneRoot);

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

  update3DTiles(
    playerX: number,
    camera: THREE.Camera,
    renderer: THREE.WebGLRenderer,
    playerY = 0,
    playerZ = 0
  ): void {
    this.hk3dTiles?.update(playerX, camera, renderer, playerY, playerZ);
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

  get3DTilesFailedReason(): string | null {
    return this.hk3dTiles?.getFailedReason() ?? null;
  }

  ensureLocalBuildingsFallbackVisible(): void {
    this.hkStreamer?.setHideAllVisuals(false);
    this.hkStreamer?.setSuppressBuildingMeshes(false);
    this.macauStreamer?.setHideAllVisuals(false);
    this.macauStreamer?.setSuppressBuildingMeshes(false);
    if (!this.hk3dTiles?.isLive()) {
      this.hkStreamer?.setNearOnlyMaxRadius(99999.0);
    }
    this.landsdLandmarks?.setVisible(true);
  }

  getVisualDiagnostics(): RegionVisualDiagnostics {
    const tilesDiag = this.hk3dTiles?.getDiagnostics() ?? {
      nearFineCount: 0,
      totalCount: 0,
      skylineReady: false,
      mode: 'off' as HK3DTilesMode,
    };
    const glbDiag = this.landsdLandmarks?.getDiagnostics() ?? {
      loaded: 0,
      queued: 0,
      pendingIds: [],
    };
    const localOn = Boolean(this.hkStreamer?.isLocalBuildingsVisible() ?? true);
    return {
      localBldgOn: localOn,
      tilesNearFine: tilesDiag.nearFineCount,
      tilesTotal: tilesDiag.totalCount,
      glbLoaded: glbDiag.loaded,
      glbQueued: glbDiag.queued,
    };
  }

  applyEnvironmentTuning(roadRoughness: number, wetReflect: number, nightFactor: number): void {
    this.hkStreamer?.applyEnvironmentTuning(roadRoughness, wetReflect, nightFactor);
    this.macauStreamer?.applyEnvironmentTuning(roadRoughness, wetReflect, nightFactor);
    this.landsdLandmarks?.setNightFactor(nightFactor);
    this.skylineNightFactor = nightFactor;
    const boost = 0.25 + nightFactor * 1.15;
    for (const item of this.skylineGlowMats) {
      item.mat.color.copy(item.baseColor).multiplyScalar(boost);
      item.mat.opacity = 0.22 + nightFactor * 0.78;
    }
    if (this.waterMesh && this.waterMesh.material instanceof THREE.ShaderMaterial) {
      const u = this.waterMesh.material.uniforms;
      if (nightFactor > 0.5) {
        u.uDeepColor.value.set('#050d1a');
        u.uShallowColor.value.set('#0b2038');
        u.uGlowA.value.set('#22e4ff');
        u.uGlowB.value.set('#ff4d94');
      } else {
        u.uDeepColor.value.set('#0b2f4d');
        u.uShallowColor.value.set('#18557c');
        u.uGlowA.value.set('#80d4ff');
        u.uGlowB.value.set('#ffe2a8');
      }
    }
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
      this.macauStreamer?.setLocalPlayerPos(playerX, playerZ);
      this.macauStreamer?.update(playerX, playerZ);
    } else {
      this.hkStreamer?.setLocalPlayerPos(playerX, playerZ);
      this.hkStreamer?.update(playerX, playerZ);
      // Always allow high-detail LandsD GLB landmarks to enhance near-field street view
      this.landsdLandmarks?.update(playerX, playerZ);
    }
  }

  async preloadArea(
    playerX: number,
    playerZ: number,
    onProgress?: (loaded: number, total: number) => void,
    timeoutMs = 6500
  ): Promise<RegionPreloadResult> {
    const deadline = Date.now() + timeoutMs;
    const inMacauArea = playerX < MACAU_OFFSET_X + 3600;
    if (this.macauGroup) {
      this.macauGroup.visible = inMacauArea;
    }
    const streamer = inMacauArea ? this.macauStreamer : this.hkStreamer;
    if (!streamer) {
      onProgress?.(1, 1);
      return {
        loadedChunks: 0,
        totalChunks: 0,
        pendingChunks: [],
        glbLoaded: 0,
        glbQueued: 0,
        pendingGlbs: [],
        timedOut: false,
      };
    }

    // 1. Preload surrounding chunks AND priority 220m real LandsD photo-textured GLBs concurrently
    const glbBudgetMs = Math.min(3400, Math.floor(timeoutMs * 0.62));
    const [gridRes, glbRes] = await Promise.all([
      streamer.preloadArea(playerX, playerZ, onProgress, timeoutMs),
      !inMacauArea && this.landsdLandmarks
        ? this.landsdLandmarks.preloadNear(playerX, playerZ, 220, glbBudgetMs)
        : Promise.resolve({ loaded: 0, queued: 0, pendingIds: [] as string[], timedOut: false }),
    ]);

    // 2. If any GLB loaded and added per-building exclusion rects, immediately ensure overlapping spawn chunks are rebuilt
    let finalGridRes = gridRes;
    const remainingMs = deadline - Date.now();
    if (!inMacauArea && glbRes.loaded > 0 && remainingMs > 250) {
      finalGridRes = await streamer.preloadArea(playerX, playerZ, onProgress, remainingMs);
    }

    // Guarantee local buildings remain visible (zero holes / zero coarse-blob fallback)
    this.ensureLocalBuildingsFallbackVisible();

    return {
      loadedChunks: finalGridRes.loaded,
      totalChunks: finalGridRes.total,
      pendingChunks: finalGridRes.pendingKeys,
      glbLoaded: glbRes.loaded,
      glbQueued: glbRes.queued,
      pendingGlbs: glbRes.pendingIds,
      timedOut: finalGridRes.timedOut || glbRes.timedOut,
    };
  }

  setStreamQualityRadius(radius: number, quality?: QualityPreset): void {
    this.hkStreamer?.setStreamRadius(radius);
    this.macauStreamer?.setStreamRadius(radius);
    // Load rich real HKSAR LandsD photo-textured buildings across all presets (16 high / 12 medium / 6 low)
    const landsdCap = quality === 'low' ? 6 : quality === 'medium' ? 12 : 16;
    this.landsdLandmarks?.setQualityCap(landsdCap);
    if (quality) {
      this.hkStreamer?.setQualityPreset(quality);
      this.macauStreamer?.setQualityPreset(quality);
      this.hk3dTiles?.setQuality(quality);
      if (this.waterMesh && this.waterMesh.material instanceof THREE.ShaderMaterial) {
        this.waterMesh.material.uniforms.uHighReflection.value = quality === 'high' ? 1.0 : 0.0;
      }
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
        uDeepColor: { value: new THREE.Color('#040a14') },
        uShallowColor: { value: new THREE.Color('#0a1b2e') },
        uGlowA: { value: new THREE.Color('#1ea4cc') },
        uGlowB: { value: new THREE.Color('#c8447c') },
        uHighReflection: { value: 1.0 },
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
        uniform float uHighReflection;
        varying vec3 vWorldPos;
        void main() {
          // Organic multi-directional harbour ripples (no repeating polka-dot grid)
          vec2 p = vWorldPos.xz * 0.032;
          float w1 = sin(p.x * 1.3 + p.y * 0.7 + uTime * 1.15);
          float w2 = sin(p.x * -0.9 + p.y * 1.6 - uTime * 0.92);
          float w3 = sin(p.x * 2.4 - p.y * 2.1 + uTime * 1.65) * 0.45;
          float wave = clamp((w1 + w2 + w3) * 0.25 + 0.5, 0.0, 1.0);
          vec3 col = mix(uDeepColor, uShallowColor, wave * 0.55);

          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          float fresnel = pow(1.0 - max(viewDir.y, 0.0), 3.4);
          // Subtle horizon sheen
          col += vec3(0.06, 0.11, 0.18) * fresnel * (0.4 + wave * 0.5);

          // High preset only: subtle grazing-angle Fresnel skyline neon reflection streaks on Victoria Harbour
          if (uHighReflection > 0.5) {
            float shimmer = smoothstep(0.62, 0.95, wave);
            float band = pow(max(0.0, sin(vWorldPos.x * 0.011 + w1 * 0.85)), 4.0);
            vec3 reflCol = mix(uGlowA, uGlowB, 0.5 + 0.5 * sin(vWorldPos.x * 0.0055));
            col += reflCol * fresnel * (0.14 + band * shimmer * 0.34);
          }
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.waterMesh = new THREE.Mesh(waterGeo, waterMat);
    this.waterMesh.position.set(0, -3.2, 0);
    root.add(this.waterMesh);
  }

  /**
   * Builds Macau Hero Landmarks (Ruins of St. Paul's, Macau Tower, Lotus Casino, 3 Feng Shui Lions)
   * plus HZMB West Bridge & Sai Van Dual-Deck Bridge. All Macau roads & city blocks are streamed
   * cleanly by macauStreamer (real 1:1 OSM Macau grid) with zero duplicate building overlap!
   */
  private buildMacauTerritory(root: THREE.Group): void {
    const mGroup = new THREE.Group();
    mGroup.name = 'MacauTerritoryGroup';
    root.add(mGroup);
    this.macauGroup = mGroup;

    const ox = MACAU_OFFSET_X;
    const oz = MACAU_OFFSET_Z;

    const hkRoad = this.textures.getRoadMaterial('hk_asphalt');
    const steelMat = new THREE.MeshStandardMaterial({ color: '#aeb8c6', metalness: 0.72, roughness: 0.32 });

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

    // Hero Macau Landmarks: New Lisboa Lotus Casino, Ruins of St. Paul's, Macau Tower & 3 Feng Shui Lions
    const goldMat = new THREE.MeshStandardMaterial({ color: '#d8aa46', metalness: 0.85, roughness: 0.22, emissive: '#593b08', emissiveIntensity: 0.45 });
    const lotusDome = new THREE.Mesh(new THREE.SphereGeometry(22, 16, 12), goldMat);
    lotusDome.position.set(ox - 1600, 14, oz + 45);
    mGroup.add(lotusDome);
    const lotusLower = new THREE.Mesh(new THREE.CylinderGeometry(17, 11, 56, 12), goldMat);
    lotusLower.position.set(ox - 1600, 52, oz + 45);
    mGroup.add(lotusLower);
    const lotusUpper = new THREE.Mesh(new THREE.CylinderGeometry(5, 17, 62, 12), goldMat);
    lotusUpper.position.set(ox - 1600, 111, oz + 45);
    mGroup.add(lotusUpper);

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

    // Iconic Victoria Harbour Skyline Architectural Night Accents (BOC, Two IFC, The Center, HKCEC, ICC)
    // Minimal draw calls, night-adaptive neon brightness, positioned at true 1:1 HK1980 coordinates!
    const makeGlowMat = (hex: string): THREE.MeshBasicMaterial => {
      const baseColor = new THREE.Color(hex);
      const mat = new THREE.MeshBasicMaterial({
        color: baseColor.clone().multiplyScalar(1.35),
        transparent: true,
        opacity: 0.95,
        toneMapped: false,
      });
      this.skylineGlowMats.push({ mat, baseColor });
      return mat;
    };

    const bocGlowMat = makeGlowMat('#8ee8ff');
    const ifcGlowMat = makeGlowMat('#d8f2ff');
    const iccGlowMat = makeGlowMat('#36d8ff');
    const cecGlowMat = makeGlowMat('#ff6ca8');
    const centerCrownMat = makeGlowMat('#ff48a8');
    this.centerCrownMat = centerCrownMat;

    // 1. Bank of China Tower (中銀大廈, x=190, z=300): twin rooftop spires + signature glowing X-bracing diagonals
    const spireMat = new THREE.MeshStandardMaterial({
      color: '#dce8f6',
      emissive: '#78d4ff',
      emissiveIntensity: 1.65,
      metalness: 0.7,
      roughness: 0.25,
    });
    const mastInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.35, 0.9, 64, 8), spireMat, 2);
    const bd = new THREE.Object3D();
    [-7, 7].forEach((ox, idx) => {
      bd.position.set(190 + ox, 335, 300);
      bd.rotation.set(0, 0, 0);
      bd.scale.set(1, 1, 1);
      bd.updateMatrix();
      mastInst.setMatrixAt(idx, bd.matrix);
    });
    mastInst.instanceMatrix.needsUpdate = true;
    root.add(mastInst);
    const bocRibGeo = new THREE.BoxGeometry(1.1, 46, 1.1);
    const bocMatrices: THREE.Matrix4[] = [];
    for (const tierY of [110, 165, 220, 270]) {
      for (const faceZ of [-24, 24]) {
        for (const tilt of [-0.62, 0.62]) {
          bd.position.set(190, tierY, 300 + faceZ);
          bd.rotation.set(0, 0, tilt);
          bd.scale.set(1, 1, 1);
          bd.updateMatrix();
          bocMatrices.push(bd.matrix.clone());
        }
      }
      for (const faceX of [-24, 24]) {
        for (const tilt of [-0.62, 0.62]) {
          bd.position.set(190 + faceX, tierY, 300);
          bd.rotation.set(tilt, 0, 0);
          bd.scale.set(1, 1, 1);
          bd.updateMatrix();
          bocMatrices.push(bd.matrix.clone());
        }
      }
    }
    const bocInst = new THREE.InstancedMesh(bocRibGeo, bocGlowMat, bocMatrices.length);
    bocMatrices.forEach((m, idx) => bocInst.setMatrixAt(idx, m));
    bocInst.instanceMatrix.needsUpdate = true;
    root.add(bocInst);

    // 2. Two IFC (國際金融中心二期, x=-25, z=-195, height ~415m): 8 vertical glowing corner/crown ribs + crown ring
    const ifcRibGeo = new THREE.BoxGeometry(1.3, 395, 1.3);
    const ifcInst = new THREE.InstancedMesh(ifcRibGeo, ifcGlowMat, 8);
    const ifcAngles = [0, 1, 2, 3, 4, 5, 6, 7];
    ifcAngles.forEach((k, idx) => {
      const a = (k / 8) * Math.PI * 2;
      bd.position.set(-25 + Math.cos(a) * 26, 205, -195 + Math.sin(a) * 26);
      bd.rotation.set(0, a, 0);
      bd.scale.set(1, k % 2 === 0 ? 1.0 : 0.92, 1);
      bd.updateMatrix();
      ifcInst.setMatrixAt(idx, bd.matrix);
    });
    ifcInst.instanceMatrix.needsUpdate = true;
    root.add(ifcInst);

    // 3. The Center (中環中心, x=-485, z=-45, height ~346m): iconic color-cycling neon crown rings + spire
    const centerCrown = new THREE.Mesh(new THREE.TorusGeometry(19, 1.35, 8, 24), centerCrownMat);
    centerCrown.rotation.x = Math.PI / 2;
    centerCrown.position.set(-485, 312, -45);
    root.add(centerCrown);
    const centerSpire = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 1.4, 54, 8), centerCrownMat);
    centerSpire.position.set(-485, 340, -45);
    root.add(centerSpire);

    // 4. HKCEC (香港會議展覽中心, Wan Chai Waterfront, x=1220, z=-255): gull-wing neon harbour roof ribbons
    const cecRibGeo = new THREE.BoxGeometry(118, 1.6, 2.2);
    const cecInst = new THREE.InstancedMesh(cecRibGeo, cecGlowMat, 3);
    [-16, 0, 16].forEach((dz, idx) => {
      bd.position.set(1220, 39 + (idx === 1 ? 6 : 0), -255 + dz);
      bd.rotation.set(0, 0.08, idx === 1 ? 0 : (idx - 1) * 0.06);
      bd.scale.set(idx === 1 ? 1.15 : 0.92, 1, 1);
      bd.updateMatrix();
      cecInst.setMatrixAt(idx, bd.matrix);
    });
    cecInst.instanceMatrix.needsUpdate = true;
    root.add(cecInst);

    // 5. ICC (環球貿易廣場, West Kowloon across Victoria Harbour, x=5, z=-2190, height ~484m): soaring media-wall light strips
    const iccStripGeo = new THREE.BoxGeometry(2.8, 455, 2.8);
    const iccInst = new THREE.InstancedMesh(iccStripGeo, iccGlowMat, 4);
    [
      [-32, -32],
      [32, -32],
      [-32, 32],
      [32, 32],
    ].forEach(([dx, dz], idx) => {
      bd.position.set(5 + dx, 232, -2190 + dz);
      bd.rotation.set(0, 0, 0);
      bd.scale.set(1, 1, 1);
      bd.updateMatrix();
      iccInst.setMatrixAt(idx, bd.matrix);
    });
    iccInst.instanceMatrix.needsUpdate = true;
    root.add(iccInst);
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
      photo_spot: '#ff52b8',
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
    if (this.centerCrownMat && this.skylineNightFactor > 0.25) {
      const hue = (elapsed * 0.06) % 1;
      this.centerCrownMat.color.setHSL(hue, 0.92, 0.62).multiplyScalar(0.35 + this.skylineNightFactor * 1.15);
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
    this.skylineGlowMats = [];
    this.centerCrownMat = null;
    this.beaconInst = null;
    this.tramMesh = null;
    this.ferryMesh = null;
  }
}

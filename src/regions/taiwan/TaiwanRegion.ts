import * as THREE from 'three';
import type {
  DistrictBounds,
  InteractiveZone,
  RoadNode,
  StoryHookAnchor,
  TaiwanCityId,
} from '../../core/types';
import type { CollisionWorld } from '../../physics/CollisionWorld';
import type { PBRTextureFactory } from '../../assets/PBRTextureFactory';
import { ElevationField } from '../../world/ElevationField';
import { RealHKGridStreamer, type StreamedLandmark, type StreamedRoad } from '../../world/RealHKGridStreamer';
import type { CCTVNode, IRegionDefinition, RegionVehicleSpawn } from '../IRegionDefinition';

export interface TaiwanCityFrame {
  id: TaiwanCityId;
  regionGroup: '北部' | '中部' | '南部';
  nameZh: string;
  nameEn: string;
  roleZh: string;
  implementedSlice: boolean;
  spawnX: number;
  spawnZ: number;
}

export const TAIWAN_SEVEN_CITIES: TaiwanCityFrame[] = [
  { id: 'taipei', regionGroup: '北部', nameZh: '台北市', nameEn: 'TAIPEI CITY', roleZh: '政治金融核心・信義 101・西門町・陽明山（OSM 實景）', implementedSlice: true, spawnX: 45, spawnZ: 55 },
  { id: 'new_taipei', regionGroup: '北部', nameZh: '新北市', nameEn: 'NEW TAIPEI', roleZh: '板橋・新莊・三重（OSM 實景）', implementedSlice: true, spawnX: -6000, spawnZ: 2000 },
  { id: 'taoyuan', regionGroup: '北部', nameZh: '桃園市', nameEn: 'TAOYUAN', roleZh: '桃園國際門戶與車站商圈（OSM 實景）', implementedSlice: true, spawnX: -12000, spawnZ: 4000 },
  { id: 'hsinchu', regionGroup: '北部', nameZh: '新竹縣市（竹科）', nameEn: 'HSINCHU SCIENCE PARK', roleZh: '竹科半導體高科技核心（OSM 實景）', implementedSlice: true, spawnX: -18000, spawnZ: 6000 },
  { id: 'taichung', regionGroup: '中部', nameZh: '台中市', nameEn: 'TAICHUNG', roleZh: '七期重劃區・精密機械樞紐（OSM 實景）', implementedSlice: true, spawnX: -24000, spawnZ: 8000 },
  { id: 'tainan', regionGroup: '南部', nameZh: '台南市', nameEn: 'TAINAN', roleZh: '文化古都・中西區實景（OSM 實景）', implementedSlice: true, spawnX: -30000, spawnZ: 10000 },
  { id: 'kaohsiung', regionGroup: '南部', nameZh: '高雄市', nameEn: 'KAOHSIUNG', roleZh: '高雄港 70 號碼頭・亞洲新灣區（OSM 實景）', implementedSlice: true, spawnX: -36000, spawnZ: 12000 },
];

/**
 * Independent Taiwan Region (Right-Hand Drive, TWD currency) streaming real 1:1
 * OpenStreetMap roads & buildings across ALL 7 Taiwan metropolitan hubs:
 * Taipei, New Taipei, Taoyuan, Hsinchu (Science Park), Taichung, Tainan & Kaohsiung!
 */
export class TaiwanRegion implements IRegionDefinition {
  readonly id = 'taiwan' as const;
  readonly nameZh = '台灣實景七大都會（靠右行駛）';
  readonly nameEn = 'TAIWAN 7 CITIES (RHD)';
  readonly driveSide = 'right' as const;
  readonly defaultCurrency = 'TWD' as const;
  readonly worldBounds = { minX: -40000, maxX: 4000, minZ: -5000, maxZ: 16000 };
  readonly elevation = new ElevationField('taiwan');
  readonly defaultSpawn = { x: 45, y: 0, z: 55 }; // Real Xinyi Rd / Taipei 101!

  readonly districts: DistrictBounds[] = [
    { id: 'tw_taipei', nameZh: '台北市・信義 101・西門町', nameEn: 'TAIPEI CITY (RHD)', subRegion: 'taiwan', minX: -4200, maxX: 3500, minZ: -4500, maxZ: 2800, currency: 'TWD', hasCCTV: true },
    { id: 'tw_new_taipei', nameZh: '新北市・板橋・新莊', nameEn: 'NEW TAIPEI CITY (RHD)', subRegion: 'taiwan', minX: -9000, maxX: -4200, minZ: -1500, maxZ: 5500, currency: 'TWD' },
    { id: 'tw_taoyuan', nameZh: '桃園市・航空城商圈', nameEn: 'TAOYUAN CITY (RHD)', subRegion: 'taiwan', minX: -15000, maxX: -9000, minZ: 1000, maxZ: 7000, currency: 'TWD' },
    { id: 'tw_hsinchu', nameZh: '新竹縣市・竹科園區', nameEn: 'HSINCHU SCIENCE PARK (RHD)', subRegion: 'taiwan', minX: -21000, maxX: -15000, minZ: 3000, maxZ: 9000, currency: 'TWD' },
    { id: 'tw_taichung', nameZh: '台中市・七期・車站商圈', nameEn: 'TAICHUNG CITY (RHD)', subRegion: 'taiwan', minX: -27000, maxX: -21000, minZ: 5000, maxZ: 11000, currency: 'TWD' },
    { id: 'tw_tainan', nameZh: '台南市・中西區古都', nameEn: 'TAINAN CITY (RHD)', subRegion: 'taiwan', minX: -33000, maxX: -27000, minZ: 7000, maxZ: 13000, currency: 'TWD' },
    { id: 'tw_kaohsiung', nameZh: '高雄市・高雄港・亞洲新灣區', nameEn: 'KAOHSIUNG CITY (RHD)', subRegion: 'taiwan', minX: -39500, maxX: -33000, minZ: 9000, maxZ: 15500, currency: 'TWD', hasCCTV: true },
  ];

  readonly roadNodes: RoadNode[] = [
    { id: 'tw_xinyi', x: 45, z: 55, neighbors: ['tw_101_e', 'tw_ximen'], hasTrafficLight: true },
    { id: 'tw_101_e', x: 260, z: 55, neighbors: ['tw_xinyi'] },
    { id: 'tw_ximen', x: -300, z: 55, neighbors: ['tw_xinyi'] },
    { id: 'tw_banqiao', x: -6000, z: 2000, neighbors: [] },
    { id: 'tw_taoyuan', x: -12000, z: 4000, neighbors: [] },
    { id: 'tw_hsinchu', x: -18000, z: 6000, neighbors: [] },
    { id: 'tw_taichung', x: -24000, z: 8000, neighbors: [] },
    { id: 'tw_tainan', x: -30000, z: 10000, neighbors: [] },
    { id: 'tw_kaohsiung', x: -36000, z: 12000, neighbors: [] },
  ];

  readonly interactiveZones: InteractiveZone[] = [
    { id: 'tw_return_hk', regionId: 'taiwan', kind: 'airport_gate', nameZh: '桃園國際機場（飛返香港赤鱲角）', nameEn: 'FLY BACK TO HONG KONG', x: 95, y: 0, z: 95, radius: 15, district: '台北市・桃園機場快線' },
    { id: 'tw_range_mission', regionId: 'taiwan', kind: 'taiwan_range', nameZh: '【文濤實戰】陽明山【戰術清算】靶場訓練', nameEn: 'WEN-TAO TACTICAL RANGE', x: 110, y: 20, z: -430, radius: 16, district: '陽明山', missionId: 'tw_wentao_range' },
    { id: 'tw_garage', regionId: 'taiwan', kind: 'garage', nameZh: '台北信義改裝車行（噴漆消星）', nameEn: 'TAIPEI GARAGE', x: 140, y: 0, z: 45, radius: 13, district: '台北市' },
    { id: 'tw_fuel', regionId: 'taiwan', kind: 'gas_legit', nameZh: '台北加油站', nameEn: 'TAIPEI FUEL', x: -55, y: 0, z: 60, radius: 12, district: '信義區' },
    { id: 'tw_hsr_taipei', regionId: 'taiwan', kind: 'mtr', nameZh: '高鐵台北站（直達七大實景都會）', nameEn: 'THSR TAIPEI', x: 65, y: 0, z: 25, radius: 14, district: '台北市' },
  ];

  readonly cctvNodes: CCTVNode[] = [
    { id: 'cctv_taipei_1', x: 45, y: 7, z: 55, radius: 38 },
  ];

  readonly vehicleSpawns: RegionVehicleSpawn[] = [
    { type: 'cygnus_scooter', x: 48.5, y: 0, z: 52, yaw: Math.PI },
    { type: 'nightwolf_r34', x: 58, y: 0, z: 62, yaw: Math.PI / 2, colorOverride: '#1e4238' },
    { type: 'black_box_mpv', x: 32, y: 0, z: 72, yaw: Math.PI },
    { type: 'police_cruiser', x: 85, y: 0, z: 50, yaw: Math.PI / 2 },
    // Starter rides in the other 6 real Taiwan OSM cities!
    { type: 'cygnus_scooter', x: -5996, y: 0, z: 1998, yaw: 0 },
    { type: 'cygnus_scooter', x: -11996, y: 0, z: 3998, yaw: 0 },
    { type: 'cygnus_scooter', x: -17996, y: 0, z: 5998, yaw: 0 },
    { type: 'nightwolf_r34', x: -23996, y: 0, z: 7998, yaw: 0, colorOverride: '#224a78' },
    { type: 'cygnus_scooter', x: -29996, y: 0, z: 9998, yaw: 0 },
    { type: 'nightwolf_r34', x: -35996, y: 0, z: 11998, yaw: 0, colorOverride: '#8a1e24' },
  ];

  readonly storyHooks: StoryHookAnchor[] = [
    { id: 'hook_heist3_101', chapterHint: '世紀劫案三', titleZh: '台北 101 84 樓私人銀行與 87 樓阻尼器', regionId: 'taiwan', x: 0, z: 0 },
    { id: 'hook_ch11_kh', chapterHint: '第 11 章', titleZh: '高雄港 70 號碼頭與地下兵工廠', regionId: 'taiwan', x: -36000, z: 12000 },
  ];

  private textures: PBRTextureFactory;
  private twStreamer: RealHKGridStreamer | null = null;
  private waterMesh: THREE.Mesh | null = null;
  private beaconMeshes: THREE.Mesh[] = [];

  constructor(textures: PBRTextureFactory) {
    this.textures = textures;
  }

  build(root: THREE.Group, collisions: CollisionWorld): void {
    // 1. Dynamic ocean plane snapped around player
    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(14000, 14000),
      new THREE.MeshStandardMaterial({ color: '#0d2e3d', roughness: 0.25, metalness: 0.5 })
    );
    water.rotation.x = -Math.PI / 2;
    water.position.y = -3.2;
    root.add(water);
    this.waterMesh = water;

    // 2. Real 1:1 OpenStreetMap Spatial Grid Streamer across ALL 7 Taiwan Cities!
    this.twStreamer = new RealHKGridStreamer(root, collisions, this.textures, './taiwan-grid', 'taiwan');
    void this.twStreamer.init();

    // 3. Sculpted iconic Taipei 101 Bamboo Tower at its exact real Xinyi coordinates (0, 0)!
    const t101Mat = this.textures.getFacadeMaterial('tw_101');
    const t101 = new THREE.Group();
    t101.position.set(0, 0, 0);
    const podium = new THREE.Mesh(new THREE.BoxGeometry(44, 42, 44), t101Mat);
    podium.position.y = 21;
    t101.add(podium);
    for (let tier = 0; tier < 8; tier++) {
      const box = new THREE.Mesh(new THREE.CylinderGeometry(20 - tier * 0.5, 15 - tier * 0.4, 34, 4), t101Mat);
      box.rotation.y = Math.PI / 4;
      box.position.y = 58 + tier * 34;
      t101.add(box);
    }
    const spire = new THREE.Mesh(
      new THREE.CylinderGeometry(0.45, 1.8, 74, 8),
      new THREE.MeshStandardMaterial({ color: '#c8fff2', emissive: '#2cf5c6', emissiveIntensity: 1.5 })
    );
    spire.position.y = 365;
    t101.add(spire);
    root.add(t101);

    // Subtle curb beacons for Taiwan hubs
    const ringGeo = new THREE.RingGeometry(0.85, 1.18, 20);
    ringGeo.rotateX(-Math.PI / 2);
    for (const z of this.interactiveZones) {
      const m = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({ color: '#2de1a0', side: THREE.DoubleSide, transparent: true, opacity: 0.48, depthWrite: false })
      );
      const y = this.elevation.sample(z.x, z.z).y;
      m.position.set(z.x, y + 0.2, z.z);
      root.add(m);
      this.beaconMeshes.push(m);
    }
  }

  streamAround(playerX: number, playerZ: number): void {
    if (this.waterMesh) {
      this.waterMesh.position.set(Math.round(playerX / 400) * 400, -3.2, Math.round(playerZ / 400) * 400);
    }
    this.twStreamer?.update(playerX, playerZ);
  }

  async preloadArea(
    playerX: number,
    playerZ: number,
    onProgress?: (loaded: number, total: number) => void,
    timeoutMs = 6500
  ): Promise<import('../IRegionDefinition').RegionPreloadResult> {
    if (!this.twStreamer) {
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
    const res = await this.twStreamer.preloadArea(playerX, playerZ, onProgress, timeoutMs);
    this.ensureLocalBuildingsFallbackVisible();
    return {
      loadedChunks: res.loaded,
      totalChunks: res.total,
      pendingChunks: res.pendingKeys,
      glbLoaded: 0,
      glbQueued: 0,
      pendingGlbs: [],
      timedOut: res.timedOut,
    };
  }

  ensureLocalBuildingsFallbackVisible(): void {
    this.twStreamer?.setHideAllVisuals(false);
    this.twStreamer?.setSuppressBuildingMeshes(false);
    this.twStreamer?.setNearOnlyMaxRadius(99999.0);
  }

  getVisualDiagnostics(): import('../IRegionDefinition').RegionVisualDiagnostics {
    return {
      localBldgOn: Boolean(this.twStreamer?.isLocalBuildingsVisible() ?? true),
      tilesNearFine: 0,
      tilesTotal: 0,
      glbLoaded: 0,
      glbQueued: 0,
    };
  }

  setStreamQualityRadius(radius: number, quality?: import('../../core/types').QualityPreset): void {
    this.twStreamer?.setStreamRadius(radius);
    if (quality) {
      this.twStreamer?.setQualityPreset(quality);
    }
  }

  applyEnvironmentTuning(roadRoughness: number, wetReflect: number, nightFactor: number): void {
    this.twStreamer?.applyEnvironmentTuning(roadRoughness, wetReflect, nightFactor);
  }

  getNearestStreet(x: number, z: number): { nameZh: string; nameEn: string } | null {
    return this.twStreamer?.getNearestStreet(x, z) ?? null;
  }

  getNearestLandmark(x: number, z: number): StreamedLandmark | null {
    return this.twStreamer?.getNearestLandmark(x, z) ?? null;
  }

  getNearbyRealRoads(x: number, z: number): StreamedRoad[] {
    return this.twStreamer?.getNearbyRoads(x, z) ?? [];
  }

  update(_dt: number, elapsed: number): void {
    const s = 0.9 + Math.sin(elapsed * 3.5) * 0.12;
    for (const b of this.beaconMeshes) b.scale.setScalar(s);
  }

  getDistrictAt(x: number, z: number): DistrictBounds {
    for (const d of this.districts) {
      if (x >= d.minX && x <= d.maxX && z >= d.minZ && z <= d.maxZ) {
        return d;
      }
    }
    return this.districts[0];
  }

  dispose(): void {
    this.twStreamer?.dispose();
    this.twStreamer = null;
    this.waterMesh = null;
    this.beaconMeshes = [];
  }
}

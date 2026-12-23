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
import type { CCTVNode, IRegionDefinition, RegionVehicleSpawn } from '../IRegionDefinition';

export interface TaiwanCityFrame {
  id: TaiwanCityId;
  regionGroup: '北部' | '中部' | '南部';
  nameZh: string;
  nameEn: string;
  roleZh: string;
  implementedSlice: boolean;
}

export const TAIWAN_SEVEN_CITIES: TaiwanCityFrame[] = [
  { id: 'taipei', regionGroup: '北部', nameZh: '台北市', nameEn: 'TAIPEI CITY', roleZh: '政治金融核心・信義 101・西門町・陽明山', implementedSlice: true },
  { id: 'new_taipei', regionGroup: '北部', nameZh: '新北市', nameEn: 'NEW TAIPEI', roleZh: '板橋・三重・台北橋機車瀑布', implementedSlice: true },
  { id: 'taoyuan', regionGroup: '北部', nameZh: '桃園市', nameEn: 'TAOYUAN', roleZh: '桃園國際機場・國際門戶與航空城', implementedSlice: true },
  { id: 'hsinchu', regionGroup: '北部', nameZh: '新竹縣市（竹科）', nameEn: 'HSINCHU SCIENCE PARK', roleZh: '半導體高科技核心（擴充掛載區）', implementedSlice: false },
  { id: 'taichung', regionGroup: '中部', nameZh: '台中市', nameEn: 'TAICHUNG', roleZh: '精密機械・海線砂石車・透天厝機房（擴充掛載區）', implementedSlice: false },
  { id: 'tainan', regionGroup: '南部', nameZh: '台南市', nameEn: 'TAINAN', roleZh: '文化古都・南科晶圓廠（擴充掛載區）', implementedSlice: false },
  { id: 'kaohsiung', regionGroup: '南部', nameZh: '高雄市', nameEn: 'KAOHSIUNG', roleZh: '高雄港 70 號碼頭・地下兵工廠（擴充掛載區）', implementedSlice: false },
];

/**
 * Independent Taiwan Region Framework (right-hand drive, TWD currency, 7-city architecture).
 * Phase 1 playable Northern slice: Taoyuan Airport tarmac <-> Taipei 101 / Ximending /
 * New Taipei Bridge Scooter Waterfall + Yangmingshan Wen-Tao Tactical Range.
 */
export class TaiwanRegion implements IRegionDefinition {
  readonly id = 'taiwan' as const;
  readonly nameZh = '台灣獨立框架（七大都會）';
  readonly nameEn = 'TAIWAN REGION (RHD)';
  readonly driveSide = 'right' as const;
  readonly defaultCurrency = 'TWD' as const;
  readonly worldBounds = { minX: -900, maxX: 900, minZ: -650, maxZ: 650 };
  readonly elevation = new ElevationField('taiwan');
  readonly defaultSpawn = { x: 110, y: 0, z: 180 };

  readonly districts: DistrictBounds[] = [
    { id: 'tw_taipei', nameZh: '台北市・信義 101・西門町', nameEn: 'TAIPEI CITY (RHD)', subRegion: 'taiwan', minX: -50, maxX: 520, minZ: -250, maxZ: 280, currency: 'TWD', hasCCTV: true },
    { id: 'tw_yangming', nameZh: '台北市・陽明山靶場', nameEn: 'YANGMINGSHAN RANGE', subRegion: 'taiwan', minX: -200, maxX: 480, minZ: -620, maxZ: -250, currency: 'TWD' },
    { id: 'tw_new_taipei', nameZh: '新北市・三重・台北大橋', nameEn: 'NEW TAIPEI / TAIPEI BRIDGE', subRegion: 'taiwan', minX: -620, maxX: -50, minZ: -260, maxZ: 260, currency: 'TWD' },
    { id: 'tw_taoyuan', nameZh: '桃園市・桃園國際機場', nameEn: 'TAOYUAN INTL AIRPORT', subRegion: 'taiwan', minX: -260, maxX: 460, minZ: 280, maxZ: 620, currency: 'TWD' },
  ];

  readonly roadNodes: RoadNode[] = [
    { id: 'tw_ap', x: 110, z: 380, neighbors: ['tw_xinyi'] },
    { id: 'tw_xinyi', x: 110, z: 120, neighbors: ['tw_ap', 'tw_ximen', 'tw_101_e', 'tw_ym'], hasTrafficLight: true },
    { id: 'tw_101_e', x: 310, z: 120, neighbors: ['tw_xinyi'] },
    { id: 'tw_ximen', x: -30, z: 0, neighbors: ['tw_xinyi', 'tw_bridge_w'], hasTrafficLight: true },
    { id: 'tw_bridge_w', x: -290, z: 0, neighbors: ['tw_ximen', 'tw_sanchong'] },
    { id: 'tw_sanchong', x: -460, z: 0, neighbors: ['tw_bridge_w'] },
    { id: 'tw_ym', x: 110, z: -380, neighbors: ['tw_xinyi'] },
  ];

  readonly interactiveZones: InteractiveZone[] = [
    { id: 'tw_return_hk', regionId: 'taiwan', kind: 'airport_gate', nameZh: '桃園國際機場（飛返香港赤鱲角）', nameEn: 'FLY BACK TO HONG KONG', x: 110, y: 0, z: 420, radius: 16, district: '桃園機場' },
    { id: 'tw_range_mission', regionId: 'taiwan', kind: 'taiwan_range', nameZh: '【文濤實戰】陽明山【戰術清算】靶場訓練', nameEn: 'WEN-TAO TACTICAL RANGE', x: 110, y: 20, z: -430, radius: 16, district: '陽明山', missionId: 'tw_wentao_range' },
    { id: 'tw_garage', regionId: 'taiwan', kind: 'garage', nameZh: '西門町改裝車行（噴漆消星）', nameEn: 'XIMENDING GARAGE', x: 185, y: 0, z: 165, radius: 13, district: '台北市' },
    { id: 'tw_fuel', regionId: 'taiwan', kind: 'gas_legit', nameZh: '台北加油站', nameEn: 'TAIPEI FUEL', x: 255, y: 0, z: 105, radius: 12, district: '信義區' },
  ];

  readonly cctvNodes: CCTVNode[] = [
    { id: 'cctv_taipei_1', x: 110, y: 7, z: 120, radius: 36 },
  ];

  readonly vehicleSpawns: RegionVehicleSpawn[] = [
    { type: 'cygnus_scooter', x: 106.5, y: 0, z: 178, yaw: Math.PI },
    { type: 'cygnus_scooter', x: -55, y: 0, z: 10, yaw: -Math.PI / 2, colorOverride: '#2274a5' },
    { type: 'black_box_mpv', x: 122, y: 0, z: 185, yaw: Math.PI },
    { type: 'police_cruiser', x: 145, y: 0, z: 115, yaw: Math.PI / 2 },
    { type: 'nightwolf_r34', x: 96, y: 0, z: 390, yaw: Math.PI, colorOverride: '#1e4238' },
  ];

  readonly storyHooks: StoryHookAnchor[] = [
    { id: 'hook_heist3_101', chapterHint: '世紀劫案三', titleZh: '台北 101 84 樓私人銀行與 87 樓阻尼器', regionId: 'taiwan', x: 315, z: 25 },
    { id: 'hook_ch11_kh', chapterHint: '第 11 章', titleZh: '高雄港 70 號碼頭與地下兵工廠（南部擴充）', regionId: 'taiwan', x: -450, z: 380 },
  ];

  private textures: PBRTextureFactory;
  private beaconMeshes: THREE.Mesh[] = [];

  constructor(textures: PBRTextureFactory) {
    this.textures = textures;
  }

  build(root: THREE.Group, collisions: CollisionWorld): void {
    const twRoad = this.textures.getRoadMaterial('tw_asphalt');
    const twTile = this.textures.getFacadeMaterial('tw_tile');
    const t101Mat = this.textures.getFacadeMaterial('tw_101');
    const concreteMat = new THREE.MeshStandardMaterial({ color: '#2b3036', roughness: 0.85 });

    // Ground slabs (Taipei + New Taipei + Taoyuan) + Tamsui River
    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(2400, 1800),
      new THREE.MeshPhysicalMaterial({ color: '#0d2e3d', roughness: 0.16, metalness: 0.65 })
    );
    water.rotation.x = -Math.PI / 2;
    water.position.y = -3.2;
    root.add(water);

    const eastGround = new THREE.Mesh(new THREE.BoxGeometry(920, 3.2, 1300), concreteMat);
    eastGround.position.set(390, -1.6, 0);
    eastGround.receiveShadow = true;
    root.add(eastGround);

    const westGround = new THREE.Mesh(new THREE.BoxGeometry(620, 3.2, 1100), concreteMat);
    westGround.position.set(-520, -1.6, 0);
    westGround.receiveShadow = true;
    root.add(westGround);

    // Right-hand-drive main avenues
    const addRoad = (x1: number, z1: number, x2: number, z2: number, w: number, y = 0.06) => {
      const len = Math.hypot(x2 - x1, z2 - z1);
      const geo = new THREE.PlaneGeometry(w, len);
      geo.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(geo, twRoad);
      m.position.set((x1 + x2) / 2, y, (z1 + z2) / 2);
      m.rotation.y = Math.atan2(x2 - x1, z2 - z1);
      m.receiveShadow = true;
      root.add(m);
    };

    addRoad(110, 460, 110, -250, 26); // Taoyuan -> Taipei Xinyi
    addRoad(-40, 120, 420, 120, 22);
    addRoad(-560, 0, 260, 0, 24); // Taipei Bridge <-> Ximending

    // Taipei Bridge arched deck (Scooter Waterfall showcase!)
    for (let i = 0; i < 12; i++) {
      const xm = -230 + ((i + 0.5) / 12) * 180;
      const ym = this.elevation.sample(xm, 0).y;
      const deck = new THREE.Mesh(new THREE.BoxGeometry(16.2, 1.2, 24), twRoad);
      deck.position.set(xm, ym - 0.55, 0);
      root.add(deck);
    }

    // Yangmingshan sloped terrace road
    for (let i = 0; i < 10; i++) {
      const zm = -260 - i * 24;
      const ym = this.elevation.sample(110, zm).y;
      const seg = new THREE.Mesh(new THREE.BoxGeometry(20, 1.2, 26), twRoad);
      seg.position.set(110, ym - 0.55, zm);
      root.add(seg);
    }

    // Sculpted iconic Taipei 101 (8 stacked bamboo-box tapered tiers + glowing spire)
    const t101 = new THREE.Group();
    t101.position.set(315, 0, 25);
    const podium = new THREE.Mesh(new THREE.BoxGeometry(44, 38, 44), t101Mat);
    podium.position.y = 19;
    t101.add(podium);
    for (let tier = 0; tier < 8; tier++) {
      const box = new THREE.Mesh(new THREE.CylinderGeometry(19 - tier * 0.5, 14 - tier * 0.4, 24, 4), t101Mat);
      box.rotation.y = Math.PI / 4;
      box.position.y = 48 + tier * 24;
      box.castShadow = true;
      t101.add(box);
    }
    const spire = new THREE.Mesh(
      new THREE.CylinderGeometry(0.4, 1.5, 58, 8),
      new THREE.MeshStandardMaterial({ color: '#c8fff2', emissive: '#2cf5c6', emissiveIntensity: 1.7 })
    );
    spire.position.y = 264;
    t101.add(spire);
    root.add(t101);
    collisions.addBox({ id: 'hero_taipei101', minX: 293, maxX: 337, minY: 0, maxY: 290, minZ: 3, maxZ: 47, tag: 'building' });

    // Taoyuan Airport Terminal
    const airportTerm = new THREE.Mesh(
      new THREE.BoxGeometry(110, 16, 36),
      new THREE.MeshStandardMaterial({ color: '#c8d4e0', metalness: 0.72, roughness: 0.28 })
    );
    airportTerm.position.set(110, 8, 485);
    root.add(airportTerm);

    // Authentic Taiwan Green Overhead Highway Signs
    const signBoard = new THREE.Mesh(
      new THREE.BoxGeometry(11, 3.2, 0.4),
      this.textures.createSignMaterial('台北市區・靠右行駛', 'TAIPEI 101 / KEEP RIGHT', 'tw_highway')
    );
    signBoard.position.set(110, 9.5, 290);
    root.add(signBoard);

    const bridgeSign = new THREE.Mesh(
      new THREE.BoxGeometry(11, 3.2, 0.4),
      this.textures.createSignMaterial('台北大橋・機車瀑布', 'NEW TAIPEI / SCOOTERS', 'tw_highway')
    );
    bridgeSign.position.set(-40, 9.5, 0);
    bridgeSign.rotation.y = Math.PI / 2;
    root.add(bridgeSign);

    // Batched Instanced Taiwan Ceramic-Tile & Iron-Grille Buildings
    const bCoords: Array<[number, number, number, number, number]> = [];
    for (let x = -40; x <= 440; x += 52) {
      for (let z = -220; z <= 250; z += 52) {
        if (Math.abs(x - 110) < 38 || Math.abs(z - 120) < 34 || Math.abs(z) < 34) continue;
        if (Math.hypot(x - 315, z - 25) < 55) continue;
        const h = 24 + ((Math.abs(x * 13 + z * 7) % 58));
        bCoords.push([x, z, 32, h, 32]);
      }
    }
    for (let x = -560; x <= -280; x += 56) {
      for (let z = -190; z <= 190; z += 56) {
        if (Math.abs(z) < 34) continue;
        const h = 22 + ((Math.abs(x * 17 + z * 11) % 44));
        bCoords.push([x, z, 34, h, 34]);
      }
    }

    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), twTile, bCoords.length);
    const dummy = new THREE.Object3D();
    bCoords.forEach(([x, z, w, h, d], idx) => {
      dummy.position.set(x, h / 2, z);
      dummy.scale.set(w, h, d);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
      collisions.addBox({
        id: `tw_bldg_${idx}`,
        minX: x - w / 2,
        maxX: x + w / 2,
        minY: 0,
        maxY: h,
        minZ: z - d / 2,
        maxZ: z + d / 2,
        tag: 'building',
      });
    });
    inst.instanceMatrix.needsUpdate = true;
    root.add(inst);

    // Interactive zone beacons
    const ringGeo = new THREE.RingGeometry(2.4, 3.2, 24);
    ringGeo.rotateX(-Math.PI / 2);
    for (const z of this.interactiveZones) {
      const m = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({ color: '#2de1a0', side: THREE.DoubleSide, transparent: true, opacity: 0.78 })
      );
      const y = this.elevation.sample(z.x, z.z).y;
      m.position.set(z.x, y + 0.2, z.z);
      root.add(m);
      this.beaconMeshes.push(m);
    }
  }

  update(_dt: number, elapsed: number): void {
    const s = 0.9 + Math.sin(elapsed * 3.5) * 0.12;
    for (const b of this.beaconMeshes) b.scale.setScalar(s);
  }

  getDistrictAt(x: number, z: number): DistrictBounds {
    for (const d of this.districts) {
      if (x >= d.minX && x <= d.maxX && z >= d.minZ && z <= d.maxZ) return d;
    }
    return this.districts[0];
  }

  dispose(): void {
    this.beaconMeshes = [];
  }
}

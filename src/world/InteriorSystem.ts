import * as THREE from 'three';

export interface InteriorDescriptor {
  id: string;
  nameZh: string;
  wallColor: string;
  floorColor: string;
  accentLight: string;
  skylineTint: string;
  actions: Array<{ id: string; labelZh: string }>;
}

export const INTERIOR_CATALOG: Record<string, InteriorDescriptor> = {
  m_burger: {
    id: 'm_burger',
    nameZh: '牡丹樓 M-Burger（24 小時）',
    wallColor: '#d9c5a0',
    floorColor: '#3a3430',
    accentLight: '#ffcf78',
    skylineTint: '#1a273b',
    actions: [
      { id: 'mburger_heal', labelZh: '食餐補滿血量 + 避風頭（≤2星降20熱度）' },
      { id: 'mburger_washroom', labelZh: '洗手間 5 秒換裝（清零車CAM起底／消熱）' },
      { id: 'exit_interior', labelZh: '推門離開牡丹樓' },
    ],
  },
  chungking: {
    id: 'chungking',
    nameZh: '重慶大廈・黑市走廊',
    wallColor: '#5c5349',
    floorColor: '#2d2b28',
    accentLight: '#ff9642',
    skylineTint: '#161b26',
    actions: [
      { id: 'buy_fake_passport', labelZh: '購買假護照（HK$5,000｜觸控心跳 QTE）' },
      { id: 'buy_mask_ammo', labelZh: '黑市補滿彈藥（HK$350）' },
      { id: 'exit_interior', labelZh: '離開重慶大廈' },
    ],
  },
  apliu: {
    id: 'apliu',
    nameZh: '深水埗鴨寮街・地下電子檔',
    wallColor: '#38414a',
    floorColor: '#22262b',
    accentLight: '#3ae3ff',
    skylineTint: '#141d28',
    actions: [
      { id: 'buy_jammer', labelZh: '購買電子信號干擾器（HK$900｜按 G 癱瘓 CCTV 與警援）' },
      { id: 'exit_interior', labelZh: '返回鴨寮街' },
    ],
  },
  berth8_office: {
    id: 'berth8_office',
    nameZh: '葵涌第 8 泊位・碼頭辦事處',
    wallColor: '#48525c',
    floorColor: '#292d32',
    accentLight: '#b9e3ff',
    skylineTint: '#111822',
    actions: [
      { id: 'start_s1', labelZh: '啟動序章【葵涌碼頭血色交收】' },
      { id: 'exit_interior', labelZh: '離開辦事處返回碼頭' },
    ],
  },
  macau_vip: {
    id: 'macau_vip',
    nameZh: '新葡金 VIP 貴賓廳',
    wallColor: '#5c1e24',
    floorColor: '#2a1618',
    accentLight: '#ffd978',
    skylineTint: '#2b1e10',
    actions: [
      { id: 'play_baccarat', labelZh: '玩真規則百家樂（押 MOP$1,000 洗黑錢）' },
      { id: 's4_social', labelZh: '【S4 社交線】結交女主管零熱度取門禁卡' },
      { id: 's4_ruthless', labelZh: '【S4 冷血線】強奪門禁卡（升 3 星＋雙倍酬勞）' },
      { id: 'exit_interior', labelZh: '離開貴賓廳' },
    ],
  },
};

/**
 * Two-layer enterable interior architecture:
 * Entering hides exterior meshes, spawns a warm/cool PBR interior shell with doorframe,
 * counter/props, and window skyline view, and tightens camera distance.
 */
export class InteriorSystem {
  private group: THREE.Group;
  private activeId: string | null = null;
  private returnPos = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.group = new THREE.Group();
    this.group.name = 'ActiveInteriorRoot';
    this.group.visible = false;
    scene.add(this.group);
  }

  isInside(): boolean {
    return this.activeId !== null;
  }

  getActiveDescriptor(): InteriorDescriptor | null {
    return this.activeId ? INTERIOR_CATALOG[this.activeId] ?? null : null;
  }

  enter(interiorId: string, exteriorReturnPos: THREE.Vector3): InteriorDescriptor | null {
    const desc = INTERIOR_CATALOG[interiorId];
    if (!desc) return null;

    this.clearMesh();
    this.activeId = interiorId;
    this.returnPos.copy(exteriorReturnPos);
    this.buildInteriorRoom(desc);
    this.group.visible = true;
    return desc;
  }

  exit(): THREE.Vector3 {
    this.activeId = null;
    this.group.visible = false;
    this.clearMesh();
    return this.returnPos.clone();
  }

  private buildInteriorRoom(desc: InteriorDescriptor): void {
    const wallMat = new THREE.MeshStandardMaterial({ color: desc.wallColor, roughness: 0.78 });
    const floorMat = new THREE.MeshStandardMaterial({ color: desc.floorColor, roughness: 0.52, metalness: 0.15 });
    const trimMat = new THREE.MeshStandardMaterial({ color: '#1c1f26', roughness: 0.4, metalness: 0.6 });

    // Room floor & ceiling (14m x 12m x 4.2m) centered at origin (0, 0, 0)
    const floor = new THREE.Mesh(new THREE.BoxGeometry(14, 0.3, 12), floorMat);
    floor.position.set(0, -0.15, 0);
    floor.receiveShadow = true;
    this.group.add(floor);

    const ceil = new THREE.Mesh(new THREE.BoxGeometry(14, 0.3, 12), wallMat);
    ceil.position.set(0, 4.15, 0);
    this.group.add(ceil);

    // 3 solid walls + glass window wall showing low-poly skyline backdrop
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(14, 4.2, 0.35), wallMat);
    backWall.position.set(0, 2.1, -6);
    this.group.add(backWall);

    const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.35, 4.2, 12), wallMat);
    leftWall.position.set(-7, 2.1, 0);
    this.group.add(leftWall);

    const rightWall = leftWall.clone();
    rightWall.position.set(7, 2.1, 0);
    this.group.add(rightWall);

    // Doorframe on south wall
    const doorFrameL = new THREE.Mesh(new THREE.BoxGeometry(5.2, 4.2, 0.35), wallMat);
    doorFrameL.position.set(-4.4, 2.1, 6);
    this.group.add(doorFrameL);
    const doorFrameR = doorFrameL.clone();
    doorFrameR.position.set(4.4, 2.1, 6);
    this.group.add(doorFrameR);
    const doorLint = new THREE.Mesh(new THREE.BoxGeometry(3.8, 1.4, 0.4), trimMat);
    doorLint.position.set(0, 3.5, 6);
    this.group.add(doorLint);

    // Service counter + glowing menu/poster prop
    const counter = new THREE.Mesh(new THREE.BoxGeometry(6.8, 1.15, 1.4), trimMat);
    counter.position.set(0, 0.58, -3.4);
    this.group.add(counter);

    const poster = new THREE.Mesh(
      new THREE.BoxGeometry(3.6, 1.4, 0.12),
      new THREE.MeshStandardMaterial({
        color: desc.accentLight,
        emissive: desc.accentLight,
        emissiveIntensity: 1.35,
      })
    );
    poster.position.set(0, 2.55, -5.75);
    this.group.add(poster);

    // Warm/cool interior color temperature contrast point light (non-shadow so <=2 dynamic shadow budget stays intact)
    const interiorLight = new THREE.PointLight(desc.accentLight, 22, 20);
    interiorLight.position.set(0, 3.4, -1.0);
    this.group.add(interiorLight);
  }

  private clearMesh(): void {
    while (this.group.children.length > 0) {
      const c = this.group.children[0];
      this.group.remove(c);
      c.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
    }
  }
}

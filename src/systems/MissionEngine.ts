import type { MissionSlotSpec, ProtagonistId, RegionId } from '../core/types';

export const MISSION_CATALOG: MissionSlotSpec[] = [
  {
    id: 's1_berth8_prologue',
    code: 'S1・序章第 1–2 章',
    titleZh: '葵涌第 8 泊位血色交收 → 紅隧極速突圍',
    protagonist: 'kit',
    regionId: 'hk-macau',
    entryCondition: '阿傑抵達葵涌第 8 泊位或於主選單啟動序章',
    locationZh: '葵涌第 8 泊位 → 漆咸道 → 紅磡過海隧道 → 中環安全點',
    allowedVerbs: ['槍戰突圍', '駕夜狼 R34', '開【極速專注】', '甩開 4 星追捕'],
    winCondition: '擊退碼頭伏擊槍手並駕車穿過紅隧抵達中環接頭點',
    failCondition: '角色掛咗、被拉或超時',
    rewardCurrency: 'HKD',
    rewardAmount: 5000,
    secondApproachZh: '可開【極速專注】直闖貨櫃陣或先於鴨寮街買干擾器截斷警援',
    startPos: { x: -3380, y: 0, z: -6856 },
    waypoints: [
      { x: -3360, y: 0, z: -6835, labelZh: '清除第 8 泊位伏擊武裝分子（或殺出重圍）', radius: 26 },
      { x: 2350, y: 0, z: -1650, labelZh: '駕車極速衝向紅磡過海隧道九龍入口', radius: 60 },
      { x: 242, y: 0, z: 29, labelZh: '衝過紅隧抵達中環干諾道中接頭點！', radius: 42 },
    ],
    timeLimitSec: 360,
    wantedTrigger: 4,
  },
  {
    id: 's3_taio_daifei',
    code: 'S3・大飛偷渡',
    titleZh: '大澳公海「大飛」走私偷渡澳門',
    protagonist: 'any',
    regionId: 'hk-macau',
    entryCondition: '前往大澳碼頭登船接單',
    locationZh: '大澳碼頭 → 珠江口公海 → 澳門內港走私碼頭',
    allowedVerbs: ['駕駛雙馬達大飛', '按 L 熄燈匿蹤', '躲避水警雷達圈'],
    winCondition: '駕大飛橫渡珠江口將黑貨送達澳門內港碼頭',
    failCondition: '超時或掛咗／拉咗',
    rewardCurrency: 'HKD',
    rewardAmount: 3500,
    secondApproachZh: '按 L 熄燈將水警雷達偵測由 130m 縮至 42m，或全速硬衝',
    startPos: { x: -30850, y: 0, z: 2850 },
    waypoints: [
      { x: -30880, y: -3.2, z: 2880, labelZh: '跳上大澳碼頭「雙馬達大飛」並出海', radius: 32 },
      { x: -32100, y: -3.2, z: 2620, labelZh: '貼浪繞開水警巡邏雷達（建議按 L 熄燈）', radius: 75 },
      { x: -33345, y: -3.2, z: 2425, labelZh: '搶灘抵達澳門內港走私碼頭交貨！', radius: 48 },
    ],
    timeLimitSec: 210,
  },
  {
    id: 'mo_fengshui_break',
    code: '澳門開場',
    titleZh: '喪彪新馬路三樽紅油破「雀籠陣」',
    protagonist: 'fai',
    regionId: 'hk-macau',
    entryCondition: '喪彪於澳門新馬路風水館接單',
    locationZh: '新馬路 → 下環街 → 大三巴牌坊',
    allowedVerbs: ['奔跑／駕車', '按 E 潑紅油', '折凳近戰／狂暴血怒'],
    winCondition: '限時內向 3 座風水石獅潑紅油破陣',
    failCondition: '8 點鐘響前未能破陣或掛咗',
    rewardCurrency: 'MOP',
    rewardAmount: 3000,
    secondApproachZh: '開【狂暴血怒】揮折凳清場，或快速穿梭後巷無傷潑油',
    startPos: { x: -33615, y: 0, z: 2085 },
    waypoints: [
      { x: -33665, y: 0, z: 2055, labelZh: '向新馬路石獅甲潑第一樽紅油', radius: 14 },
      { x: -33725, y: 0, z: 2125, labelZh: '趕往下環街石獅乙潑第二樽紅油', radius: 14 },
      { x: -33615, y: 0, z: 1980, labelZh: '衝上大三巴石獅丙潑最後一樽紅油！', radius: 16 },
    ],
    timeLimitSec: 120,
    wantedTrigger: 2,
  },
  {
    id: 'mo_guia_race',
    code: '澳門飆車',
    titleZh: '東望洋窄彎地下格蘭披治',
    protagonist: 'any',
    regionId: 'hk-macau',
    entryCondition: '於東望洋賽道起點報賽',
    locationZh: '東望洋窄彎 → 西灣大橋 → 路氹金光大道',
    allowedVerbs: ['高速飆車', '手煞甩尾', 'NOS 加速'],
    winCondition: '限時衝過全部賽道檢查點贏得彩金',
    failCondition: '超時或棄車',
    rewardCurrency: 'MOP',
    rewardAmount: 4000,
    secondApproachZh: '八號風球時可挑戰西灣大橋下層密封管道極速衝線',
    startPos: { x: -33520, y: 0, z: 1955 },
    waypoints: [
      { x: -33450, y: 0, z: 2110, labelZh: '檢查點 1：葡京彎窄道甩尾！', radius: 28 },
      { x: -33640, y: 15, z: 2440, labelZh: '檢查點 2：全速飛越西灣大橋！', radius: 34 },
      { x: -33640, y: 0, z: 2740, labelZh: '終點：衝線路氹金光大道！', radius: 30 },
    ],
    timeLimitSec: 110,
  },
  {
    id: 'nt_grey_cargo',
    code: '新界灰區',
    titleZh: '屯門／流浮山灰區高危運貨單',
    protagonist: 'any',
    regionId: 'hk-macau',
    entryCondition: '屯門工業區、流浮山或三角網暗網密單接取',
    locationZh: '屯門工業區 → 屯門公路 → 葵涌幹線 → 旺角交貨點',
    allowedVerbs: ['駕車運貨', '新界私油補 NOS', '甩開警方攔截'],
    winCondition: '限時將灰區貨箱送抵旺角交收暗巷',
    failCondition: '超時或被拉',
    rewardCurrency: 'HKD',
    rewardAmount: 2500,
    secondApproachZh: '先去屯門／元朗私油站 HK$45 秒滿 NOS 衝線',
    startPos: { x: -18610, y: 0, z: -12270 },
    waypoints: [
      { x: -3380, y: 0, z: -6856, labelZh: '經屯門公路高速衝過葵涌幹線', radius: 85 },
      { x: 1185, y: 0, z: -4337, labelZh: '送達旺角道交貨點收錢！', radius: 48 },
    ],
    timeLimitSec: 420,
    wantedTrigger: 2,
  },
  {
    id: 'tw_wentao_range',
    code: '台灣實戰',
    titleZh: '陽明山靶場【戰術清算】實彈演練',
    protagonist: 'wentao',
    regionId: 'taiwan',
    entryCondition: '李文濤抵達台北陽明山靶場',
    locationZh: '台北市・陽明山靶場',
    allowedVerbs: ['消音 HK USP', '按 Q 開【戰術清算】', '連鎖爆頭標靶'],
    winCondition: '擊破全部 5 個戰術標靶完成演練',
    failCondition: '超時或離開靶場',
    rewardCurrency: 'TWD',
    rewardAmount: 12000,
    secondApproachZh: '按 Q 啟用【戰術清算】自動鎖頭連殺全部標靶',
    startPos: { x: 110, y: 20, z: -430 },
    waypoints: [
      { x: 110, y: 20, z: -445, labelZh: '用消音 USP 或【戰術清算】擊倒 5 個靶場標靶！', radius: 40 },
    ],
    timeLimitSec: 90,
  },
  {
    id: 'hk_central_delivery',
    code: '街頭速遞',
    titleZh: '中環 → 灣仔會展深夜急件速遞',
    protagonist: 'any',
    regionId: 'hk-macau',
    entryCondition: '於街頭任務板隨時接單（中環即時起步）',
    locationZh: '中環干諾道中 → 金鐘夏慤道 → 灣仔會展海濱',
    allowedVerbs: ['夜狼 R34 疾走', '靠左行駛', '極速送貨'],
    winCondition: '限時內沿夏慤道將密件送達金鐘及灣仔會展接頭人',
    failCondition: '超時或掛咗',
    rewardCurrency: 'HKD',
    rewardAmount: 1800,
    secondApproachZh: '開啟阿傑【極速專注】高速切線避開灣仔車流',
    startPos: { x: 242, y: 0, z: 29 },
    waypoints: [
      { x: 640, y: 0, z: 58, labelZh: '沿夏慤道全速駛往金鐘海濱交收點', radius: 34 },
      { x: 1220, y: 0, z: -165, labelZh: '將急件送抵灣仔會展海濱完成收錢！', radius: 42 },
    ],
    timeLimitSec: 120,
  },
  {
    id: 'hk_harbour_sprint',
    code: '霓虹飆車',
    titleZh: '維港雨夜極速衝線（中環 → 銅鑼灣）',
    protagonist: 'any',
    regionId: 'hk-macau',
    entryCondition: '於街頭任務板挑戰雨夜飆車',
    locationZh: '中環干諾道 → 灣仔告士打道 → 銅鑼灣海濱',
    allowedVerbs: ['NOS 氮氣衝刺', '濕地手煞甩尾', '甩開警車'],
    winCondition: '在微雨濕滑路面上限時衝過全部檢查點',
    failCondition: '超時或被拉',
    rewardCurrency: 'HKD',
    rewardAmount: 2600,
    secondApproachZh: '入中環車房補滿 NOS 後開【極速專注】過彎零失控',
    startPos: { x: 242, y: 0, z: 29 },
    waypoints: [
      { x: 1020, y: 0, z: 95, labelZh: '檢查點 1：高速掠過灣仔告士打道！', radius: 44 },
      { x: 1820, y: 0, z: 120, labelZh: '檢查點 2：衝入軒尼詩道霓虹直路！', radius: 48 },
      { x: 2650, y: 0, z: 90, labelZh: '終點：銅鑼灣霓虹商圈全速衝線！', radius: 52 },
    ],
    timeLimitSec: 130,
    wantedTrigger: 1,
  },
  {
    id: 'hk_mk_intercept',
    code: '街頭追截',
    titleZh: '旺角霓虹暗巷截擊收數黨',
    protagonist: 'any',
    regionId: 'hk-macau',
    entryCondition: '於街頭任務板接取旺角清場懸賞',
    locationZh: '旺角道霓虹街區',
    allowedVerbs: ['港鐵快傳或駕車趕赴', '消音 USP / 折凳清場'],
    winCondition: '擊倒旺角道 3 名收數打手奪回現金袋',
    failCondition: '超時或掛咗',
    rewardCurrency: 'HKD',
    rewardAmount: 2800,
    secondApproachZh: '用消音手槍暗殺零通緝，或搭港鐵直抵旺角站開打',
    startPos: { x: 1185, y: 0, z: -4337 },
    waypoints: [
      { x: 1192, y: 0, z: -4352, labelZh: '清除旺角道 3 名收數打手奪回現金！', radius: 34 },
    ],
    timeLimitSec: 180,
  },
];

export interface ActiveMissionRuntime {
  spec: MissionSlotSpec;
  stepIndex: number;
  timeRemainingSec: number;
  killsRequired: number;
  killsDone: number;
}

/**
 * 8-Slot Mission Engine with persistent step tracking (fixing legacy load-reset bug)
 * and zero-second seamless return of player control.
 */
export class MissionEngine {
  private active: ActiveMissionRuntime | null = null;
  private completed = new Set<string>();

  constructor(completedIds: string[] = []) {
    for (const id of completedIds) this.completed.add(id);
  }

  getCatalog(): MissionSlotSpec[] {
    return MISSION_CATALOG;
  }

  getSpec(id: string): MissionSlotSpec | undefined {
    return MISSION_CATALOG.find((m) => m.id === id);
  }

  getActive(): ActiveMissionRuntime | null {
    return this.active;
  }

  getCompletedIds(): string[] {
    return Array.from(this.completed);
  }

  startMission(id: string, resumeStep = 0): ActiveMissionRuntime | null {
    const spec = this.getSpec(id);
    if (!spec) return null;
    const step = Math.max(0, Math.min(spec.waypoints.length - 1, resumeStep));
    const killsRequired =
      id === 's1_berth8_prologue' && step === 0
        ? 3
        : id === 'tw_wentao_range'
          ? 5
          : id === 'hk_mk_intercept'
            ? 3
            : 0;

    this.active = {
      spec,
      stepIndex: step,
      timeRemainingSec: spec.timeLimitSec ?? 180,
      killsRequired,
      killsDone: 0,
    };
    return this.active;
  }

  recordMissionKill(): void {
    if (!this.active || this.active.killsRequired <= 0) return;
    this.active.killsDone++;
  }

  cancelAsFailed(): MissionSlotSpec | null {
    const spec = this.active?.spec ?? null;
    this.active = null;
    return spec;
  }

  /**
   * Checks waypoint arrival & timer. Returns 'passed' | 'failed' | 'step_advanced' | null.
   */
  update(
    dt: number,
    playerX: number,
    playerZ: number,
    currentRegion: RegionId,
    _protagonist: ProtagonistId
  ): { event: 'passed' | 'failed' | 'step_advanced' | null; spec?: MissionSlotSpec } {
    if (!this.active) return { event: null };
    const { spec } = this.active;
    if (spec.regionId !== currentRegion) return { event: null };

    this.active.timeRemainingSec -= dt;
    if (this.active.timeRemainingSec <= 0) {
      const failedSpec = spec;
      this.active = null;
      return { event: 'failed', spec: failedSpec };
    }

    const wp = spec.waypoints[this.active.stepIndex];
    const dist = Math.hypot(playerX - wp.x, playerZ - wp.z);
    const killGateMet =
      this.active.killsRequired === 0 || this.active.killsDone >= this.active.killsRequired;

    if ((dist <= wp.radius && killGateMet) || (this.active.killsRequired > 0 && this.active.killsDone >= this.active.killsRequired && spec.id === 'tw_wentao_range')) {
      this.active.stepIndex++;
      this.active.killsRequired = 0;
      this.active.killsDone = 0;

      if (this.active.stepIndex >= spec.waypoints.length) {
        this.completed.add(spec.id);
        this.active = null;
        return { event: 'passed', spec };
      }
      return { event: 'step_advanced', spec };
    }

    return { event: null };
  }
}

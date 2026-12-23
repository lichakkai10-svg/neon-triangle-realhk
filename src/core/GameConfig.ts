import type {
  CurrencyCode,
  ProtagonistId,
  ProtagonistState,
  QualityPreset,
  WeatherMode,
} from './types';

export const SCALE = {
  HUMAN_HEIGHT: 1.8,
  HUMAN_RADIUS: 0.38,
  CAR_LENGTH: 4.4,
  CAR_HEIGHT: 1.4,
  CAR_WIDTH: 1.92,
  ARCADE_DEPTH: 2.0,
  ARCADE_HEIGHT: 3.1,
  MACAU_ARCH_DEPTH: 3.5,
} as const;

export const RENDER_BUDGET = {
  MAX_DRAW_CALLS_PER_ZONE: 250,
  MAX_DYNAMIC_SHADOW_LIGHTS: 2,
  SHADOW_MAP_SIZE: 2048,
} as const;

export const CAMERA_SPECS = {
  driving: { back: 6.0, up: 2.2, lookAhead: 4.2, fov: 62 },
  onFoot: { back: 4.5, up: 2.0, lookAhead: 1.5, fov: 58 },
  aiming: { back: 2.95, up: 1.72, right: 0.75, lookAhead: 12.0, fov: 46 },
  hood: { forward: 0.65, up: 1.32, lookAhead: 16.0, fov: 68 },
  interior: { back: 3.1, up: 1.75, lookAhead: 1.2, fov: 56 },
  drone: { height: 22.0, back: 6.0, fov: 65 },
} as const;

export const ABILITY_SPEC = {
  MAX_ENERGY: 100,
  COST: 30,
  DURATION_SEC: 6,
  REGEN_PER_SEC: 5,
  KIT_TIME_SCALE: 0.5,
  WENTAO_TIME_SCALE: 0.65,
  FAI_DAMAGE_MULT: 0.5,
  FAI_OFFENSE_MULT: 2.0,
} as const;

export const HEAT_SPEC = {
  MAX_HEAT: 100,
  STAR_THRESHOLDS: [10, 25, 45, 65, 85] as const,
  DECAY_PER_SEC_HIDDEN: 4.2,
  DECAY_PER_SEC_TRAM_FERRY: 8.5,
  CCTV_LOCK_SEC: 2.0,
  CCTV_MULTIPLIER: 1.8,
  MBURGER_REDUCE: 20,
  GARAGE_RESPRAY_REDUCE: 50,
  CONVENIENCE_FINE_REDUCE: 15,
  JAMMER_DURATION_SEC: 15,
} as const;

export const WEATHER_PROFILES: Record<
  WeatherMode,
  {
    grip: number;
    pedDensity: number;
    policeCooldownMult: number;
    signHazard: boolean;
    rainIntensity: number;
    fogDensity: number;
    roadRoughness: number;
    labelZh: string;
    saiVanLowerDeckOnly: boolean;
  }
> = {
  clear: {
    grip: 1.0,
    pedDensity: 1.0,
    policeCooldownMult: 1.0,
    signHazard: false,
    rainIntensity: 0,
    fogDensity: 0.00055,
    roadRoughness: 0.72,
    labelZh: '晴朗',
    saiVanLowerDeckOnly: false,
  },
  rain_night: {
    grip: 0.78,
    pedDensity: 0.7,
    policeCooldownMult: 1.1,
    signHazard: false,
    rainIntensity: 0.65,
    fogDensity: 0.00145,
    roadRoughness: 0.14,
    labelZh: '微雨夜景',
    saiVanLowerDeckOnly: false,
  },
  typhoon_t3: {
    grip: 0.8,
    pedDensity: 0.5,
    policeCooldownMult: 1.15,
    signHazard: false,
    rainIntensity: 0.55,
    fogDensity: 0.0016,
    roadRoughness: 0.22,
    labelZh: '三號風球',
    saiVanLowerDeckOnly: false,
  },
  typhoon_t8: {
    grip: 0.35,
    pedDensity: 0.15,
    policeCooldownMult: 2.0,
    signHazard: true,
    rainIntensity: 1.0,
    fogDensity: 0.00235,
    roadRoughness: 0.11,
    labelZh: '八號風球・黑雨',
    saiVanLowerDeckOnly: true,
  },
};

export const QUALITY_SETTINGS: Record<
  QualityPreset,
  {
    shadowSize: number;
    pixelRatioCap: number;
    chunkRadius: number;
    maxTraffic: number;
    maxPeds: number;
    rainCount: number;
    wetReflectionStrength: number;
  }
> = {
  high: {
    shadowSize: 2048,
    pixelRatioCap: 2.0,
    chunkRadius: 4,
    maxTraffic: 36,
    maxPeds: 34,
    rainCount: 1600,
    wetReflectionStrength: 1.75,
  },
  medium: {
    shadowSize: 1024,
    pixelRatioCap: 1.5,
    chunkRadius: 3,
    maxTraffic: 24,
    maxPeds: 22,
    rainCount: 950,
    wetReflectionStrength: 1.25,
  },
  low: {
    shadowSize: 512,
    pixelRatioCap: 1.0,
    chunkRadius: 2,
    maxTraffic: 14,
    maxPeds: 12,
    rainCount: 450,
    wetReflectionStrength: 0.7,
  },
};

export const ECONOMY_COSTS = {
  HOSPITAL_FEE_HKD: 450,
  LEGIT_FUEL_HKD: 180,
  ILLICIT_FUEL_HKD: 45,
  GARAGE_RESPRAY_HKD: 200,
  GARAGE_UPGRADE_HKD: 1200,
  FAKE_PASSPORT_HKD: 5000,
  JAMMER_HKD: 900,
  MTR_FARE_BASE_HKD: 18,
  MTR_TUNNEL_HIDE_HKD: 350,
  TRAM_FERRY_FARE_HKD: 5,
  CONVENIENCE_FINE_PAY_HKD: 2000,
  LITTER_FINE_HKD: 3000,
  PARKING_FINE_HKD: 320,
  FIGHT_CLUB_BET_MOP: 1000,
  CASINO_BOAT_BET_HKD: 1000,
} as const;

export const BASE_EXCHANGE_RATES: Record<CurrencyCode, number> = {
  HKD: 1.0,
  MOP: 1.03,
  TWD: 4.12,
};

export const STATUS_LABELS = {
  wasted: { title: '掛咗', subtitle: '送往公立醫院急症室搶救，扣取醫療費 HK$450' },
  busted: { title: '拉咗', subtitle: '被押送瑪嘉烈羈留病房，可撬鎖或切換隊友接手' },
  passed: { title: '搞掂', subtitle: '行動完成，酬勞已入袋' },
  failed: { title: '搞砸', subtitle: '部署失手，底片倒帶重整行動' },
} as const;

export const RADIO_STATIONS = [
  { id: 'harbour1', name: '海港一台', lang: '粵語', bpm: 108, rootHz: 220 },
  { id: 'vic2', name: '維港二台', lang: '粵語懷舊', bpm: 92, rootHz: 196 },
  { id: 'island_news', name: '島嶼新聞網', lang: '國語新聞', bpm: 118, rootHz: 247 },
  { id: 'macau_fm', name: '濠江爵士台', lang: '粵葡雙語', bpm: 88, rootHz: 175 },
  { id: 'mongkok_synth', name: '旺角深夜電音', lang: '純音樂', bpm: 124, rootHz: 146 },
  { id: 'taipei_rock', name: '西門夜市搖滾', lang: '台國語', bpm: 132, rootHz: 165 },
  { id: 'maritime', name: '公海暗波段', lang: '低頻節拍', bpm: 100, rootHz: 130 },
] as const;

export function createInitialProtagonists(): Record<ProtagonistId, ProtagonistState> {
  return {
    kit: {
      id: 'kit',
      nameZh: '阿傑',
      nameEn: 'Kit',
      titleZh: '旺角前地下車手',
      abilityNameZh: '極速專注',
      regionId: 'hk-macau',
      x: 242,
      y: 0,
      z: 29,
      yaw: Math.PI / 2,
      hp: 100,
      maxHp: 100,
      abilityEnergy: 100,
      abilityActiveTime: 0,
      wearingMask: false,
      hasFakePassport: false,
      jammerCharges: 1,
      activeWeapon: 'silenced_usp',
      weapons: ['folding_stool', 'silenced_usp', 'compact_m16'],
      ammo: {
        folding_stool: 999,
        silenced_usp: 60,
        sawed_off: 0,
        compact_m16: 90,
        c4_charge: 2,
      },
      disguise: 'none',
      fineDebt: 0,
    },
    fai: {
      id: 'fai',
      nameZh: '喪彪',
      nameEn: 'Fai',
      titleZh: '澳門前紅棍／疊碼仔',
      abilityNameZh: '狂暴血怒',
      regionId: 'hk-macau',
      x: -33620,
      y: 0,
      z: 2080,
      yaw: 0,
      hp: 120,
      maxHp: 120,
      abilityEnergy: 100,
      abilityActiveTime: 0,
      wearingMask: false,
      hasFakePassport: false,
      jammerCharges: 0,
      activeWeapon: 'sawed_off',
      weapons: ['folding_stool', 'sawed_off', 'compact_m16'],
      ammo: {
        folding_stool: 999,
        silenced_usp: 0,
        sawed_off: 36,
        compact_m16: 90,
        c4_charge: 2,
      },
      disguise: 'none',
      fineDebt: 0,
    },
    wentao: {
      id: 'wentao',
      nameZh: '李文濤',
      nameEn: 'Wen-Tao',
      titleZh: '前北市刑警大隊長',
      abilityNameZh: '戰術清算',
      regionId: 'taiwan',
      x: 110,
      y: 0,
      z: 180,
      yaw: Math.PI,
      hp: 110,
      maxHp: 110,
      abilityEnergy: 100,
      abilityActiveTime: 0,
      wearingMask: false,
      hasFakePassport: true,
      jammerCharges: 1,
      activeWeapon: 'silenced_usp',
      weapons: ['folding_stool', 'silenced_usp', 'compact_m16', 'c4_charge'],
      ammo: {
        folding_stool: 999,
        silenced_usp: 84,
        sawed_off: 0,
        compact_m16: 120,
        c4_charge: 4,
      },
      disguise: 'none',
      fineDebt: 0,
    },
  };
}

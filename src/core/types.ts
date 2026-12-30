export type RegionId = 'hk-macau' | 'taiwan';
export type DriveSide = 'left' | 'right';
export type CurrencyCode = 'HKD' | 'MOP' | 'TWD';
export type QualityPreset = 'high' | 'medium' | 'low';
export type WeatherMode = 'clear' | 'rain_night' | 'typhoon_t3' | 'typhoon_t8';
export type ProtagonistId = 'kit' | 'fai' | 'wentao';
export type CameraMode = 'driving' | 'onFoot' | 'aiming' | 'hood' | 'drone' | 'interior' | 'menu';

export type WeaponId =
  | 'folding_stool'
  | 'silenced_usp'
  | 'sawed_off'
  | 'compact_m16'
  | 'c4_charge';

export type VehicleType =
  | 'nightwolf_r34'
  | 'red_crown_taxi'
  | 'red_beast_minibus'
  | 'black_box_mpv'
  | 'police_cruiser'
  | 'swat_armored'
  | 'double_decker'
  | 'macau_shuttle'
  | 'daifei_boat'
  | 'cygnus_scooter'
  | 'cargo_van';

export type SurfaceKind = 'road' | 'terrain' | 'bridge' | 'tunnel' | 'water' | 'lower_bridge';

export type TaiwanCityId =
  | 'taipei'
  | 'new_taipei'
  | 'taoyuan'
  | 'hsinchu'
  | 'taichung'
  | 'tainan'
  | 'kaohsiung';

export type ZoneKind =
  | 'mtr'
  | 'gas_legit'
  | 'gas_illicit'
  | 'garage'
  | 'm_burger'
  | 'chungking'
  | 'apliu_tech'
  | 'airport_gate'
  | 'hospital'
  | 'mission_start'
  | 'fengshui_lion'
  | 'fight_club'
  | 'money_changer'
  | 'casino_boat'
  | 'convenience_store'
  | 'restricted_compound'
  | 'interior_office'
  | 'border_gate'
  | 'taiwan_range'
  | 'photo_spot';

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface AABB {
  id: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  tag?: 'building' | 'container' | 'gate' | 'barrier' | 'interior_wall';
}

export interface InteractiveZone {
  id: string;
  regionId: RegionId;
  kind: ZoneKind;
  nameZh: string;
  nameEn: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  district: string;
  interiorId?: string;
  missionId?: string;
  meta?: Record<string, string | number | boolean>;
}

export interface RoadNode {
  id: string;
  x: number;
  z: number;
  neighbors: string[];
  hasTrafficLight?: boolean;
  isHighway?: boolean;
  district?: string;
}

export interface DistrictBounds {
  id: string;
  nameZh: string;
  nameEn: string;
  subRegion: 'hk_island' | 'kowloon' | 'new_territories' | 'lantau' | 'macau' | 'taiwan';
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  currency: CurrencyCode;
  hasCCTV?: boolean;
}

export interface StoryHookAnchor {
  id: string;
  chapterHint: string;
  titleZh: string;
  regionId: RegionId;
  x: number;
  z: number;
}

export interface WalletState {
  HKD: number;
  MOP: number;
  TWD: number;
  dirtyCashHKD: number;
  bankFrozen: boolean;
}

export interface ProtagonistState {
  id: ProtagonistId;
  nameZh: string;
  nameEn: string;
  titleZh: string;
  abilityNameZh: string;
  regionId: RegionId;
  x: number;
  y: number;
  z: number;
  yaw: number;
  hp: number;
  maxHp: number;
  abilityEnergy: number;
  abilityActiveTime: number;
  wearingMask: boolean;
  hasFakePassport: boolean;
  jammerCharges: number;
  activeWeapon: WeaponId;
  weapons: WeaponId[];
  ammo: Record<WeaponId, number>;
  disguise: 'none' | 'security' | 'dealer' | 'courier' | 'jockey';
  fineDebt: number;
}

export interface MissionSlotSpec {
  id: string;
  code: string;
  titleZh: string;
  protagonist: ProtagonistId | 'any';
  regionId: RegionId;
  entryCondition: string;
  locationZh: string;
  allowedVerbs: string[];
  winCondition: string;
  failCondition: string;
  rewardCurrency: CurrencyCode;
  rewardAmount: number;
  secondApproachZh: string;
  startPos: Vec3Like;
  waypoints: Array<{ x: number; y: number; z: number; labelZh: string; radius: number }>;
  timeLimitSec?: number;
  wantedTrigger?: number;
}

export interface SaveData {
  version: number;
  timestamp: number;
  activeProtagonist: ProtagonistId;
  protagonists: Record<ProtagonistId, ProtagonistState>;
  wallet: WalletState;
  quality: QualityPreset;
  weather: WeatherMode;
  timeOfDay: number;
  completedMissions: string[];
  activeMissionId: string | null;
  activeMissionStep: number;
  fengShuiBroken: boolean;
  fightClubWins: number;
  touchEnabledOverride: boolean | null;
  hk3dTilesMode?: 'photomesh' | 'buildings' | 'off';
  lastLocationLabel?: string;
  photoSpotsFound?: string[];
  tutorialCompleted?: boolean;
}

export type StatusBannerKind = 'wasted' | 'busted' | 'passed' | 'failed';

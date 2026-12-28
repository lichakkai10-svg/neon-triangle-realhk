import type {
  DistrictBounds,
  InteractiveZone,
  RoadNode,
  StoryHookAnchor,
} from '../../core/types';
import type { CCTVNode, RegionVehicleSpawn } from '../IRegionDefinition';

/**
 * TRUE 1:1 REAL HONG KONG (HK1980 Grid, Origin = Central E=834500, N=815900)
 * + Seamless HZMB Bridge Connection to ALL of Macau (Peninsula, Sai Van, Taipa/Cotai, Coloane).
 *
 * Conversion: worldX = Easting - 834500 (+East), worldZ = -(Northing - 815900) (-North, +South).
 */
export const MACAU_OFFSET_X = -32000;
export const MACAU_OFFSET_Z = 2200;

export const HK_MACAU_DISTRICTS: DistrictBounds[] = [
  // Full Hong Kong Island (1:1 Real Meters)
  { id: 'hk_central', nameZh: '中環・金鐘', nameEn: 'CENTRAL / ADMIRALTY', subRegion: 'hk_island', minX: -1400, maxX: 1200, minZ: -600, maxZ: 1100, currency: 'HKD', hasCCTV: true },
  { id: 'hk_wanchai_cwb', nameZh: '灣仔・銅鑼灣', nameEn: 'WAN CHAI / CAUSEWAY BAY', subRegion: 'hk_island', minX: 1200, maxX: 4300, minZ: -600, maxZ: 1800, currency: 'HKD', hasCCTV: true },
  { id: 'hk_east', nameZh: '北角・太古城・柴灣', nameEn: 'NORTH POINT / TAI KOO / CHAI WAN', subRegion: 'hk_island', minX: 4300, maxX: 10500, minZ: -800, maxZ: 5000, currency: 'HKD' },
  { id: 'hk_west', nameZh: '西環・堅尼地城', nameEn: 'SAI WAN / KENNEDY TOWN', subRegion: 'hk_island', minX: -4200, maxX: -1400, minZ: -800, maxZ: 2400, currency: 'HKD' },
  { id: 'hk_peak', nameZh: '半山・太平山頂', nameEn: 'MID-LEVELS / VICTORIA PEAK', subRegion: 'hk_island', minX: -2200, maxX: 1600, minZ: 1100, maxZ: 2900, currency: 'HKD' },
  { id: 'hk_south', nameZh: '香港仔・淺水灣・赤柱', nameEn: 'ABERDEEN / REPULSE BAY', subRegion: 'hk_island', minX: -2200, maxX: 7500, minZ: 2900, maxZ: 8000, currency: 'HKD' },

  // Full Kowloon Peninsula + Kwai Chung / Tsuen Wan (1:1 Real Meters)
  { id: 'kln_tst_mk', nameZh: '尖沙咀・油麻地・旺角', nameEn: 'TST / YAU MA TEI / MONG KOK', subRegion: 'kowloon', minX: -1200, maxX: 2800, minZ: -4900, maxZ: -900, currency: 'HKD', hasCCTV: true },
  { id: 'kln_ssp', nameZh: '深水埗・長沙灣・荔枝角', nameEn: 'SHAM SHUI PO / CHEUNG SHA WAN', subRegion: 'kowloon', minX: -2600, maxX: 1600, minZ: -7800, maxZ: -4900, currency: 'HKD', hasCCTV: true },
  { id: 'kln_east', nameZh: '紅磡・九龍城・啟德・觀塘', nameEn: 'HUNG HOM / KAI TAK / KWUN TONG', subRegion: 'kowloon', minX: 2800, maxX: 10000, minZ: -8200, maxZ: -900, currency: 'HKD' },
  { id: 'kln_kwaichung', nameZh: '葵涌第 8 泊位貨櫃碼頭・青衣', nameEn: 'KWAI CHUNG TERMINAL 8 / TSING YI', subRegion: 'kowloon', minX: -9500, maxX: -2600, minZ: -10200, maxZ: -3200, currency: 'HKD' },

  // New Territories (6 Core Specified Districts in Real 1:1 Meters)
  { id: 'nt_shatin', nameZh: '新界・沙田', nameEn: 'SHA TIN', subRegion: 'new_territories', minX: 500, maxX: 10500, minZ: -18000, maxZ: -8200, currency: 'HKD' },
  { id: 'nt_north', nameZh: '新界・北區（上水・粉嶺）', nameEn: 'NORTH DISTRICT', subRegion: 'new_territories', minX: -8500, maxX: 5000, minZ: -29000, maxZ: -18000, currency: 'HKD' },
  { id: 'nt_yuenlong', nameZh: '新界・元朗', nameEn: 'YUEN LONG', subRegion: 'new_territories', minX: -15800, maxX: -8500, minZ: -22500, maxZ: -14500, currency: 'HKD' },
  { id: 'nt_hungshuikiu', nameZh: '新界・洪水橋', nameEn: 'HUNG SHUI KIU', subRegion: 'new_territories', minX: -18500, maxX: -15800, minZ: -19500, maxZ: -14500, currency: 'HKD' },
  { id: 'nt_laufausan', nameZh: '新界・流浮山', nameEn: 'LAU FAU SHAN', subRegion: 'new_territories', minX: -21000, maxX: -15800, minZ: -24000, maxZ: -19500, currency: 'HKD' },
  { id: 'nt_tuenmun', nameZh: '新界・屯門工業區', nameEn: 'TUEN MUN', subRegion: 'new_territories', minX: -23000, maxX: -11500, minZ: -14500, maxZ: -8000, currency: 'HKD' },

  // Lantau & HZMB
  { id: 'lantau_airport', nameZh: '大嶼山・赤鱲角機場口岸', nameEn: 'CHEK LAP KOK AIRPORT / HZMB PORT', subRegion: 'lantau', minX: -27500, maxX: -19500, minZ: -5500, maxZ: 1500, currency: 'HKD', hasCCTV: true },
  { id: 'lantau_taio', nameZh: '大嶼山・大澳碼頭', nameEn: 'TAI O PIER', subRegion: 'lantau', minX: -32500, maxX: -27500, minZ: 1000, maxZ: 5500, currency: 'HKD' },
  { id: 'hzmb_bridge', nameZh: '港珠澳大橋跨海段', nameEn: 'HZMB CROSS-SEA BRIDGE', subRegion: 'lantau', minX: -33200, maxX: -25500, minZ: -3500, maxZ: 2800, currency: 'HKD' },

  // ALL of Macau (Peninsula, Sai Van Bridge, Taipa, Cotai, Coloane) at west end of HZMB
  { id: 'mo_peninsula', nameZh: '澳門半島・大三巴・新馬路・東望洋', nameEn: 'MACAU PENINSULA / GUIA', subRegion: 'macau', minX: MACAU_OFFSET_X - 1980, maxX: MACAU_OFFSET_X - 1330, minZ: MACAU_OFFSET_Z - 440, maxZ: MACAU_OFFSET_Z + 175, currency: 'MOP', hasCCTV: true },
  { id: 'mo_saivan', nameZh: '澳門・西灣大橋', nameEn: 'SAI VAN BRIDGE', subRegion: 'macau', minX: MACAU_OFFSET_X - 1720, maxX: MACAU_OFFSET_X - 1560, minZ: MACAU_OFFSET_Z + 175, maxZ: MACAU_OFFSET_Z + 305, currency: 'MOP' },
  { id: 'mo_taipa_cotai', nameZh: '澳門・氹仔・路氹金光大道', nameEn: 'TAIPA / COTAI STRIP', subRegion: 'macau', minX: MACAU_OFFSET_X - 1980, maxX: MACAU_OFFSET_X - 1330, minZ: MACAU_OFFSET_Z + 305, maxZ: MACAU_OFFSET_Z + 740, currency: 'MOP', hasCCTV: true },
  { id: 'mo_coloane', nameZh: '澳門・路環舊村船廠', nameEn: 'COLOANE SHIPYARD', subRegion: 'macau', minX: MACAU_OFFSET_X - 1980, maxX: MACAU_OFFSET_X - 1330, minZ: MACAU_OFFSET_Z + 740, maxZ: MACAU_OFFSET_Z + 1120, currency: 'MOP' },
];

export const HK_MACAU_ROAD_NODES: RoadNode[] = [
  // HK Island real Connaught / Harcourt / Hennessy corridor (for traffic AI near player)
  { id: 'hk_w', x: -1600, z: -260, neighbors: ['hk_c1'] },
  { id: 'hk_c1', x: 92, z: 224, neighbors: ['hk_w', 'hk_c2'], hasTrafficLight: true },
  { id: 'hk_c2', x: 242, z: 29, neighbors: ['hk_c1', 'hk_wc'], hasTrafficLight: true },
  { id: 'hk_wc', x: 1820, z: 120, neighbors: ['hk_c2', 'hk_cwb', 'tunnel_s'], hasTrafficLight: true },
  { id: 'hk_cwb', x: 2650, z: 90, neighbors: ['hk_wc'] },

  // Cross-Harbour Tunnel -> TST -> Mong Kok -> Sham Shui Po -> Kwai Chung
  { id: 'tunnel_s', x: 2420, z: -150, neighbors: ['hk_wc', 'tunnel_n'] },
  { id: 'tunnel_n', x: 2350, z: -1650, neighbors: ['tunnel_s', 'tst_hub'] },
  { id: 'tst_hub', x: 1215, z: -1790, neighbors: ['tunnel_n', 'mk_center'], hasTrafficLight: true },
  { id: 'mk_center', x: 1185, z: -4337, neighbors: ['tst_hub', 'ssp_hub'], hasTrafficLight: true },
  { id: 'ssp_hub', x: 72, z: -5252, neighbors: ['mk_center', 'kc_port'], hasTrafficLight: true },
  { id: 'kc_port', x: -3380, z: -6856, neighbors: ['ssp_hub', 'tm_hub', 'airport_hub'], isHighway: true },

  // New Territories Hubs
  { id: 'st_hub', x: 4265, z: -12776, neighbors: ['mk_center'] },
  { id: 'tm_hub', x: -18632, z: -12290, neighbors: ['kc_port', 'yl_hub'] },
  { id: 'yl_hub', x: -11598, z: -17982, neighbors: ['tm_hub'] },
  { id: 'airport_hub', x: -23460, z: -1917, neighbors: ['kc_port'], isHighway: true },

  // Macau Peninsula -> Sai Van -> Taipa/Cotai -> Coloane
  { id: 'mo_port', x: MACAU_OFFSET_X - 1360, z: MACAU_OFFSET_Z + 100, neighbors: ['mo_oldtown', 'mo_saivan_n'] },
  { id: 'mo_oldtown', x: MACAU_OFFSET_X - 1640, z: MACAU_OFFSET_Z - 120, neighbors: ['mo_port', 'mo_guia', 'mo_saivan_n'], hasTrafficLight: true },
  { id: 'mo_guia', x: MACAU_OFFSET_X - 1520, z: MACAU_OFFSET_Z - 260, neighbors: ['mo_oldtown'] },
  { id: 'mo_saivan_n', x: MACAU_OFFSET_X - 1640, z: MACAU_OFFSET_Z + 130, neighbors: ['mo_port', 'mo_oldtown', 'mo_saivan_s'] },
  { id: 'mo_saivan_s', x: MACAU_OFFSET_X - 1640, z: MACAU_OFFSET_Z + 350, neighbors: ['mo_saivan_n', 'mo_cotai', 'mo_coloane'] },
  { id: 'mo_cotai', x: MACAU_OFFSET_X - 1640, z: MACAU_OFFSET_Z + 540, neighbors: ['mo_saivan_s', 'mo_coloane'], hasTrafficLight: true },
  { id: 'mo_coloane', x: MACAU_OFFSET_X - 1640, z: MACAU_OFFSET_Z + 900, neighbors: ['mo_cotai'] },
];

export const HK_MACAU_ZONES: InteractiveZone[] = [
  // Physical MTR Stations at TRUE 1:1 Hong Kong Coordinates!
  { id: 'mtr_central', regionId: 'hk-macau', kind: 'mtr', nameZh: '港鐵中環站（遮打道｜快傳／維修隧道）', nameEn: 'CENTRAL MTR', x: 186, y: 0, z: 101, radius: 14, district: '中環' },
  { id: 'mtr_tst', regionId: 'hk-macau', kind: 'mtr', nameZh: '港鐵尖沙咀站（海防道／彌敦道）', nameEn: 'TSIM SHA TSUI MTR', x: 1215, y: 0, z: -1790, radius: 14, district: '尖沙咀' },
  { id: 'mtr_mongkok', regionId: 'hk-macau', kind: 'mtr', nameZh: '港鐵旺角站（旺角道｜快傳／維修隧道）', nameEn: 'MONG KOK MTR', x: 1185, y: 0, z: -4337, radius: 14, district: '旺角' },
  { id: 'mtr_ssp', regionId: 'hk-macau', kind: 'mtr', nameZh: '港鐵深水埗站（大南街／鴨寮街）', nameEn: 'SHAM SHUI PO MTR', x: 72, y: 0, z: -5252, radius: 14, district: '深水埗' },
  { id: 'mtr_shatin', regionId: 'hk-macau', kind: 'mtr', nameZh: '港鐵沙田站（大埔公路沙田段）', nameEn: 'SHA TIN MTR', x: 4265, y: 0, z: -12776, radius: 15, district: '沙田' },
  { id: 'mtr_tuenmun', regionId: 'hk-macau', kind: 'mtr', nameZh: '港鐵屯門站（青山公路屯門段）', nameEn: 'TUEN MUN MTR', x: -18632, y: 0, z: -12290, radius: 15, district: '屯門' },
  { id: 'mtr_yuenlong', regionId: 'hk-macau', kind: 'mtr', nameZh: '港鐵元朗站（青山公路元朗段）', nameEn: 'YUEN LONG MTR', x: -11598, y: 0, z: -17982, radius: 15, district: '元朗' },
  { id: 'mtr_airport', regionId: 'hk-macau', kind: 'mtr', nameZh: '機場快線赤鱲角站（駿運路）', nameEn: 'AIRPORT EXPRESS', x: -23460, y: 0, z: -1917, radius: 16, district: '赤鱲角機場' },
  { id: 'mtr_hzmb', regionId: 'hk-macau', kind: 'mtr', nameZh: '港珠澳香港口岸站', nameEn: 'HZMB HK PORT', x: -21500, y: 0, z: -1900, radius: 16, district: '港珠澳口岸' },

  // Enterable Hero Interiors & Parody Hubs (on Real HK Streets!)
  { id: 'mburger_central', regionId: 'hk-macau', kind: 'm_burger', nameZh: '牡丹樓 M-Burger（干諾道中｜避風頭／補血／換裝）', nameEn: 'M-BURGER CENTRAL', x: 278, y: 0, z: 42, radius: 12, district: '中環', interiorId: 'm_burger' },
  { id: 'mburger_mk', regionId: 'hk-macau', kind: 'm_burger', nameZh: '牡丹樓 M-Burger（旺角店）', nameEn: 'M-BURGER MONG KOK', x: 1165, y: 0, z: -4310, radius: 12, district: '旺角', interiorId: 'm_burger' },
  { id: 'chungking_mansions', regionId: 'hk-macau', kind: 'chungking', nameZh: '重慶大廈黑市走廊（尖沙咀｜假護照心跳 QTE）', nameEn: 'CHUNGKING MANSIONS', x: 1280, y: 0, z: -1745, radius: 14, district: '尖沙咀', interiorId: 'chungking' },
  { id: 'apliu_tech', regionId: 'hk-macau', kind: 'apliu_tech', nameZh: '深水埗鴨寮街電子檔（信號干擾器）', nameEn: 'APLIU ST TECH STALL', x: 225, y: 0, z: -5347, radius: 13, district: '深水埗', interiorId: 'apliu' },
  { id: 'kwai_chung_office', regionId: 'hk-macau', kind: 'interior_office', nameZh: '葵涌第 8 泊位辦事處', nameEn: 'BERTH 8 OFFICE', x: -3380, y: 0, z: -6856, radius: 14, district: '葵涌碼頭', interiorId: 'berth8_office' },
  { id: 'store_8_mk', regionId: 'hk-macau', kind: 'convenience_store', nameZh: '8 仔便利店（繳罰款降熱度／補給）', nameEn: '8-MART CONVENIENCE', x: 1208, y: 0, z: -4365, radius: 12, district: '旺角' },

  // Garages & Fuel Stations (Legit vs NT Illicit)
  { id: 'garage_central', regionId: 'hk-macau', kind: 'garage', nameZh: '中環地下車房（夏慤道｜噴油降 50 熱度／改裝）', nameEn: 'CENTRAL GARAGE', x: 210, y: 0, z: 22, radius: 14, district: '中環' },
  { id: 'garage_mk', regionId: 'hk-macau', kind: 'garage', nameZh: '旺角噴漆車房（噴油降 50 熱度／NOS）', nameEn: 'MONG KOK GARAGE', x: 1140, y: 0, z: -4360, radius: 14, district: '旺角' },
  { id: 'garage_macau', regionId: 'hk-macau', kind: 'garage', nameZh: '路氹改裝車房', nameEn: 'COTAI GARAGE', x: MACAU_OFFSET_X - 1580, y: 0, z: MACAU_OFFSET_Z + 560, radius: 14, district: '路氹' },
  { id: 'gas_central', regionId: 'hk-macau', kind: 'gas_legit', nameZh: '正規油站（HK$180 安全滿油）', nameEn: 'FUEL STATION', x: 345, y: 0, z: 45, radius: 13, district: '金鐘' },
  { id: 'gas_illicit_yl', regionId: 'hk-macau', kind: 'gas_illicit', nameZh: '元朗私油站（HK$45 秒滿 NOS｜消防掃場風險）', nameEn: 'YUEN LONG ILLICIT FUEL', x: -11640, y: 0, z: -18020, radius: 14, district: '元朗' },
  { id: 'gas_illicit_tm', regionId: 'hk-macau', kind: 'gas_illicit', nameZh: '屯門工業區私油站（HK$45 秒滿 NOS）', nameEn: 'TUEN MUN ILLICIT FUEL', x: -18680, y: 0, z: -12330, radius: 14, district: '屯門' },

  // Border Crossing, Airport & Marine
  { id: 'airport_tw_gate', regionId: 'hk-macau', kind: 'airport_gate', nameZh: '赤鱲角離境閘口（飛往台灣）', nameEn: 'FLY TO TAIWAN GATE', x: -23420, y: 0, z: -1910, radius: 18, district: '赤鱲角機場' },
  { id: 'hzmb_ram_gate', regionId: 'hk-macau', kind: 'border_gate', nameZh: '港珠澳大橋口岸閘口（硬闖觸發 4 星）', nameEn: 'HZMB BORDER BARRIER', x: MACAU_OFFSET_X - 515, y: 12, z: MACAU_OFFSET_Z + 340, radius: 18, district: '港珠澳口岸' },
  { id: 'aberdeen_casino_boat', regionId: 'hk-macau', kind: 'casino_boat', nameZh: '香港仔避風塘海上賭船（真規則百家樂）', nameEn: 'FLOATING CASINO BOAT', x: -350, y: -3.2, z: 4250, radius: 24, district: '香港仔避風塘' },

  // Hospitals & Restricted Underground Hooks
  { id: 'hosp_kwongwah', regionId: 'hk-macau', kind: 'hospital', nameZh: '廣華／瑪嘉烈公立醫院', nameEn: 'PUBLIC HOSPITAL', x: 1120, y: 0, z: -3800, radius: 16, district: '油麻地' },
  { id: 'lfs_compound', regionId: 'hk-macau', kind: 'restricted_compound', nameZh: '流浮山禁區據點（灰區運貨／高危）', nameEn: 'LAU FAU SHAN COMPOUND', x: -17650, y: 0, z: -20550, radius: 22, district: '流浮山', missionId: 'nt_grey_cargo' },

  // Macau Exclusive Hubs (Money Changers, Feng Shui Lions, New Lisboa Casino, Coloane Fight Club)
  { id: 'mo_money_changer', regionId: 'hk-macau', kind: 'money_changer', nameZh: '路氹外圍「換錢黨」（暗盤高匯率｜放蛇風險）', nameEn: 'COTAI MONEY CHANGER', x: MACAU_OFFSET_X - 1690, y: 0, z: MACAU_OFFSET_Z + 520, radius: 12, district: '路氹金光大道' },
  { id: 'mo_casino_vip', regionId: 'hk-macau', kind: 'casino_boat', nameZh: '新葡金 VIP 廳（百家樂洗白／門禁卡 S4）', nameEn: 'SUN PO KAM VIP', x: MACAU_OFFSET_X - 1600, y: 0, z: MACAU_OFFSET_Z + 45, radius: 14, district: '澳門半島', interiorId: 'macau_vip', missionId: 's4_lisboa_card' },
  { id: 'mo_fight_club', regionId: 'hk-macau', kind: 'fight_club', nameZh: '路環廢棄船廠地下黑拳（下注＋升抗打）', nameEn: 'COLOANE FIGHT CLUB', x: MACAU_OFFSET_X - 1655, y: 0, z: MACAU_OFFSET_Z + 935, radius: 15, district: '路環船廠' },
  { id: 'mo_lion_1', regionId: 'hk-macau', kind: 'fengshui_lion', nameZh: '新馬路雀籠陣・石獅甲', nameEn: 'FENG SHUI LION #1', x: MACAU_OFFSET_X - 1665, y: 0, z: MACAU_OFFSET_Z - 145, radius: 10, district: '新馬路' },
  { id: 'mo_lion_2', regionId: 'hk-macau', kind: 'fengshui_lion', nameZh: '下環街雀籠陣・石獅乙', nameEn: 'FENG SHUI LION #2', x: MACAU_OFFSET_X - 1725, y: 0, z: MACAU_OFFSET_Z - 75, radius: 10, district: '下環街' },
  { id: 'mo_lion_3', regionId: 'hk-macau', kind: 'fengshui_lion', nameZh: '大三巴牌坊・石獅丙', nameEn: 'FENG SHUI LION #3', x: MACAU_OFFSET_X - 1615, y: 0, z: MACAU_OFFSET_Z - 220, radius: 10, district: '大三巴' },

  // Mission Start Markers
  { id: 'm_s1_kwaichung', regionId: 'hk-macau', kind: 'mission_start', nameZh: '【S1 序章】葵涌第 8 泊位血色交收 → 紅隧突圍', nameEn: 'PROLOGUE: BERTH 8', x: -3365, y: 0, z: -6840, radius: 14, district: '葵涌碼頭', missionId: 's1_berth8_prologue' },
  { id: 'm_s3_daifei', regionId: 'hk-macau', kind: 'mission_start', nameZh: '【S3 偷渡】大澳公海大飛走私往澳門', nameEn: 'TAI O DAI-FEI RUN', x: -30850, y: 0, z: 2850, radius: 15, district: '大澳碼頭', missionId: 's3_taio_daifei' },
  { id: 'm_mo_fengshui', regionId: 'hk-macau', kind: 'mission_start', nameZh: '【澳門開場】喪彪新馬路潑紅油破雀籠陣', nameEn: 'MACAU FENG SHUI RAID', x: MACAU_OFFSET_X - 1615, y: 0, z: MACAU_OFFSET_Z - 115, radius: 12, district: '新馬路', missionId: 'mo_fengshui_break' },
  { id: 'm_mo_guia', regionId: 'hk-macau', kind: 'mission_start', nameZh: '【澳門飆車】東望洋地下格蘭披治', nameEn: 'GUIA UNDERGROUND GP', x: MACAU_OFFSET_X - 1520, y: 0, z: MACAU_OFFSET_Z - 245, radius: 12, district: '東望洋賽道', missionId: 'mo_guia_race' },
  { id: 'm_nt_cargo', regionId: 'hk-macau', kind: 'mission_start', nameZh: '【新界灰區】屯門工業區高危運貨單', nameEn: 'TUEN MUN CARGO RUN', x: -18610, y: 0, z: -12270, radius: 14, district: '屯門工業區', missionId: 'nt_grey_cargo' },

  // Iconic Neon Photo Check-In Spots (霓虹拍照打卡點・每點獎 HK$800)
  { id: 'photo_central_harbour', regionId: 'hk-macau', kind: 'photo_spot', nameZh: '【拍照打卡】中環干諾道・維港霓虹海濱', nameEn: 'PHOTO SPOT: CENTRAL HARBOUR', x: 266, y: 0, z: -14, radius: 13, district: '中環' },
  { id: 'photo_boc_plaza', regionId: 'hk-macau', kind: 'photo_spot', nameZh: '【拍照打卡】中銀大廈・幾何光影廣場', nameEn: 'PHOTO SPOT: BOC TOWER', x: 192, y: 0, z: 255, radius: 15, district: '中環・金鐘' },
  { id: 'photo_wanchai_cec', regionId: 'hk-macau', kind: 'photo_spot', nameZh: '【拍照打卡】灣仔會展・維港海鷗天幕', nameEn: 'PHOTO SPOT: HKCEC HARBOUR', x: 1220, y: 0, z: -165, radius: 18, district: '灣仔' },
  { id: 'photo_tst_promenade', regionId: 'hk-macau', kind: 'photo_spot', nameZh: '【拍照打卡】尖沙咀海濱・對岸港島天際線', nameEn: 'PHOTO SPOT: TST PROMENADE', x: 1225, y: 0, z: -1580, radius: 18, district: '尖沙咀' },
  { id: 'photo_mk_neon', regionId: 'hk-macau', kind: 'photo_spot', nameZh: '【拍照打卡】旺角道・經典直排霓虹招牌街', nameEn: 'PHOTO SPOT: MONG KOK NEON', x: 1192, y: 0, z: -4352, radius: 15, district: '旺角' },
  { id: 'photo_macau_ruins', regionId: 'hk-macau', kind: 'photo_spot', nameZh: '【拍照打卡】澳門大三巴牌坊・濠江夜色', nameEn: 'PHOTO SPOT: ST PAUL MACAU', x: MACAU_OFFSET_X - 1615, y: 0, z: MACAU_OFFSET_Z - 210, radius: 16, district: '大三巴' },
];

export const HK_MACAU_CCTV: CCTVNode[] = [
  { id: 'cctv_central_1', x: 242, y: 7, z: 29, radius: 36 },
  { id: 'cctv_central_2', x: 186, y: 7, z: 101, radius: 36 },
  { id: 'cctv_mk_1', x: 1185, y: 7, z: -4337, radius: 38 },
  { id: 'cctv_tst_1', x: 1215, y: 7, z: -1790, radius: 36 },
  { id: 'cctv_airport_1', x: -23460, y: 7, z: -1917, radius: 42 },
  { id: 'cctv_cotai_1', x: MACAU_OFFSET_X - 1640, y: 7, z: MACAU_OFFSET_Z + 520, radius: 36 },
  { id: 'cctv_macau_old', x: MACAU_OFFSET_X - 1640, y: 7, z: MACAU_OFFSET_Z - 120, radius: 32 },
];

export const HK_MACAU_VEHICLE_SPAWNS: RegionVehicleSpawn[] = [
  // Kit's Nightwolf R34 parked right beside Central Connaught Road Central spawn (3.8m away for instant F boarding!)
  { type: 'nightwolf_r34', x: 245.5, y: 0, z: 26.5, yaw: Math.PI / 2 },
  { type: 'nightwolf_r34', x: -3372, y: 0, z: -6850, yaw: Math.PI / 2 },
  // Iconic HK street vehicles along real Connaught Rd Central, Chater Rd, TST & Mong Kok
  { type: 'red_crown_taxi', x: 262, y: 0, z: 34, yaw: Math.PI / 2 },
  { type: 'red_crown_taxi', x: 1218, y: 0, z: -1784, yaw: 0 },
  { type: 'red_beast_minibus', x: 1192, y: 0, z: -4330, yaw: 0 },
  { type: 'double_decker', x: 295, y: 0, z: 42, yaw: Math.PI / 2 },
  { type: 'black_box_mpv', x: 192, y: 0, z: 104, yaw: Math.PI / 2 },
  { type: 'police_cruiser', x: 215, y: 0, z: 25, yaw: Math.PI / 2 },
  { type: 'cygnus_scooter', x: 78, y: 0, z: -5248, yaw: 0 },
  { type: 'cargo_van', x: -18626, y: 0, z: -12286, yaw: Math.PI / 2 },
  { type: 'cargo_van', x: -11592, y: 0, z: -17976, yaw: Math.PI / 2 },
  // Speedboats (Dai-Fei) at Tai O, Macau Inner Harbour, and Aberdeen
  { type: 'daifei_boat', x: -30880, y: -3.2, z: 2880, yaw: -Math.PI / 2 },
  { type: 'daifei_boat', x: MACAU_OFFSET_X - 1345, y: -3.2, z: MACAU_OFFSET_Z + 225, yaw: Math.PI / 2 },
  { type: 'daifei_boat', x: -380, y: -3.2, z: 4280, yaw: Math.PI },
  // Macau street vehicles right beside Fai
  { type: 'black_box_mpv', x: MACAU_OFFSET_X - 1623.5, y: 0, z: MACAU_OFFSET_Z - 118, yaw: 0, colorOverride: '#2c1218' },
  { type: 'macau_shuttle', x: MACAU_OFFSET_X - 1625, y: 0, z: MACAU_OFFSET_Z + 530, yaw: 0 },
  { type: 'nightwolf_r34', x: MACAU_OFFSET_X - 1515, y: 0, z: MACAU_OFFSET_Z - 255, yaw: -Math.PI / 2, colorOverride: '#a91c22' },
  { type: 'police_cruiser', x: MACAU_OFFSET_X - 1610, y: 0, z: MACAU_OFFSET_Z + 80, yaw: Math.PI },
];

export const HK_MACAU_STORY_HOOKS: StoryHookAnchor[] = [
  { id: 'hook_heist1_lisboa', chapterHint: '世紀劫案一', titleZh: '新葡金地下金庫（10 億籌碼與加密帳本）', regionId: 'hk-macau', x: MACAU_OFFSET_X - 1600, z: MACAU_OFFSET_Z + 45 },
  { id: 'hook_heist2_hsbc', chapterHint: '世紀劫案二', titleZh: '中環匯豐總行地庫（港鐵管道潛入）', regionId: 'hk-macau', x: 95, z: 215 },
  { id: 'hook_tungsing_hq', chapterHint: '終局・阿傑線', titleZh: '中環東星總部螺旋停車場與天台停機坪', regionId: 'hk-macau', x: 190, z: 300 },
  { id: 'hook_macau_tower', chapterHint: '第 6 章', titleZh: '澳門旅遊塔 Skywalk 與 BASE Jump', regionId: 'hk-macau', x: MACAU_OFFSET_X - 1580, z: MACAU_OFFSET_Z + 120 },
  { id: 'hook_lfs_lab', chapterHint: '新界地下線', titleZh: '流浮山製毒工廠外圍據點', regionId: 'hk-macau', x: -17650, z: -20550 },
  { id: 'hook_tm_factory', chapterHint: '新界地下線', titleZh: '屯門工業區工廈暗戰', regionId: 'hk-macau', x: -18632, z: -12290 },
];

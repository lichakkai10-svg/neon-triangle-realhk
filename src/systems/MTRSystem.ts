import { ECONOMY_COSTS } from '../core/GameConfig';

export interface MTRStation {
  id: string;
  nameZh: string;
  nameEn: string;
  lineColor: string;
  lineZh: string;
  x: number;
  z: number;
  fareHKD: number;
  hasMaintenanceTunnel: boolean;
}

/**
 * Physical MTR Stations positioned at true 1:1 Hong Kong HK1980 real-world coordinates
 * so players can travel instantly across HK Island, Kowloon, Sha Tin, Tuen Mun, Yuen Long & Airport
 * while RealHKGridStreamer dynamically loads each district's real 3D buildings & streets.
 */
export const MTR_STATIONS: MTRStation[] = [
  { id: 'mtr_central', nameZh: '中環（遮打道）', nameEn: 'Central', lineColor: '#e2231a', lineZh: '荃灣／港島線', x: 186, z: 101, fareHKD: 18, hasMaintenanceTunnel: true },
  { id: 'mtr_tst', nameZh: '尖沙咀（海防道）', nameEn: 'Tsim Sha Tsui', lineColor: '#e2231a', lineZh: '荃灣線', x: 1215, z: -1790, fareHKD: 18, hasMaintenanceTunnel: true },
  { id: 'mtr_mongkok', nameZh: '旺角（旺角道）', nameEn: 'Mong Kok', lineColor: '#e2231a', lineZh: '荃灣／觀塘線', x: 1185, z: -4337, fareHKD: 18, hasMaintenanceTunnel: true },
  { id: 'mtr_ssp', nameZh: '深水埗（鴨寮街）', nameEn: 'Sham Shui Po', lineColor: '#e2231a', lineZh: '荃灣線', x: 72, z: -5252, fareHKD: 18, hasMaintenanceTunnel: true },
  { id: 'mtr_shatin', nameZh: '沙田', nameEn: 'Sha Tin', lineColor: '#53b7e8', lineZh: '東鐵線', x: 4265, z: -12776, fareHKD: 22, hasMaintenanceTunnel: false },
  { id: 'mtr_tuenmun', nameZh: '屯門', nameEn: 'Tuen Mun', lineColor: '#923011', lineZh: '屯馬線', x: -18632, z: -12290, fareHKD: 26, hasMaintenanceTunnel: false },
  { id: 'mtr_yuenlong', nameZh: '元朗', nameEn: 'Yuen Long', lineColor: '#923011', lineZh: '屯馬線', x: -11598, z: -17982, fareHKD: 26, hasMaintenanceTunnel: false },
  { id: 'mtr_airport', nameZh: '赤鱲角機場', nameEn: 'Airport', lineColor: '#00888a', lineZh: '機場快線', x: -23460, z: -1917, fareHKD: 35, hasMaintenanceTunnel: true },
  { id: 'mtr_hzmb', nameZh: '港珠澳口岸', nameEn: 'HZMB Port', lineColor: '#f7941d', lineZh: '口岸接駁', x: -21500, z: -1900, fareHKD: 32, hasMaintenanceTunnel: false },
];

export class MTRSystem {
  getStations(): MTRStation[] {
    return MTR_STATIONS;
  }

  getStationById(id: string): MTRStation | undefined {
    return MTR_STATIONS.find((s) => s.id === id);
  }

  getTunnelHideoutCost(): number {
    return ECONOMY_COSTS.MTR_TUNNEL_HIDE_HKD;
  }
}

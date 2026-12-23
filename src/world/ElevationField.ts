import type { RegionId, SurfaceKind, WeatherMode } from '../core/types';
import { WEATHER_PROFILES } from '../core/GameConfig';
import { MACAU_OFFSET_X, MACAU_OFFSET_Z } from '../regions/hkMacau/HKMacauData';

export interface SurfaceSample {
  y: number;
  kind: SurfaceKind;
}

/**
 * Continuous elevation & surface type resolver for 1:1 Real Hong Kong + Macau + Taiwan.
 * Handles:
 * - Victoria Harbour open water & Pearl River water (Y = -3.2) for Dai-Fei speedboats
 * - Real 1:1 Hong Kong Island, Kowloon, New Territories & Lantau road plane (Y = 0)
 * - HZMB sweeping cable-stayed bridge into Macau (Y = +18..+26m)
 * - Macau Sai Van Bridge dual deck: Upper (+22m) in normal weather, Lower enclosed tunnel (+15m) during T8 Typhoon
 * - Taiwan Taipei Bridge over Tamsui River & Yangmingshan Shooting Range slope
 */
export class ElevationField {
  readonly regionId: RegionId;

  constructor(regionId: RegionId) {
    this.regionId = regionId;
  }

  /**
   * Computes center Z coordinate of the sweeping HZMB bridge link into Macau.
   */
  static getHzmbCenterZ(x: number): number {
    const xStart = MACAU_OFFSET_X - 1340;
    const xEnd = MACAU_OFFSET_X - 320;
    const t = Math.max(0, Math.min(1, (x - xStart) / (xEnd - xStart)));
    return MACAU_OFFSET_Z + 100 + 240 * (t * t * (3 - 2 * t)) + Math.sin(t * Math.PI * 2) * 55;
  }

  sample(x: number, z: number, weatherMode: WeatherMode = 'clear'): SurfaceSample {
    if (this.regionId === 'taiwan') {
      return this.sampleTaiwan(x, z);
    }
    return this.sampleHKMacau(x, z, weatherMode);
  }

  private sampleTaiwan(x: number, z: number): SurfaceSample {
    // Taipei Bridge over Tamsui River (X in [-220, -60], Z near 0)
    if (x >= -230 && x <= -50 && Math.abs(z) <= 22) {
      const t = (x - -230) / 180;
      const arch = Math.sin(t * Math.PI) * 8.5;
      return { y: arch, kind: 'bridge' };
    }
    // Tamsui River channel under Taipei Bridge
    if (x >= -210 && x <= -70 && Math.abs(z) > 22 && Math.abs(z) < 620) {
      return { y: -3.2, kind: 'water' };
    }
    // Yangmingshan Shooting Range elevation (North Taipei: Z < -260)
    if (z < -260) {
      const climb = Math.min(1, (-260 - z) / 220);
      return { y: climb * 26, kind: 'road' };
    }
    return { y: 0, kind: 'road' };
  }

  private sampleHKMacau(x: number, z: number, weatherMode: WeatherMode): SurfaceSample {
    const t8LowerOnly = WEATHER_PROFILES[weatherMode].saiVanLowerDeckOnly;

    // 1. Macau & HZMB West Segment (centered around MACAU_OFFSET_X, MACAU_OFFSET_Z)
    const mx = x - MACAU_OFFSET_X;
    const mz = z - MACAU_OFFSET_Z;
    if (mx >= -2400 && mx <= 200 && mz >= -800 && mz <= 1500) {
      // HZMB cable-stayed bridge span
      if (mx >= -1360 && mx <= -300) {
        const cz = ElevationField.getHzmbCenterZ(x);
        if (Math.abs(z - cz) <= 24) {
          const t = (mx - -1360) / 1060;
          const ramp = Math.sin(t * Math.PI);
          const h = Math.min(26, ramp * 34);
          return { y: h, kind: 'bridge' };
        }
      }
      // Macau Sai Van Bridge dual-deck (mx in [-1668, -1612], mz in [135, 345])
      if (mx >= -1668 && mx <= -1612 && mz >= 135 && mz <= 345) {
        const t = (mz - 135) / 210;
        const ramp = Math.sin(t * Math.PI);
        if (t8LowerOnly) {
          return { y: Math.min(15, ramp * 22), kind: 'lower_bridge' };
        }
        return { y: Math.min(22, ramp * 30), kind: 'bridge' };
      }
      // Macau harbour channel between Peninsula and Taipa
      if (mx >= -1980 && mx <= -1320 && mz > 175 && mz < 305) {
        return { y: -3.2, kind: 'water' };
      }
      // Pearl River Estuary between HK Airport and Macau
      if (mx > -1330 && mx < -190 && mz > -120) {
        return { y: -3.2, kind: 'water' };
      }
      return { y: 0, kind: 'road' };
    }

    // 2. Real 1:1 Victoria Harbour open water corridor (Central/Wan Chai <-> TST/Hung Hom)
    // Cross-Harbour Tunnel (X ~ 2320..2480) & Western Harbour Crossing (X ~ -1320..-1100) stay drivable!
    const inRedTunnel = x >= 2260 && x <= 2520 && z >= -1550 && z <= -180;
    const inWestTunnel = x >= -1420 && x <= -1020 && z >= -1600 && z <= -220;
    if (inRedTunnel || inWestTunnel) {
      return { y: 0, kind: 'tunnel' };
    }
    const inVictoriaHarbour = x > -2200 && x < 4200 && z > -1350 && z < -320;
    const inAberdeenSea = x > -1500 && x < 2000 && z > 4100 && z < 5600;
    const inTaiOSea = x < -30840 && z > 2820;

    if (inVictoriaHarbour || inAberdeenSea || inTaiOSea) {
      return { y: -3.2, kind: 'water' };
    }

    // 3. All 36,171 real Hong Kong roads & urban chunks sit smoothly at Y = 0
    return { y: 0, kind: 'road' };
  }
}

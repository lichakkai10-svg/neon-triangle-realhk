import type { QualityPreset, SaveData } from './types';
import { createInitialProtagonists } from './GameConfig';

const STORAGE_KEY = 'neon_triangle_save_v3_tri_osm';

function detectDefaultQuality(): QualityPreset {
  if (typeof window === 'undefined') return 'high';
  const coarse =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const smallViewport = Math.min(window.innerWidth || 1280, window.innerHeight || 720) <= 520;
  return coarse || smallViewport ? 'medium' : 'high';
}

export class SaveSystem {
  static createDefault(): SaveData {
    return {
      version: 3,
      timestamp: Date.now(),
      activeProtagonist: 'kit',
      protagonists: createInitialProtagonists(),
      wallet: {
        HKD: 6800,
        MOP: 4200,
        TWD: 18000,
        dirtyCashHKD: 2500,
        bankFrozen: false,
      },
      quality: detectDefaultQuality(),
      weather: 'rain_night',
      timeOfDay: 21.5,
      completedMissions: [],
      activeMissionId: null,
      activeMissionStep: 0,
      fengShuiBroken: false,
      fightClubWins: 0,
      touchEnabledOverride: null,
      hk3dTilesMode: 'photomesh',
      lastLocationLabel: '中環・干諾道中',
      photoSpotsFound: [],
      tutorialCompleted: false,
    };
  }

  static hasSave(): boolean {
    try {
      return Boolean(window.localStorage.getItem(STORAGE_KEY));
    } catch {
      return false;
    }
  }

  static getSummary(): {
    protagonistZh: string;
    locationLabel: string;
    hkd: number;
    savedAtLabel: string;
    photoCount: number;
  } | null {
    if (!SaveSystem.hasSave()) return null;
    const data = SaveSystem.load();
    const p = data.protagonists[data.activeProtagonist] ?? data.protagonists.kit;
    const d = new Date(data.timestamp || Date.now());
    const pad = (n: number) => String(n).padStart(2, '0');
    const savedAtLabel = `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return {
      protagonistZh: p.nameZh,
      locationLabel: data.lastLocationLabel || (p.regionId === 'taiwan' ? '台北・西門町' : '中環・干諾道中'),
      hkd: data.wallet.HKD,
      savedAtLabel,
      photoCount: Array.isArray(data.photoSpotsFound) ? data.photoSpotsFound.length : 0,
    };
  }

  static load(): SaveData {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return SaveSystem.createDefault();
      const parsed = JSON.parse(raw) as Partial<SaveData>;
      const fallback = SaveSystem.createDefault();
      const isLegacyV2DefaultDay =
        (parsed.version ?? 1) < 3 && parsed.weather === 'clear' && parsed.timeOfDay === 14.5;
      const migratedWeather = isLegacyV2DefaultDay
        ? 'rain_night'
        : parsed.weather ?? fallback.weather;
      const migratedTime = isLegacyV2DefaultDay
        ? 21.5
        : parsed.timeOfDay ?? fallback.timeOfDay;
      return {
        ...fallback,
        ...parsed,
        version: 3,
        weather: migratedWeather,
        timeOfDay: migratedTime,
        wallet: { ...fallback.wallet, ...(parsed.wallet ?? {}) },
        protagonists: {
          kit: { ...fallback.protagonists.kit, ...(parsed.protagonists?.kit ?? {}) },
          fai: { ...fallback.protagonists.fai, ...(parsed.protagonists?.fai ?? {}) },
          wentao: { ...fallback.protagonists.wentao, ...(parsed.protagonists?.wentao ?? {}) },
        },
        completedMissions: Array.isArray(parsed.completedMissions)
          ? parsed.completedMissions
          : [],
        photoSpotsFound: Array.isArray(parsed.photoSpotsFound) ? parsed.photoSpotsFound : [],
        lastLocationLabel:
          typeof parsed.lastLocationLabel === 'string' && parsed.lastLocationLabel.trim().length > 0
            ? parsed.lastLocationLabel
            : fallback.lastLocationLabel,
        tutorialCompleted: Boolean(parsed.tutorialCompleted),
      };
    } catch {
      return SaveSystem.createDefault();
    }
  }

  static save(data: SaveData): boolean {
    try {
      const payload: SaveData = {
        ...data,
        version: 3,
        timestamp: Date.now(),
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  static clear(): void {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage failures in restricted browsers
    }
  }
}

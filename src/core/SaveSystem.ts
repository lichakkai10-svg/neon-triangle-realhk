import type { SaveData } from './types';
import { createInitialProtagonists } from './GameConfig';

const STORAGE_KEY = 'neon_triangle_save_v3_tri_osm';

export class SaveSystem {
  static createDefault(): SaveData {
    return {
      version: 2,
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
      quality: 'high',
      weather: 'clear',
      timeOfDay: 14.5,
      completedMissions: [],
      activeMissionId: null,
      activeMissionStep: 0,
      fengShuiBroken: false,
      fightClubWins: 0,
      touchEnabledOverride: null,
      hk3dTilesMode: 'photomesh',
    };
  }

  static hasSave(): boolean {
    try {
      return Boolean(window.localStorage.getItem(STORAGE_KEY));
    } catch {
      return false;
    }
  }

  static load(): SaveData {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return SaveSystem.createDefault();
      const parsed = JSON.parse(raw) as Partial<SaveData>;
      const fallback = SaveSystem.createDefault();
      const migratedTime =
        (parsed.version ?? 1) < 2 && parsed.timeOfDay === 17.75
          ? 14.5
          : parsed.timeOfDay ?? fallback.timeOfDay;
      return {
        ...fallback,
        ...parsed,
        version: 2,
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
      };
    } catch {
      return SaveSystem.createDefault();
    }
  }

  static save(data: SaveData): boolean {
    try {
      const payload: SaveData = {
        ...data,
        version: 2,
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

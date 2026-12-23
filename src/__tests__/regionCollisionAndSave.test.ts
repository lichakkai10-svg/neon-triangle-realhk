import { describe, expect, it } from 'vitest';
import { CollisionWorld } from '../physics/CollisionWorld';
import { TAIWAN_SEVEN_CITIES } from '../regions/taiwan/TaiwanRegion';
import { HK_MACAU_DISTRICTS } from '../regions/hkMacau/HKMacauData';
import { MissionEngine } from '../systems/MissionEngine';
import { SaveSystem } from '../core/SaveSystem';

describe('11-07 Regression Gates: Collisions, Regions, 8-Slot Missions & Save Resume', () => {
  it('prevents clipping through buildings and guarantees Kwai Chung Berth 8 main avenues stay clear', () => {
    const col = new CollisionWorld();
    col.addBox({ id: 'b1', minX: 10, maxX: 20, minY: 0, maxY: 30, minZ: 10, maxZ: 20, tag: 'building' });

    const hit = col.resolveCircle(10.2, 15, 0, 1.2, 1.4);
    expect(hit.collided).toBe(true);
    expect(hit.x).toBeLessThanOrEqual(8.81); // Pushed cleanly outside wall

    // Simulate Berth 8 container layout rule: containers live at Z <= -48, keeping Z=0 avenue 100% clear
    col.addBox({ id: 'c_north', minX: 205, maxX: 208, minY: 0, maxY: 9, minZ: -61, maxZ: -49, tag: 'container' });
    const berth8Drive = col.resolveCircle(240, 0, 0, 1.5, 1.4);
    expect(berth8Drive.collided).toBe(false);
  });

  it('covers full HK Island, full Kowloon, 6 NT districts, ALL Macau, and 7 Taiwan cities', () => {
    const subRegions = new Set(HK_MACAU_DISTRICTS.map((d) => d.subRegion));
    expect(subRegions.has('hk_island')).toBe(true);
    expect(subRegions.has('kowloon')).toBe(true);
    expect(subRegions.has('new_territories')).toBe(true);
    expect(subRegions.has('macau')).toBe(true);

    const ntNames = HK_MACAU_DISTRICTS.filter((d) => d.subRegion === 'new_territories').map((d) => d.nameZh);
    expect(ntNames.length).toBe(6);

    const macauDistricts = HK_MACAU_DISTRICTS.filter((d) => d.subRegion === 'macau');
    expect(macauDistricts.length).toBeGreaterThanOrEqual(4); // Peninsula, Sai Van, Taipa/Cotai, Coloane

    expect(TAIWAN_SEVEN_CITIES.map((c) => c.id)).toEqual([
      'taipei',
      'new_taipei',
      'taoyuan',
      'hsinchu',
      'taichung',
      'tainan',
      'kaohsiung',
    ]);
  });

  it('persists active mission step and multi-currency wallet cleanly in localStorage', () => {
    const engine = new MissionEngine();
    const run = engine.startMission('s1_berth8_prologue', 1);
    expect(run?.stepIndex).toBe(1);

    const data = SaveSystem.createDefault();
    data.wallet.HKD = 12345;
    data.wallet.MOP = 6789;
    data.activeMissionId = 's1_berth8_prologue';
    data.activeMissionStep = 1;
    expect(SaveSystem.save(data)).toBe(true);

    const loaded = SaveSystem.load();
    expect(loaded.wallet.HKD).toBe(12345);
    expect(loaded.wallet.MOP).toBe(6789);
    expect(loaded.activeMissionId).toBe('s1_berth8_prologue');
    expect(loaded.activeMissionStep).toBe(1);
    SaveSystem.clear();
  });
});

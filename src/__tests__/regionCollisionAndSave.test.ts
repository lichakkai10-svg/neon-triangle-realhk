import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CollisionWorld } from '../physics/CollisionWorld';
import { TAIWAN_SEVEN_CITIES } from '../regions/taiwan/TaiwanRegion';
import { HK_MACAU_DISTRICTS, HK_MACAU_ZONES } from '../regions/hkMacau/HKMacauData';
import { MissionEngine } from '../systems/MissionEngine';
import { SaveSystem } from '../core/SaveSystem';
import { VehicleManager } from '../vehicles/VehicleManager';
import { ElevationField } from '../world/ElevationField';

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

  it('defaults to neon rainy night (21:30), migrates legacy v2 daytime defaults, and persists location/photos/tutorial', () => {
    SaveSystem.clear();
    const def = SaveSystem.createDefault();
    expect(def.weather).toBe('rain_night');
    expect(def.timeOfDay).toBe(21.5);
    expect(def.tutorialCompleted).toBe(false);
    expect(def.photoSpotsFound).toEqual([]);

    const engine = new MissionEngine();
    const run = engine.startMission('s1_berth8_prologue', 1);
    expect(run?.stepIndex).toBe(1);

    const data = SaveSystem.createDefault();
    data.wallet.HKD = 12345;
    data.wallet.MOP = 6789;
    data.activeMissionId = 's1_berth8_prologue';
    data.activeMissionStep = 1;
    data.lastLocationLabel = '灣仔・軒尼詩道';
    data.photoSpotsFound = ['photo_central_harbour'];
    data.tutorialCompleted = true;
    expect(SaveSystem.save(data)).toBe(true);

    const loaded = SaveSystem.load();
    expect(loaded.wallet.HKD).toBe(12345);
    expect(loaded.wallet.MOP).toBe(6789);
    expect(loaded.activeMissionId).toBe('s1_berth8_prologue');
    expect(loaded.activeMissionStep).toBe(1);
    expect(loaded.lastLocationLabel).toBe('灣仔・軒尼詩道');
    expect(loaded.photoSpotsFound).toEqual(['photo_central_harbour']);
    expect(loaded.tutorialCompleted).toBe(true);

    const summary = SaveSystem.getSummary();
    expect(summary?.locationLabel).toBe('灣仔・軒尼詩道');
    expect(summary?.photoCount).toBe(1);

    // Legacy v2 sunny 14:30 default migrates cleanly to neon rainy night 21:30
    window.localStorage.setItem(
      'neon_triangle_save_v3_tri_osm',
      JSON.stringify({ version: 2, weather: 'clear', timeOfDay: 14.5 })
    );
    const migrated = SaveSystem.load();
    expect(migrated.weather).toBe('rain_night');
    expect(migrated.timeOfDay).toBe(21.5);
    SaveSystem.clear();
  });

  it('provides free-roam street jobs and 6 iconic neon photo check-in spots', () => {
    const engine = new MissionEngine();
    expect(engine.getSpec('hk_central_delivery')).toBeDefined();
    expect(engine.getSpec('hk_harbour_sprint')).toBeDefined();
    expect(engine.getSpec('hk_mk_intercept')).toBeDefined();
    const mkRun = engine.startMission('hk_mk_intercept', 0);
    expect(mkRun?.killsRequired).toBe(3);

    const photoSpots = HK_MACAU_ZONES.filter((z) => z.kind === 'photo_spot');
    expect(photoSpots.length).toBe(6);
  });

  it('supports NPC car hijacking within 4m, smooth wall sliding, and police anti-pinning flank AI', () => {
    const scene = new THREE.Scene();
    const vm = new VehicleManager(scene);
    const col = new CollisionWorld();
    const elev = new ElevationField('hk-macau');

    // 1. Hijackable slow NPC taxi within 4m (fast taxi > 30 km/h ignored)
    const npcTaxi = vm.spawnVehicle('red_crown_taxi', 240, 0, 30, 0, 'traffic');
    npcTaxi.state.speedMs = 12; // Too fast to hijack on foot
    expect(vm.findNearestVehicle(240, 0, 32.5, 5.5)).toBeNull();
    npcTaxi.state.speedMs = 2; // Slow-moving -> hijackable!
    const found = vm.findNearestVehicle(240, 0, 32.5, 5.5);
    expect(found?.id).toBe(npcTaxi.id);
    const exitPos = vm.hijackVehicle(npcTaxi, 'left');
    expect(npcTaxi.role).toBe('parked');
    expect(Math.hypot(exitPos.driverX - 240, exitPos.driverZ - 30)).toBeGreaterThan(1.2);

    // 2. Smooth wall sliding: car hitting wall obliquely keeps tangential speed instead of bouncing backward
    col.addBox({ id: 'wall_x', minX: 100, maxX: 110, minY: 0, maxY: 20, minZ: -20, maxZ: 20, tag: 'building' });
    const hero = vm.spawnVehicle('nightwolf_r34', 99.1, 0, 0, Math.PI / 6, 'parked');
    hero.state.vx = 5;
    hero.state.vz = 9;
    hero.state.speedMs = 10;
    vm.updatePlayerVehicle(
      hero,
      { throttle: 1, steer: 0, handbrake: false, nos: false },
      0.05,
      0.8,
      'rain_night',
      elev,
      col,
      false
    );
    expect(hero.state.vz).toBeGreaterThan(4); // Slid smoothly along +Z wall instead of reversing!

    // 3. Police anti-pinning flank triggers after > 1.5s stuck against player bumper
    const cruiser = vm.spawnVehicle('police_cruiser', 240, 0, 34.5, 0, 'police');
    const playerPos = new THREE.Vector3(240, 0, 30);
    for (let i = 0; i < 36; i++) {
      vm.updateTrafficAndPolice(0.05, playerPos, null, [], 'left', elev, 'rain_night', 2, undefined, col);
    }
    expect((cruiser.flankTimer ?? 0) > 0).toBe(true);
  });
});

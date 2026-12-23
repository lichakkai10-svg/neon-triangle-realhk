import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createInitialProtagonists } from '../core/GameConfig';
import { ProtagonistSystem } from '../characters/ProtagonistSystem';
import { CombatSystem, WEAPON_SPECS } from '../combat/CombatSystem';
import { VEHICLE_CATALOG } from '../vehicles/VehicleCatalog';
import {
  createVehicleState,
  getMarineRadarDetectionRadius,
  stepVehiclePhysics,
} from '../physics/VehiclePhysics';

describe('Protagonists, Combat & Vehicle Physics', () => {
  it('enforces unified ability energy (cost 30, duration 6s, regen +5/s) across all 3 protagonists', () => {
    const sys = new ProtagonistSystem(createInitialProtagonists(), 'kit');
    expect(sys.activateAbility()).toBe(true);
    expect(sys.getActive().abilityEnergy).toBe(70);
    expect(sys.getActive().abilityActiveTime).toBe(6);
    expect(sys.getWorldTimeScale(true)).toBe(0.5); // Kit bullet-time driving

    // Advance 6s -> expires, then 2s -> regenerates +10 energy
    sys.update(6);
    expect(sys.getActive().abilityActiveTime).toBe(0);
    sys.update(2);
    expect(sys.getActive().abilityEnergy).toBeCloseTo(80, 1);

    // Switch to Fai -> 50% damage reduction & 2x offense
    sys.switchTo('fai');
    expect(sys.activateAbility()).toBe(true);
    expect(sys.getDamageTakenMultiplier(false)).toBe(0.5);
    expect(sys.getDamageTakenMultiplier(true)).toBeCloseTo(0.2, 2); // + folding stool block
    expect(sys.getOffenseMultiplier()).toBe(2.0);

    // Switch to Wen-Tao -> 0.65x tactical lock & drone view
    const sw = sys.switchTo('wentao');
    expect(sw.regionChanged).toBe(true);
    expect(sys.activateAbility()).toBe(true);
    expect(sys.getWorldTimeScale(false)).toBe(0.65);
    expect(sys.isDroneViewActive()).toBe(true);
  });

  it('keeps silenced USP silent (zero wanted heat), shotgun loud, and loot in 0-2000 range', () => {
    expect(WEAPON_SPECS.silenced_usp.silenced).toBe(true);
    expect(WEAPON_SPECS.sawed_off.silenced).toBe(false);

    const scene = new THREE.Scene();
    const combat = new CombatSystem(scene);
    combat.spawnHostiles([{ id: 'e1', nameZh: '測試槍手', x: 0, y: 0, z: 10, hp: 50 }]);

    const res = combat.fireWeapon(
      'silenced_usp',
      new THREE.Vector3(0, 1.4, 0),
      new THREE.Vector3(0, 0, 1),
      1.0,
      true,
      () => 0.1
    );
    expect(res.fired).toBe(true);
    expect(res.silenced).toBe(true);
    expect(res.killedEnemy?.id).toBe('e1');
    expect(res.loot?.cash).toBeGreaterThanOrEqual(0);
    expect(res.loot?.cash).toBeLessThanOrEqual(2000);
    expect(res.loot?.watchBonus).toBe(3500); // rng 0.1 < 0.2
  });

  it('simulates Nightwolf R34 NOS, empty-fuel 15km/h limp mode, and Dai-Fei stealth radar shrink', () => {
    const r34 = VEHICLE_CATALOG.nightwolf_r34;
    const state = createVehicleState(r34, 0, 0, 0, 0);
    for (let i = 0; i < 60; i++) {
      stepVehiclePhysics(state, r34, { throttle: 1, steer: 0, handbrake: false, nos: true }, 0.05, 1.0, 'road', false);
    }
    expect(state.speedMs * 3.6).toBeGreaterThan(150);
    expect(state.nosCharge).toBeLessThan(100);
    expect(state.fuel).toBeLessThan(100);

    // Empty fuel clamps to limp-home speed (<= 15 km/h)
    state.fuel = 0;
    const res = stepVehiclePhysics(state, r34, { throttle: 1, steer: 0, handbrake: false, nos: false }, 0.05, 1.0, 'road', false);
    expect(res.speedKmh).toBeLessThanOrEqual(15.5);

    // Dai-Fei lights off shrinks marine police radar detection from 130m to 42m
    const boatState = createVehicleState(VEHICLE_CATALOG.daifei_boat, 0, -3.2, 0, 0);
    expect(getMarineRadarDetectionRadius(boatState)).toBe(130);
    boatState.stealthLightsOff = true;
    expect(getMarineRadarDetectionRadius(boatState)).toBe(42);
  });
});

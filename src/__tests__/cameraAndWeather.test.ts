import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CameraController } from '../camera/CameraController';
import { QUALITY_SETTINGS, WEATHER_PROFILES } from '../core/GameConfig';
import { ElevationField } from '../world/ElevationField';
import { PBRTextureFactory } from '../assets/PBRTextureFactory';
import { WeatherSystem } from '../world/WeatherSystem';

describe('3-State Unparented Camera, Weather Grip Reset & Elevation', () => {
  it('enforces exact 3-state camera offsets (6m/2.2m driving, 4.5m/2.0m foot, >=2.8m right-shoulder aim)', () => {
    const driving = CameraController.computeDesiredOffset(
      { x: 0, y: 0, z: 0, yaw: 0, mode: 'driving' },
      0,
      0
    );
    expect(driving.pos.z).toBeCloseTo(-6.0, 2);
    expect(driving.pos.y).toBeCloseTo(2.2, 2);

    const foot = CameraController.computeDesiredOffset(
      { x: 0, y: 0, z: 0, yaw: 0, mode: 'onFoot' },
      0,
      0
    );
    expect(foot.pos.z).toBeCloseTo(-4.5, 2);
    expect(foot.pos.y).toBeCloseTo(2.0, 2);

    const aim = CameraController.computeDesiredOffset(
      { x: 0, y: 0, z: 0, yaw: 0, mode: 'aiming' },
      0,
      0
    );
    const horizDist = Math.hypot(aim.pos.x, aim.pos.z);
    expect(horizDist).toBeGreaterThanOrEqual(2.8);
    expect(aim.pos.x).toBeGreaterThan(0.5); // Right shoulder offset
  });

  it('defines exact typhoon grip coefficients and resets cleanly back to 1.0 on clear weather', () => {
    expect(WEATHER_PROFILES.clear.grip).toBe(1.0);
    expect(WEATHER_PROFILES.typhoon_t3.grip).toBe(0.8);
    expect(WEATHER_PROFILES.typhoon_t3.pedDensity).toBe(0.5);
    expect(WEATHER_PROFILES.typhoon_t8.grip).toBe(0.35);
    expect(WEATHER_PROFILES.typhoon_t8.signHazard).toBe(true);
    expect(WEATHER_PROFILES.typhoon_t8.saiVanLowerDeckOnly).toBe(true);
    expect(WEATHER_PROFILES.clear.saiVanLowerDeckOnly).toBe(false);
  });

  it('resolves 1:1 HK-Macau elevation: Victoria Harbour water, Red Tunnel, HZMB (+26m), and Sai Van dual-deck', () => {
    const elev = new ElevationField('hk-macau');

    // Real 1:1 Victoria Harbour open water between Central & TST
    const harbour = elev.sample(600, -820, 'clear');
    expect(harbour.kind).toBe('water');
    expect(harbour.y).toBeCloseTo(-3.2, 1);

    // Real 1:1 Cross-Harbour Tunnel corridor remains drivable across harbour
    const tunnelMid = elev.sample(2380, -820, 'clear');
    expect(tunnelMid.kind).toBe('tunnel');
    expect(tunnelMid.y).toBeCloseTo(0, 1);

    // Real Central HK Connaught Rd road level
    const centralRd = elev.sample(242, 29, 'clear');
    expect(centralRd.kind).toBe('road');
    expect(centralRd.y).toBe(0);

    // HZMB midpoint deck into Macau
    const hzmbX = -32000 - 830;
    const hzmbZ = ElevationField.getHzmbCenterZ(hzmbX);
    const hzmb = elev.sample(hzmbX, hzmbZ, 'clear');
    expect(hzmb.kind).toBe('bridge');
    expect(hzmb.y).toBeGreaterThan(20);

    // Sai Van Bridge switches from upper deck (22m) to lower enclosed tunnel (15m) during T8 Typhoon
    const svClear = elev.sample(-33640, 2440, 'clear');
    const svT8 = elev.sample(-33640, 2440, 'typhoon_t8');
    expect(svClear.kind).toBe('bridge');
    expect(svClear.y).toBeGreaterThan(svT8.y);
    expect(svT8.kind).toBe('lower_bridge');
    expect(svT8.y).toBeCloseTo(15, 0);
  });

  it('enforces single shadow-casting DirectionalLight on medium/high and disables shadows on low', () => {
    const scene = new THREE.Scene();
    const textures = new PBRTextureFactory();
    const weather = new WeatherSystem(scene, textures, 'medium');

    expect(weather.getDynamicShadowLightCount()).toBe(1);

    weather.setQuality('low');
    expect(weather.getDynamicShadowLightCount()).toBe(0);

    weather.setQuality('high');
    expect(weather.getDynamicShadowLightCount()).toBe(1);

    expect(QUALITY_SETTINGS.low.chunkRadius).toBe(1);
    expect(QUALITY_SETTINGS.medium.chunkRadius).toBe(1);
    expect(QUALITY_SETTINGS.high.chunkRadius).toBe(1);
    expect(QUALITY_SETTINGS.low.maxTraffic).toBeLessThan(QUALITY_SETTINGS.medium.maxTraffic);
    expect(QUALITY_SETTINGS.medium.maxTraffic).toBeLessThan(QUALITY_SETTINGS.high.maxTraffic);

    weather.dispose();
  });
});

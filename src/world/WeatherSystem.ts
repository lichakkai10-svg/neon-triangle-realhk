import * as THREE from 'three';
import type { QualityPreset, WeatherMode } from '../core/types';
import { QUALITY_SETTINGS, RENDER_BUDGET, WEATHER_PROFILES } from '../core/GameConfig';
import type { PBRTextureFactory } from '../assets/PBRTextureFactory';

export interface FallingSignHazard {
  x: number;
  y: number;
  z: number;
  vy: number;
  mesh: THREE.Mesh;
  active: boolean;
}

/**
 * Rainy night / day-night cycle / typhoon physical weather system.
 * Enforces:
 * - Overcast deep gray night sky (no stars, no white sky plane)
 * - Dynamic shadow lights <= 2 (sun/moon directional + optional terminal floodlight)
 * - Exact grip reset back to 1.0 when returning to clear weather
 */
export class WeatherSystem {
  private scene: THREE.Scene;
  private textures: PBRTextureFactory;

  private mode: WeatherMode = 'rain_night';
  private timeOfDay = 21.5;
  private autoCycle = false;

  private skyDome: THREE.Mesh;
  private skyMat: THREE.ShaderMaterial;
  private hemiLight: THREE.HemisphereLight;
  private mainShadowLight: THREE.DirectionalLight;
  private terminalFloodLight: THREE.DirectionalLight;
  private lightningLight: THREE.AmbientLight;
  private fog: THREE.FogExp2;

  private rainGroup: THREE.LineSegments;
  private rainPositions: Float32Array;
  private rainCount = 1200;
  private lightningTimer = 7;
  private lightningFlash = 0;

  private currentGrip = WEATHER_PROFILES.rain_night.grip;
  private hazards: FallingSignHazard[] = [];
  private hazardCooldown = 8;

  constructor(scene: THREE.Scene, textures: PBRTextureFactory, quality: QualityPreset) {
    this.scene = scene;
    this.textures = textures;

    // 1. Overcast procedural sky dome (no stars, no white glowing panel)
    const skyGeo = new THREE.SphereGeometry(2800, 24, 16);
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTopColor: { value: new THREE.Color('#131720') },
        uHorizonColor: { value: new THREE.Color('#252b36') },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uTopColor;
        uniform vec3 uHorizonColor;
        varying vec3 vWorldPos;
        void main() {
          float h = normalize(vWorldPos).y;
          float t = clamp(pow(max(h, 0.0), 0.55), 0.0, 1.0);
          vec3 col = mix(uHorizonColor, uTopColor, t);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyDome = new THREE.Mesh(skyGeo, this.skyMat);
    this.skyDome.frustumCulled = false;
    this.scene.add(this.skyDome);

    // 2. Fog
    this.fog = new THREE.FogExp2('#1d222c', WEATHER_PROFILES.rain_night.fogDensity);
    this.scene.fog = this.fog;

    // 3. Lights (strictly <= 2 shadow-casting directional lights!)
    this.hemiLight = new THREE.HemisphereLight('#7a92b8', '#222630', 0.65);
    this.scene.add(this.hemiLight);

    this.mainShadowLight = new THREE.DirectionalLight('#d7e6ff', 1.35);
    this.mainShadowLight.castShadow = true;
    const shadowSize = Math.min(QUALITY_SETTINGS[quality].shadowSize, RENDER_BUDGET.SHADOW_MAP_SIZE);
    this.mainShadowLight.shadow.mapSize.set(shadowSize, shadowSize);
    this.mainShadowLight.shadow.camera.near = 10;
    this.mainShadowLight.shadow.camera.far = 360;
    const d = 110;
    this.mainShadowLight.shadow.camera.left = -d;
    this.mainShadowLight.shadow.camera.right = d;
    this.mainShadowLight.shadow.camera.top = d;
    this.mainShadowLight.shadow.camera.bottom = -d;
    this.mainShadowLight.shadow.bias = -0.0005;
    this.scene.add(this.mainShadowLight);
    this.scene.add(this.mainShadowLight.target);

    // Cold-white terminal floodlight (2nd dynamic shadow light max)
    this.terminalFloodLight = new THREE.DirectionalLight('#cce8ff', 0.55);
    this.terminalFloodLight.position.set(-140, 95, -90);
    this.terminalFloodLight.castShadow = false; // Keep 1 active by default, <=2 max
    this.scene.add(this.terminalFloodLight);

    this.lightningLight = new THREE.AmbientLight('#dbeeff', 0);
    this.scene.add(this.lightningLight);

    // 4. Vertical rain streaks around camera
    this.rainCount = QUALITY_SETTINGS[quality].rainCount;
    this.rainPositions = new Float32Array(this.rainCount * 6);
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    const rainMat = new THREE.LineBasicMaterial({
      color: '#a8c6e8',
      transparent: true,
      opacity: 0.42,
    });
    this.rainGroup = new THREE.LineSegments(rainGeo, rainMat);
    this.rainGroup.frustumCulled = false;
    this.initRainDrops();
    this.scene.add(this.rainGroup);

    this.applyWeatherAndTime(quality);
  }

  private initRainDrops(): void {
    for (let i = 0; i < this.rainCount; i++) {
      const rx = (Math.random() - 0.5) * 90;
      const ry = Math.random() * 44;
      const rz = (Math.random() - 0.5) * 90;
      this.setRainSegment(i, rx, ry, rz, 0, -1.8);
    }
  }

  private setRainSegment(
    i: number,
    x: number,
    y: number,
    z: number,
    windX: number,
    lenY: number
  ): void {
    const idx = i * 6;
    this.rainPositions[idx] = x;
    this.rainPositions[idx + 1] = y;
    this.rainPositions[idx + 2] = z;
    this.rainPositions[idx + 3] = x + windX;
    this.rainPositions[idx + 4] = y + lenY;
    this.rainPositions[idx + 5] = z + windX * 0.35;
  }

  setWeather(mode: WeatherMode, quality: QualityPreset = 'high'): void {
    this.mode = mode;
    // Explicit grip reset on every weather transition (fixes historical clear-weather grip bug)
    this.currentGrip = WEATHER_PROFILES[mode].grip;
    if (mode === 'rain_night' && this.timeOfDay > 6 && this.timeOfDay < 18) {
      this.timeOfDay = 21.5;
    }
    this.applyWeatherAndTime(quality);
  }

  getWeather(): WeatherMode {
    return this.mode;
  }

  getGrip(): number {
    return this.currentGrip;
  }

  getProfile() {
    return WEATHER_PROFILES[this.mode];
  }

  setTimeOfDay(hour: number, quality: QualityPreset = 'high'): void {
    this.timeOfDay = ((hour % 24) + 24) % 24;
    this.applyWeatherAndTime(quality);
  }

  getTimeOfDay(): number {
    return this.timeOfDay;
  }

  setAutoCycle(enabled: boolean): void {
    this.autoCycle = enabled;
  }

  setQuality(quality: QualityPreset): void {
    const cfg = QUALITY_SETTINGS[quality];
    this.mainShadowLight.shadow.mapSize.set(cfg.shadowSize, cfg.shadowSize);
    this.mainShadowLight.shadow.map?.dispose();
    this.mainShadowLight.shadow.map = null;
    this.applyWeatherAndTime(quality);
  }

  getDynamicShadowLightCount(): number {
    let count = 0;
    if (this.mainShadowLight.castShadow) count++;
    if (this.terminalFloodLight.castShadow) count++;
    return count;
  }

  private applyWeatherAndTime(quality: QualityPreset): void {
    const profile = WEATHER_PROFILES[this.mode];
    this.currentGrip = profile.grip;

    // Calculate night factor (0 = bright noon, 1 = deep night)
    const dayAngle = ((this.timeOfDay - 6) / 12) * Math.PI;
    const sunElev = Math.sin(dayAngle);
    const isDay = this.timeOfDay >= 6 && this.timeOfDay <= 18.5;
    const nightFactor = isDay ? Math.max(0, 1 - Math.max(0, sunElev) * 1.4) : 1.0;

    if (this.mode === 'typhoon_t8') {
      this.skyMat.uniforms.uTopColor.value.set('#141820');
      this.skyMat.uniforms.uHorizonColor.value.set('#262c35');
      this.fog.color.set('#1f252e');
      this.hemiLight.intensity = 0.52;
      this.mainShadowLight.intensity = 0.65;
      this.mainShadowLight.color.set('#9ab3cc');
    } else if (this.mode === 'rain_night' || nightFactor > 0.72) {
      // Deep overcast gray night sky (no stars, no white panel)
      this.skyMat.uniforms.uTopColor.value.set('#12161e');
      this.skyMat.uniforms.uHorizonColor.value.set('#232934');
      this.fog.color.set('#1b212b');
      this.hemiLight.intensity = 0.62;
      this.mainShadowLight.intensity = 0.95;
      this.mainShadowLight.color.set('#a8c4e8');
    } else if (nightFactor > 0.25) {
      // Golden dusk / dawn over Victoria Harbour
      this.skyMat.uniforms.uTopColor.value.set('#2c3c5a');
      this.skyMat.uniforms.uHorizonColor.value.set('#cf7d52');
      this.fog.color.set('#5a4b52');
      this.hemiLight.intensity = 0.9;
      this.mainShadowLight.intensity = 1.85;
      this.mainShadowLight.color.set('#ffb980');
    } else {
      // Crisp Google-Earth-style sunlit Hong Kong afternoon sky
      this.skyMat.uniforms.uTopColor.value.set('#2c72d4');
      this.skyMat.uniforms.uHorizonColor.value.set('#b8dcf8');
      this.fog.color.set('#c4dff5');
      this.hemiLight.color.set('#d4ebff');
      this.hemiLight.groundColor.set('#7a848f');
      this.hemiLight.intensity = 1.28;
      this.mainShadowLight.intensity = 2.45;
      this.mainShadowLight.color.set('#fffaf0');
    }

    this.fog.density = profile.fogDensity;
    this.rainGroup.visible = profile.rainIntensity > 0;

    const wetReflect =
      profile.rainIntensity > 0
        ? QUALITY_SETTINGS[quality].wetReflectionStrength
        : 0.75;
    this.textures.applyEnvironmentTuning(profile.roadRoughness, wetReflect, Math.max(nightFactor, profile.rainIntensity * 0.75));
  }

  /**
   * Updates rain particles, lightning, directional shadow anchor, and T8 falling neon sign hazards.
   * Returns damage dealt to player if hit by a typhoon falling sign.
   */
  update(
    dt: number,
    focusPos: THREE.Vector3,
    quality: QualityPreset,
    inDowntown: boolean
  ): { lightningStruck: boolean; fallingSignHit: boolean } {
    let lightningStruck = false;
    let fallingSignHit = false;

    if (this.autoCycle) {
      this.timeOfDay = (this.timeOfDay + dt * 0.08) % 24;
      this.applyWeatherAndTime(quality);
    }

    // Keep sky dome & shadow frustum centered near player
    this.skyDome.position.set(focusPos.x, 0, focusPos.z);
    const sunTheta = ((this.timeOfDay - 6) / 24) * Math.PI * 2;
    const lx = Math.cos(sunTheta) * 120;
    const ly = Math.max(45, Math.abs(Math.sin(sunTheta)) * 130);
    this.mainShadowLight.position.set(focusPos.x + lx, focusPos.y + ly, focusPos.z + 75);
    this.mainShadowLight.target.position.set(focusPos.x, focusPos.y, focusPos.z);

    const profile = WEATHER_PROFILES[this.mode];

    // Rain streak simulation (vertical in rain_night, strong lateral wind in typhoon_t8)
    if (profile.rainIntensity > 0) {
      const windX = this.mode === 'typhoon_t8' ? 0.85 : this.mode === 'typhoon_t3' ? 0.35 : 0.0;
      const fallSpeed = this.mode === 'typhoon_t8' ? 54 : 38;
      const lenY = this.mode === 'typhoon_t8' ? -2.4 : -1.8;

      this.rainGroup.position.set(focusPos.x, focusPos.y, focusPos.z);
      for (let i = 0; i < this.rainCount; i++) {
        const idx = i * 6;
        let x = this.rainPositions[idx] + windX * fallSpeed * 0.25 * dt;
        let y = this.rainPositions[idx + 1] - fallSpeed * dt;
        let z = this.rainPositions[idx + 2];

        if (y < -4 || Math.abs(x) > 48) {
          x = (Math.random() - 0.5) * 90;
          y = 32 + Math.random() * 14;
          z = (Math.random() - 0.5) * 90;
        }
        this.setRainSegment(i, x, y, z, windX, lenY);
      }
      const attr = this.rainGroup.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.needsUpdate = true;

      // Occasional storm lightning
      this.lightningTimer -= dt;
      if (this.lightningTimer <= 0) {
        this.lightningFlash = this.mode === 'typhoon_t8' ? 2.4 : 1.35;
        this.lightningTimer = this.mode === 'typhoon_t8' ? 4 + Math.random() * 6 : 10 + Math.random() * 14;
        lightningStruck = true;
      }
    }

    if (this.lightningFlash > 0) {
      this.lightningFlash = Math.max(0, this.lightningFlash - dt * 5.2);
      this.lightningLight.intensity = this.lightningFlash;
    } else {
      this.lightningLight.intensity = 0;
    }

    // Typhoon T8 falling neon sign hazard in dense streets
    if (profile.signHazard && inDowntown) {
      this.hazardCooldown -= dt;
      if (this.hazardCooldown <= 0 && this.hazards.length < 3) {
        this.hazardCooldown = 6 + Math.random() * 6;
        this.spawnFallingSign(focusPos);
      }
    }

    for (let i = this.hazards.length - 1; i >= 0; i--) {
      const h = this.hazards[i];
      h.vy -= 18 * dt;
      h.y += h.vy * dt;
      h.mesh.position.set(h.x, h.y, h.z);
      h.mesh.rotation.z += dt * 3.4;
      h.mesh.rotation.x += dt * 2.1;

      if (h.y <= focusPos.y + 1.6) {
        const distSq = (h.x - focusPos.x) ** 2 + (h.z - focusPos.z) ** 2;
        if (distSq < 9.5) {
          fallingSignHit = true;
        }
        this.scene.remove(h.mesh);
        h.mesh.geometry.dispose();
        (h.mesh.material as THREE.Material).dispose();
        this.hazards.splice(i, 1);
      }
    }

    return { lightningStruck, fallingSignHit };
  }

  private spawnFallingSign(focusPos: THREE.Vector3): void {
    const angle = Math.random() * Math.PI * 2;
    const dist = 6 + Math.random() * 14;
    const x = focusPos.x + Math.cos(angle) * dist;
    const z = focusPos.z + Math.sin(angle) * dist;
    const y = focusPos.y + 16;

    const geo = new THREE.BoxGeometry(2.6, 0.9, 0.24);
    const mat = new THREE.MeshStandardMaterial({
      color: '#ff3b6b',
      emissive: '#ff2b5e',
      emissiveIntensity: 1.6,
      metalness: 0.4,
      roughness: 0.3,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    this.scene.add(mesh);

    this.hazards.push({ x, y, z, vy: -2, mesh, active: true });
  }

  dispose(): void {
    this.skyDome.geometry.dispose();
    this.skyMat.dispose();
    this.rainGroup.geometry.dispose();
    (this.rainGroup.material as THREE.Material).dispose();
    for (const h of this.hazards) {
      this.scene.remove(h.mesh);
      h.mesh.geometry.dispose();
      (h.mesh.material as THREE.Material).dispose();
    }
    this.hazards = [];
  }
}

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
  private rainMat: THREE.ShaderMaterial;
  private rainCount = 1200;
  private rainClock = 0;
  private lightningTimer = 7;
  private lightningFlash = 0;

  private currentGrip = WEATHER_PROFILES.rain_night.grip;
  private hazards: FallingSignHazard[] = [];
  private hazardCooldown = 8;

  private lastRoadRoughness = 0.46;
  private lastWetReflect = 0.75;
  private lastNightFactor = 0;
  private envTuningListener?: (roadRoughness: number, wetReflect: number, nightFactor: number) => void;

  constructor(scene: THREE.Scene, textures: PBRTextureFactory, quality: QualityPreset) {
    this.scene = scene;
    this.textures = textures;

    // 1. Procedural sky dome using LOCAL sphere direction so sky gradient never collapses far from origin (Macau/NT!)
    const skyGeo = new THREE.SphereGeometry(2800, 24, 16);
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTopColor: { value: new THREE.Color('#090d18') },
        uHorizonColor: { value: new THREE.Color('#1c263b') },
        uNeonGlowA: { value: new THREE.Color('#ff3678') },
        uNeonGlowB: { value: new THREE.Color('#18c8e8') },
        uNightStrength: { value: 1.0 },
      },
      vertexShader: `
        varying vec3 vLocalDir;
        void main() {
          vLocalDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uTopColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uNeonGlowA;
        uniform vec3 uNeonGlowB;
        uniform float uNightStrength;
        varying vec3 vLocalDir;
        void main() {
          float h = vLocalDir.y;
          float t = clamp(pow(max(h, 0.0), 0.52), 0.0, 1.0);
          vec3 col = mix(uHorizonColor, uTopColor, t);
          // Subtle Hong Kong Victoria Harbour neon light-pollution mist hugging the lower overcast horizon at night
          float horizonBand = exp(-abs(h - 0.04) * 7.5);
          float az = atan(vLocalDir.z, vLocalDir.x);
          float pinkWave = 0.5 + 0.5 * sin(az * 2.0 + 0.8);
          float cyanWave = 0.5 + 0.5 * cos(az * 3.0 - 0.6);
          vec3 cityMist = uNeonGlowA * (pinkWave * 0.22) + uNeonGlowB * (cyanWave * 0.24);
          col += cityMist * horizonBand * uNightStrength;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyDome = new THREE.Mesh(skyGeo, this.skyMat);
    this.skyDome.frustumCulled = false;
    this.scene.add(this.skyDome);

    // 2. Fog
    this.fog = new THREE.FogExp2('#131b29', WEATHER_PROFILES.rain_night.fogDensity);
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

    // 4. GPU-animated rain streaks around camera (zero per-frame JS vertex uploads + smooth radial distance fade!)
    this.rainCount = QUALITY_SETTINGS[quality].rainCount;
    const positions = new Float32Array(this.rainCount * 6);
    const isTail = new Float32Array(this.rainCount * 2);
    for (let i = 0; i < this.rainCount; i++) {
      const rx = (Math.random() - 0.5) * 84;
      const ry = Math.random() * 44;
      const rz = (Math.random() - 0.5) * 84;
      const idx = i * 6;
      positions[idx] = rx;
      positions[idx + 1] = ry;
      positions[idx + 2] = rz;
      positions[idx + 3] = rx;
      positions[idx + 4] = ry;
      positions[idx + 5] = rz;
      isTail[i * 2] = 0.0;
      isTail[i * 2 + 1] = 1.0;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    rainGeo.setAttribute('aTail', new THREE.BufferAttribute(isTail, 1));
    this.rainMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uFallSpeed: { value: 38.0 },
        uWindX: { value: 0.0 },
        uLenY: { value: -1.65 },
        uColor: { value: new THREE.Color('#9ec4e8') },
        uOpacity: { value: 0.34 },
      },
      vertexShader: `
        attribute float aTail;
        uniform float uTime;
        uniform float uFallSpeed;
        uniform float uWindX;
        uniform float uLenY;
        varying float vAlpha;
        void main() {
          vec3 p = position;
          float spanY = 44.0;
          float spanXZ = 84.0;
          p.y = mod(p.y - uTime * uFallSpeed, spanY) - 4.0;
          p.x = mod(p.x + uTime * uWindX * uFallSpeed * 0.25 + spanXZ * 0.5, spanXZ) - spanXZ * 0.5;
          p.x += aTail * uWindX * 1.1;
          p.y += aTail * uLenY;
          p.z += aTail * uWindX * 0.35;
          float dist = length(p.xz);
          float distFade = 1.0 - smoothstep(14.0, 42.0, dist);
          float heightFade = smoothstep(-4.0, 2.0, p.y) * (1.0 - smoothstep(32.0, 40.0, p.y));
          vAlpha = distFade * heightFade * mix(0.35, 1.0, aTail);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.01) discard;
          gl_FragColor = vec4(uColor, vAlpha * uOpacity);
        }
      `,
    });
    this.rainGroup = new THREE.LineSegments(rainGeo, this.rainMat);
    this.rainGroup.frustumCulled = false;
    this.scene.add(this.rainGroup);

    this.applyWeatherAndTime(quality);
  }

  setEnvironmentTuningListener(
    listener?: (roadRoughness: number, wetReflect: number, nightFactor: number) => void
  ): void {
    this.envTuningListener = listener;
    if (listener) {
      listener(this.lastRoadRoughness, this.lastWetReflect, this.lastNightFactor);
    }
  }

  setWeather(mode: WeatherMode, quality: QualityPreset = 'high'): void {
    this.mode = mode;
    // Explicit grip reset on every weather transition (fixes historical clear-weather grip bug)
    this.currentGrip = WEATHER_PROFILES[mode].grip;
    if (mode === 'rain_night' && this.timeOfDay > 6 && this.timeOfDay < 18) {
      this.timeOfDay = 21.5;
    } else if (mode === 'clear' && (this.timeOfDay < 6.5 || this.timeOfDay > 18.5)) {
      this.timeOfDay = 14.5;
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
      this.skyMat.uniforms.uTopColor.value.set('#0e131c');
      this.skyMat.uniforms.uHorizonColor.value.set('#1f2836');
      this.skyMat.uniforms.uNightStrength.value = 0.72;
      this.fog.color.set('#171f2b');
      this.hemiLight.color.set('#5c7698');
      this.hemiLight.groundColor.set('#181f2b');
      this.hemiLight.intensity = 0.58;
      this.mainShadowLight.intensity = 0.68;
      this.mainShadowLight.color.set('#9ab3cc');
    } else if (this.mode === 'rain_night' || nightFactor > 0.72) {
      // Deep Hong Kong overcast neon night sky (no stars, no white panel, subtle harbour mist)
      this.skyMat.uniforms.uTopColor.value.set('#080d18');
      this.skyMat.uniforms.uHorizonColor.value.set('#1a253a');
      this.skyMat.uniforms.uNightStrength.value = 1.0;
      this.fog.color.set('#121a29');
      this.hemiLight.color.set('#5e84b8');
      this.hemiLight.groundColor.set('#1a2030');
      this.hemiLight.intensity = 0.62;
      this.mainShadowLight.intensity = 0.92;
      this.mainShadowLight.color.set('#98c2f0');
    } else if (nightFactor > 0.25) {
      // Golden dusk / dawn over Victoria Harbour
      this.skyMat.uniforms.uTopColor.value.set('#263656');
      this.skyMat.uniforms.uHorizonColor.value.set('#cf7d52');
      this.skyMat.uniforms.uNightStrength.value = 0.35;
      this.fog.color.set('#4c414d');
      this.hemiLight.color.set('#e8a77e');
      this.hemiLight.groundColor.set('#38303b');
      this.hemiLight.intensity = 0.9;
      this.mainShadowLight.intensity = 1.85;
      this.mainShadowLight.color.set('#ffb980');
    } else {
      // Crisp sunlit Hong Kong afternoon sky
      this.skyMat.uniforms.uTopColor.value.set('#2c72d4');
      this.skyMat.uniforms.uHorizonColor.value.set('#b8dcf8');
      this.skyMat.uniforms.uNightStrength.value = 0.0;
      this.fog.color.set('#c4dff5');
      this.hemiLight.color.set('#d4ebff');
      this.hemiLight.groundColor.set('#7a848f');
      this.hemiLight.intensity = 1.28;
      this.mainShadowLight.intensity = 2.45;
      this.mainShadowLight.color.set('#fffaf0');
    }

    this.fog.density = profile.fogDensity;
    this.rainGroup.visible = profile.rainIntensity > 0;
    this.rainMat.uniforms.uOpacity.value =
      this.mode === 'typhoon_t8' ? 0.42 : this.mode === 'typhoon_t3' ? 0.34 : 0.28;

    const wetReflect =
      profile.rainIntensity > 0
        ? QUALITY_SETTINGS[quality].wetReflectionStrength
        : 0.75;
    const effectiveNight = Math.max(nightFactor, profile.rainIntensity * 0.75);
    this.lastRoadRoughness = profile.roadRoughness;
    this.lastWetReflect = wetReflect;
    this.lastNightFactor = effectiveNight;
    this.textures.applyEnvironmentTuning(profile.roadRoughness, wetReflect, effectiveNight);
    this.envTuningListener?.(profile.roadRoughness, wetReflect, effectiveNight);
  }

  /**
   * Updates rain shader uniforms, lightning, directional shadow anchor, and T8 falling neon sign hazards.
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

    // GPU rain streak uniforms (zero CPU buffer uploads!)
    if (profile.rainIntensity > 0) {
      this.rainClock += dt;
      const windX = this.mode === 'typhoon_t8' ? 0.85 : this.mode === 'typhoon_t3' ? 0.35 : 0.0;
      const fallSpeed = this.mode === 'typhoon_t8' ? 52 : 36;
      const lenY = this.mode === 'typhoon_t8' ? -2.2 : -1.55;

      this.rainGroup.position.set(focusPos.x, focusPos.y, focusPos.z);
      this.rainMat.uniforms.uTime.value = this.rainClock;
      this.rainMat.uniforms.uWindX.value = windX;
      this.rainMat.uniforms.uFallSpeed.value = fallSpeed;
      this.rainMat.uniforms.uLenY.value = lenY;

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

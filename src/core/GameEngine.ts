import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { HKFilmGradeShader, HKWetRoadReflectorShader } from '../rendering/HKFilmGradeShader';
import type {
  CameraMode,
  InteractiveZone,
  ProtagonistId,
  QualityPreset,
  SaveData,
  WeatherMode,
} from './types';
import { ECONOMY_COSTS, QUALITY_SETTINGS, SCALE } from './GameConfig';
import { SaveSystem } from './SaveSystem';
import { PBRTextureFactory } from '../assets/PBRTextureFactory';
import { AssetRegistry } from '../assets/AssetRegistry';
import { WeatherSystem } from '../world/WeatherSystem';
import { InteriorSystem } from '../world/InteriorSystem';
import { AudioSystem } from '../audio/AudioSystem';
import { CollisionWorld } from '../physics/CollisionWorld';
import { CameraController } from '../camera/CameraController';
import { InputManager } from '../input/InputManager';
import { RegionManager } from '../regions/RegionManager';
import { HKMacauRegion } from '../regions/hkMacau/HKMacauRegion';
import { TAIWAN_SEVEN_CITIES, TaiwanRegion } from '../regions/taiwan/TaiwanRegion';
import {
  buildProtagonistMesh,
  ProtagonistSystem,
  type ProtagonistVisual,
} from '../characters/ProtagonistSystem';
import { VehicleManager, type VehicleInstance } from '../vehicles/VehicleManager';
import { getMarineRadarDetectionRadius } from '../physics/VehiclePhysics';
import { CombatSystem, WEAPON_SPECS } from '../combat/CombatSystem';
import { PedestrianSystem } from '../ai/PedestrianSystem';
import { WantedSystem } from '../systems/WantedSystem';
import { EconomySystem } from '../systems/EconomySystem';
import { MTRSystem } from '../systems/MTRSystem';
import { PhoneSystem } from '../systems/PhoneSystem';
import { MissionEngine } from '../systems/MissionEngine';
import { HUDManager } from '../ui/HUDManager';

/**
 * Main Neon Triangle 3D Open-World Game Engine.
 * Orchestrates Three.js r186 ACESFilmic renderer, dual isolated HK-Macau & Taiwan regions,
 * 3 switchable protagonists, 11 land/marine vehicles + slow-stealth tram/ferry,
 * combat, 0-100 wanted/CCTV/dashcam heat, multi-currency economy, and 8-slot missions.
 */
export class GameEngine {
  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private textures: PBRTextureFactory;
  private assets: AssetRegistry;
  private collisions: CollisionWorld;
  private regions: RegionManager;
  private weather: WeatherSystem;
  private interiors: InteriorSystem;
  private audio: AudioSystem;
  private cameraCtrl: CameraController;
  private input: InputManager;
  private vehicles: VehicleManager;
  private peds: PedestrianSystem;
  private combat: CombatSystem;
  private wanted: WantedSystem;
  private economy: EconomySystem;
  private mtr: MTRSystem;
  private phone: PhoneSystem;
  private missions: MissionEngine;
  private protagonists: ProtagonistSystem;
  private hud: HUDManager;

  private saveState: SaveData;
  private protagVisuals: Record<ProtagonistId, ProtagonistVisual>;
  private activeVehicle: VehicleInstance | null = null;
  private ridingStealthTransit: 'tram' | 'ferry' | null = null;
  private hoodCamera = false;
  private inMenu = true;
  private walkPhase = 0;
  private elapsed = 0;
  private lastTime = 0;
  private autosaveTimer = 0;
  private rafId = 0;
  private nearestZone: InteractiveZone | null = null;
  private activeFightClub = false;
  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private filmGradePass: ShaderPass | null = null;
  private roadReflector: Reflector | null = null;
  private lastSceneDrawCalls = 0;
  private minimapTimer = 0;
  private interiorAnchorPos: { x: number; z: number } | null = null;
  private envKey = '';
  private envTexture: THREE.Texture | null = null;
  private smoothedFps = 60;
  private lastKnownLocationLabel = '中環・干諾道中';
  private lastNearestPoliceDist = Infinity;
  private tutorialStep: number | null = null;
  private tutorialMoveAccum = 0;
  private photoSpotsFound = new Set<string>();
  private isLoadingTransition = false;
  private lastLoadWaitMs = 0;

  private static readonly TUTORIAL_STEPS = [
    '第 1 步（上車）：按 F 或點右邊「上落車」登上旁邊嘅夜狼 R34！',
    '第 2 步（駕駛）：用 WASD 或左下虛擬搖桿兜一圈，感受雨夜濕地操控！',
    '第 3 步（切換主角）：按 1/2/3 或點左下雷達／主角頁籤切換三地主角！',
    '第 4 步（開電台／任務）：按 R（或點右下電台）換歌，或點右上「任務／打卡」開工！',
  ] as const;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.saveState = SaveSystem.load();

    // 1. Initialize Three.js r186 WebGLRenderer
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    const shadowsEnabled = this.saveState.quality !== 'low';
    this.renderer.shadowMap.enabled = shadowsEnabled;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.applyRendererSize();

    this.scene = new THREE.Scene();
    this.textures = new PBRTextureFactory();
    this.assets = new AssetRegistry();
    void this.assets.init();

    // 2. Build dynamic sky/weather PMREM environment map matching current time-of-day & weather
    this.syncDynamicEnvironmentMap(this.saveState.weather, this.saveState.timeOfDay >= 6.5 && this.saveState.timeOfDay <= 18 ? 0 : 1);

    // 3. Instantiate Core Subsystems
    this.collisions = new CollisionWorld();
    this.regions = new RegionManager(this.scene, this.collisions);
    this.regions.register('hk-macau', () => new HKMacauRegion(this.textures));
    this.regions.register('taiwan', () => new TaiwanRegion(this.textures));

    this.weather = new WeatherSystem(this.scene, this.textures, this.saveState.quality);
    this.weather.setTimeOfDay(this.saveState.timeOfDay, this.saveState.quality);
    this.weather.setWeather(this.saveState.weather, this.saveState.quality);

    this.interiors = new InteriorSystem(this.scene);
    this.audio = new AudioSystem();
    this.cameraCtrl = new CameraController(window.innerWidth / Math.max(1, window.innerHeight));
    this.input = new InputManager(canvas);
    this.input.setTouchOverride(this.saveState.touchEnabledOverride);

    // 3b. HDR Post-Processing Composer (Selective Bloom + Hong Kong Neo-Noir Film Color Grading)
    this.composer = new EffectComposer(this.renderer);
    const renderPass = new RenderPass(this.scene, this.cameraCtrl.camera);
    const origRenderPass = renderPass.render.bind(renderPass);
    renderPass.render = (renderer, writeBuffer, readBuffer, deltaTime, maskActive) => {
      origRenderPass(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
      this.lastSceneDrawCalls = renderer.info.render.calls;
    };
    this.composer.addPass(renderPass);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(window.innerWidth * 0.5)), Math.max(1, Math.floor(window.innerHeight * 0.5))),
      0.28,
      0.28,
      1.05
    );
    this.composer.addPass(this.bloomPass);
    this.filmGradePass = new ShaderPass(HKFilmGradeShader);
    this.composer.addPass(this.filmGradePass);
    this.composer.addPass(new OutputPass());
    this.applyRendererSize();

    // 3c. Real-time Planar Mirror Reflection overlay for wet roads (enabled ONLY on 'high' preset during wet weather)
    const reflGeo = new THREE.PlaneGeometry(180, 180);
    const refl = new Reflector(reflGeo, {
      clipBias: 0.004,
      textureWidth: 320,
      textureHeight: 320,
      color: 0xd8e6f8,
      multisample: 0,
      shader: HKWetRoadReflectorShader,
    });
    refl.rotation.x = -Math.PI / 2;
    refl.position.set(242, 0.055, 29);
    const reflMat = refl.material as THREE.ShaderMaterial;
    reflMat.transparent = true;
    reflMat.depthWrite = false;
    reflMat.polygonOffset = true;
    reflMat.polygonOffsetFactor = -3;
    reflMat.polygonOffsetUnits = -3;
    refl.renderOrder = 2;
    refl.visible = false;
    this.scene.add(refl);
    this.roadReflector = refl;

    const contactShadowMat = this.textures.createContactShadowMaterial();
    this.vehicles = new VehicleManager(this.scene, this.assets, contactShadowMat);
    this.vehicles.setShadowsEnabled(shadowsEnabled);
    this.peds = new PedestrianSystem(this.scene, contactShadowMat);
    this.peds.setShadowsEnabled(shadowsEnabled);
    this.combat = new CombatSystem(this.scene, this.assets);
    this.wanted = new WantedSystem();
    this.economy = new EconomySystem(this.saveState.wallet);
    this.mtr = new MTRSystem();
    this.phone = new PhoneSystem();
    this.missions = new MissionEngine(this.saveState.completedMissions);
    this.protagonists = new ProtagonistSystem(
      this.saveState.protagonists,
      this.saveState.activeProtagonist
    );
    this.photoSpotsFound = new Set(this.saveState.photoSpotsFound ?? []);
    this.lastKnownLocationLabel = this.saveState.lastLocationLabel || '中環・干諾道中';

    // 4. Create 3 Protagonist 1:1 1.8m Visuals + attach Blender SubD .glb models & grounded contact shadows
    this.protagVisuals = {
      kit: buildProtagonistMesh('kit'),
      fai: buildProtagonistMesh('fai'),
      wentao: buildProtagonistMesh('wentao'),
    };
    const charShadowGeo = new THREE.PlaneGeometry(1.05, 1.05).rotateX(-Math.PI / 2);
    for (const [id, v] of Object.entries(this.protagVisuals) as Array<[ProtagonistId, ProtagonistVisual]>) {
      const cShadow = new THREE.Mesh(charShadowGeo, contactShadowMat);
      cShadow.position.set(0, 0.03, 0);
      cShadow.userData.keepWithGLB = true;
      v.maskMesh.userData.keepWithGLB = true;
      v.root.add(cShadow);
      this.assets.attachGLBTo(`protagonist_${id}`, v.root, () => {
        this.syncProtagonistShadows(this.saveState.quality !== 'low');
      });
      v.root.visible = false;
      this.scene.add(v.root);
    }
    this.syncProtagonistShadows(shadowsEnabled);

    // 5. Boot default HK-Macau region so the Cinematic 3D Main Menu renders live Victoria Harbour!
    this.loadRegionForProtagonist(this.protagonists.getActive());

    // 6. Wire HUD & Callbacks
    this.hud = new HUDManager(
      this.input,
      {
        onStartFreeRoam: () => this.beginPlay(false, false),
        onStartPrologue: () => this.beginPlay(true, false),
        onContinueSave: () => this.beginPlay(false, true),
        onSwitchProtagonist: (id) => this.handleSwitchProtagonist(id),
        onCycleProtagonist: () => {
          const order: ProtagonistId[] = ['kit', 'fai', 'wentao'];
          const idx = order.indexOf(this.protagonists.getActiveId());
          this.handleSwitchProtagonist(order[(idx + 1) % order.length]);
        },
        onInteractClick: () => {
          const prompt = this.buildContextualPrompt();
          if (prompt && prompt.startsWith('[F]')) {
            this.handleEnterExitVehicle();
          } else {
            this.handleInteract();
          }
        },
        onOpenSettings: () => this.openSettings(),
        onOpenJobs: () => this.openJobsBoard(),
        onStartJob: (missionId) => this.launchMission(missionId, missionId === 'hk_mk_intercept' || missionId === 'tw_wentao_range'),
        onCycleRadio: () => {
          this.hud.showToast(this.audio.cycleRadio(), 2.2);
          this.advanceTutorialIfStep(3);
        },
        onSaveNow: () => {
          this.persistSave();
          this.hud.showToast(`💾 已存檔（${this.protagonists.getActive().nameZh} · ${this.lastKnownLocationLabel}）`, 3.2);
        },
        onReplayTutorial: () => {
          this.saveState.tutorialCompleted = false;
          this.startTutorial();
        },
        onTutorialSkip: () => {
          this.completeTutorial(true);
        },
        onCloseModal: () => {},
        onSelectMTRStation: (id) => this.travelMTR(id),
        onMTRTunnelEscape: () => this.escapeViaMTRTunnel(),
        onInteriorAction: (act) => this.handleInteriorAction(act),
        onHeartbeatAttempt: (c) => this.handleHeartbeatResult(c),
        onBorderChoice: (m) => this.handleBorderCrossing(m),
        onMoneyChangerTrade: () => this.handleMoneyChangerTrade(),
        onCasinoBet: (side) => this.handleCasinoBet(side),
        onStartFightClub: () => this.startColoaneFightClub(),
        onSetQuality: (q) => this.setQuality(q),
        onSetHK3DTilesMode: (mode) => {
          this.saveState.hk3dTilesMode = mode;
          this.persistSave();
          const reg = this.regions.getActiveRegion();
          if (reg instanceof HKMacauRegion) {
            reg.set3DTilesMode(mode);
            const labels = {
              off: '實景相片貼圖＋211 幢政府實景大廈（離線快載模式）',
              photomesh: '全港 Open3Dhk 傾斜航拍實景 3D Tiles（混合街頭＋夜景天際線）',
              buildings: '全港 3D-BIT00 純白結構模型（地政總署 3DSD）',
            } as const;
            this.hud.showToast(`已切換：${labels[mode]}`, 3.5);
          }
        },
        onSetWeather: (w) => this.setWeather(w),
        onSetTimeOfDay: (h) => {
          this.saveState.timeOfDay = h;
          this.weather.setTimeOfDay(h, this.saveState.quality);
        },
        onToggleTouchHUD: (val) => {
          this.saveState.touchEnabledOverride = val;
          this.input.setTouchOverride(val);
          this.hud.syncTouchVisibility();
        },
        onToggleMute: () => {
          const muted = this.audio.toggleMute();
          this.hud.showToast(muted ? '音效已靜音' : '音效已恢復', 2);
          return muted;
        },
        onResetSave: () => {
          SaveSystem.clear();
          window.location.reload();
        },
        onAcceptCall: () => this.handlePhoneCall(true),
        onRejectCall: () => this.handlePhoneCall(false),
      },
      {
        hasSave: SaveSystem.hasSave(),
        saveSummary: SaveSystem.getSummary(),
        initialWeather: this.saveState.weather,
        initialQuality: this.saveState.quality,
      }
    );

    window.addEventListener('resize', () => this.applyRendererSize());
    window.addEventListener('pointerdown', () => this.audio.unlock(), { once: true });
    window.addEventListener('keydown', () => this.audio.unlock(), { once: true });

    // Expose read-only diagnostics on window for automated verification
    (window as unknown as Record<string, unknown>).__NEON_TRIANGLE__ = this;

    // Preload initial Central HK buildings & assets behind the Neon Triangle Loading Screen
    void this.bootInitialScene();
  }

  private applyRendererSize(): void {
    const cap = QUALITY_SETTINGS[this.saveState.quality].pixelRatioCap;
    const pr = Math.min(window.devicePixelRatio || 1, cap);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.composer?.setPixelRatio(pr);
    this.composer?.setSize(window.innerWidth, window.innerHeight);
    this.bloomPass?.setSize(
      Math.max(1, Math.floor(window.innerWidth * 0.5)),
      Math.max(1, Math.floor(window.innerHeight * 0.5))
    );
    this.cameraCtrl?.resize(window.innerWidth / Math.max(1, window.innerHeight));
  }

  private syncDynamicEnvironmentMap(weather: WeatherMode, nightFactor: number): void {
    const key =
      weather === 'typhoon_t8'
        ? 'typhoon'
        : weather === 'rain_night' || nightFactor > 0.72
          ? 'night'
          : nightFactor > 0.25
            ? 'dusk'
            : 'day';
    if (key === this.envKey) return;
    this.envKey = key;

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    const addStrip = (x: number, y: number, z: number, sx: number, sy: number, sz: number, col: string) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), new THREE.MeshBasicMaterial({ color: col }));
      m.position.set(x, y, z);
      envScene.add(m);
    };

    if (key === 'day') {
      envScene.background = new THREE.Color('#78b8f0');
      addStrip(0, 16, 0, 34, 2, 34, '#4c94e8');
      addStrip(20, 5, 0, 2, 12, 30, '#cfe8ff');
      addStrip(-20, 5, 0, 2, 12, 30, '#dff0ff');
      addStrip(0, -10, 0, 34, 2, 34, '#4c5664');
    } else if (key === 'dusk') {
      envScene.background = new THREE.Color('#38445c');
      addStrip(0, 16, 0, 32, 2, 32, '#5a78a8');
      addStrip(20, 4, 0, 2, 10, 28, '#7a8ca8');
      addStrip(-20, 5, 0, 2, 10, 28, '#e09a68');
      addStrip(0, -10, 0, 34, 2, 34, '#242b34');
    } else if (key === 'night') {
      envScene.background = new THREE.Color('#0c111b');
      addStrip(0, 16, 0, 32, 2, 32, '#141e2e');
      addStrip(20, 4, 0, 2, 8, 28, '#172233');
      addStrip(-20, 4, 0, 2, 8, 28, '#191f2b');
      addStrip(0, -10, 0, 34, 2, 34, '#090d14');
    } else {
      envScene.background = new THREE.Color('#1e242c');
      addStrip(0, 16, 0, 32, 2, 32, '#3a4654');
      addStrip(20, 4, 0, 2, 10, 28, '#4e5b68');
      addStrip(0, -10, 0, 34, 2, 34, '#181c22');
    }

    const nextEnv = pmrem.fromScene(envScene, 0.05).texture;
    pmrem.dispose();
    if (this.envTexture) {
      this.envTexture.dispose();
    }
    this.envTexture = nextEnv;
    this.scene.environment = nextEnv;
  }

  private renderSceneFrame(): number {
    if (this.composer && this.saveState.quality !== 'low') {
      this.composer.render();
      return this.lastSceneDrawCalls;
    }
    this.renderer.render(this.scene, this.cameraCtrl.camera);
    return this.renderer.info.render.calls;
  }

  private loadRegionForProtagonist(p: { regionId: 'hk-macau' | 'taiwan'; x: number; z: number }): void {
    const reg = this.regions.loadRegion(p.regionId);
    const q = this.saveState.quality;
    const qCfg = QUALITY_SETTINGS[q];
    const streamRad = qCfg.chunkRadius;
    if (reg instanceof HKMacauRegion) {
      reg.setStreamQualityRadius(streamRad, q);
      if (this.saveState.hk3dTilesMode) {
        reg.set3DTilesMode(this.saveState.hk3dTilesMode);
      }
      reg.init3DTiles(this.renderer, this.cameraCtrl.camera, q);
    } else if (reg instanceof TaiwanRegion) {
      reg.setStreamQualityRadius(streamRad, q);
    }

    // Forward WeatherSystem road wetness, building night glow & live sky environment map
    this.weather.setEnvironmentTuningListener((roadRoughness, wetReflect, nightFactor) => {
      const cur = this.regions.getActiveRegion();
      if (cur instanceof HKMacauRegion || cur instanceof TaiwanRegion) {
        cur.applyEnvironmentTuning(roadRoughness, wetReflect, nightFactor);
      }
      this.syncDynamicEnvironmentMap(this.weather.getWeather(), nightFactor);
    });

    this.vehicles.populateRegion(
      reg.vehicleSpawns,
      reg.roadNodes,
      reg.driveSide,
      qCfg.maxTraffic,
      reg.id === 'taiwan'
    );
    this.vehicles.setShadowsEnabled(q !== 'low');
    this.peds.populate(p.x, p.z, qCfg.maxPeds, reg.id === 'hk-macau');
    this.peds.setShadowsEnabled(q !== 'low');
    this.combat.clearHostiles();
  }

  private async waitRenderedFrames(frameCount: number): Promise<void> {
    try {
      this.renderer.compile(this.scene, this.cameraCtrl.camera);
    } catch {
      // Safe fallback in headless WebGL contexts
    }
    for (let i = 0; i < frameCount; i++) {
      await new Promise<void>((resolve) => {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            this.renderSceneFrame();
            resolve();
          });
        } else {
          this.renderSceneFrame();
          resolve();
        }
      });
    }
  }

  private async bootInitialScene(): Promise<void> {
    this.isLoadingTransition = true;
    const startedAt = performance.now();
    const p = this.protagonists.getActive();
    const isTaiwan = p.regionId === 'taiwan';
    const isMacau = !isTaiwan && p.x < -28000;
    const welcome = isTaiwan
      ? '--- WELCOME TO TAIWAN ---'
      : isMacau
        ? '--- WELCOME TO MACAU ---'
        : '--- WELCOME TO HONG KONG ---';
    this.hud.showLoadingScreen({
      welcome,
      status: '正在初始化 3D 引擎與霓虹雨夜材質…',
      progress: 0.14,
    });

    await Promise.race([
      this.assets.init(),
      new Promise<void>((resolve) => setTimeout(resolve, 1200)),
    ]);

    const reg = this.regions.getActiveRegion();
    const targetX = reg instanceof HKMacauRegion ? 242 : p.x;
    const targetZ = reg instanceof HKMacauRegion ? 29 : p.z;
    if (reg instanceof HKMacauRegion || reg instanceof TaiwanRegion) {
      const preloadRes = await reg.preloadArea(
        targetX,
        targetZ,
        (loaded, total) => {
          const frac = 0.22 + (loaded / Math.max(1, total)) * 0.68;
          this.hud.updateLoadingProgress(
            frac,
            `正在載入實景建築與街道（${loaded}/${total} 區塊）…`
          );
        },
        6500
      );
      if (preloadRes.timedOut) {
        const diag = reg.getVisualDiagnostics();
        console.warn(
          '[NeonTriangle LoadGate] Initial load timeout (6500ms); keeping crisp local buildings visible.',
          {
            pendingChunks: preloadRes.pendingChunks,
            pendingGlbs: preloadRes.pendingGlbs,
            nearFine3DTiles: diag.tilesNearFine,
          }
        );
        reg.ensureLocalBuildingsFallbackVisible();
      }
    }

    this.hud.updateLoadingProgress(0.96, '正在編譯著色器與上傳貼圖至 GPU…');
    this.cameraCtrl.update(0.016, { x: targetX, y: 18, z: targetZ + 16, yaw: 0, mode: 'menu' });
    await this.waitRenderedFrames(2);
    this.lastLoadWaitMs = Math.round(performance.now() - startedAt);
    this.hud.updateLoadingProgress(1.0, '實景街區已就緒！');
    this.isLoadingTransition = false;
    this.hud.hideLoadingScreen();
  }

  private async preloadAreaWithLoadingScreen(
    x: number,
    z: number,
    regionId: 'hk-macau' | 'taiwan',
    statusLabel: string,
    minDisplayMs = 260
  ): Promise<void> {
    this.isLoadingTransition = true;
    const startedAt = performance.now();
    const isMacau = regionId === 'hk-macau' && x < -28000;
    const welcome =
      regionId === 'taiwan'
        ? '--- WELCOME TO TAIWAN ---'
        : isMacau
          ? '--- WELCOME TO MACAU ---'
          : '--- WELCOME TO HONG KONG ---';
    this.hud.showLoadingScreen({
      welcome,
      status: statusLabel,
      progress: 0.16,
    });

    const reg = this.regions.getActiveRegion();
    if (reg instanceof HKMacauRegion || reg instanceof TaiwanRegion) {
      const preloadRes = await reg.preloadArea(
        x,
        z,
        (loaded, total) => {
          const frac = 0.2 + (loaded / Math.max(1, total)) * 0.7;
          this.hud.updateLoadingProgress(
            frac,
            `${statusLabel}（${loaded}/${total} 區塊）`
          );
        },
        6500
      );
      if (preloadRes.timedOut) {
        const diag = reg.getVisualDiagnostics();
        console.warn(
          '[NeonTriangle LoadGate] Transition load timeout (6500ms); keeping crisp local buildings visible.',
          {
            pendingChunks: preloadRes.pendingChunks,
            pendingGlbs: preloadRes.pendingGlbs,
            nearFine3DTiles: diag.tilesNearFine,
          }
        );
        reg.ensureLocalBuildingsFallbackVisible();
      }
    }

    this.hud.updateLoadingProgress(0.95, '正在編譯著色器並預渲染街頭畫面…');
    const p = this.protagonists.getActive();
    this.cameraCtrl.snapTo({ x, y: p.y, z, yaw: p.yaw, mode: this.activeVehicle ? 'driving' : 'onFoot' });
    await this.waitRenderedFrames(2);
    const elapsed = performance.now() - startedAt;
    if (elapsed < minDisplayMs) {
      await new Promise<void>((resolve) => setTimeout(resolve, minDisplayMs - elapsed));
    }
    this.lastLoadWaitMs = Math.round(performance.now() - startedAt);
    this.hud.updateLoadingProgress(1.0, '實景建築已就緒，正在進入街頭…');
    this.isLoadingTransition = false;
    this.hud.hideLoadingScreen();
  }

  private beginPlay(startPrologue: boolean, resumeSaved: boolean): void {
    if (this.isLoadingTransition) return;
    void this.beginPlayAsync(startPrologue, resumeSaved);
  }

  private async beginPlayAsync(startPrologue: boolean, resumeSaved: boolean): Promise<void> {
    this.audio.unlock();
    this.inMenu = false;
    this.hud.hideMenuAndShowHUD();

    if (!resumeSaved) {
      const chosenQuality = this.saveState.quality;
      const chosenWeather = this.weather.getWeather();
      const chosenTime = this.weather.getTimeOfDay();
      const chosenTilesMode = this.saveState.hk3dTilesMode;
      const prevTutorialDone = Boolean(this.saveState.tutorialCompleted);

      this.saveState = SaveSystem.createDefault();
      this.saveState.quality = chosenQuality;
      this.saveState.weather = chosenWeather;
      this.saveState.timeOfDay = chosenTime;
      this.saveState.hk3dTilesMode = chosenTilesMode;
      this.saveState.tutorialCompleted = prevTutorialDone;
      this.photoSpotsFound.clear();
      this.protagonists = new ProtagonistSystem(this.saveState.protagonists, 'kit');
      this.economy = new EconomySystem(this.saveState.wallet);
      this.missions = new MissionEngine([]);
      this.wanted.clearAll(true);
      this.loadRegionForProtagonist(this.protagonists.getActive());
    } else if (this.saveState.activeMissionId) {
      this.missions.startMission(this.saveState.activeMissionId, this.saveState.activeMissionStep);
    }

    if (startPrologue) {
      this.launchMission('s1_berth8_prologue', true);
    } else {
      const p = this.protagonists.getActive();
      const locLabel = resumeSaved
        ? `正在載入上次存檔位置（${this.lastKnownLocationLabel}）…`
        : '正在載入中環微雨夜景實景建築…';
      await this.preloadAreaWithLoadingScreen(p.x, p.z, p.regionId, locLabel, 280);
      this.cameraCtrl.snapTo({ x: p.x, y: p.y, z: p.z, yaw: p.yaw, mode: 'onFoot' });
      if (!this.saveState.tutorialCompleted) {
        this.startTutorial();
      } else {
        this.hud.showToast('歡迎回到《霓虹三角》！按 J（或點右上「任務／打卡」）即刻接街頭委託或影維港打卡！', 5);
      }
    }
  }

  private startTutorial(): void {
    this.tutorialStep = 0;
    this.tutorialMoveAccum = 0;
    this.hud.updateTutorial(0, GameEngine.TUTORIAL_STEPS.length, GameEngine.TUTORIAL_STEPS[0]);
  }

  private advanceTutorialIfStep(expectedStep: number): void {
    if (this.tutorialStep !== expectedStep) return;
    this.audio.playChime(760, 0.14);
    const next = expectedStep + 1;
    if (next >= GameEngine.TUTORIAL_STEPS.length) {
      this.completeTutorial(false);
    } else {
      this.tutorialStep = next;
      this.hud.updateTutorial(next, GameEngine.TUTORIAL_STEPS.length, GameEngine.TUTORIAL_STEPS[next]);
    }
  }

  private completeTutorial(skipped: boolean): void {
    this.tutorialStep = null;
    this.saveState.tutorialCompleted = true;
    this.hud.updateTutorial(null, GameEngine.TUTORIAL_STEPS.length, '');
    if (!skipped) {
      this.audio.playChime(940, 0.22);
      this.hud.showToast('🎉 新手導引完成！中環海濱旁邊就有第一個粉紅打卡點，隨時按 J 接街頭任務！', 5.5);
    }
    this.persistSave();
  }

  start(): void {
    this.lastTime = performance.now();
    const loop = (now: number) => {
      this.rafId = requestAnimationFrame(loop);
      const realDt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
      this.lastTime = now;
      this.tick(realDt);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop(): void {
    cancelAnimationFrame(this.rafId);
  }

  private tick(realDt: number): void {
    this.elapsed += realDt;
    const instFps = Math.min(120, 1 / Math.max(0.004, realDt));
    this.smoothedFps += (instFps - this.smoothedFps) * 0.12;

    const region = this.regions.getActiveRegion();
    const p = this.protagonists.getActive();

    const hNow = this.weather.getTimeOfDay();
    const wNow = this.weather.getWeather();
    const day01 =
      wNow === 'typhoon_t8'
        ? 0.34
        : wNow === 'rain_night'
          ? 0.28
          : hNow >= 7 && hNow <= 17.5
            ? 1.0
            : hNow >= 6 && hNow <= 19
              ? 0.72
              : 0.32;

    // Selective Bloom: high luminance threshold (>1.12) so ONLY HDR vehicle lights,
    // police sirens, streetlights, and sharp neon sign tubes glow—zero building glare
    if (this.bloomPass) {
      this.bloomPass.strength = day01 > 0.8 ? 0.06 : 0.26;
      this.bloomPass.threshold = day01 > 0.8 ? 1.24 : 1.12;
      this.bloomPass.radius = day01 > 0.8 ? 0.16 : 0.26;
    }

    // Filmic Hong Kong Neo-Noir Color Grading (cool indigo-teal shadows + warm tungsten highlights + subtle 35mm grain)
    const isWetWeather = wNow === 'rain_night' || wNow === 'typhoon_t8';
    if (this.filmGradePass) {
      const u = this.filmGradePass.uniforms;
      u.uGradeStrength.value = day01 > 0.8 ? 0.20 : wNow === 'typhoon_t8' ? 0.88 : 0.82;
      u.uVignette.value = day01 > 0.8 ? 0.08 : wNow === 'typhoon_t8' ? 0.34 : 0.26;
      u.uGrainAmount.value = day01 > 0.8 ? 0.004 : 0.012;
      u.uTime.value = this.elapsed;
    }

    // Real-time Wet-Road Planar Mirror Reflection (active on 'high' preset during wet street-level gameplay)
    if (this.roadReflector) {
      const rx = this.inMenu ? 242 : p.x;
      const rz = this.inMenu ? 29 : p.z;
      const ry = this.inMenu ? 0 : p.y;
      const showPlanar =
        this.saveState.quality === 'high' &&
        isWetWeather &&
        !this.interiors.isInside() &&
        Math.abs(ry) < 2.8;
      this.roadReflector.visible = showPlanar;
      if (showPlanar) {
        const snapX = Math.round(rx / 8) * 8;
        const snapZ = Math.round(rz / 8) * 8;
        this.roadReflector.position.set(snapX, 0.055, snapZ);
        const rm = this.roadReflector.material as THREE.ShaderMaterial;
        rm.uniforms.uPlayerPos.value.set(rx, 0, rz);
        rm.uniforms.uTime.value = this.elapsed;
        rm.uniforms.uStrength.value = wNow === 'typhoon_t8' ? 0.54 : 0.44;
      }
    }

    if (this.inMenu) {
      if (region instanceof HKMacauRegion) {
        region.streamAround(242, 29);
        region.set3DTilesDaylight(day01);
        region.update3DTiles(242, this.cameraCtrl.camera, this.renderer, 0, 29);
      }
      region.update(realDt, this.elapsed, wNow === 'typhoon_t8');
      this.weather.update(realDt, new THREE.Vector3(242, 25, 29), this.saveState.quality, false);
      this.cameraCtrl.update(realDt, { x: 242, y: 18, z: 45, yaw: 0, mode: 'menu' });
      this.renderSceneFrame();
      return;
    }

    const modalOpen = this.hud.isModalOpen() || this.isLoadingTransition;

    // Stream real 1:1 open-data spatial chunks ONLY while outdoors (prevents interior (0,3.2) from unloading Kwai Chung!)
    if (!this.interiors.isInside() && !modalOpen) {
      if (region instanceof HKMacauRegion) {
        region.streamAround(p.x, p.z);
        region.set3DTilesDaylight(day01);
        region.update3DTiles(p.x, this.cameraCtrl.camera, this.renderer, p.y, p.z);
      } else if (region instanceof TaiwanRegion) {
        region.streamAround(p.x, p.z);
      }
    }

    // Consume discrete actions
    for (const act of this.input.consumeActions()) {
      this.handleAction(act);
    }

    const snap = this.input.sample();
    if (!modalOpen) {
      this.cameraCtrl.addLookDelta(snap.lookDeltaX, snap.lookDeltaY);
      this.cameraCtrl.addZoom(snap.zoomDelta);
      // Ability time dilation & energy regen pause cleanly while Settings / modal is open
      this.protagonists.update(realDt);
    }

    const timeScale = modalOpen
      ? 0
      : this.protagonists.getWorldTimeScale(this.activeVehicle !== null);
    const worldDt = realDt * timeScale;

    if (worldDt > 0) {
      this.updateSimulation(worldDt, realDt, snap);
    }

    // Update unparented 3-state lerp camera
    const camMode = this.resolveCameraMode(snap.aim);
    const targetY = this.interiors.isInside() ? 0 : p.y;
    const speedKmh = this.activeVehicle ? this.activeVehicle.state.speedMs * 3.6 : 0;
    if (!modalOpen) {
      this.cameraCtrl.update(realDt, {
        x: p.x,
        y: targetY,
        z: p.z,
        yaw: this.activeVehicle ? this.activeVehicle.state.yaw : p.yaw,
        mode: camMode,
        speedKmh,
      });
    }

    // Render HDR bloom frame & sample 3D scene Draw Calls telemetry
    const drawCalls = this.renderSceneFrame();

    // Use saved exterior anchor coordinates while inside an interior so district & radar never jump to Central!
    const mapX = this.interiors.isInside() && this.interiorAnchorPos ? this.interiorAnchorPos.x : p.x;
    const mapZ = this.interiors.isInside() && this.interiorAnchorPos ? this.interiorAnchorPos.z : p.z;
    const district = region.getDistrictAt(mapX, mapZ);
    const hasStreamer = region instanceof HKMacauRegion || region instanceof TaiwanRegion;
    const realStreet = hasStreamer ? region.getNearestStreet(mapX, mapZ) : null;
    const realLandmark = hasStreamer ? region.getNearestLandmark(mapX, mapZ) : null;
    const activeMission = this.missions.getActive();
    const wp = activeMission ? activeMission.spec.waypoints[activeMission.stepIndex] : null;
    const veh = this.activeVehicle;
    const marineRad = veh ? getMarineRadarDetectionRadius(veh.state) : 130;

    // Throttle 2D Canvas minimap redraw to ~15 Hz (and pause while modal open) to save CPU/fillrate
    this.minimapTimer += realDt;
    if (!modalOpen && this.minimapTimer >= 0.065) {
      this.minimapTimer = 0;
      this.hud.minimap.render(
        {
          playerX: mapX,
          playerZ: mapZ,
          playerYaw: veh ? veh.state.yaw : this.cameraCtrl.getWalkCameraYaw(),
          roadNodes: region.roadNodes,
          realRoads: hasStreamer ? region.getNearbyRealRoads(mapX, mapZ) : undefined,
          zones: region.interactiveZones,
          police: this.vehicles.getPoliceVehicles(),
          waypoint: wp,
          marinePolicePos: this.peds.getMarinePolicePosition(),
          marineRadarRadius: marineRad,
          isTaiwan: region.id === 'taiwan',
        },
        this.elapsed
      );
    }

    const liveDistrictZh = this.interiors.isInside()
      ? this.interiors.getActiveDescriptor()?.nameZh ?? district.nameZh
      : realStreet?.nameZh
        ? `${district.nameZh} · ${realStreet.nameZh}`
        : district.nameZh;
    const liveDistrictEn = realStreet?.nameEn
      ? realLandmark?.nameZh
        ? `${realStreet.nameEn} · ${realLandmark.nameZh}`
        : realStreet.nameEn
      : district.nameEn;

    if (!this.interiors.isInside()) {
      this.lastKnownLocationLabel = liveDistrictZh;
    }

    const diag =
      region instanceof HKMacauRegion || region instanceof TaiwanRegion
        ? region.getVisualDiagnostics()
        : { localBldgOn: true, tilesNearFine: 0, tilesTotal: 0, glbLoaded: 0, glbQueued: 0 };
    const diagLine = `LocalBldg: ${diag.localBldgOn ? 'ON' : 'OFF'} | 3DTiles: ${diag.tilesNearFine}/${diag.tilesTotal} | GLB: ${diag.glbLoaded}/${diag.glbQueued} | LoadWait: ${this.lastLoadWaitMs}ms`;

    this.hud.updateHUD(realDt, {
      protag: p,
      wallet: this.economy.wallet,
      wanted: this.wanted.getSnapshot(),
      districtZh: liveDistrictZh,
      districtEn: liveDistrictEn,
      driveSide: region.driveSide,
      isTaiwan: region.id === 'taiwan',
      weatherLabel: this.weather.getProfile().labelZh,
      timeOfDay: this.weather.getTimeOfDay(),
      fps: this.smoothedFps,
      drawCalls,
      inVehicle: veh !== null,
      vehicleName: veh ? veh.spec.nameZh : '',
      speedKmh,
      fuel: veh ? veh.state.fuel : 100,
      nos: veh ? veh.state.nosCharge : 0,
      stealthLightsOff: veh ? veh.state.stealthLightsOff : false,
      weaponName: WEAPON_SPECS[p.activeWeapon].nameZh,
      ammo: p.ammo[p.activeWeapon],
      radioLabel: this.audio.getRadioLabel(),
      promptText: this.buildContextualPrompt(),
      mission: activeMission,
      activeCall: this.phone.getActiveCall(),
      aiming: snap.aim && !veh,
      wantedCoolingDown:
        this.wanted.getStars() > 0 &&
        (this.lastNearestPoliceDist > 85 || this.ridingStealthTransit !== null),
      diagLine,
    });

    // Periodic autosave (every 15 seconds)
    this.autosaveTimer += realDt;
    if (this.autosaveTimer >= 15) {
      this.autosaveTimer = 0;
      this.persistSave();
    }
  }

  private resolveCameraMode(aiming: boolean): CameraMode {
    if (this.interiors.isInside()) return 'interior';
    if (this.protagonists.isDroneViewActive()) return 'drone';
    if (this.activeVehicle) return this.hoodCamera ? 'hood' : 'driving';
    if (aiming) return 'aiming';
    return 'onFoot';
  }

  private updateSimulation(
    dt: number,
    realDt: number,
    snap: ReturnType<InputManager['sample']>
  ): void {
    const region = this.regions.getActiveRegion();
    const p = this.protagonists.getActive();
    const weatherMode = this.weather.getWeather();
    const weatherProf = this.weather.getProfile();
    const vis = this.protagVisuals[p.id];

    // Toggle active protagonist mesh visibility
    for (const [id, mesh] of Object.entries(this.protagVisuals)) {
      mesh.root.visible = id === p.id && !this.activeVehicle && !this.ridingStealthTransit;
    }

    if (this.interiors.isInside()) {
      // Smooth indoor movement relative to camera view
      const speed = 4.6;
      const moveAngle = this.cameraCtrl.getWalkCameraYaw();
      const fwdX = Math.sin(moveAngle);
      const fwdZ = Math.cos(moveAngle);
      const rX = -Math.cos(moveAngle);
      const rZ = Math.sin(moveAngle);
      const vx = fwdX * snap.moveY + rX * snap.moveX;
      const vz = fwdZ * snap.moveY + rZ * snap.moveX;
      p.x = Math.max(-5.8, Math.min(5.8, p.x + vx * speed * dt));
      p.z = Math.max(-4.6, Math.min(5.2, p.z + vz * speed * dt));
      p.y = 0;
      if (Math.hypot(vx, vz) > 0.08) {
        p.yaw = Math.atan2(vx, vz);
      }
      vis.root.position.set(p.x, 0, p.z);
      vis.root.rotation.y = p.yaw;
      return;
    }

    region.update(dt, this.elapsed, weatherMode === 'typhoon_t8');

    // 1. Player Movement: Stealth Transit vs Vehicle vs On-Foot
    if (this.ridingStealthTransit && region instanceof HKMacauRegion) {
      const pos =
        this.ridingStealthTransit === 'tram'
          ? region.getTramPosition()
          : region.getFerryPosition();
      p.x = pos.x;
      p.y = pos.y + 1.8;
      p.z = pos.z;
    } else if (this.activeVehicle) {
      const vehRes = this.vehicles.updatePlayerVehicle(
        this.activeVehicle,
        {
          throttle: snap.moveY,
          steer: -snap.moveX,
          handbrake: snap.handbrakeOrJump,
          nos: snap.sprintOrNos,
        },
        dt,
        this.weather.getGrip(),
        weatherMode,
        region.elevation,
        this.collisions,
        p.id === 'kit' && p.abilityActiveTime > 0
      );
      p.x = this.activeVehicle.state.x;
      p.z = this.activeVehicle.state.z;
      if (region instanceof HKMacauRegion && this.activeVehicle.spec.category !== 'boat') {
        const meshY = region.samplePhotomeshGroundY(p.x, p.z, this.activeVehicle.state.y);
        if (meshY !== null) {
          this.activeVehicle.state.y += (meshY - this.activeVehicle.state.y) * Math.min(1, dt * 10);
          this.activeVehicle.visual.root.position.y = this.activeVehicle.state.y;
        }
      }
      p.y = this.activeVehicle.state.y;
      p.yaw = this.activeVehicle.state.yaw;

      if (vehRes.rammedGate) {
        this.wanted.setMinimumStars(4);
        this.audio.broadcastBreakingNews('有改裝車高速撞爛港珠澳大橋香港口岸閘口硬闖過境，兩地警方封橋追截！');
        this.hud.showToast('成功撞爛港珠澳大橋口岸閘口！觸發 4 星跨海追捕！', 5);
      } else if (vehRes.impactForce > 16) {
        const isDay = this.weather.getTimeOfDay() >= 7 && this.weather.getTimeOfDay() <= 18;
        const district = region.getDistrictAt(p.x, p.z);
        const res = this.wanted.addHeat(8, {
          wearingMask: p.wearingMask,
          isDaytimeDowntown: isDay && Boolean(district.hasCCTV),
          dashcamCrime: true,
        });
        if (res.triggeredViral) {
          this.audio.broadcastBreakingNews('【車 CAM 瘋傳】鬧市狂飆撞車片網上爆紅，全城市民已認出涉案司機外貌！');
          this.hud.showToast('⚠️ 車 CAM 拍片爆紅！你已被全城起底，快去車房噴漆或牡丹樓換裝！', 5.5);
        }
      }
    } else {
      // On-foot camera-relative movement (true right-handed Y-up basis: right = (-cos, sin))
      const moveSpeed = snap.sprintOrNos ? 7.8 : 5.2;
      const moveMag = Math.hypot(snap.moveX, snap.moveY);
      const camYaw = this.cameraCtrl.getWalkCameraYaw();
      if (snap.aim) {
        p.yaw = camYaw;
      }
      if (moveMag > 0.1) {
        const fx = Math.sin(camYaw);
        const fz = Math.cos(camYaw);
        const rx = -Math.cos(camYaw);
        const rz = Math.sin(camYaw);
        const norm = Math.max(1, moveMag);
        const vx = (fx * snap.moveY + rx * snap.moveX) / norm;
        const vz = (fz * snap.moveY + rz * snap.moveX) / norm;

        const nextX = p.x + vx * moveSpeed * dt;
        const nextZ = p.z + vz * moveSpeed * dt;
        const surf = region.elevation.sample(nextX, nextZ, weatherMode);
        if (surf.kind !== 'water') {
          const col = this.collisions.resolveCircle(nextX, nextZ, surf.y, SCALE.HUMAN_RADIUS, SCALE.HUMAN_HEIGHT);
          p.x = col.x;
          p.z = col.z;
          const meshY =
            region instanceof HKMacauRegion ? region.samplePhotomeshGroundY(p.x, p.z, p.y) : null;
          p.y = meshY !== null ? p.y + (meshY - p.y) * Math.min(1, dt * 12) : surf.y;
          if (!snap.aim) {
            const targetYaw = Math.atan2(vx, vz);
            let diff = targetYaw - p.yaw;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            p.yaw += diff * Math.min(1, dt * 12);
          }
        }
        this.walkPhase += dt * (snap.sprintOrNos ? 13 : 9);
      }

      // Animate articulated limbs + held weapon + mask
      const swing = moveMag > 0.08 ? Math.sin(this.walkPhase) * 0.55 : 0;
      vis.leftLeg.rotation.x = swing;
      vis.rightLeg.rotation.x = -swing;
      vis.leftArm.rotation.x = -swing * 0.7;
      vis.rightArm.rotation.x = snap.aim ? -Math.PI * 0.48 : swing * 0.7;
      vis.maskMesh.visible = p.wearingMask;
      vis.stoolProp.visible = p.activeWeapon === 'folding_stool';
      vis.gunProp.visible = p.activeWeapon !== 'folding_stool';
      vis.root.position.set(p.x, p.y, p.z);
      vis.root.rotation.y = p.yaw;

      // Weapon fire / melee strike
      if (snap.fire && p.ammo[p.activeWeapon] > 0) {
        const dir = new THREE.Vector3(Math.sin(p.yaw), 0, Math.cos(p.yaw)).normalize();
        const origin = new THREE.Vector3(p.x, p.y + 1.4, p.z);
        const tacticalLock = p.id === 'wentao' && p.abilityActiveTime > 0;
        const fireRes = this.combat.fireWeapon(
          p.activeWeapon,
          origin,
          dir,
          this.protagonists.getOffenseMultiplier(),
          tacticalLock
        );
        if (fireRes.fired) {
          if (p.ammo[p.activeWeapon] < 900) p.ammo[p.activeWeapon]--;
          this.audio.playShot(fireRes.audioKind);

          // Unsilenced firearms trigger pedestrian panic & wanted heat; silenced USP = 0 heat!
          if (!fireRes.silenced) {
            const reported = this.peds.triggerGunshotPanic(p.x, p.z);
            this.wanted.addHeat(reported ? 14 : 7, { wearingMask: p.wearingMask });
          }

          if (fireRes.killedEnemy) {
            this.missions.recordMissionKill();
            if (fireRes.loot) {
              const totalLoot = fireRes.loot.cash + fireRes.loot.watchBonus;
              this.economy.addFunds(region.defaultCurrency, totalLoot);
              this.hud.showToast(
                `擊倒 ${fireRes.killedEnemy.nameZh}！搜身獲 ${region.defaultCurrency} ${totalLoot}${
                  fireRes.loot.watchBonus > 0 ? '（含名錶！）' : ''
                }${fireRes.loot.vipKeycard ? '＋VIP門禁卡' : ''}`
              );
            }
            this.checkFightClubVictory();
          }
        }
      }
    }

    // 2. Hostile Combat AI Damage
    const blockingWithStool = !this.activeVehicle && snap.aim && p.activeWeapon === 'folding_stool';
    const dmgMult = this.protagonists.getDamageTakenMultiplier(blockingWithStool);
    const dmg = this.combat.update(dt, new THREE.Vector3(p.x, p.y, p.z), dmgMult);
    if (dmg > 0) {
      p.hp = Math.max(0, p.hp - dmg);
      if (p.hp <= 0) {
        this.handlePlayerWasted();
        return;
      }
    }

    // 3. Weather, Lightning & Typhoon Falling Sign Hazard
    const district = region.getDistrictAt(p.x, p.z);
    const wEv = this.weather.update(
      dt,
      new THREE.Vector3(p.x, p.y, p.z),
      this.saveState.quality,
      Boolean(district.hasCCTV)
    );
    if (wEv.lightningStruck) this.audio.playThunder();
    if (wEv.fallingSignHit) {
      p.hp = Math.max(1, p.hp - 18);
      this.hud.showToast('⚠️ 八號風球強風吹跌霓虹招牌！小心頭頂！', 3.5);
    }

    // 4. Police Spawning, Traffic AI, Pedestrians & Marine Police Radar
    const stars = this.wanted.getStars();
    const desiredPolice = this.wanted.getDesiredPoliceCount(weatherProf.policeCooldownMult);
    this.vehicles.ensurePolicePursuitCount(
      desiredPolice,
      p.x,
      p.z,
      region.elevation,
      weatherMode,
      stars >= 4
    );

    const nearbyRealRoads =
      region instanceof HKMacauRegion || region instanceof TaiwanRegion
        ? region.getNearbyRealRoads(p.x, p.z)
        : undefined;
    const trafficRes = this.vehicles.updateTrafficAndPolice(
      dt,
      new THREE.Vector3(p.x, p.y, p.z),
      this.activeVehicle?.id ?? null,
      region.roadNodes,
      region.driveSide,
      region.elevation,
      weatherMode,
      stars,
      nearbyRealRoads,
      this.collisions
    );

    // Check bust condition if on foot and surrounded by police at high wanted
    if (trafficRes.policeProximityHit && !this.activeVehicle && stars >= 2) {
      this.handlePlayerBusted();
      return;
    }

    const marineRad = this.activeVehicle ? getMarineRadarDetectionRadius(this.activeVehicle.state) : 130;
    const pedRes = this.peds.update(
      dt,
      new THREE.Vector3(p.x, p.y, p.z),
      region.elevation,
      weatherMode,
      weatherProf.pedDensity,
      marineRad,
      region instanceof HKMacauRegion ? (px, pz, ry) => region.samplePhotomeshGroundY(px, pz, ry) : undefined
    );
    if (pedRes.marineDetectedPlayer) {
      this.wanted.setMinimumStars(3);
      this.hud.showToast('水警雷達鎖定大飛快艇！按 L 熄燈加速甩開！', 3.5);
    }

    // 5. Wanted System Update (CCTV, Auto-Decay, ICAC Freeze)
    let nearestPoliceDist = Infinity;
    for (const pv of this.vehicles.getPoliceVehicles()) {
      const d = Math.hypot(pv.state.x - p.x, pv.state.z - p.z);
      if (d < nearestPoliceDist) nearestPoliceDist = d;
    }
    this.lastNearestPoliceDist = nearestPoliceDist;

    // Tutorial Step 1: confirm player drove or walked >= 14m
    if (this.tutorialStep === 1) {
      const spd = this.activeVehicle ? Math.abs(this.activeVehicle.state.speedMs) : Math.hypot(snap.moveX, snap.moveY) * 5.2;
      this.tutorialMoveAccum += spd * dt;
      if (this.tutorialMoveAccum >= 14) {
        this.advanceTutorialIfStep(1);
      }
    }

    const wUp = this.wanted.update(
      dt,
      p.x,
      p.z,
      p.wearingMask,
      region.cctvNodes,
      nearestPoliceDist,
      this.ridingStealthTransit !== null
    );
    this.economy.wallet.bankFrozen = this.wanted.isBankFrozen();
    if (wUp.cctvLockedNow) {
      this.hud.showToast('天眼 CCTV 鎖定樣貌！熱度 ×1.8，請即戴口罩或往牡丹樓洗手間換裝！', 4.5);
    } else if (wUp.rekindledByIdentity) {
      this.hud.showToast('便衣認出你已被記錄的樣貌，通緝重燃！', 4);
    }

    // 6. Nearest Interactive Zone & Restricted Lau Fau Shan Compound Check
    this.nearestZone = null;
    let bestZDist = Infinity;
    for (const z of region.interactiveZones) {
      const d = Math.hypot(z.x - p.x, z.z - p.z);
      if (d <= z.radius && d < bestZDist) {
        bestZDist = d;
        this.nearestZone = z;
      }
    }
    if (this.nearestZone?.kind === 'restricted_compound' && stars < 2 && !p.wearingMask) {
      this.wanted.setMinimumStars(2);
      this.hud.showToast('闖入流浮山禁區據點！觸發 2 星警戒！', 3.5);
    }

    // 7. 8-Slot Mission Progress & Random Darknet/Scam Phone Calls
    const mRes = this.missions.update(dt, p.x, p.z, region.id, p.id);
    if (mRes.event === 'step_advanced' && mRes.spec) {
      this.audio.playChime(740, 0.14);
      const nextStep = this.missions.getActive()?.stepIndex ?? 0;
      if (mRes.spec.id === 's1_berth8_prologue' && nextStep === 1) {
        this.wanted.setMinimumStars(4);
        this.audio.broadcastBreakingNews('葵涌第 8 泊位爆發激烈槍戰，一輛藍色改裝跑車正衝向紅隧！');
      }
      this.hud.showToast(`進度推進：${mRes.spec.waypoints[nextStep]?.labelZh ?? ''}`, 4.5);
    } else if (mRes.event === 'passed' && mRes.spec) {
      this.economy.addFunds(mRes.spec.rewardCurrency, mRes.spec.rewardAmount);
      if (mRes.spec.id === 'mo_fengshui_break') {
        this.saveState.fengShuiBroken = true;
      }
      this.audio.playChime(920, 0.25);
      this.audio.broadcastBreakingNews(`【全城震驚】${mRes.spec.titleZh} 現場遭神秘人物突破，警方全面戒備！`);
      this.hud.showStatusBanner(
        'passed',
        `${mRes.spec.titleZh} — 酬勞 ${mRes.spec.rewardCurrency} ${mRes.spec.rewardAmount.toLocaleString()} 已入袋`
      );
      this.persistSave();
    } else if (mRes.event === 'failed' && mRes.spec) {
      this.combat.clearHostiles();
      this.hud.showStatusBanner('failed', `${mRes.spec.titleZh} 失手，底片倒帶重整！`, [
        { label: '重試切片', onClick: () => this.launchMission(mRes.spec!.id, true) },
        { label: '返回自由模式', onClick: () => {} },
      ]);
    }

    const incoming = this.phone.update(realDt, this.missions.getActive() !== null);
    if (incoming) {
      this.audio.playChime(580, 0.18);
    }

    // 8. Audio Engine Sync
    this.audio.update(
      realDt,
      this.activeVehicle !== null,
      this.activeVehicle ? this.activeVehicle.state.speedMs * 3.6 : 0,
      this.activeVehicle?.spec.category === 'boat',
      weatherProf.rainIntensity,
      stars > 0 && desiredPolice > 0,
      this.protagonists.getWorldTimeScale(this.activeVehicle !== null)
    );
  }

  private buildContextualPrompt(): string | null {
    const p = this.protagonists.getActive();
    if (this.interiors.isInside()) {
      return '[E] 開啟室內行動選單／離場';
    }
    if (this.ridingStealthTransit) {
      return `[F] 離開${this.ridingStealthTransit === 'tram' ? '叮叮電車' : '天星小輪'}（慢活消星中）`;
    }
    if (this.nearestZone) {
      return `[E] ${this.nearestZone.nameZh}`;
    }
    if (!this.activeVehicle) {
      const reg = this.regions.getActiveRegion();
      if (reg instanceof HKMacauRegion) {
        if (Math.hypot(reg.getTramPosition().x - p.x, reg.getTramPosition().z - p.z) < 9) {
          return '[F] 跳上「叮叮」電車（1–2 星慢活掩護消星）';
        }
        if (Math.hypot(reg.getFerryPosition().x - p.x, reg.getFerryPosition().z - p.z) < 16) {
          return '[F] 登上「天星小輪」過海（1–2 星慢活消星）';
        }
      }
      const nearVeh = this.vehicles.findNearestVehicle(p.x, p.y, p.z, 5.5);
      if (nearVeh) {
        if (nearVeh.role === 'traffic' || nearVeh.role === 'police') {
          return `[F] 搶車：${nearVeh.spec.nameZh}`;
        }
        return `[F] 上車／登艇：${nearVeh.spec.nameZh}`;
      }
    }
    return null;
  }

  private handleAction(act: string): void {
    if (act === 'pause') {
      if (this.hud.isModalOpen()) {
        this.hud.closeModal();
      } else {
        this.openSettings();
      }
      return;
    }
    if (this.hud.isModalOpen()) return;

    const p = this.protagonists.getActive();

    switch (act) {
      case 'enterExit':
        this.handleEnterExitVehicle();
        break;
      case 'interact':
        this.handleInteract();
        break;
      case 'ability':
        if (this.protagonists.activateAbility()) {
          this.audio.playChime(520, 0.2);
          this.hud.showToast(`啟動【${p.abilityNameZh}】（持續 6 秒）！`, 2.5);
        } else {
          this.hud.showToast('特技能量不足（需 30 點）或冷卻中', 2);
        }
        break;
      case 'mask': {
        const on = this.protagonists.toggleMask();
        this.hud.showToast(on ? '已戴上口罩（天眼 CCTV 無法鎖定樣貌）' : '已除下口罩', 2.5);
        break;
      }
      case 'jammer':
        if (p.jammerCharges > 0) {
          p.jammerCharges--;
          this.wanted.activateJammer();
          this.hud.showToast('啟動鴨寮街信號干擾器！15 秒內癱瘓 CCTV 並截斷警車增援！', 4);
        } else {
          this.hud.showToast('沒有信號干擾器，可去深水埗鴨寮街電子檔購買。', 3);
        }
        break;
      case 'cameraToggle':
        if (this.protagonists.isAbilityActive('wentao')) {
          this.protagonists.toggleDroneView();
        } else {
          this.hoodCamera = !this.hoodCamera;
        }
        break;
      case 'radioCycle':
        this.hud.showToast(this.audio.cycleRadio(), 2.2);
        this.advanceTutorialIfStep(3);
        break;
      case 'openJobs':
        this.openJobsBoard();
        break;
      case 'stealthLights':
        if (this.activeVehicle) {
          this.activeVehicle.state.stealthLightsOff = !this.activeVehicle.state.stealthLightsOff;
          this.vehicles.updateVehicleLights(this.activeVehicle);
          this.hud.showToast(
            this.activeVehicle.state.stealthLightsOff
              ? '已熄燈匿蹤（大飛水警雷達偵測縮至 42m）'
              : '已重開航行燈／車頭燈',
            2.8
          );
        }
        break;
      case 'weaponCycle': {
        const w = this.protagonists.cycleWeapon();
        this.hud.showToast(`切換武器：${WEAPON_SPECS[w].nameZh}`, 2);
        break;
      }
      case 'switchKit':
        this.handleSwitchProtagonist('kit');
        break;
      case 'switchFai':
        this.handleSwitchProtagonist('fai');
        break;
      case 'switchWentao':
        this.handleSwitchProtagonist('wentao');
        break;
      case 'acceptCall':
        this.handlePhoneCall(true);
        break;
      case 'rejectCall':
        this.handlePhoneCall(false);
        break;
      case 'phone': {
        const rates = this.economy.getRates();
        this.hud.showToast(
          `【三角網匯率】1 HKD = ${rates.MOP} MOP / ${rates.TWD} TWD｜未洗黑錢 HK$${this.economy.wallet.dirtyCashHKD}`,
          4.5
        );
        break;
      }
    }
  }

  private handleEnterExitVehicle(): void {
    const p = this.protagonists.getActive();
    if (this.interiors.isInside()) return;

    if (this.ridingStealthTransit) {
      this.ridingStealthTransit = null;
      const surf = this.regions.getActiveRegion().elevation.sample(p.x, p.z, this.weather.getWeather());
      p.y = surf.kind === 'water' ? 0 : surf.y;
      if (surf.kind === 'water') {
        p.x = 900;
        p.z = 395;
      }
      this.hud.showToast('已落車／登岸', 2);
      return;
    }

    if (this.activeVehicle) {
      const v = this.activeVehicle;
      this.activeVehicle = null;
      // Place player neatly beside vehicle (or on dock if exiting Dai-Fei near pier)
      p.x = v.state.x + Math.cos(v.state.yaw) * 2.4;
      p.z = v.state.z - Math.sin(v.state.yaw) * 2.4;
      const surf = this.regions.getActiveRegion().elevation.sample(p.x, p.z, this.weather.getWeather());
      if (surf.kind === 'water') {
        // Snap gently to nearest pier shore
        p.x = v.state.x > -900 ? -395 : -1350;
        p.z = v.state.x > -900 ? 540 : 120;
        p.y = 0;
      } else {
        p.y = surf.y;
      }
      this.hoodCamera = false;
      return;
    }

    // Check slow-stealth Ding Ding Tram or Star Ferry first
    const reg = this.regions.getActiveRegion();
    if (reg instanceof HKMacauRegion) {
      if (Math.hypot(reg.getTramPosition().x - p.x, reg.getTramPosition().z - p.z) < 9) {
        this.ridingStealthTransit = 'tram';
        this.economy.spendFunds('HKD', ECONOMY_COSTS.TRAM_FERRY_FARE_HKD);
        this.hud.showToast('已跳上叮叮二樓車尾，1–2 星通緝自動快速消星！', 3.5);
        return;
      }
      if (Math.hypot(reg.getFerryPosition().x - p.x, reg.getFerryPosition().z - p.z) < 16) {
        this.ridingStealthTransit = 'ferry';
        this.economy.spendFunds('HKD', ECONOMY_COSTS.TRAM_FERRY_FARE_HKD);
        this.hud.showToast('已搭上天星小輪過海，混入人群避開追捕！', 3.5);
        return;
      }
    }

    const near = this.vehicles.findNearestVehicle(p.x, p.y, p.z, 5.8);
    if (near) {
      if (near.role === 'traffic' || near.role === 'police') {
        const wasPolice = near.role === 'police';
        const { driverX, driverZ } = this.vehicles.hijackVehicle(near, reg.driveSide);
        this.peds.spawnFleeingDriver(driverX, driverZ, p.x, p.z);
        const witnessed =
          wasPolice ||
          this.lastNearestPoliceDist < 75 ||
          this.peds.hasWitnessNearby(p.x, p.z, 34);
        if (witnessed) {
          this.wanted.setMinimumStars(1);
          this.wanted.addHeat(wasPolice ? 22 : 14, { wearingMask: p.wearingMask });
          this.hud.showToast(
            `🚨 強搶 ${near.spec.nameZh} 被目擊！司機逃走，通緝升至 ${this.wanted.getStars()} 星！`,
            3.5
          );
        } else {
          this.hud.showToast(`已成功搶奪 ${near.spec.nameZh}（原司機落荒而逃）！`, 3);
        }
      }
      this.activeVehicle = near;
      this.audio.playChime(440, 0.08);
      this.advanceTutorialIfStep(0);
    }
  }

  private handleInteract(): void {
    if (this.interiors.isInside()) {
      const desc = this.interiors.getActiveDescriptor();
      if (desc) this.hud.openInteriorModal(desc);
      return;
    }

    const z = this.nearestZone;
    if (!z) return;
    const p = this.protagonists.getActive();

    if (z.interiorId) {
      this.activeVehicle = null;
      this.interiorAnchorPos = { x: p.x, z: p.z };
      const desc = this.interiors.enter(z.interiorId, new THREE.Vector3(p.x, p.y, p.z));
      if (desc) {
        this.regions.setExteriorVisible(false);
        p.x = 0;
        p.y = 0;
        p.z = 3.2;
        p.yaw = Math.PI;
        this.cameraCtrl.snapTo({ x: p.x, y: p.y, z: p.z, yaw: p.yaw, mode: 'interior' });
        this.hud.openInteriorModal(desc);
      } else {
        this.interiorAnchorPos = null;
      }
      return;
    }

    switch (z.kind) {
      case 'mtr':
        if (this.regions.getActiveRegion().id === 'taiwan') {
          const hsrStations = TAIWAN_SEVEN_CITIES.map((c) => ({
            id: `tw_hsr_${c.id}`,
            nameZh: `高鐵${c.nameZh}`,
            nameEn: c.nameEn,
            lineColor: '#f37021',
            lineZh: `${c.regionGroup}・OSM 實景`,
            x: c.spawnX,
            z: c.spawnZ,
            fareHKD: 25,
            hasMaintenanceTunnel: false,
          }));
          this.hud.openMTRModal(hsrStations, z.id, this.wanted.getStars(), 0);
        } else {
          this.hud.openMTRModal(
            this.mtr.getStations(),
            z.id,
            this.wanted.getStars(),
            this.mtr.getTunnelHideoutCost()
          );
        }
        break;
      case 'garage':
        if (!this.activeVehicle) {
          this.hud.showToast('請先駕車駛入車房才可噴漆改裝！', 3);
        } else if (this.economy.spendFunds('HKD', ECONOMY_COSTS.GARAGE_RESPRAY_HKD)) {
          this.vehicles.resprayVehicle(this.activeVehicle);
          this.activeVehicle.state.nosCharge = 100;
          this.wanted.applyGarageRespray();
          this.hud.showToast('車房噴漆換色完成！熱度 −50、車 CAM 起底解除、NOS 已滿！', 4);
        } else {
          this.hud.showToast('港幣不足 HK$200！', 2.5);
        }
        break;
      case 'gas_legit':
        if (!this.activeVehicle) {
          this.hud.showToast('請駕車入油站！', 2.5);
        } else if (this.economy.spendFunds('HKD', ECONOMY_COSTS.LEGIT_FUEL_HKD)) {
          this.activeVehicle.state.fuel = 100;
          this.hud.showToast('正規油站入滿油，花費 HK$180（安全無風險）。', 3);
        }
        break;
      case 'gas_illicit': {
        if (!this.activeVehicle) {
          this.hud.showToast('請駕車到新界私油站入「鬼油」！', 2.5);
          break;
        }
        const res = this.economy.buyIllicitFuel();
        if (res.ok) {
          this.activeVehicle.state.fuel = 100;
          this.activeVehicle.state.nosCharge = 100;
          if (res.fireCustomsRaid) {
            this.wanted.setMinimumStars(2);
            this.audio.broadcastBreakingNews('新界私油黑市遭消防處特遣隊與海關突擊掃場！');
          }
        }
        this.hud.showToast(res.messageZh, 4.5);
        break;
      }
      case 'convenience_store':
        if (this.economy.spendFunds('HKD', ECONOMY_COSTS.CONVENIENCE_FINE_PAY_HKD)) {
          p.fineDebt = 0;
          this.wanted.applyConvenienceFine();
          this.hud.showToast('已於 8 仔便利店繳清罰單（HK$2,000），熱度 −15！', 3.5);
        } else {
          this.hud.showToast('港幣不足 HK$2,000。', 2.5);
        }
        break;
      case 'airport_gate':
        this.hud.openAirportModal(this.regions.getActiveRegion().id === 'hk-macau', p.hasFakePassport);
        break;
      case 'money_changer':
        this.hud.openMoneyChangerModal(this.economy.getRates());
        break;
      case 'casino_boat':
        this.hud.openCasinoModal(z.nameZh, this.regions.getActiveRegion().getDistrictAt(p.x, p.z).currency);
        break;
      case 'fight_club':
        this.hud.openFightClubModal(this.saveState.fightClubWins);
        break;
      case 'mission_start':
      case 'taiwan_range':
      case 'restricted_compound':
        if (z.missionId) {
          this.launchMission(z.missionId, false);
        }
        break;
      case 'fengshui_lion':
        this.hud.showToast('已向石獅潑紅油！如正進行破雀籠陣任務請直衝下一個石獅！', 3);
        break;
      case 'photo_spot': {
        this.hud.triggerShutterFlash();
        this.audio.playShutter();
        const totalSpots = this.regions
          .getActiveRegion()
          .interactiveZones.filter((zone) => zone.kind === 'photo_spot').length;
        if (!this.photoSpotsFound.has(z.id)) {
          this.photoSpotsFound.add(z.id);
          this.economy.addFunds('HKD', 800);
          this.hud.showToast(
            `📸 霓虹打卡成功！${z.nameZh.replace('【拍照打卡】', '')}（進度 ${this.photoSpotsFound.size}/${Math.max(totalSpots, 6)} · 獎 HK$800）`,
            5
          );
          this.persistSave();
        } else {
          this.hud.showToast(
            `📸 重溫打卡留念：${z.nameZh.replace('【拍照打卡】', '')}（已收集 ${this.photoSpotsFound.size}/${Math.max(totalSpots, 6)}）`,
            3.5
          );
        }
        break;
      }
    }
  }

  private handleInteriorAction(actionId: string): void {
    const p = this.protagonists.getActive();
    if (actionId === 'exit_interior') {
      const ret = this.interiors.exit();
      this.interiorAnchorPos = null;
      this.regions.setExteriorVisible(true);
      p.x = ret.x;
      p.y = ret.y;
      p.z = ret.z;
      this.cameraCtrl.snapTo({ x: p.x, y: p.y, z: p.z, yaw: p.yaw, mode: 'onFoot' });
      return;
    }

    if (actionId === 'mburger_heal') {
      p.hp = p.maxHp;
      const cooled = this.wanted.applyMBurgerCooldown();
      this.hud.showToast(
        cooled
          ? '於牡丹樓食餐回滿血量兼避風頭，熱度 −20！'
          : '已回滿血量！（通緝超過 2 星無法單靠坐低消熱）',
        3.5
      );
    } else if (actionId === 'mburger_washroom') {
      this.wanted.applyWashroomDisguise();
      this.hud.showToast('洗手間 5 秒極速換裝完成！天眼樣貌與車 CAM 起底已清零！', 4);
    } else if (actionId === 'buy_fake_passport') {
      if (this.economy.wallet.HKD < ECONOMY_COSTS.FAKE_PASSPORT_HKD) {
        this.hud.showToast(`假護照需要 HK$${ECONOMY_COSTS.FAKE_PASSPORT_HKD}。`, 3);
      } else {
        this.hud.openHeartbeatQTEModal();
        return;
      }
    } else if (actionId === 'buy_mask_ammo') {
      if (this.economy.spendFunds('HKD', 350)) {
        p.ammo.silenced_usp += 40;
        p.ammo.sawed_off += 18;
        p.ammo.compact_m16 += 60;
        this.hud.showToast('重慶大廈黑市彈藥已補滿！', 3);
      }
    } else if (actionId === 'buy_jammer') {
      if (this.economy.spendFunds('HKD', ECONOMY_COSTS.JAMMER_HKD)) {
        p.jammerCharges++;
        this.hud.showToast('已購得鴨寮街信號干擾器（按 G 啟用 15 秒癱瘓 CCTV 與警援）！', 4);
      } else {
        this.hud.showToast('港幣不足 HK$900。', 2.5);
      }
    } else if (actionId === 'start_s1') {
      const ret = this.interiors.exit();
      this.regions.setExteriorVisible(true);
      p.x = ret.x;
      p.y = ret.y;
      p.z = ret.z;
      this.launchMission('s1_berth8_prologue', true);
      return;
    } else if (actionId === 'play_baccarat') {
      this.hud.openCasinoModal('新葡金 VIP 廳・真規則百家樂', 'MOP');
      return;
    } else if (actionId === 's4_social') {
      this.economy.addFunds('MOP', 3500);
      this.hud.showStatusBanner('passed', '【S4 社交線】零熱度取得新葡金門禁卡，袋 MOP$3,500！');
    } else if (actionId === 's4_ruthless') {
      this.economy.addFunds('MOP', 7000);
      this.wanted.setMinimumStars(3);
      this.hud.showStatusBanner('passed', '【S4 冷血線】強奪門禁卡贏雙倍 MOP$7,000，已觸發 3 星圍捕！');
    }

    // Re-open interior prompt smoothly if still inside
    if (this.interiors.isInside()) {
      const ret = this.interiors.exit();
      this.regions.setExteriorVisible(true);
      p.x = ret.x;
      p.y = ret.y;
      p.z = ret.z;
    }
  }

  private handleHeartbeatResult(cursor01: number): void {
    const p = this.protagonists.getActive();
    if (EconomySystem.evaluateHeartbeatTap(cursor01)) {
      if (this.economy.spendFunds('HKD', ECONOMY_COSTS.FAKE_PASSPORT_HKD)) {
        p.hasFakePassport = true;
        this.audio.playChime(880, 0.2);
        this.hud.showToast('心跳穩定！成功入手假護照，現可經赤鱲角機場無損飛往台灣！', 5);
      }
    } else {
      this.wanted.addHeat(18, { wearingMask: p.wearingMask });
      this.hud.showToast('心跳過速惹起線人懷疑！交易失敗並引起警方注意！', 4);
    }
    if (this.interiors.isInside()) {
      const ret = this.interiors.exit();
      this.regions.setExteriorVisible(true);
      p.x = ret.x;
      p.y = ret.y;
      p.z = ret.z;
    }
  }

  private handleBorderCrossing(mode: 'legal' | 'fake_passport'): void {
    const p = this.protagonists.getActive();
    const currentlyHK = this.regions.getActiveRegion().id === 'hk-macau';
    const res = this.economy.evaluateAirportBorder(mode, p.hasFakePassport, this.wanted.getStars());

    if (!res.allowed) {
      this.wanted.setMinimumStars(res.alarmStars);
      this.audio.broadcastBreakingNews('赤鱲角機場海關觸發人臉識別警報，機場特警正全面封鎖客運大樓！');
      this.hud.showToast(res.messageZh, 5);
      return;
    }

    this.activeVehicle = null;
    this.wanted.clearAll(false);
    p.regionId = currentlyHK ? 'taiwan' : 'hk-macau';
    const nextReg = this.regions.loadRegion(p.regionId);
    const spawn = currentlyHK ? { x: 110, y: 0, z: 395 } : { x: -23420, y: 0, z: -1910 };
    p.x = spawn.x;
    p.y = spawn.y;
    p.z = spawn.z;
    this.loadRegionForProtagonist(p);
    this.cameraCtrl.snapTo({ x: p.x, y: p.y, z: p.z, yaw: p.yaw, mode: 'onFoot' });
    this.hud.showToast(
      `${res.messageZh}（已切換至 ${nextReg.nameZh}｜${nextReg.driveSide === 'right' ? '靠右行駛' : '靠左行駛'}）`,
      5.5
    );
    this.persistSave();
  }

  private handleMoneyChangerTrade(): void {
    const res = this.economy.exchangeMoneyChanger('HKD', 'MOP', 1000);
    if (res.stungByPolice) {
      this.wanted.setMinimumStars(2);
    }
    this.hud.showToast(res.messageZh, 4.5);
  }

  private handleCasinoBet(side: 'player' | 'banker'): void {
    const p = this.protagonists.getActive();
    const cur = this.regions.getActiveRegion().getDistrictAt(p.x, p.z).currency;
    const outcome = this.economy.playBaccarat(side, 1000, cur);
    if (!outcome) {
      this.hud.showToast(`${cur} 餘額不足 1,000！`, 3);
      return;
    }
    const label = outcome.winner === 'tie' ? '和局退注' : outcome.netDelta > 0 ? `贏 ${cur} ${outcome.netDelta}` : `輸 ${cur} 1,000`;
    this.hud.showToast(
      `百家樂開牌：閒 ${outcome.playerTotal} 點 vs 莊 ${outcome.bankerTotal} 點 → ${label}！`,
      4.5
    );
  }

  private startColoaneFightClub(): void {
    if (!this.economy.spendFunds('MOP', ECONOMY_COSTS.FIGHT_CLUB_BET_MOP)) {
      this.hud.showToast('澳門幣不足 MOP$1,000 下注！', 3);
      return;
    }
    this.activeVehicle = null;
    this.activeFightClub = true;
    const p = this.protagonists.getActive();
    p.activeWeapon = 'folding_stool';
    this.combat.spawnHostiles([
      { id: 'fc_1', nameZh: '船廠拳王・阿虎', x: -33650, y: 0, z: 3132, hp: 110, isMeleeOnly: true },
      { id: 'fc_2', nameZh: '黑拳猛人・鐵牛', x: -33660, y: 0, z: 3138, hp: 120, isMeleeOnly: true },
    ]);
    this.hud.showToast('路環黑拳開鑼！按 Q 開【狂暴血怒】揮折凳打低兩名拳手！', 5);
  }

  private checkFightClubVictory(): void {
    if (!this.activeFightClub) return;
    if (this.combat.getActiveHostiles().length === 0) {
      this.activeFightClub = false;
      this.saveState.fightClubWins++;
      this.economy.addFunds('MOP', ECONOMY_COSTS.FIGHT_CLUB_BET_MOP * 2);
      const p = this.protagonists.getActive();
      p.maxHp += 15;
      p.hp = p.maxHp;
      this.hud.showStatusBanner('passed', '路環地下黑拳勝出！袋 MOP$2,000 兼永久抗打上限 +15 HP！');
      this.persistSave();
    }
  }

  private travelMTR(stationId: string): void {
    if (this.isLoadingTransition) return;
    if (stationId.startsWith('tw_hsr_')) {
      const cid = stationId.replace('tw_hsr_', '');
      const city = TAIWAN_SEVEN_CITIES.find((c) => c.id === cid);
      if (!city) return;
      if (!this.economy.spendFunds('TWD', 250)) {
        this.hud.showToast('台幣不足 NT$250 高鐵車資。', 2.5);
        return;
      }
      const p = this.protagonists.getActive();
      this.activeVehicle = null;
      this.ridingStealthTransit = null;
      p.x = city.spawnX;
      p.y = 0;
      p.z = city.spawnZ;
      void this.preloadAreaWithLoadingScreen(
        p.x,
        p.z,
        p.regionId,
        `正在載入【${city.nameZh}】實景建築…`,
        220
      ).then(() => {
        this.cameraCtrl.snapTo({ x: p.x, y: p.y, z: p.z, yaw: p.yaw, mode: 'onFoot' });
        this.audio.playChime(740, 0.22);
        this.hud.showToast(`高鐵直達【${city.nameZh}】實景街區（扣 NT$250）`, 3.5);
        this.persistSave();
      });
      return;
    }

    const st = this.mtr.getStationById(stationId);
    if (!st) return;
    if (!this.economy.spendFunds('HKD', st.fareHKD)) {
      this.hud.showToast(`港鐵車費不足 HK$${st.fareHKD}。`, 2.5);
      return;
    }
    const p = this.protagonists.getActive();
    this.activeVehicle = null;
    this.ridingStealthTransit = null;
    p.x = st.x;
    p.y = 0;
    p.z = st.z + 6;
    if (this.wanted.getStars() <= 2) {
      this.wanted.clearAll(false);
    }
    void this.preloadAreaWithLoadingScreen(
      p.x,
      p.z,
      p.regionId,
      `正在前往港鐵【${st.nameZh}站】實景街區…`,
      220
    ).then(() => {
      this.cameraCtrl.snapTo({ x: p.x, y: p.y, z: p.z, yaw: p.yaw, mode: 'onFoot' });
      this.audio.playChime(700, 0.22);
      this.hud.showToast(`已乘港鐵抵達【${st.nameZh}站】（扣 HK$${st.fareHKD}）`, 3.5);
      this.persistSave();
    });
  }

  private escapeViaMTRTunnel(): void {
    if (!this.economy.spendFunds('HKD', this.mtr.getTunnelHideoutCost())) {
      this.hud.showToast('港幣不足 HK$350 進入維修秘道！', 3);
      return;
    }
    this.wanted.clearAll(false);
    this.hud.showToast('已潛入港鐵廢棄維修隧道，徹底避開地面裝甲車與追捕！', 4.5);
  }

  private launchMission(missionId: string, teleportToStart: boolean): void {
    const runtime = this.missions.startMission(missionId, 0);
    if (!runtime) return;

    const p = this.protagonists.getActive();
    if (runtime.spec.protagonist !== 'any' && p.id !== runtime.spec.protagonist) {
      this.handleSwitchProtagonist(runtime.spec.protagonist, true);
    }

    const activeP = this.protagonists.getActive();
    const finishMissionSetup = () => {
      if (teleportToStart) {
        this.cameraCtrl.snapTo({
          x: activeP.x,
          y: activeP.y,
          z: activeP.z,
          yaw: activeP.yaw,
          mode: 'onFoot',
        });
      }

      if (missionId === 's1_berth8_prologue') {
        this.combat.spawnHostiles([
          { id: 'b8_1', nameZh: '軍規伏擊槍手甲', x: -3366, y: 0, z: -6840, hp: 75 },
          { id: 'b8_2', nameZh: '軍規伏擊槍手乙', x: -3354, y: 0, z: -6836, hp: 75 },
          { id: 'b8_3', nameZh: '東星頭目護衛', x: -3348, y: 0, z: -6844, hp: 90 },
        ]);
        this.hud.showToast('【S1 序章】葵涌第 8 泊位爆發伏擊！清場後即跳上旁邊「夜狼 R34」衝過紅隧！', 6);
      } else if (missionId === 'tw_wentao_range') {
        this.combat.spawnHostiles([
          { id: 'tw_t1', nameZh: '戰術標靶 1', x: 96, y: 20, z: -452, hp: 50, isTargetDummy: true },
          { id: 'tw_t2', nameZh: '戰術標靶 2', x: 103, y: 20, z: -456, hp: 50, isTargetDummy: true },
          { id: 'tw_t3', nameZh: '戰術標靶 3', x: 110, y: 20, z: -460, hp: 50, isTargetDummy: true },
          { id: 'tw_t4', nameZh: '戰術標靶 4', x: 117, y: 20, z: -456, hp: 50, isTargetDummy: true },
          { id: 'tw_t5', nameZh: '戰術標靶 5', x: 124, y: 20, z: -452, hp: 50, isTargetDummy: true },
        ]);
        this.hud.showToast('陽明山靶場啟動！按 Q 開【戰術清算】用消音 USP 連爆 5 個標靶！', 5);
      } else if (missionId === 'hk_mk_intercept') {
        this.combat.spawnHostiles([
          { id: 'mk_1', nameZh: '旺角收數打手甲', x: 1188, y: 0, z: -4346, hp: 70 },
          { id: 'mk_2', nameZh: '旺角收數打手乙', x: 1196, y: 0, z: -4352, hp: 75 },
          { id: 'mk_3', nameZh: '收數堂口頭目', x: 1192, y: 0, z: -4358, hp: 95 },
        ]);
        this.hud.showToast('【街頭追截】旺角道霓虹街區發現 3 名收數打手！清場即可奪回 HK$2,800！', 5.5);
      } else {
        this.hud.showToast(`已啟動【${runtime.spec.titleZh}】！跟隨雷達金色光標行動。`, 4.5);
      }
    };

    if (teleportToStart) {
      this.activeVehicle = null;
      activeP.x = runtime.spec.startPos.x;
      activeP.y = runtime.spec.startPos.y;
      activeP.z = runtime.spec.startPos.z;
      void this.preloadAreaWithLoadingScreen(
        activeP.x,
        activeP.z,
        activeP.regionId,
        `正在載入【${runtime.spec.locationZh}】實景建築…`,
        260
      ).then(finishMissionSetup);
    } else {
      finishMissionSetup();
    }
  }

  private handleSwitchProtagonist(targetId: ProtagonistId, skipPreloadScreen = false): void {
    if (this.interiors.isInside()) {
      const ret = this.interiors.exit();
      this.regions.setExteriorVisible(true);
      const cur = this.protagonists.getActive();
      cur.x = ret.x;
      cur.y = ret.y;
      cur.z = ret.z;
    }

    const fromPos = new THREE.Vector3(
      this.protagonists.getActive().x,
      this.protagonists.getActive().y,
      this.protagonists.getActive().z
    );
    const sw = this.protagonists.switchTo(targetId);
    if (!sw.changed) return;

    this.activeVehicle = null;
    this.ridingStealthTransit = null;
    this.wanted.clearAll(false);

    if (sw.regionChanged) {
      this.loadRegionForProtagonist(sw.next);
    }

    const finishSwitch = () => {
      this.cameraCtrl.triggerSwitchZoom(
        fromPos,
        new THREE.Vector3(sw.next.x, sw.next.y, sw.next.z)
      );
      this.audio.playChime(620, 0.16);
      this.hud.showToast(
        `已切換至【${sw.next.nameZh}（${sw.next.titleZh}）】・專屬特技：【${sw.next.abilityNameZh}】`,
        4
      );
      this.advanceTutorialIfStep(2);
      this.persistSave();
    };

    const jumpDist = Math.hypot(sw.next.x - fromPos.x, sw.next.z - fromPos.z);
    if (!skipPreloadScreen && (sw.regionChanged || jumpDist > 380)) {
      const destLabel =
        sw.next.regionId === 'taiwan'
          ? '正在飛往台灣・台北市實景街區…'
          : sw.next.x < -28000
            ? '正在前往澳門半島實景街區…'
            : '正在返回香港實景街區…';
      void this.preloadAreaWithLoadingScreen(
        sw.next.x,
        sw.next.z,
        sw.next.regionId,
        destLabel,
        240
      ).then(finishSwitch);
    } else {
      finishSwitch();
    }
  }

  private handlePlayerWasted(): void {
    const p = this.protagonists.getActive();
    this.activeVehicle = null;
    this.activeFightClub = false;
    this.combat.clearHostiles();
    this.missions.cancelAsFailed();
    this.wanted.clearAll(false);
    this.economy.spendFunds('HKD', ECONOMY_COSTS.HOSPITAL_FEE_HKD);
    p.hp = p.maxHp;
    if (p.regionId === 'hk-macau') {
      p.x = 1120;
      p.y = 0;
      p.z = -3800;
    } else {
      p.x = 110;
      p.y = 0;
      p.z = 180;
    }
    this.hud.showStatusBanner('wasted');
  }

  private handlePlayerBusted(): void {
    const p = this.protagonists.getActive();
    this.activeVehicle = null;
    this.combat.clearHostiles();
    this.missions.cancelAsFailed();
    this.wanted.clearAll(false);
    p.hp = p.maxHp;
    this.economy.wallet.dirtyCashHKD = 0;
    if (p.regionId === 'hk-macau') {
      p.x = 1120;
      p.y = 0;
      p.z = -3800;
    }

    const otherId: ProtagonistId = p.id === 'kit' ? 'fai' : 'kit';
    const otherName = this.protagonists.getState(otherId).nameZh;
    this.hud.showStatusBanner(
      'busted',
      '被押送瑪嘉烈羈留病房，未洗黑錢已被沒收！可自行撬鎖脫身或即刻切換隊友接手。',
      [
        { label: `切換至 ${otherName} 展開行動`, onClick: () => this.handleSwitchProtagonist(otherId) },
        { label: '撬鎖離院繼續', onClick: () => this.hud.showToast('成功撬開羈留室門鎖溜出醫院！', 3.5) },
      ]
    );
  }

  private handlePhoneCall(accept: boolean): void {
    const res = this.phone.resolveCall(accept);
    if (!res.call) return;
    if (res.acceptedContract && res.call.missionId) {
      this.launchMission(res.call.missionId, false);
    } else if (accept) {
      this.hud.showToast('只係詐騙／推銷電話，順手收線！', 2.5);
    }
  }

  private openJobsBoard(): void {
    this.advanceTutorialIfStep(3);
    const activeId = this.missions.getActive()?.spec.id ?? null;
    const completedSet = new Set(this.missions.getCompletedIds());
    const orderedIds = [
      'hk_central_delivery',
      'hk_harbour_sprint',
      'hk_mk_intercept',
      's1_berth8_prologue',
      'mo_guia_race',
      's3_taio_daifei',
      'tw_wentao_range',
    ];
    const catalog = this.missions.getCatalog();
    const jobs = orderedIds
      .map((id) => catalog.find((m) => m.id === id))
      .filter((m): m is NonNullable<typeof m> => Boolean(m))
      .map((m) => ({
        id: m.id,
        code: m.code,
        titleZh: m.titleZh,
        locationZh: m.locationZh,
        rewardLabel: `${m.rewardCurrency} ${m.rewardAmount.toLocaleString()}`,
        completed: completedSet.has(m.id),
        active: activeId === m.id,
      }));

    const reg = this.regions.getActiveRegion();
    const photoSpots = reg.interactiveZones
      .filter((z) => z.kind === 'photo_spot')
      .map((z) => ({
        id: z.id,
        nameZh: z.nameZh,
        district: z.district,
        found: this.photoSpotsFound.has(z.id),
      }));

    this.hud.openJobsModal({ jobs, photoSpots });
  }

  private openSettings(): void {
    this.advanceTutorialIfStep(3);
    const activeReg = this.regions.getActiveRegion();
    this.hud.openSettingsModal({
      quality: this.saveState.quality,
      hk3dTilesMode: activeReg instanceof HKMacauRegion ? activeReg.get3DTilesMode() : 'off',
      hk3dTilesLoadedCount: activeReg instanceof HKMacauRegion ? activeReg.get3DTilesLoadedCount() : 0,
      hk3dTilesFailedReason: activeReg instanceof HKMacauRegion ? activeReg.get3DTilesFailedReason() : null,
      weather: this.weather.getWeather(),
      timeOfDay: this.weather.getTimeOfDay(),
      touchEnabled: this.input.shouldShowTouchHUD(),
      isMuted: this.audio.isMuted(),
    });
  }

  private syncProtagonistShadows(enabled: boolean): void {
    for (const v of Object.values(this.protagVisuals)) {
      v.root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        // Skip grounded contact shadow plane
        if (obj.geometry instanceof THREE.PlaneGeometry && obj.userData.keepWithGLB) return;
        obj.castShadow = enabled;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m instanceof THREE.MeshStandardMaterial) {
            // Raise outfit & skin roughness to eliminate shiny plastic look on mobile Safari
            m.roughness = Math.max(m.roughness, 0.78);
            m.metalness = Math.min(m.metalness, 0.12);
          }
        }
      });
    }
  }

  private setQuality(q: QualityPreset): void {
    this.saveState.quality = q;
    const shadowsOn = q !== 'low';
    this.renderer.shadowMap.enabled = shadowsOn;
    this.renderer.shadowMap.needsUpdate = true;
    this.applyRendererSize();
    this.weather.setQuality(q);
    this.vehicles.setShadowsEnabled(shadowsOn);
    this.peds.setShadowsEnabled(shadowsOn);
    this.syncProtagonistShadows(shadowsOn);
    this.hud.syncMenuPills(this.weather.getWeather(), q);
    const activeReg = this.regions.getActiveRegion();
    const rad = QUALITY_SETTINGS[q].chunkRadius;
    if (activeReg instanceof HKMacauRegion) {
      activeReg.setStreamQualityRadius(rad, q);
    } else if (activeReg instanceof TaiwanRegion) {
      activeReg.setStreamQualityRadius(rad, q);
    }
    this.hud.showToast(`畫質已切換至：${q === 'low' ? '低（省電高幀率）' : q === 'medium' ? '中（手機流暢）' : '高（HDR 夜景）'}`, 2.4);
    this.persistSave();
  }

  private setWeather(w: WeatherMode): void {
    this.saveState.weather = w;
    this.weather.setWeather(w, this.saveState.quality);
    this.hud.syncMenuPills(w, this.saveState.quality);
    const prof = this.weather.getProfile();
    this.hud.showToast(
      `天氣切換：${prof.labelZh}（抓地力 ${prof.grip}${prof.saiVanLowerDeckOnly ? '｜西灣大橋下層開放' : ''}）`,
      3.5
    );
    this.persistSave();
  }

  private persistSave(): void {
    const activeM = this.missions.getActive();
    this.saveState = {
      ...this.saveState,
      activeProtagonist: this.protagonists.getActiveId(),
      protagonists: this.protagonists.getAllStates(),
      wallet: this.economy.wallet,
      weather: this.weather.getWeather(),
      timeOfDay: this.weather.getTimeOfDay(),
      completedMissions: this.missions.getCompletedIds(),
      activeMissionId: activeM ? activeM.spec.id : null,
      activeMissionStep: activeM ? activeM.stepIndex : 0,
      lastLocationLabel: this.lastKnownLocationLabel,
      photoSpotsFound: Array.from(this.photoSpotsFound),
      tutorialCompleted: Boolean(this.saveState.tutorialCompleted),
    };
    SaveSystem.save(this.saveState);
  }
}

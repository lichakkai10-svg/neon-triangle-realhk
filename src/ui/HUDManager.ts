import type {
  ProtagonistId,
  ProtagonistState,
  QualityPreset,
  StatusBannerKind,
  WalletState,
  WeatherMode,
} from '../core/types';
import { STATUS_LABELS } from '../core/GameConfig';
import type { InputManager } from '../input/InputManager';
import type { WantedSnapshot } from '../systems/WantedSystem';
import type { ActiveMissionRuntime } from '../systems/MissionEngine';
import type { IncomingCall } from '../systems/PhoneSystem';
import type { MTRStation } from '../systems/MTRSystem';
import type { InteriorDescriptor } from '../world/InteriorSystem';
import type { HK3DTilesMode } from '../world/HK3DTilesStreamer';
import { TAIWAN_SEVEN_CITIES } from '../regions/taiwan/TaiwanRegion';
import { MinimapRenderer } from './MinimapRenderer';

export interface HUDCallbacks {
  onStartFreeRoam: () => void;
  onStartPrologue: () => void;
  onContinueSave: () => void;
  onSwitchProtagonist: (id: ProtagonistId) => void;
  onCycleProtagonist: () => void;
  onInteractClick: () => void;
  onOpenSettings: () => void;
  onOpenJobs: () => void;
  onStartJob: (missionId: string) => void;
  onCycleRadio: () => void;
  onSaveNow: () => void;
  onReplayTutorial: () => void;
  onTutorialSkip: () => void;
  onCloseModal: () => void;
  onSelectMTRStation: (stationId: string) => void;
  onMTRTunnelEscape: () => void;
  onInteriorAction: (actionId: string) => void;
  onHeartbeatAttempt: (cursor01: number) => void;
  onBorderChoice: (mode: 'legal' | 'fake_passport') => void;
  onMoneyChangerTrade: () => void;
  onCasinoBet: (side: 'player' | 'banker') => void;
  onStartFightClub: () => void;
  onSetQuality: (q: QualityPreset) => void;
  onSetHK3DTilesMode: (mode: HK3DTilesMode) => void;
  onSetWeather: (w: WeatherMode) => void;
  onSetTimeOfDay: (h: number) => void;
  onToggleTouchHUD: (val: boolean) => void;
  onToggleMute: () => boolean;
  onResetSave: () => void;
  onAcceptCall: () => void;
  onRejectCall: () => void;
}

/**
 * Manages the locked minimal HUD, cinematic 3D main menu showcase, onboarding tutorial,
 * mobile portrait landscape prompt, touch virtual joystick, MTR map, jobs/check-in board,
 * Heartbeat QTE, interior menus, and non-brand Cantonese banners.
 */
export class HUDManager {
  readonly minimap: MinimapRenderer;
  private cb: HUDCallbacks;
  private input: InputManager;
  private toastTimer = 0;
  private bannerTimer = 0;
  private qteRafId: number | null = null;
  private qtePhase = 0;
  private modalOpen = false;
  private lastAlertTagsHtml = '';
  private lastActiveProtagId: ProtagonistId | '' = '';
  private protagTabButtons: HTMLButtonElement[] = [];
  private rotateDismissed = false;
  private loadingHideTimer: ReturnType<typeof setTimeout> | null = null;
  private loadingTipIdx = 0;

  private static readonly LOADING_TIPS = [
    'TIP：探索港・澳・台三地實景街區，按 F 上落車・R 切換香港電台・1/2/3 即時切換主角。',
    'TIP：香港同澳門靠左行駛，飛去台灣後自動切換靠右行駛！',
    'TIP：雨夜路面抓地力較低，善用阿傑【極速專注】可完美甩尾過彎。',
    'TIP：通緝星數太高？搭港鐵維修隧道、電車叮叮、天星小輪或者車房噴漆都可以消星！',
    'TIP：中環、維港、旺角、澳門大三巴同台北信義區都有粉紅霓虹打卡點等你發掘。',
  ] as const;

  // Cached DOM references
  private elLoadingScreen = document.getElementById('loading-screen');
  private elLoadingWelcome = document.getElementById('loading-welcome');
  private elLoadingStatus = document.getElementById('loading-status');
  private elLoadingBarFill = document.getElementById('loading-bar-fill');
  private elLoadingPct = document.getElementById('loading-pct');
  private elLoadingTip = document.getElementById('loading-tip');
  private elMenu = document.getElementById('main-menu')!;
  private elHud = document.getElementById('hud-layer')!;
  private elTouch = document.getElementById('touch-layer')!;
  private elVignette = document.getElementById('fx-vignette')!;
  private elShutterFlash = document.getElementById('shutter-flash');
  private elCrosshair = document.getElementById('crosshair')!;
  private elRotatePrompt = document.getElementById('rotate-prompt');
  private elModalBackdrop = document.getElementById('modal-backdrop')!;
  private elModalContent = document.getElementById('modal-content')!;
  private elBanner = document.getElementById('status-banner')!;
  private elBannerTitle = document.getElementById('banner-title')!;
  private elBannerSub = document.getElementById('banner-sub')!;
  private elBannerActions = document.getElementById('banner-actions')!;

  private elTutorialCard = document.getElementById('tutorial-card');
  private elTutorialBadge = document.getElementById('tutorial-badge');
  private elTutorialText = document.getElementById('tutorial-text');

  private elMissionBox = document.getElementById('mission-box')!;
  private elMissionCode = document.getElementById('mission-code')!;
  private elMissionTimer = document.getElementById('mission-timer')!;
  private elMissionTitle = document.getElementById('mission-title')!;
  private elMissionStep = document.getElementById('mission-step')!;
  private elToast = document.getElementById('toast-bar')!;

  private elWantedBadge = document.getElementById('wanted-badge')!;
  private elWantedStars = document.getElementById('wanted-stars')!;
  private elWantedHeat = document.getElementById('wanted-heat')!;
  private elAlertTags = document.getElementById('alert-tags')!;
  private elCashHkd = document.getElementById('cash-hkd')!;
  private elCashMop = document.getElementById('cash-mop')!;
  private elCashTwd = document.getElementById('cash-twd')!;
  private elDistrictPlate = document.querySelector('.district-plate') as HTMLElement;
  private elDistrictZh = document.getElementById('district-zh')!;
  private elDistrictEn = document.getElementById('district-en')!;
  private elWeatherLabel = document.getElementById('weather-label')!;
  private elClockLabel = document.getElementById('clock-label')!;
  private elFpsLabel = document.getElementById('fps-label');
  private elDcLabel = document.getElementById('dc-label')!;
  private elDiagLabel = document.getElementById('diag-label');

  private elHpFill = document.getElementById('hp-fill')!;
  private elHpText = document.getElementById('hp-text')!;
  private elAbFill = document.getElementById('ability-fill')!;
  private elAbText = document.getElementById('ability-text')!;
  private elPrompt = document.getElementById('interact-prompt')!;

  private elVehiclePanel = document.getElementById('vehicle-panel')!;
  private elSpeedNum = document.getElementById('speed-num')!;
  private elVehName = document.getElementById('veh-name')!;
  private elFuelPct = document.getElementById('fuel-pct')!;
  private elNosPct = document.getElementById('nos-pct')!;
  private elStealthTag = document.getElementById('stealth-tag')!;
  private elWeaponName = document.getElementById('weapon-name')!;
  private elWeaponAmmo = document.getElementById('weapon-ammo')!;
  private elRadioTicker = document.getElementById('radio-ticker')!;

  private elTouchEnter = document.getElementById('tbtn-enter');
  private elTouchInteract = document.getElementById('tbtn-interact');

  private elPhoneCard = document.getElementById('phone-call-card')!;
  private elCallCaller = document.getElementById('call-caller')!;
  private elCallBody = document.getElementById('call-body')!;

  constructor(
    input: InputManager,
    cb: HUDCallbacks,
    initOpts: {
      hasSave: boolean;
      saveSummary?: {
        protagonistZh: string;
        locationLabel: string;
        hkd: number;
        savedAtLabel: string;
        photoCount: number;
      } | null;
      initialWeather: WeatherMode;
      initialQuality: QualityPreset;
    }
  ) {
    this.input = input;
    this.cb = cb;
    this.protagTabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.protag-tab'));
    this.minimap = new MinimapRenderer(
      document.getElementById('minimap-canvas') as HTMLCanvasElement
    );

    if (initOpts.hasSave) {
      this.updateContinueSummary(initOpts.saveSummary ?? null);
    }
    this.syncMenuPills(initOpts.initialWeather, initOpts.initialQuality);

    this.bindStaticButtons();
    this.bindTouchJoystick();
    this.setupOrientationPrompt();
    this.syncTouchVisibility();
  }

  showLoadingScreen(opts?: { welcome?: string; status?: string; progress?: number }): void {
    if (!this.elLoadingScreen) return;
    if (this.loadingHideTimer !== null) {
      clearTimeout(this.loadingHideTimer);
      this.loadingHideTimer = null;
    }
    this.elLoadingScreen.classList.remove('hidden', 'fade-out');
    if (opts?.welcome && this.elLoadingWelcome) {
      this.elLoadingWelcome.textContent = opts.welcome;
    }
    if (this.elLoadingTip) {
      this.elLoadingTip.textContent =
        HUDManager.LOADING_TIPS[this.loadingTipIdx % HUDManager.LOADING_TIPS.length];
      this.loadingTipIdx++;
    }
    this.updateLoadingProgress(opts?.progress ?? 0.1, opts?.status ?? '正在載入實景建築與街道…');
  }

  updateLoadingProgress(progress01: number, status?: string): void {
    const pct = Math.max(0, Math.min(100, Math.round(progress01 * 100)));
    if (this.elLoadingBarFill) {
      this.elLoadingBarFill.style.width = `${pct}%`;
    }
    if (this.elLoadingPct) {
      this.elLoadingPct.textContent = `${pct}%`;
    }
    if (status && this.elLoadingStatus) {
      this.elLoadingStatus.textContent = status;
    }
  }

  hideLoadingScreen(): void {
    if (!this.elLoadingScreen || this.elLoadingScreen.classList.contains('hidden')) return;
    this.updateLoadingProgress(1, '載入完成！');
    this.elLoadingScreen.classList.add('fade-out');
    if (this.loadingHideTimer !== null) {
      clearTimeout(this.loadingHideTimer);
    }
    this.loadingHideTimer = setTimeout(() => {
      this.elLoadingScreen?.classList.add('hidden');
      this.elLoadingScreen?.classList.remove('fade-out');
      this.loadingHideTimer = null;
    }, 440);
  }

  updateContinueSummary(
    summary: {
      protagonistZh: string;
      locationLabel: string;
      hkd: number;
      savedAtLabel: string;
      photoCount: number;
    } | null
  ): void {
    const btn = document.getElementById('btn-menu-continue');
    if (!btn) return;
    btn.classList.remove('hidden');
    if (summary) {
      btn.textContent = `繼續上次存檔（${summary.protagonistZh} · ${summary.locationLabel} · HK$${summary.hkd.toLocaleString()} · ${summary.savedAtLabel}）`;
    } else {
      btn.textContent = '繼續上次存檔';
    }
  }

  syncMenuPills(weather: WeatherMode, quality: QualityPreset): void {
    document.querySelectorAll<HTMLButtonElement>('[data-menu-weather]').forEach((b) => {
      b.classList.toggle('active', b.dataset.menuWeather === weather);
    });
    document.querySelectorAll<HTMLButtonElement>('[data-menu-quality]').forEach((b) => {
      b.classList.toggle('active', b.dataset.menuQuality === quality);
    });
  }

  updateTutorial(stepIndex: number | null, totalSteps: number, instruction: string): void {
    if (!this.elTutorialCard || !this.elTutorialBadge || !this.elTutorialText) return;
    if (stepIndex === null) {
      this.elTutorialCard.classList.add('hidden');
      return;
    }
    this.elTutorialBadge.textContent = `新手導引 ${stepIndex + 1}/${totalSteps}`;
    this.elTutorialText.textContent = instruction;
    this.elTutorialCard.classList.remove('hidden');
  }

  triggerShutterFlash(): void {
    if (!this.elShutterFlash) return;
    this.elShutterFlash.classList.remove('hidden');
    // Restart animation cleanly
    this.elShutterFlash.style.animation = 'none';
    void this.elShutterFlash.offsetWidth;
    this.elShutterFlash.style.animation = '';
    setTimeout(() => this.elShutterFlash?.classList.add('hidden'), 430);
  }

  private setupOrientationPrompt(): void {
    const checkPortrait = () => {
      if (!this.elRotatePrompt || this.rotateDismissed) return;
      const isCoarse =
        typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
      const isPortrait = window.innerHeight > window.innerWidth && window.innerWidth <= 900;
      if (isCoarse && isPortrait) {
        this.elRotatePrompt.classList.remove('hidden');
      } else {
        this.elRotatePrompt.classList.add('hidden');
      }
    };
    checkPortrait();
    window.addEventListener('resize', checkPortrait);
    window.addEventListener('orientationchange', checkPortrait);

    document.getElementById('btn-dismiss-rotate')?.addEventListener('click', () => {
      this.rotateDismissed = true;
      this.elRotatePrompt?.classList.add('hidden');
    });

    document.getElementById('btn-lock-landscape')?.addEventListener('click', async () => {
      try {
        if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
        }
        const ori = screen.orientation as unknown as { lock?: (mode: string) => Promise<void> };
        if (ori && typeof ori.lock === 'function') {
          await ori.lock('landscape');
        }
        this.elRotatePrompt?.classList.add('hidden');
      } catch {
        // iOS Safari disallows programmatic lock; dismiss gracefully with a tip
        this.rotateDismissed = true;
        this.elRotatePrompt?.classList.add('hidden');
        this.showToast('iOS 瀏覽器請直接將手機打橫並解鎖螢幕旋轉，即可自動轉橫向畫面。', 4.5);
      }
    });
  }

  isModalOpen(): boolean {
    return this.modalOpen;
  }

  hideMenuAndShowHUD(): void {
    this.elMenu.classList.add('hidden');
    this.elHud.classList.remove('hidden');
    this.syncTouchVisibility();
  }

  syncTouchVisibility(): void {
    const show = this.input.shouldShowTouchHUD();
    this.elTouch.classList.toggle('hidden', !show);
    this.elHud.classList.toggle('has-touch', show);
  }

  showToast(msg: string, durationSec = 4.2): void {
    this.elToast.textContent = msg;
    this.elToast.classList.remove('hidden');
    this.toastTimer = durationSec;
  }

  showStatusBanner(
    kind: StatusBannerKind,
    customSubtitle?: string,
    extraButtons?: Array<{ label: string; onClick: () => void }>
  ): void {
    const info = STATUS_LABELS[kind];
    this.elBannerTitle.textContent = info.title;
    this.elBannerTitle.classList.toggle('danger', kind === 'wasted' || kind === 'busted' || kind === 'failed');
    this.elBannerSub.textContent = customSubtitle ?? info.subtitle;
    this.elBannerActions.innerHTML = '';

    if (extraButtons && extraButtons.length > 0) {
      for (const b of extraButtons) {
        const btn = document.createElement('button');
        btn.className = 'btn-primary';
        btn.textContent = b.label;
        btn.onclick = () => {
          this.elBanner.classList.add('hidden');
          b.onClick();
        };
        this.elBannerActions.appendChild(btn);
      }
      this.bannerTimer = 8;
    } else {
      this.bannerTimer = 3.2;
    }

    this.elBanner.classList.remove('hidden');
  }

  closeModal(): void {
    this.stopQteLoop();
    this.modalOpen = false;
    this.elModalBackdrop.classList.add('hidden');
    this.elModalContent.innerHTML = '';
    this.cb.onCloseModal();
  }

  openMTRModal(stations: MTRStation[], currentStationId: string, wantedStars: number, tunnelCost: number): void {
    this.openModalShell(
      '港鐵互動路線圖（點擊目標站即刻過場快傳）',
      '實體港鐵出入口。高星通緝亦可付費潛入「廢棄維修隧道」甩開地面裝甲車。',
      (container) => {
        const grid = document.createElement('div');
        grid.className = 'modal-grid';
        for (const st of stations) {
          const btn = document.createElement('button');
          btn.className = 'modal-btn';
          btn.style.borderLeftColor = st.lineColor;
          btn.innerHTML = `${st.nameZh} <small style="opacity:.75">${st.nameEn}</small><br/><small>${st.lineZh}・HK$${st.fareHKD}</small>`;
          if (st.id === currentStationId) {
            btn.disabled = true;
            btn.style.opacity = '0.45';
          }
          btn.onclick = () => {
            this.closeModal();
            this.cb.onSelectMTRStation(st.id);
          };
          grid.appendChild(btn);
        }
        container.appendChild(grid);

        if (wantedStars > 0) {
          const tunnelBtn = document.createElement('button');
          tunnelBtn.className = 'btn-accent';
          tunnelBtn.style.width = '100%';
          tunnelBtn.style.marginBottom = '10px';
          tunnelBtn.textContent = `潛入廢棄維修隧道避風頭（HK$${tunnelCost}・清零地面通緝）`;
          tunnelBtn.onclick = () => {
            this.closeModal();
            this.cb.onMTRTunnelEscape();
          };
          container.appendChild(tunnelBtn);
        }
      }
    );
  }

  openInteriorModal(desc: InteriorDescriptor): void {
    this.openModalShell(desc.nameZh, '室內安全互動區（室外建築已暫時隱藏並收緊鏡頭）', (container) => {
      const list = document.createElement('div');
      list.className = 'menu-actions';
      for (const act of desc.actions) {
        const btn = document.createElement('button');
        btn.className = act.id === 'exit_interior' ? 'btn-secondary' : 'btn-primary';
        btn.textContent = act.labelZh;
        btn.onclick = () => {
          this.closeModal();
          this.cb.onInteriorAction(act.id);
        };
        list.appendChild(btn);
      }
      container.appendChild(list);
    });
  }

  /**
   * Touch/Click-only Heartbeat QTE for Chungking Mansions Fake Passport (strictly NO Spacebar!).
   */
  openHeartbeatQTEModal(): void {
    this.openModalShell(
      '重慶大廈黑市・假護照心跳 QTE',
      '保持冷靜！當白色游標滑入綠色心跳區時點擊下方按鈕（觸控／滑鼠專用，禁用 Spacebar）。',
      (container) => {
        const track = document.createElement('div');
        track.className = 'qte-track';
        const zone = document.createElement('div');
        zone.className = 'qte-zone';
        const cursor = document.createElement('div');
        cursor.className = 'qte-cursor';
        cursor.style.left = '50%';
        track.append(zone, cursor);
        container.appendChild(track);

        const tapBtn = document.createElement('button');
        tapBtn.className = 'btn-accent';
        tapBtn.style.width = '100%';
        tapBtn.style.textAlign = 'center';
        tapBtn.style.fontSize = '16px';
        tapBtn.textContent = '立即鎖定心跳印製假護照（點擊／觸控）';
        tapBtn.onclick = () => {
          const val = 0.5 + Math.sin(this.qtePhase) * 0.46;
          this.closeModal();
          this.cb.onHeartbeatAttempt(val);
        };
        container.appendChild(tapBtn);

        this.qtePhase = 0;
        const tick = () => {
          this.qtePhase += 0.085;
          const pos = (0.5 + Math.sin(this.qtePhase) * 0.46) * 100;
          cursor.style.left = `${pos.toFixed(1)}%`;
          this.qteRafId = requestAnimationFrame(tick);
        };
        this.qteRafId = requestAnimationFrame(tick);
      }
    );
  }

  openAirportModal(toTaiwan: boolean, hasFakePassport: boolean): void {
    const title = toTaiwan ? '赤鱲角離境口岸 → 台灣獨立框架' : '桃園國際機場 → 飛返香港赤鱲角';
    const desc = toTaiwan
      ? '官方口岸是陷阱！合法過關會沒收未洗黑錢；持假護照可無損安全過關；無假護照硬闖觸發 4 星人臉識別警報。'
      : '返回香港・澳門主地圖（自動切換回靠左行駛）。';

    this.openModalShell(title, desc, (container) => {
      const actions = document.createElement('div');
      actions.className = 'menu-actions';

      const b1 = document.createElement('button');
      b1.className = 'btn-primary';
      b1.textContent = `使用假護照過關（狀態：${hasFakePassport ? '已持有假護照' : '未持有・硬闖觸發 4 星'}）`;
      b1.onclick = () => {
        this.closeModal();
        this.cb.onBorderChoice('fake_passport');
      };

      const b2 = document.createElement('button');
      b2.className = 'btn-secondary';
      b2.textContent = '走正規海關通道（通緝 ≥2 星會響警報，且沒收未洗黑錢）';
      b2.onclick = () => {
        this.closeModal();
        this.cb.onBorderChoice('legal');
      };

      actions.append(b1, b2);
      container.appendChild(actions);

      if (toTaiwan) {
        const list = document.createElement('div');
        list.style.marginTop = '14px';
        list.style.fontSize = '12px';
        list.style.color = '#9aa8bc';
        list.innerHTML =
          '<b>台灣獨立框架 7 大城市架構：</b><br/>' +
          TAIWAN_SEVEN_CITIES.map(
            (c) => `• ${c.nameZh}（${c.regionGroup}）：${c.roleZh} ${c.implementedSlice ? '✅' : '🔧擴充位'}`
          ).join('<br/>');
        container.appendChild(list);
      }
    });
  }

  openMoneyChangerModal(rates: { HKD: number; MOP: number; TWD: number }): void {
    this.openModalShell(
      '澳門路氹外圍「換錢黨」暗盤兌換',
      `即場匯率：1 HKD ≈ ${rates.MOP} MOP / ${rates.TWD} TWD。暗盤多賺 15%，但有 30% 機率中伏（便衣司警放蛇或黑吃黑假鈔黨）。`,
      (container) => {
        const btn = document.createElement('button');
        btn.className = 'btn-accent';
        btn.style.width = '100%';
        btn.textContent = '以 HK$1,000 暗盤兌換 MOP（+15% 匯率）';
        btn.onclick = () => {
          this.closeModal();
          this.cb.onMoneyChangerTrade();
        };
        container.appendChild(btn);
      }
    );
  }

  openCasinoModal(title: string, currencyLabel: string): void {
    this.openModalShell(
      title,
      `採用真實百家樂補牌規則（0–9 點）。勝出除派彩外，同時將等額未洗黑錢洗白入帳！每注 ${currencyLabel} 1,000。`,
      (container) => {
        const row = document.createElement('div');
        row.className = 'menu-actions';
        const bP = document.createElement('button');
        bP.className = 'btn-primary';
        bP.textContent = `押「閒 Player」（1:1 派彩）`;
        bP.onclick = () => {
          this.closeModal();
          this.cb.onCasinoBet('player');
        };
        const bB = document.createElement('button');
        bB.className = 'btn-accent';
        bB.textContent = `押「莊 Banker」（1:0.95 派彩）`;
        bB.onclick = () => {
          this.closeModal();
          this.cb.onCasinoBet('banker');
        };
        row.append(bP, bB);
        container.appendChild(row);
      }
    );
  }

  openFightClubModal(wins: number): void {
    this.openModalShell(
      '路環廢棄船廠・無規則地下黑拳',
      `已累計勝場：${wins}。下注 MOP$1,000 迎戰船廠猛人，打贏即袋雙倍彩金兼永久提升抗打上限 +15 HP！（建議切喪彪開【狂暴血怒】揮折凳）`,
      (container) => {
        const btn = document.createElement('button');
        btn.className = 'btn-accent';
        btn.style.width = '100%';
        btn.textContent = '下注 MOP$1,000 上台開打！';
        btn.onclick = () => {
          this.closeModal();
          this.cb.onStartFightClub();
        };
        container.appendChild(btn);
      }
    );
  }

  openSettingsModal(state: {
    quality: QualityPreset;
    hk3dTilesMode: HK3DTilesMode;
    hk3dTilesLoadedCount: number;
    hk3dTilesFailedReason: string | null;
    weather: WeatherMode;
    timeOfDay: number;
    touchEnabled: boolean;
    isMuted: boolean;
  }): void {
    const tilesStatus =
      state.hk3dTilesMode === 'off'
        ? '目前：離線本地模式（實景貼圖＋211 幢政府 3D 地標）'
        : state.hk3dTilesFailedReason
          ? `⚠️ ${state.hk3dTilesFailedReason}`
          : state.hk3dTilesLoadedCount > 0
            ? `✅ 已即時連線全港 Open3Dhk 航拍實景 3D（已串流 ${state.hk3dTilesLoadedCount} 塊實景瓦片）`
            : '⏳ 正在連線香港地政總署 Open3Dhk 串流全港航拍實景 3D 瓦片…';
    this.openModalShell(
      '系統設定與天氣控制（無作弊傳送・純沉浸探索）',
      `${tilesStatus}。隨時切換全港實景 3D 模式、畫質分級或打風天氣。`,
      (container) => {
        // HKSAR Open3Dhk 3D Model mode selector
        const t3Row = document.createElement('div');
        t3Row.className = 'setting-row';
        t3Row.innerHTML = '<span>全港 3D 實景地圖模式</span>';
        const t3Sel = document.createElement('select');
        for (const [val, label] of [
          ['photomesh', '全港 Open3Dhk 航拍實景 3D（Google Earth 級・預設）'],
          ['off', '本地實景相片貼圖＋211 幢獨立地標（離線快載）'],
          ['buildings', '全港 3D-BIT00 純白結構模型（地政總署 3DSD）'],
        ] as const) {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = label;
          if (state.hk3dTilesMode === val) opt.selected = true;
          t3Sel.appendChild(opt);
        }
        t3Sel.onchange = () => this.cb.onSetHK3DTilesMode(t3Sel.value as HK3DTilesMode);
        t3Row.appendChild(t3Sel);
        container.appendChild(t3Row);

        // Quality selector
        const qRow = document.createElement('div');
        qRow.className = 'setting-row';
        qRow.innerHTML = '<span>畫質與陰影分級</span>';
        const qSel = document.createElement('select');
        for (const [val, label] of [
          ['high', '高畫質（HDR＋1024 陰影）'],
          ['medium', '中畫質（流暢平衡）'],
          ['low', '低畫質（省電高幀率）'],
        ] as const) {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = label;
          if (state.quality === val) opt.selected = true;
          qSel.appendChild(opt);
        }
        qSel.onchange = () => this.cb.onSetQuality(qSel.value as QualityPreset);
        qRow.appendChild(qSel);
        container.appendChild(qRow);

        // Weather selector
        const wRow = document.createElement('div');
        wRow.className = 'setting-row';
        wRow.innerHTML = '<span>動態天氣與打風物理</span>';
        const wSel = document.createElement('select');
        for (const [val, label] of [
          ['clear', '晴朗（抓地 1.0）'],
          ['rain_night', '微雨夜景（濕地反光）'],
          ['typhoon_t3', '三號風球（抓地 0.8）'],
          ['typhoon_t8', '八號風球・黑雨（抓地 0.35／西灣下層）'],
        ] as const) {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = label;
          if (state.weather === val) opt.selected = true;
          wSel.appendChild(opt);
        }
        wSel.onchange = () => this.cb.onSetWeather(wSel.value as WeatherMode);
        wRow.appendChild(wSel);
        container.appendChild(wRow);

        // Time slider
        const tRow = document.createElement('div');
        tRow.className = 'setting-row';
        const tLabel = document.createElement('span');
        tLabel.textContent = `時段（${Math.floor(state.timeOfDay)}:00）`;
        const tInput = document.createElement('input');
        tInput.type = 'range';
        tInput.min = '0';
        tInput.max = '23.5';
        tInput.step = '0.5';
        tInput.value = String(state.timeOfDay);
        tInput.oninput = () => {
          const v = Number(tInput.value);
          tLabel.textContent = `時段（${Math.floor(v)}:${v % 1 >= 0.5 ? '30' : '00'}）`;
          this.cb.onSetTimeOfDay(v);
        };
        tRow.append(tLabel, tInput);
        container.appendChild(tRow);

        // Touch HUD toggle
        const touchRow = document.createElement('div');
        touchRow.className = 'setting-row';
        touchRow.innerHTML = '<span>觸控虛擬搖桿介面（手機／iPad）</span>';
        const touchBtn = document.createElement('button');
        touchBtn.className = 'btn-secondary';
        touchBtn.textContent = state.touchEnabled ? '已開啟' : '已關閉';
        touchBtn.onclick = () => {
          const next = !this.input.shouldShowTouchHUD();
          this.cb.onToggleTouchHUD(next);
          touchBtn.textContent = next ? '已開啟' : '已關閉';
        };
        touchRow.appendChild(touchBtn);
        container.appendChild(touchRow);

        // Audio, Manual Save, Tutorial Replay & Save Reset
        const botRow = document.createElement('div');
        botRow.style.display = 'flex';
        botRow.style.flexWrap = 'wrap';
        botRow.style.gap = '8px';
        botRow.style.marginTop = '14px';
        const saveBtn = document.createElement('button');
        saveBtn.className = 'btn-primary';
        saveBtn.textContent = '💾 立即存檔';
        saveBtn.onclick = () => {
          this.cb.onSaveNow();
        };
        const tutBtn = document.createElement('button');
        tutBtn.className = 'btn-secondary';
        tutBtn.textContent = '🧭 重播新手教學';
        tutBtn.onclick = () => {
          this.closeModal();
          this.cb.onReplayTutorial();
        };
        const muteBtn = document.createElement('button');
        muteBtn.className = 'btn-secondary';
        muteBtn.textContent = state.isMuted ? '🔇 已靜音（點擊恢復）' : '🔊 音效開啟（點擊靜音）';
        muteBtn.onclick = () => {
          const mutedNow = this.cb.onToggleMute();
          muteBtn.textContent = mutedNow ? '🔇 已靜音（點擊恢復）' : '🔊 音效開啟（點擊靜音）';
        };
        const resetBtn = document.createElement('button');
        resetBtn.className = 'btn-accent';
        resetBtn.textContent = '重置本地存檔';
        resetBtn.onclick = () => {
          this.closeModal();
          this.cb.onResetSave();
        };
        botRow.append(saveBtn, tutBtn, muteBtn, resetBtn);
        container.appendChild(botRow);
      }
    );
  }

  openJobsModal(opts: {
    jobs: Array<{
      id: string;
      code: string;
      titleZh: string;
      locationZh: string;
      rewardLabel: string;
      completed: boolean;
      active: boolean;
    }>;
    photoSpots: Array<{ id: string; nameZh: string; district: string; found: boolean }>;
  }): void {
    const foundCount = opts.photoSpots.filter((p) => p.found).length;
    this.openModalShell(
      '街頭委託・霓虹打卡・三地過境指南',
      `自由模式即時開工！已完成霓虹拍照打卡 ${foundCount}/${opts.photoSpots.length}（每個打卡點獎 HK$800）。`,
      (container) => {
        const jTitle = document.createElement('div');
        jTitle.className = 'job-section-title';
        jTitle.textContent = '🔥 街頭即時委託（點擊即刻接單）';
        container.appendChild(jTitle);

        const jList = document.createElement('div');
        jList.className = 'job-list';
        for (const job of opts.jobs) {
          const card = document.createElement('div');
          card.className = 'job-card';
          const info = document.createElement('div');
          info.className = 'job-info';
          info.innerHTML = `<b>[${job.code}] ${job.titleZh}${job.completed ? ' ✅' : ''}</b><small>${job.locationZh} · 酬勞 ${job.rewardLabel}</small>`;
          const btn = document.createElement('button');
          btn.className = job.active ? 'btn-secondary' : 'btn-primary';
          btn.style.whiteSpace = 'nowrap';
          btn.style.padding = '7px 12px';
          btn.style.fontSize = '12px';
          btn.textContent = job.active ? '進行中' : '立即接單';
          btn.disabled = job.active;
          btn.onclick = () => {
            this.closeModal();
            this.cb.onStartJob(job.id);
          };
          card.append(info, btn);
          jList.appendChild(card);
        }
        container.appendChild(jList);

        const pTitle = document.createElement('div');
        pTitle.className = 'job-section-title';
        pTitle.textContent = `📸 維港與澳門霓虹拍照打卡點（${foundCount}/${opts.photoSpots.length}｜雷達粉紅點）`;
        container.appendChild(pTitle);

        const pGrid = document.createElement('div');
        pGrid.className = 'photo-grid';
        for (const spot of opts.photoSpots) {
          const chip = document.createElement('div');
          chip.className = `photo-chip${spot.found ? ' found' : ''}`;
          chip.textContent = `${spot.found ? '✅ ' : '📍 '}${spot.district} · ${spot.nameZh.replace('【拍照打卡】', '')}`;
          pGrid.appendChild(chip);
        }
        container.appendChild(pGrid);

        const tTitle = document.createElement('div');
        tTitle.className = 'job-section-title';
        tTitle.textContent = '🌉 三地開放過境主軸（港 → 澳 → 台）';
        container.appendChild(tTitle);

        const travelHint = document.createElement('div');
        travelHint.style.fontSize = '12px';
        travelHint.style.color = '#b2c4da';
        travelHint.style.lineHeight = '1.6';
        travelHint.innerHTML =
          '• <b>香港 → 澳門</b>：經港珠澳大橋直駛、由大澳搭「大飛」公海偷渡，或點左下切 <b>2 喪彪</b> 直抵澳門。<br/>' +
          '• <b>香港 → 台灣</b>：去赤鱲角機場口岸過關飛桃園（重慶大廈可辦假護照），或切 <b>3 文濤</b> 直赴台北。<br/>' +
          '• <b>消星匿蹤</b>：按 M 戴口罩避天眼、跳上叮叮電車／天星小輪慢活消星，或入車房噴漆降 50 熱度。';
        container.appendChild(travelHint);
      }
    );
  }

  openChangelogModal(): void {
    this.openModalShell(
      '開發進度與更新日誌（v0.2 霓虹雨夜大升級）',
      '《霓虹三角》持續打磨中，以下為最新預覽版重點升級：',
      (container) => {
        const list = document.createElement('div');
        list.style.fontSize = '12.5px';
        list.style.lineHeight = '1.7';
        list.style.color = '#d2e2f4';
        list.innerHTML =
          '<b>✨ 霓虹雨夜氛圍與維港天際線</b><br/>' +
          '• 預設開場升級為 21:30 微雨夜景，濕地車燈反光＋雨絲＋城市燈光霧化（日間模式隨時可切）<br/>' +
          '• 全新直排繁體中文屈管霓虹招牌（大押、海鮮酒家、冰室、麻雀館等）配金屬支架<br/>' +
          '• 中銀 X 形燈帶、IFC、ICC、灣仔會展、中環中心變色頂冠夜景輪廓<br/>' +
          '• 實景航拍 3D 夜間發光窗格著色器＋清理近景浮動低模碎片<br/><br/>' +
          '<b>📱 手機友善與新手引導</b><br/>' +
          '• 首次自由模式 4 步互動導引（上車 → 行駛 → 切主角 → 電台／任務）<br/>' +
          '• 新增直向「請打橫手機」提示與嘗試鎖定橫向全螢幕按鈕<br/>' +
          '• 主選單與設定即時切換低／中／高畫質（手機自動預設中畫質流暢運行）<br/><br/>' +
          '<b>🎯 自由模式玩法與存檔強化</b><br/>' +
          '• 新增中環→灣仔深夜速遞、維港雨夜飆車、旺角追截及 6 大霓虹拍照打卡點<br/>' +
          '• 強化 7 台電台合成編曲、城市夜環境音與濕地胎噪<br/>' +
          '• 主選單「繼續上次存檔」清楚顯示上次主角、街道位置與金額';
        container.appendChild(list);
      }
    );
  }

  private openModalShell(
    title: string,
    desc: string,
    bodyBuilder: (container: HTMLElement) => void
  ): void {
    this.stopQteLoop();
    this.modalOpen = true;
    this.elModalContent.innerHTML = '';

    const h = document.createElement('h2');
    h.className = 'modal-title';
    h.textContent = title;
    const p = document.createElement('p');
    p.className = 'modal-desc';
    p.textContent = desc;
    this.elModalContent.append(h, p);

    bodyBuilder(this.elModalContent);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn-secondary';
    closeBtn.style.marginTop = '12px';
    closeBtn.style.width = '100%';
    closeBtn.style.textAlign = 'center';
    closeBtn.textContent = '關閉 (ESC)';
    closeBtn.onclick = () => this.closeModal();
    this.elModalContent.appendChild(closeBtn);

    this.elModalBackdrop.classList.remove('hidden');
  }

  private stopQteLoop(): void {
    if (this.qteRafId !== null) {
      cancelAnimationFrame(this.qteRafId);
      this.qteRafId = null;
    }
  }

  updateHUD(
    dt: number,
    opts: {
      protag: ProtagonistState;
      wallet: WalletState;
      wanted: WantedSnapshot;
      districtZh: string;
      districtEn: string;
      driveSide: 'left' | 'right';
      isTaiwan: boolean;
      weatherLabel: string;
      timeOfDay: number;
      fps: number;
      drawCalls: number;
      inVehicle: boolean;
      vehicleName: string;
      speedKmh: number;
      fuel: number;
      nos: number;
      stealthLightsOff: boolean;
      weaponName: string;
      ammo: number;
      radioLabel: string;
      promptText: string | null;
      mission: ActiveMissionRuntime | null;
      activeCall: IncomingCall | null;
      aiming: boolean;
      wantedCoolingDown?: boolean;
      diagLine?: string;
    }
  ): void {
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.elToast.classList.add('hidden');
    }
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.elBanner.classList.add('hidden');
    }

    // Vignette for active ability
    if (opts.protag.abilityActiveTime > 0) {
      this.elVignette.className = `fx-vignette ${opts.protag.id}`;
    } else {
      this.elVignette.className = 'fx-vignette hidden';
    }
    this.elCrosshair.classList.toggle('hidden', !opts.aiming || opts.inVehicle);

    // Wanted badge & tags (diffed to avoid per-frame DOM thrashing)
    if (opts.wanted.stars > 0) {
      this.elWantedBadge.classList.remove('hidden');
      this.elWantedStars.textContent = '★'.repeat(opts.wanted.stars) + '☆'.repeat(5 - opts.wanted.stars);
      this.elWantedHeat.textContent = `${opts.wanted.heat}`;
    } else {
      this.elWantedBadge.classList.add('hidden');
    }

    const tags: string[] = [];
    if (opts.wanted.stars > 0) {
      tags.push(
        opts.wantedCoolingDown
          ? '<span class="alert-tag info">匿蹤消星中</span>'
          : '<span class="alert-tag danger">警方追截中</span>'
      );
    }
    if (opts.protag.wearingMask) tags.push('<span class="alert-tag info">已戴口罩</span>');
    if (opts.wanted.jammerRemainingSec > 0)
      tags.push(`<span class="alert-tag info">干擾器 ${Math.ceil(opts.wanted.jammerRemainingSec)}s</span>`);
    if (opts.wanted.bankFrozen) tags.push('<span class="alert-tag danger">ICAC 凍結戶口</span>');
    if (opts.wanted.faceKnownByPolice) tags.push('<span class="alert-tag danger">天眼已知樣貌</span>');
    if (opts.wanted.socialViralExposed) tags.push('<span class="alert-tag danger">車 CAM 全城起底</span>');
    const nextTagsHtml = tags.join('');
    if (nextTagsHtml !== this.lastAlertTagsHtml) {
      this.lastAlertTagsHtml = nextTagsHtml;
      this.elAlertTags.innerHTML = nextTagsHtml;
    }

    // Wallet & District
    this.elCashHkd.textContent = `HK$${opts.wallet.HKD.toLocaleString()}`;
    this.elCashMop.textContent = `MOP$${opts.wallet.MOP.toLocaleString()}`;
    this.elCashTwd.textContent = `NT$${opts.wallet.TWD.toLocaleString()}`;
    this.elDistrictPlate.classList.toggle('taiwan', opts.isTaiwan);
    this.elDistrictZh.textContent = opts.districtZh;
    this.elDistrictEn.textContent = `${opts.districtEn} · ${opts.driveSide === 'left' ? '靠左行駛' : '靠右行駛'}`;

    this.elWeatherLabel.textContent = opts.weatherLabel;
    const hh = Math.floor(opts.timeOfDay).toString().padStart(2, '0');
    const mm = Math.floor((opts.timeOfDay % 1) * 60).toString().padStart(2, '0');
    this.elClockLabel.textContent = `${hh}:${mm}`;
    if (this.elFpsLabel) {
      this.elFpsLabel.textContent = `${Math.round(opts.fps)} FPS`;
    }
    this.elDcLabel.textContent = `DC ${opts.drawCalls}`;
    if (this.elDiagLabel && opts.diagLine) {
      this.elDiagLabel.textContent = opts.diagLine;
    }

    // HP & Ability Bars + Active protagonist tab (cached buttons, updated only on switch)
    const hpPct = Math.max(0, Math.min(100, (opts.protag.hp / opts.protag.maxHp) * 100));
    this.elHpFill.style.width = `${hpPct}%`;
    this.elHpText.textContent = `HP ${Math.ceil(opts.protag.hp)}/${opts.protag.maxHp}`;

    const abPct = Math.max(0, Math.min(100, opts.protag.abilityEnergy));
    this.elAbFill.style.width = `${abPct}%`;
    this.elAbText.textContent =
      opts.protag.abilityActiveTime > 0
        ? `${opts.protag.abilityNameZh} ${opts.protag.abilityActiveTime.toFixed(1)}s`
        : `${opts.protag.abilityNameZh} ${Math.floor(abPct)}`;

    if (this.lastActiveProtagId !== opts.protag.id) {
      this.lastActiveProtagId = opts.protag.id;
      for (const btn of this.protagTabButtons) {
        btn.classList.toggle('active', btn.dataset.protag === opts.protag.id);
      }
    }

    // Interaction prompt + contextual pulse on mobile touch buttons
    if (opts.promptText) {
      this.elPrompt.textContent = opts.promptText;
      this.elPrompt.classList.remove('hidden');
    } else {
      this.elPrompt.classList.add('hidden');
    }
    const nearVehiclePrompt = Boolean(opts.promptText && opts.promptText.startsWith('[F]'));
    const nearInteractPrompt = Boolean(opts.promptText && opts.promptText.startsWith('[E]'));
    this.elTouchEnter?.classList.toggle('tbtn-pulse', nearVehiclePrompt);
    this.elTouchInteract?.classList.toggle('tbtn-pulse', nearInteractPrompt);

    // Vehicle panel
    if (opts.inVehicle) {
      this.elVehiclePanel.classList.remove('hidden');
      this.elSpeedNum.textContent = `${Math.round(opts.speedKmh)}`;
      this.elVehName.textContent = opts.vehicleName;
      this.elFuelPct.textContent = `${Math.round(opts.fuel)}%`;
      this.elNosPct.textContent = `${Math.round(opts.nos)}%`;
      this.elStealthTag.classList.toggle('hidden', !opts.stealthLightsOff);
    } else {
      this.elVehiclePanel.classList.add('hidden');
    }

    this.elWeaponName.textContent = opts.weaponName;
    this.elWeaponAmmo.textContent = opts.ammo >= 900 ? '∞' : String(opts.ammo);
    this.elRadioTicker.textContent = opts.radioLabel;

    // Mission box
    if (opts.mission) {
      const wp = opts.mission.spec.waypoints[opts.mission.stepIndex];
      this.elMissionBox.classList.remove('hidden');
      this.elMissionCode.textContent = opts.mission.spec.code;
      this.elMissionTimer.textContent = `${Math.ceil(opts.mission.timeRemainingSec)}s`;
      this.elMissionTitle.textContent = opts.mission.spec.titleZh;
      this.elMissionStep.textContent =
        opts.mission.killsRequired > 0
          ? `${wp.labelZh}（${opts.mission.killsDone}/${opts.mission.killsRequired}）`
          : wp.labelZh;
    } else {
      this.elMissionBox.classList.add('hidden');
    }

    // Phone call card
    if (opts.activeCall) {
      this.elPhoneCard.classList.remove('hidden');
      this.elCallCaller.textContent = opts.activeCall.callerZh;
      this.elCallBody.textContent = opts.activeCall.bodyZh;
    } else {
      this.elPhoneCard.classList.add('hidden');
    }
  }

  private bindStaticButtons(): void {
    document.getElementById('btn-menu-freeroam')?.addEventListener('click', () => this.cb.onStartFreeRoam());
    document.getElementById('btn-menu-prologue')?.addEventListener('click', () => this.cb.onStartPrologue());
    document.getElementById('btn-menu-continue')?.addEventListener('click', () => this.cb.onContinueSave());
    document.getElementById('btn-menu-changelog')?.addEventListener('click', () => this.openChangelogModal());
    document.getElementById('btn-tutorial-skip')?.addEventListener('click', () => this.cb.onTutorialSkip());
    document.getElementById('btn-jobs')?.addEventListener('click', () => this.cb.onOpenJobs());
    document.getElementById('btn-pause')?.addEventListener('click', () => this.cb.onOpenSettings());
    document.getElementById('radar-click-switch')?.addEventListener('click', () => this.cb.onCycleProtagonist());
    document.getElementById('btn-call-accept')?.addEventListener('click', () => this.cb.onAcceptCall());
    document.getElementById('btn-call-reject')?.addEventListener('click', () => this.cb.onRejectCall());
    this.elRadioTicker.addEventListener('click', () => this.cb.onCycleRadio());
    this.elPrompt.addEventListener('click', () => this.cb.onInteractClick());

    // Main Menu live weather & quality preview pills
    document.querySelectorAll<HTMLButtonElement>('[data-menu-weather]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = btn.dataset.menuWeather as WeatherMode;
        if (!w) return;
        document.querySelectorAll<HTMLButtonElement>('[data-menu-weather]').forEach((b) =>
          b.classList.toggle('active', b === btn)
        );
        this.cb.onSetWeather(w);
      });
    });
    document.querySelectorAll<HTMLButtonElement>('[data-menu-quality]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = btn.dataset.menuQuality as QualityPreset;
        if (!q) return;
        document.querySelectorAll<HTMLButtonElement>('[data-menu-quality]').forEach((b) =>
          b.classList.toggle('active', b === btn)
        );
        this.cb.onSetQuality(q);
      });
    });

    document.querySelectorAll<HTMLButtonElement>('.protag-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.protag as ProtagonistId;
        if (id) this.cb.onSwitchProtagonist(id);
      });
    });

    // Touch action buttons (stopPropagation so canvas look-drag never steals button touches)
    const bindHold = (id: string, key: 'fire' | 'aim' | 'handbrake' | 'nos') => {
      const el = document.getElementById(id);
      if (!el) return;
      const down = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        this.input.setTouchButton(key, true);
        if (key === 'fire') this.input.setTouchButton('handbrake', true);
      };
      const up = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        this.input.setTouchButton(key, false);
        if (key === 'fire') this.input.setTouchButton('handbrake', false);
      };
      el.addEventListener('touchstart', down, { passive: false });
      el.addEventListener('touchend', up, { passive: false });
      el.addEventListener('touchcancel', up, { passive: false });
      el.addEventListener('mousedown', down);
      el.addEventListener('mouseup', up);
    };

    bindHold('tbtn-fire', 'fire');
    bindHold('tbtn-aim', 'aim');
    bindHold('tbtn-nos', 'nos');

    const bindTap = (id: string, action: 'enterExit' | 'interact' | 'ability' | 'radioCycle') => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener(
        'touchstart',
        (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.input.triggerAction(action);
        },
        { passive: false }
      );
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        this.input.triggerAction(action);
      });
    };
    bindTap('tbtn-enter', 'enterExit');
    bindTap('tbtn-interact', 'interact');
    bindTap('tbtn-ability', 'ability');
    bindTap('tbtn-radio', 'radioCycle');
  }

  private bindTouchJoystick(): void {
    const pad = document.getElementById('touch-joystick');
    const knob = document.getElementById('touch-knob');
    if (!pad || !knob) return;

    let activeTouchId: number | null = null;
    let mouseDragging = false;
    let originX = 0;
    let originY = 0;
    const maxR = 44;
    const deadzone = 0.12;

    const updateStick = (clientX: number, clientY: number) => {
      let dx = clientX - originX;
      let dy = clientY - originY;
      const d = Math.hypot(dx, dy);
      if (d > maxR) {
        dx = (dx / d) * maxR;
        dy = (dy / d) * maxR;
      }
      knob.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;

      const nx = dx / maxR;
      const ny = -dy / maxR;
      const mag = Math.hypot(nx, ny);
      if (mag < deadzone) {
        this.input.setVirtualJoystick(0, 0);
      } else {
        const scaled = (mag - deadzone) / (1 - deadzone);
        this.input.setVirtualJoystick((nx / mag) * scaled, (ny / mag) * scaled);
      }
    };

    const resetStick = () => {
      activeTouchId = null;
      mouseDragging = false;
      knob.style.transform = 'translate3d(0px, 0px, 0)';
      this.input.setVirtualJoystick(0, 0);
    };

    pad.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (activeTouchId !== null) return;
        const t = e.changedTouches[0];
        if (!t) return;
        activeTouchId = t.identifier;
        const rect = pad.getBoundingClientRect();
        originX = rect.left + rect.width / 2;
        originY = rect.top + rect.height / 2;
        updateStick(t.clientX, t.clientY);
      },
      { passive: false }
    );

    // Track move & end on window so dragging thumb outside circle or lifting another finger never breaks control!
    window.addEventListener(
      'touchmove',
      (e) => {
        if (activeTouchId === null) return;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.identifier === activeTouchId) {
            e.preventDefault();
            updateStick(t.clientX, t.clientY);
            break;
          }
        }
      },
      { passive: false }
    );

    const onTouchRelease = (e: TouchEvent) => {
      if (activeTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === activeTouchId) {
          resetStick();
          break;
        }
      }
    };
    window.addEventListener('touchend', onTouchRelease, { passive: true });
    window.addEventListener('touchcancel', onTouchRelease, { passive: true });

    // Desktop mouse fallback when testing Touch HUD on PC
    pad.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      mouseDragging = true;
      const rect = pad.getBoundingClientRect();
      originX = rect.left + rect.width / 2;
      originY = rect.top + rect.height / 2;
      updateStick(e.clientX, e.clientY);
    });
    window.addEventListener('mousemove', (e) => {
      if (mouseDragging) updateStick(e.clientX, e.clientY);
    });
    window.addEventListener('mouseup', () => {
      if (mouseDragging) resetStick();
    });
  }
}

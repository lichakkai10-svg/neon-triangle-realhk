export interface InputSnapshot {
  moveX: number; // -1..1 (right positive)
  moveY: number; // -1..1 (forward positive)
  sprintOrNos: boolean;
  handbrakeOrJump: boolean;
  fire: boolean;
  aim: boolean;
  lookDeltaX: number;
  lookDeltaY: number;
  zoomDelta: number;
}

export type OneShotAction =
  | 'enterExit'
  | 'interact'
  | 'ability'
  | 'mask'
  | 'jammer'
  | 'cameraToggle'
  | 'radioCycle'
  | 'stealthLights'
  | 'weaponCycle'
  | 'pause'
  | 'phone'
  | 'switchKit'
  | 'switchFai'
  | 'switchWentao'
  | 'acceptCall'
  | 'rejectCall'
  | 'openJobs';

/**
 * Cross-platform input layer supporting desktop keyboard/mouse (Pointer Lock + right-drag)
 * and iPhone 16 Pro Max / iPad touch controls (virtual left joystick + right-side look + locked HUD buttons).
 */
export class InputManager {
  private keys = new Set<string>();
  private queuedActions: OneShotAction[] = [];

  private mouseFire = false;
  private mouseAim = false;
  private rightDragging = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private lookDX = 0;
  private lookDY = 0;
  private zoomDelta = 0;

  // Touch state
  private touchMoveX = 0;
  private touchMoveY = 0;
  private touchFire = false;
  private touchAim = false;
  private touchHandbrake = false;
  private touchNos = false;
  private lookTouchId: number | null = null;
  private lookTouchX = 0;
  private lookTouchY = 0;

  private canvas: HTMLCanvasElement;
  private isTouchDevice: boolean;
  private touchOverride: boolean | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.isTouchDevice =
      'ontouchstart' in window || navigator.maxTouchPoints > 0;
    this.bindDesktopEvents();
    this.bindCanvasTouchLook();
  }

  shouldShowTouchHUD(): boolean {
    if (this.touchOverride !== null) return this.touchOverride;
    return this.isTouchDevice;
  }

  setTouchOverride(val: boolean | null): void {
    this.touchOverride = val;
  }

  setVirtualJoystick(x: number, y: number): void {
    this.touchMoveX = Math.max(-1, Math.min(1, x));
    this.touchMoveY = Math.max(-1, Math.min(1, y));
  }

  setTouchButton(btn: 'fire' | 'aim' | 'handbrake' | 'nos', pressed: boolean): void {
    if (btn === 'fire') this.touchFire = pressed;
    if (btn === 'aim') this.touchAim = pressed;
    if (btn === 'handbrake') this.touchHandbrake = pressed;
    if (btn === 'nos') this.touchNos = pressed;
  }

  triggerAction(action: OneShotAction): void {
    this.queuedActions.push(action);
  }

  consumeActions(): OneShotAction[] {
    if (this.queuedActions.length === 0) return [];
    const copy = this.queuedActions;
    this.queuedActions = [];
    return copy;
  }

  sample(): InputSnapshot {
    let moveX = this.touchMoveX;
    let moveY = this.touchMoveY;

    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveX -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveX += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveY += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveY -= 1;

    moveX = Math.max(-1, Math.min(1, moveX));
    moveY = Math.max(-1, Math.min(1, moveY));

    const snap: InputSnapshot = {
      moveX,
      moveY,
      sprintOrNos: this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.touchNos,
      handbrakeOrJump: this.keys.has('Space') || this.touchHandbrake,
      fire: this.mouseFire || this.touchFire,
      aim: this.mouseAim || this.touchAim,
      lookDeltaX: this.lookDX,
      lookDeltaY: this.lookDY,
      zoomDelta: this.zoomDelta,
    };

    this.lookDX = 0;
    this.lookDY = 0;
    this.zoomDelta = 0;
    return snap;
  }

  private bindDesktopEvents(): void {
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);

      switch (e.code) {
        case 'KeyF':
          this.triggerAction('enterExit');
          break;
        case 'KeyE':
          this.triggerAction('interact');
          break;
        case 'KeyQ':
          this.triggerAction('ability');
          break;
        case 'KeyM':
          this.triggerAction('mask');
          break;
        case 'KeyG':
          this.triggerAction('jammer');
          break;
        case 'KeyV':
          this.triggerAction('cameraToggle');
          break;
        case 'KeyR':
          this.triggerAction('radioCycle');
          break;
        case 'KeyL':
          this.triggerAction('stealthLights');
          break;
        case 'Tab':
          e.preventDefault();
          this.triggerAction('weaponCycle');
          break;
        case 'Escape':
          this.triggerAction('pause');
          break;
        case 'KeyP':
          this.triggerAction('phone');
          break;
        case 'Digit1':
          this.triggerAction('switchKit');
          break;
        case 'Digit2':
          this.triggerAction('switchFai');
          break;
        case 'Digit3':
          this.triggerAction('switchWentao');
          break;
        case 'KeyY':
          this.triggerAction('acceptCall');
          break;
        case 'KeyN':
          this.triggerAction('rejectCall');
          break;
        case 'KeyJ':
          this.triggerAction('openJobs');
          break;
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseFire = false;
      this.mouseAim = false;
      this.rightDragging = false;
    });

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.canvas.addEventListener('mousedown', (e) => {
      if (e.button === 0) {
        this.mouseFire = true;
      } else if (e.button === 2) {
        this.mouseAim = true;
        this.rightDragging = true;
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseFire = false;
      if (e.button === 2) {
        this.mouseAim = false;
        this.rightDragging = false;
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement === this.canvas) {
        this.lookDX += e.movementX;
        this.lookDY += e.movementY;
      } else if (this.rightDragging) {
        this.lookDX += e.clientX - this.lastMouseX;
        this.lookDY += e.clientY - this.lastMouseY;
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
      }
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        this.zoomDelta += e.deltaY;
      },
      { passive: true }
    );
  }

  private bindCanvasTouchLook(): void {
    this.canvas.addEventListener(
      'touchstart',
      (e) => {
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (this.lookTouchId === null) {
            this.lookTouchId = t.identifier;
            this.lookTouchX = t.clientX;
            this.lookTouchY = t.clientY;
            break;
          }
        }
      },
      { passive: true }
    );

    this.canvas.addEventListener(
      'touchmove',
      (e) => {
        if (this.lookTouchId === null) return;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.identifier === this.lookTouchId) {
            e.preventDefault();
            this.lookDX += (t.clientX - this.lookTouchX) * 1.35;
            this.lookDY += (t.clientY - this.lookTouchY) * 1.15;
            this.lookTouchX = t.clientX;
            this.lookTouchY = t.clientY;
            break;
          }
        }
      },
      { passive: false }
    );

    const endLook = (e: TouchEvent) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === this.lookTouchId) {
          this.lookTouchId = null;
        }
      }
    };
    window.addEventListener('touchend', endLook, { passive: true });
    window.addEventListener('touchcancel', endLook, { passive: true });
  }
}

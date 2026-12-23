import * as THREE from 'three';
import type { CameraMode } from '../core/types';
import { CAMERA_SPECS } from '../core/GameConfig';

export interface CameraTargetState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  mode: CameraMode;
  speedKmh?: number;
}

/**
 * Strictly unparented 3-state lerp camera adhering to Neon Triangle specifications:
 * - Driving: 6.0m behind, 2.2m up
 * - On-foot: 4.5m behind, 2.0m up
 * - Aiming:  right shoulder >= 2.8m (2.95m back, 0.75m right, 1.72m up)
 * Never parented to vehicle or character nodes.
 */
export class CameraController {
  readonly camera: THREE.PerspectiveCamera;
  private orbitYaw = 0;
  private freeCamYaw = Math.PI / 2;
  private orbitPitch = 0.14;
  private zoomOffset = 0;
  private currentPos = new THREE.Vector3(242, 14, 52);
  private currentLook = new THREE.Vector3(242, 2, 29);
  private switchTimer = 0;
  private switchFrom = new THREE.Vector3();
  private switchTo = new THREE.Vector3();
  private menuAngle = 0;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(CAMERA_SPECS.onFoot.fov, aspect, 0.15, 3200);
    this.camera.position.copy(this.currentPos);
  }

  /**
   * Computes deterministic desired camera position for a given target & mode (testable invariant).
   */
  static computeDesiredOffset(
    target: CameraTargetState,
    orbitYaw: number,
    orbitPitch: number,
    zoomOffset = 0
  ): { pos: THREE.Vector3; look: THREE.Vector3; fov: number } {
    const yaw = target.yaw + orbitYaw;
    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);
    const rightX = cosY;
    const rightZ = -sinY;

    if (target.mode === 'driving') {
      const spec = CAMERA_SPECS.driving;
      const back = spec.back + zoomOffset;
      const up = spec.up + Math.max(-0.4, orbitPitch * 3.0);
      return {
        pos: new THREE.Vector3(
          target.x - sinY * back,
          target.y + up,
          target.z - cosY * back
        ),
        look: new THREE.Vector3(
          target.x + sinY * spec.lookAhead,
          target.y + 1.25,
          target.z + cosY * spec.lookAhead
        ),
        fov: spec.fov + Math.min(10, (target.speedKmh ?? 0) * 0.045),
      };
    }

    if (target.mode === 'aiming') {
      const spec = CAMERA_SPECS.aiming;
      return {
        pos: new THREE.Vector3(
          target.x - sinY * spec.back + rightX * spec.right,
          target.y + spec.up - orbitPitch * 0.8,
          target.z - cosY * spec.back + rightZ * spec.right
        ),
        look: new THREE.Vector3(
          target.x + sinY * spec.lookAhead + rightX * 0.25,
          target.y + 1.48 - orbitPitch * 5.0,
          target.z + cosY * spec.lookAhead + rightZ * 0.25
        ),
        fov: spec.fov,
      };
    }

    if (target.mode === 'hood') {
      const spec = CAMERA_SPECS.hood;
      return {
        pos: new THREE.Vector3(
          target.x + sinY * spec.forward,
          target.y + spec.up,
          target.z + cosY * spec.forward
        ),
        look: new THREE.Vector3(
          target.x + sinY * spec.lookAhead,
          target.y + 1.15,
          target.z + cosY * spec.lookAhead
        ),
        fov: spec.fov,
      };
    }

    if (target.mode === 'drone') {
      const spec = CAMERA_SPECS.drone;
      return {
        pos: new THREE.Vector3(
          target.x - sinY * spec.back,
          target.y + spec.height,
          target.z - cosY * spec.back
        ),
        look: new THREE.Vector3(target.x, target.y + 0.5, target.z),
        fov: spec.fov,
      };
    }

    if (target.mode === 'interior') {
      const spec = CAMERA_SPECS.interior;
      return {
        pos: new THREE.Vector3(
          target.x - sinY * spec.back,
          target.y + spec.up,
          target.z - cosY * spec.back
        ),
        look: new THREE.Vector3(
          target.x + sinY * spec.lookAhead,
          target.y + 1.45,
          target.z + cosY * spec.lookAhead
        ),
        fov: spec.fov,
      };
    }

    // Default: onFoot (4.5m back, 2.0m up)
    const spec = CAMERA_SPECS.onFoot;
    const back = spec.back + zoomOffset;
    return {
      pos: new THREE.Vector3(
        target.x - sinY * back,
        target.y + spec.up + Math.max(-0.5, orbitPitch * 2.4),
        target.z - cosY * back
      ),
      look: new THREE.Vector3(
        target.x + sinY * spec.lookAhead,
        target.y + 1.45,
        target.z + cosY * spec.lookAhead
      ),
      fov: spec.fov,
    };
  }

  addLookDelta(dx: number, dy: number): void {
    this.orbitYaw -= dx * 0.0045;
    this.freeCamYaw -= dx * 0.0052;
    this.orbitPitch = Math.max(-0.35, Math.min(0.65, this.orbitPitch + dy * 0.0035));
  }

  addZoom(delta: number): void {
    this.zoomOffset = Math.max(-1.0, Math.min(3.5, this.zoomOffset + delta * 0.002));
  }

  resetOrbit(): void {
    this.orbitYaw = 0;
    this.orbitPitch = 0.12;
  }

  getOrbitYaw(): number {
    return this.orbitYaw;
  }

  getWalkCameraYaw(): number {
    return this.freeCamYaw;
  }

  setWalkCameraYaw(yaw: number): void {
    this.freeCamYaw = yaw;
  }

  triggerSwitchZoom(from: THREE.Vector3, to: THREE.Vector3): void {
    this.switchFrom.copy(from);
    this.switchTo.copy(to);
    this.switchTimer = 1.15;
    this.orbitYaw = 0;
  }

  snapTo(target: CameraTargetState): void {
    this.freeCamYaw = target.yaw;
    this.orbitYaw = 0;
    const desired = CameraController.computeDesiredOffset(target, 0, this.orbitPitch, this.zoomOffset);
    this.currentPos.copy(desired.pos);
    this.currentLook.copy(desired.look);
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);
  }

  update(dt: number, target: CameraTargetState): void {
    if (target.mode === 'menu') {
      this.menuAngle += dt * 0.14;
      const radius = 195;
      const cx = target.x + Math.cos(this.menuAngle) * radius;
      const cz = target.z + Math.sin(this.menuAngle) * radius;
      this.camera.position.set(cx, 78 + Math.sin(this.menuAngle * 1.5) * 12, cz);
      this.camera.lookAt(target.x - 20, 42, target.z + 110);
      return;
    }

    // High-altitude protagonist switch swoop
    if (this.switchTimer > 0) {
      this.switchTimer = Math.max(0, this.switchTimer - dt);
      const t = 1 - this.switchTimer / 1.15;
      const arcY = Math.sin(t * Math.PI) * 140;
      const px = THREE.MathUtils.lerp(this.switchFrom.x, this.switchTo.x, t);
      const pz = THREE.MathUtils.lerp(this.switchFrom.z, this.switchTo.z, t);
      const py = THREE.MathUtils.lerp(this.switchFrom.y, this.switchTo.y, t) + 12 + arcY;
      this.currentPos.set(px, py, pz + 16);
      this.currentLook.set(px, Math.max(0, py - 55), pz);
      this.camera.position.copy(this.currentPos);
      this.camera.lookAt(this.currentLook);
      return;
    }

    // Gentle auto-recenter behind car while driving fast; sync freeCamYaw to vehicle
    if (target.mode === 'driving') {
      this.freeCamYaw = target.yaw + this.orbitYaw;
      if ((target.speedKmh ?? 0) > 15) {
        this.orbitYaw *= Math.max(0, 1 - dt * 1.4);
      }
    }

    // Decouple on-foot/interior/aiming camera yaw from character facing so walking never spins camera!
    const useFreeCam = target.mode === 'onFoot' || target.mode === 'interior' || target.mode === 'aiming';
    const effectiveTarget = useFreeCam ? { ...target, yaw: this.freeCamYaw } : target;
    const effectiveOrbit = useFreeCam ? 0 : this.orbitYaw;

    const desired = CameraController.computeDesiredOffset(
      effectiveTarget,
      effectiveOrbit,
      this.orbitPitch,
      this.zoomOffset
    );
    const lerpFactor = 1 - Math.exp(-(target.mode === 'hood' ? 28 : 8.5) * dt);

    this.currentPos.lerp(desired.pos, lerpFactor);
    this.currentLook.lerp(desired.look, lerpFactor);
    if (Math.abs(this.camera.fov - desired.fov) > 0.05) {
      this.camera.fov += (desired.fov - this.camera.fov) * Math.min(1, dt * 6);
      this.camera.updateProjectionMatrix();
    }

    // Never allow camera to dip below ground plane near target
    this.currentPos.y = Math.max(target.y + 0.65, this.currentPos.y);
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }
}

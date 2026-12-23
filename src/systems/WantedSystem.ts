import { HEAT_SPEC } from '../core/GameConfig';
import type { CCTVNode } from '../regions/IRegionDefinition';

export interface WantedSnapshot {
  heat: number; // 0..100
  stars: number; // 0..5
  faceKnownByPolice: boolean;
  socialViralExposed: boolean; // Dashcam / citizen viral video
  jammerRemainingSec: number;
  bankFrozen: boolean;
  cctvLockProgress: number; // 0..1
  inSightOfPolice: boolean;
}

/**
 * 0-100 Heat & 5-Tier Wanted System (10 / 25 / 45 / 65 / 85) with guaranteed auto-decay to 0,
 * CCTV 2s face lock (1.8x heat), Dashcam viral social exposure, Apliu St Signal Jammer,
 * ICAC bank freeze at >= 4 stars, and slow-stealth tram/ferry escape.
 */
export class WantedSystem {
  private heat = 0;
  private faceKnownByPolice = false;
  private socialViralExposed = false;
  private jammerRemainingSec = 0;
  private cctvLockTimer = 0;
  private inSight = false;
  private hiddenTimer = 0;

  static computeStars(heat: number): number {
    const t = HEAT_SPEC.STAR_THRESHOLDS;
    if (heat >= t[4]) return 5;
    if (heat >= t[3]) return 4;
    if (heat >= t[2]) return 3;
    if (heat >= t[1]) return 2;
    if (heat >= t[0]) return 1;
    return 0;
  }

  getHeat(): number {
    return this.heat;
  }

  getStars(): number {
    return WantedSystem.computeStars(this.heat);
  }

  isBankFrozen(): boolean {
    return this.getStars() >= 4;
  }

  getSnapshot(): WantedSnapshot {
    return {
      heat: Math.round(this.heat),
      stars: this.getStars(),
      faceKnownByPolice: this.faceKnownByPolice,
      socialViralExposed: this.socialViralExposed,
      jammerRemainingSec: this.jammerRemainingSec,
      bankFrozen: this.isBankFrozen(),
      cctvLockProgress: Math.min(1, this.cctvLockTimer / HEAT_SPEC.CCTV_LOCK_SEC),
      inSightOfPolice: this.inSight,
    };
  }

  addHeat(amount: number, opts?: { wearingMask?: boolean; isDaytimeDowntown?: boolean; dashcamCrime?: boolean }): {
    triggeredViral: boolean;
  } {
    let delta = amount;
    if (this.faceKnownByPolice && !opts?.wearingMask) {
      delta *= 1.15;
    }
    this.heat = Math.min(HEAT_SPEC.MAX_HEAT, this.heat + delta);
    this.hiddenTimer = 0;

    let triggeredViral = false;
    if (opts?.dashcamCrime && opts?.isDaytimeDowntown && !opts?.wearingMask && !this.socialViralExposed) {
      this.socialViralExposed = true;
      triggeredViral = true;
    }
    return { triggeredViral };
  }

  setMinimumStars(stars: number): void {
    const clamped = Math.max(0, Math.min(5, Math.floor(stars)));
    if (clamped === 0) return;
    const minHeat = HEAT_SPEC.STAR_THRESHOLDS[clamped - 1];
    if (this.heat < minHeat) {
      this.heat = minHeat + 2;
      this.hiddenTimer = 0;
    }
  }

  reduceHeat(amount: number): void {
    this.heat = Math.max(0, this.heat - amount);
  }

  clearAll(clearIdentity = true): void {
    this.heat = 0;
    this.cctvLockTimer = 0;
    this.hiddenTimer = 0;
    if (clearIdentity) {
      this.faceKnownByPolice = false;
      this.socialViralExposed = false;
    }
  }

  applyMBurgerCooldown(): boolean {
    if (this.getStars() > 2) return false;
    this.reduceHeat(HEAT_SPEC.MBURGER_REDUCE);
    return true;
  }

  applyWashroomDisguise(): void {
    this.clearAll(true);
  }

  applyGarageRespray(): void {
    this.reduceHeat(HEAT_SPEC.GARAGE_RESPRAY_REDUCE);
    this.socialViralExposed = false;
  }

  applyConvenienceFine(): void {
    this.reduceHeat(HEAT_SPEC.CONVENIENCE_FINE_REDUCE);
  }

  activateJammer(): void {
    this.jammerRemainingSec = HEAT_SPEC.JAMMER_DURATION_SEC;
    this.cctvLockTimer = 0;
  }

  getDesiredPoliceCount(weatherCooldownMult: number): number {
    if (this.jammerRemainingSec > 0) return 0; // Jammer cuts police radio reinforcements!
    const stars = this.getStars();
    if (stars === 0) return 0;
    const base = Math.min(4, stars);
    return Math.max(1, Math.round(base / weatherCooldownMult));
  }

  /**
   * Advances CCTV lock, social-viral citizen reporting, and guaranteed heat auto-decay back to 0.
   */
  update(
    dt: number,
    playerX: number,
    playerZ: number,
    wearingMask: boolean,
    cctvNodes: CCTVNode[],
    nearestPoliceDist: number,
    ridingTramOrFerry: boolean
  ): { cctvLockedNow: boolean; rekindledByIdentity: boolean } {
    let cctvLockedNow = false;
    let rekindledByIdentity = false;

    if (this.jammerRemainingSec > 0) {
      this.jammerRemainingSec = Math.max(0, this.jammerRemainingSec - dt);
    }

    // Check CCTV exposure (unmasked + active heat + jammer off)
    let underCctv = false;
    if (this.jammerRemainingSec <= 0 && this.heat >= HEAT_SPEC.STAR_THRESHOLDS[0] && !wearingMask) {
      for (const cam of cctvNodes) {
        if (Math.hypot(playerX - cam.x, playerZ - cam.z) <= cam.radius) {
          underCctv = true;
          break;
        }
      }
    }

    if (underCctv) {
      this.cctvLockTimer += dt;
      if (this.cctvLockTimer >= HEAT_SPEC.CCTV_LOCK_SEC) {
        this.cctvLockTimer = 0;
        if (!this.faceKnownByPolice) {
          this.faceKnownByPolice = true;
          this.heat = Math.min(HEAT_SPEC.MAX_HEAT, this.heat * HEAT_SPEC.CCTV_MULTIPLIER);
          cctvLockedNow = true;
        }
      }
    } else {
      this.cctvLockTimer = Math.max(0, this.cctvLockTimer - dt * 1.5);
    }

    // Determine whether police currently have line-of-sight
    this.inSight = nearestPoliceDist < 48 && !ridingTramOrFerry;

    // Rekindle if police spot a known/viral unmasked face after stars cleared
    if (
      this.heat < HEAT_SPEC.STAR_THRESHOLDS[0] &&
      !wearingMask &&
      (this.faceKnownByPolice || this.socialViralExposed) &&
      nearestPoliceDist < 22
    ) {
      this.heat = HEAT_SPEC.STAR_THRESHOLDS[0] + 6;
      rekindledByIdentity = true;
    }

    // Guaranteed auto-decay back to 0 when out of police sight (fixes historical stuck-star bug!)
    if (this.heat > 0) {
      if (ridingTramOrFerry && this.getStars() <= 2) {
        this.heat = Math.max(0, this.heat - HEAT_SPEC.DECAY_PER_SEC_TRAM_FERRY * dt);
      } else if (!this.inSight) {
        this.hiddenTimer += dt;
        if (this.hiddenTimer >= 2.0) {
          this.heat = Math.max(0, this.heat - HEAT_SPEC.DECAY_PER_SEC_HIDDEN * dt);
        }
      } else {
        this.hiddenTimer = 0;
      }
    }

    return { cctvLockedNow, rekindledByIdentity };
  }
}

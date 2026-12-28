import * as THREE from 'three';
import type { ProtagonistId, ProtagonistState, WeaponId } from '../core/types';
import { ABILITY_SPEC, SCALE } from '../core/GameConfig';

export interface ProtagonistVisual {
  root: THREE.Group;
  leftLeg: THREE.Object3D;
  rightLeg: THREE.Object3D;
  leftArm: THREE.Object3D;
  rightArm: THREE.Object3D;
  maskMesh: THREE.Mesh;
  stoolProp: THREE.Mesh;
  gunProp: THREE.Mesh;
}

/**
 * Builds a 1:1 scale (1.8m tall) articulated 3D character mesh tailored to Kit, Fai, or Wen-Tao.
 */
export function buildProtagonistMesh(id: ProtagonistId): ProtagonistVisual {
  const root = new THREE.Group();

  const jacketColor =
    id === 'kit' ? '#17294a' : id === 'fai' ? '#631720' : '#232e38';
  const shirtColor = id === 'kit' ? '#1e242e' : id === 'fai' ? '#1c1816' : '#d2dae4';
  const pantsColor =
    id === 'kit' ? '#171a22' : id === 'fai' ? '#201e1c' : '#14181f';

  const skinMat = new THREE.MeshStandardMaterial({ color: '#d9ae89', roughness: 0.72, metalness: 0.0 });
  const jacketMat = new THREE.MeshStandardMaterial({ color: jacketColor, roughness: 0.84, metalness: 0.04 });
  const shirtMat = new THREE.MeshStandardMaterial({ color: shirtColor, roughness: 0.86, metalness: 0.02 });
  const pantsMat = new THREE.MeshStandardMaterial({ color: pantsColor, roughness: 0.88, metalness: 0.02 });
  const shoeMat = new THREE.MeshStandardMaterial({ color: '#14171d', roughness: 0.80, metalness: 0.04 });
  const hairMat = new THREE.MeshStandardMaterial({ color: '#141418', roughness: 0.88, metalness: 0.0 });
  const maskMat = new THREE.MeshStandardMaterial({ color: '#101318', roughness: 0.85, metalness: 0.02 });

  // Sculpted upper torso & jacket shoulders (0.84m..1.42m)
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 0.34, 8, 14), jacketMat);
  torso.scale.set(1.22, 1.0, 0.72);
  torso.position.y = 1.14;
  torso.castShadow = true;
  root.add(torso);

  // Inner shirt collar + neck
  const chest = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.38, 10), shirtMat);
  chest.position.set(0, 1.18, 0.06);
  root.add(chest);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.12, 10), skinMat);
  neck.position.y = 1.46;
  root.add(neck);

  // Smooth contoured head + hair cap (top precisely at 1.80m!)
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 14, 12), skinMat);
  head.scale.set(0.92, 1.08, 0.96);
  head.position.y = 1.63;
  head.castShadow = true;
  root.add(head);

  const hair = new THREE.Mesh(
    new THREE.SphereGeometry(0.138, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.58),
    hairMat
  );
  hair.position.set(0, 1.655, -0.01);
  root.add(hair);

  // Toggleable contoured black face mask (for CCTV & Dashcam stealth)
  const maskMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.1, 0.09, 10, 1, false, -0.9, 1.8), maskMat);
  maskMesh.position.set(0, 1.57, 0.03);
  maskMesh.visible = false;
  root.add(maskMesh);

  // Smooth articulated legs & sneakers
  const makeLeg = (x: number) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.86, 0);
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.078, 0.62, 6, 10), pantsMat);
    leg.position.y = -0.39;
    leg.castShadow = true;
    pivot.add(leg);
    const shoe = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.14, 6, 8), shoeMat);
    shoe.rotation.x = Math.PI / 2;
    shoe.position.set(0, -0.79, 0.05);
    pivot.add(shoe);
    root.add(pivot);
    return pivot;
  };
  const leftLeg = makeLeg(-0.11);
  const rightLeg = makeLeg(0.11);

  // Smooth articulated arms & hands
  const makeArm = (x: number) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, 1.38, 0);
    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.44, 6, 10), jacketMat);
    arm.position.y = -0.25;
    arm.castShadow = true;
    pivot.add(arm);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.052, 8, 8), skinMat);
    hand.position.y = -0.53;
    pivot.add(hand);
    root.add(pivot);
    return pivot;
  };
  const leftArm = makeArm(-0.27);
  const rightArm = makeArm(0.27);

  // Held weapon props: brushed stainless folding stool & silenced pistol/rifle
  const stoolProp = new THREE.Mesh(
    new THREE.BoxGeometry(0.32, 0.36, 0.06),
    new THREE.MeshStandardMaterial({ color: '#cfd8e3', metalness: 0.9, roughness: 0.2 })
  );
  stoolProp.position.set(0, -0.52, 0.22);
  stoolProp.visible = false;
  rightArm.add(stoolProp);

  const gunProp = new THREE.Mesh(
    new THREE.CylinderGeometry(0.025, 0.03, 0.42, 8),
    new THREE.MeshStandardMaterial({ color: '#1b1f26', metalness: 0.85, roughness: 0.25 })
  );
  gunProp.rotation.x = Math.PI / 2;
  gunProp.position.set(0, -0.48, 0.24);
  rightArm.add(gunProp);

  root.userData.height = SCALE.HUMAN_HEIGHT;
  return { root, leftLeg, rightLeg, leftArm, rightArm, maskMesh, stoolProp, gunProp };
}

/**
 * Manages the 3 switchable protagonists (Kit / Fai / Wen-Tao) and unified ability energy:
 * Max 100, Cost 30, Duration 6s, Regen 5/s.
 */
export class ProtagonistSystem {
  private states: Record<ProtagonistId, ProtagonistState>;
  private activeId: ProtagonistId;
  private droneViewActive = false;

  constructor(
    initialStates: Record<ProtagonistId, ProtagonistState>,
    activeId: ProtagonistId = 'kit'
  ) {
    this.states = initialStates;
    this.activeId = activeId;
  }

  getActive(): ProtagonistState {
    return this.states[this.activeId];
  }

  getActiveId(): ProtagonistId {
    return this.activeId;
  }

  getAllStates(): Record<ProtagonistId, ProtagonistState> {
    return this.states;
  }

  getState(id: ProtagonistId): ProtagonistState {
    return this.states[id];
  }

  switchTo(id: ProtagonistId): { changed: boolean; regionChanged: boolean; prev: ProtagonistState; next: ProtagonistState } {
    const prev = this.states[this.activeId];
    const next = this.states[id];
    if (id === this.activeId) {
      return { changed: false, regionChanged: false, prev, next };
    }
    this.droneViewActive = false;
    this.activeId = id;
    return {
      changed: true,
      regionChanged: prev.regionId !== next.regionId,
      prev,
      next,
    };
  }

  /**
   * Activates signature special ability: strictly costs 30 energy and lasts 6 seconds.
   */
  activateAbility(): boolean {
    const p = this.getActive();
    if (p.abilityActiveTime > 0) return false;
    if (p.abilityEnergy < ABILITY_SPEC.COST) return false;

    p.abilityEnergy -= ABILITY_SPEC.COST;
    p.abilityActiveTime = ABILITY_SPEC.DURATION_SEC;
    if (p.id === 'wentao') {
      this.droneViewActive = true;
    }
    return true;
  }

  isAbilityActive(id?: ProtagonistId): boolean {
    const p = id ? this.states[id] : this.getActive();
    return p.abilityActiveTime > 0;
  }

  isDroneViewActive(): boolean {
    return this.activeId === 'wentao' && this.droneViewActive && this.getActive().abilityActiveTime > 0;
  }

  toggleDroneView(): void {
    if (this.activeId === 'wentao' && this.getActive().abilityActiveTime > 0) {
      this.droneViewActive = !this.droneViewActive;
    }
  }

  getWorldTimeScale(inVehicle: boolean): number {
    const p = this.getActive();
    if (p.abilityActiveTime <= 0) return 1.0;
    if (p.id === 'kit' && inVehicle) return ABILITY_SPEC.KIT_TIME_SCALE; // 0.5x bullet-time driving
    if (p.id === 'wentao') return ABILITY_SPEC.WENTAO_TIME_SCALE; // 0.65x tactical lock-on
    return 1.0;
  }

  getDamageTakenMultiplier(blockingWithStool: boolean): number {
    let mult = 1.0;
    const p = this.getActive();
    if (p.id === 'fai' && p.abilityActiveTime > 0) {
      mult *= ABILITY_SPEC.FAI_DAMAGE_MULT; // 50% reduction
    }
    if (blockingWithStool) {
      mult *= 0.4; // Folding stool blocks 60% incoming damage
    }
    return mult;
  }

  getOffenseMultiplier(): number {
    const p = this.getActive();
    if (p.id === 'fai' && p.abilityActiveTime > 0) {
      return ABILITY_SPEC.FAI_OFFENSE_MULT; // 2x fire rate & melee damage
    }
    return 1.0;
  }

  cycleWeapon(): WeaponId {
    const p = this.getActive();
    const idx = p.weapons.indexOf(p.activeWeapon);
    const next = p.weapons[(idx + 1) % p.weapons.length];
    p.activeWeapon = next;
    return next;
  }

  toggleMask(): boolean {
    const p = this.getActive();
    p.wearingMask = !p.wearingMask;
    return p.wearingMask;
  }

  update(realDt: number): void {
    for (const p of Object.values(this.states)) {
      if (p.abilityActiveTime > 0) {
        p.abilityActiveTime = Math.max(0, p.abilityActiveTime - realDt);
        if (p.abilityActiveTime === 0 && p.id === 'wentao') {
          this.droneViewActive = false;
        }
      } else if (p.abilityEnergy < ABILITY_SPEC.MAX_ENERGY) {
        p.abilityEnergy = Math.min(
          ABILITY_SPEC.MAX_ENERGY,
          p.abilityEnergy + ABILITY_SPEC.REGEN_PER_SEC * realDt
        );
      }
    }
  }
}

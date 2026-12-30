import * as THREE from 'three';
import type { WeaponId } from '../core/types';
import { AssetRegistry } from '../assets/AssetRegistry';

export interface WeaponSpec {
  id: WeaponId;
  nameZh: string;
  damage: number;
  range: number;
  cooldownSec: number;
  silenced: boolean;
  isMelee: boolean;
  spread: number;
  audioKind: 'silenced' | 'shotgun' | 'rifle' | 'stool';
}

export const WEAPON_SPECS: Record<WeaponId, WeaponSpec> = {
  folding_stool: {
    id: 'folding_stool',
    nameZh: '大排檔折凳',
    damage: 42,
    range: 2.9,
    cooldownSec: 0.42,
    silenced: true,
    isMelee: true,
    spread: 0.45,
    audioKind: 'stool',
  },
  silenced_usp: {
    id: 'silenced_usp',
    nameZh: '消音 HK USP',
    damage: 34,
    range: 75,
    cooldownSec: 0.24,
    silenced: true, // Zero wanted heat on fire!
    isMelee: false,
    spread: 0.015,
    audioKind: 'silenced',
  },
  sawed_off: {
    id: 'sawed_off',
    nameZh: '鋸短雙管獵槍',
    damage: 78,
    range: 28,
    cooldownSec: 0.65,
    silenced: false,
    isMelee: false,
    spread: 0.14,
    audioKind: 'shotgun',
  },
  compact_m16: {
    id: 'compact_m16',
    nameZh: '短柄 M16',
    damage: 28,
    range: 95,
    cooldownSec: 0.13,
    silenced: false,
    isMelee: false,
    spread: 0.04,
    audioKind: 'rifle',
  },
  c4_charge: {
    id: 'c4_charge',
    nameZh: 'C4 遙控炸藥',
    damage: 180,
    range: 14,
    cooldownSec: 1.2,
    silenced: false,
    isMelee: false,
    spread: 0,
    audioKind: 'shotgun',
  },
};

export interface HostileEntity {
  id: string;
  nameZh: string;
  x: number;
  y: number;
  z: number;
  hp: number;
  maxHp: number;
  isTargetDummy: boolean;
  isMeleeOnly: boolean;
  attackCooldown: number;
  stunTimer: number;
  looted: boolean;
  mesh: THREE.Group;
}

export interface LootDrop {
  cash: number;
  watchBonus: number;
  vipKeycard: boolean;
}

export interface FireResult {
  fired: boolean;
  silenced: boolean;
  audioKind: WeaponSpec['audioKind'];
  hitEnemyId?: string;
  killedEnemy?: HostileEntity;
  loot?: LootDrop;
  headshotLock?: boolean;
}

/**
 * Raycast shooting, folding-stool melee/block, Wen-Tao tactical headshot lock-on,
 * hostile cover/brawler AI, and loot drops (0-2000 cash, 20% watch bonus, VIP keycard).
 */
export class CombatSystem {
  private scene: THREE.Scene;
  private assets?: AssetRegistry;
  private hostiles: HostileEntity[] = [];
  private tracers: Array<{ line: THREE.Line; ttl: number }> = [];
  private cooldown = 0;

  constructor(scene: THREE.Scene, assets?: AssetRegistry) {
    this.scene = scene;
    this.assets = assets;
  }

  static rollLoot(rng: () => number = Math.random): LootDrop {
    const cash = Math.floor(rng() * 2001); // 0 - 2000
    const watchBonus = rng() < 0.2 ? 3500 : 0; // 20% luxury watch
    const vipKeycard = rng() < 0.15;
    return { cash, watchBonus, vipKeycard };
  }

  spawnHostiles(
    entries: Array<{
      id: string;
      nameZh: string;
      x: number;
      y: number;
      z: number;
      hp?: number;
      isTargetDummy?: boolean;
      isMeleeOnly?: boolean;
    }>
  ): void {
    this.clearHostiles();
    entries.forEach((e, idx) => {
      const grp = new THREE.Group();
      const bodyMat = new THREE.MeshStandardMaterial({
        color: e.isTargetDummy ? '#e63946' : e.isMeleeOnly ? '#7c2d12' : '#262b33',
        roughness: 0.6,
      });
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.72, 4, 8), bodyMat);
      body.position.y = 0.96;
      body.castShadow = true;
      grp.add(body);

      const head = new THREE.Mesh(
        new THREE.SphereGeometry(0.145, 10, 10),
        new THREE.MeshStandardMaterial({
          color: e.isTargetDummy ? '#ffd166' : '#d8ad88',
          emissive: e.isTargetDummy ? '#ff9f1c' : '#000000',
          emissiveIntensity: e.isTargetDummy ? 0.6 : 0,
        })
      );
      head.position.y = 1.65;
      grp.add(head);

      if (!e.isTargetDummy && this.assets) {
        const assetId = idx % 2 === 0 ? 'protagonist_fai' : 'protagonist_wentao';
        this.assets.attachGLBTo(assetId, grp);
      }

      grp.position.set(e.x, e.y, e.z);
      this.scene.add(grp);

      this.hostiles.push({
        id: e.id,
        nameZh: e.nameZh,
        x: e.x,
        y: e.y,
        z: e.z,
        hp: e.hp ?? 90,
        maxHp: e.hp ?? 90,
        isTargetDummy: Boolean(e.isTargetDummy),
        isMeleeOnly: Boolean(e.isMeleeOnly),
        attackCooldown: 1.0 + Math.random(),
        stunTimer: 0,
        looted: false,
        mesh: grp,
      });
    });
  }

  clearHostiles(): void {
    for (const h of this.hostiles) {
      this.scene.remove(h.mesh);
      AssetRegistry.disposeObject3D(h.mesh);
    }
    this.hostiles = [];
  }

  getActiveHostiles(): HostileEntity[] {
    return this.hostiles.filter((h) => h.hp > 0);
  }

  fireWeapon(
    weaponId: WeaponId,
    origin: THREE.Vector3,
    forwardDir: THREE.Vector3,
    offenseMult: number,
    tacticalLockActive: boolean,
    rng: () => number = Math.random
  ): FireResult {
    const spec = WEAPON_SPECS[weaponId];
    if (this.cooldown > 0) {
      return { fired: false, silenced: spec.silenced, audioKind: spec.audioKind };
    }

    this.cooldown = spec.cooldownSec / Math.max(1, offenseMult);
    const alive = this.getActiveHostiles();
    let bestTarget: HostileEntity | null = null;
    let bestScore = Infinity;

    for (const h of alive) {
      const dx = h.x - origin.x;
      const dy = h.y + 1.4 - origin.y;
      const dz = h.z - origin.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > spec.range) continue;

      const dot = (dx * forwardDir.x + dy * forwardDir.y + dz * forwardDir.z) / Math.max(0.01, dist);
      const minDot = tacticalLockActive ? 0.55 : spec.isMelee ? 0.35 : 0.88;
      if (dot >= minDot && dist < bestScore) {
        bestScore = dist;
        bestTarget = h;
      }
    }

    const endPos = bestTarget
      ? new THREE.Vector3(bestTarget.x, bestTarget.y + 1.5, bestTarget.z)
      : origin.clone().addScaledVector(forwardDir, Math.min(spec.range, 55));

    if (!spec.isMelee) {
      this.spawnTracer(origin, endPos, tacticalLockActive ? '#ff3b5c' : '#ffe49e');
    }

    if (bestTarget) {
      const critMult = tacticalLockActive ? 2.5 : 1.0;
      const dmg = spec.damage * offenseMult * critMult;
      bestTarget.hp = Math.max(0, bestTarget.hp - dmg);
      if (spec.isMelee) {
        bestTarget.stunTimer = 1.4; // Folding stool high stun!
      }

      if (bestTarget.hp <= 0) {
        bestTarget.mesh.rotation.x = -Math.PI / 2;
        bestTarget.mesh.position.y = bestTarget.y + 0.25;
        const loot = bestTarget.isTargetDummy ? undefined : CombatSystem.rollLoot(rng);
        bestTarget.looted = true;
        return {
          fired: true,
          silenced: spec.silenced,
          audioKind: spec.audioKind,
          hitEnemyId: bestTarget.id,
          killedEnemy: bestTarget,
          loot,
          headshotLock: tacticalLockActive,
        };
      }

      return {
        fired: true,
        silenced: spec.silenced,
        audioKind: spec.audioKind,
        hitEnemyId: bestTarget.id,
        headshotLock: tacticalLockActive,
      };
    }

    return { fired: true, silenced: spec.silenced, audioKind: spec.audioKind };
  }

  private spawnTracer(from: THREE.Vector3, to: THREE.Vector3, colorHex: string): void {
    const geo = new THREE.BufferGeometry().setFromPoints([from, to]);
    const mat = new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.9 });
    const line = new THREE.Line(geo, mat);
    this.scene.add(line);
    this.tracers.push({ line, ttl: 0.09 });
  }

  /**
   * Steps combat cooldowns, tracers, and hostile AI return fire / melee brawl.
   * Returns total damage inflicted on the player this frame.
   */
  update(dt: number, playerPos: THREE.Vector3, damageTakenMult: number): number {
    this.cooldown = Math.max(0, this.cooldown - dt);

    for (let i = this.tracers.length - 1; i >= 0; i--) {
      this.tracers[i].ttl -= dt;
      if (this.tracers[i].ttl <= 0) {
        const t = this.tracers[i];
        this.scene.remove(t.line);
        t.line.geometry.dispose();
        (t.line.material as THREE.Material).dispose();
        this.tracers.splice(i, 1);
      }
    }

    let playerDamage = 0;
    for (const h of this.hostiles) {
      if (h.hp <= 0 || h.isTargetDummy) continue;
      if (h.stunTimer > 0) {
        h.stunTimer -= dt;
        continue;
      }

      const dx = playerPos.x - h.x;
      const dz = playerPos.z - h.z;
      const dist = Math.hypot(dx, dz);
      h.mesh.rotation.y = Math.atan2(dx, dz);

      if (h.isMeleeOnly) {
        if (dist > 1.8 && dist < 24) {
          const spd = 4.2 * dt;
          h.x += (dx / dist) * spd;
          h.z += (dz / dist) * spd;
          h.mesh.position.set(h.x, h.y, h.z);
        }
        h.attackCooldown -= dt;
        if (dist <= 2.3 && h.attackCooldown <= 0) {
          h.attackCooldown = 1.15;
          playerDamage += 12 * damageTakenMult;
        }
      } else {
        h.attackCooldown -= dt;
        if (dist < 42 && h.attackCooldown <= 0) {
          h.attackCooldown = 1.4 + Math.random() * 0.7;
          this.spawnTracer(
            new THREE.Vector3(h.x, h.y + 1.45, h.z),
            new THREE.Vector3(playerPos.x, playerPos.y + 1.2, playerPos.z),
            '#ff7b54'
          );
          if (Math.random() < 0.45) {
            playerDamage += 9 * damageTakenMult;
          }
        }
      }
    }

    return playerDamage;
  }
}

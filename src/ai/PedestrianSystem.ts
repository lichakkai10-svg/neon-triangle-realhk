import * as THREE from 'three';
import type { ElevationField } from '../world/ElevationField';
import type { WeatherMode } from '../core/types';

interface PedAgent {
  x: number;
  z: number;
  vx: number;
  vz: number;
  panicking: boolean;
  phase: number;
}

/**
 * InstancedMesh pooled street pedestrians (only 2 draw calls total!) plus
 * Pearl River Marine Police patrol launch with radar ring for Dai-Fei smuggling.
 */
export class PedestrianSystem {
  private group: THREE.Group;
  private contactShadowMat: THREE.MeshBasicMaterial | null;
  private bodyInst: THREE.InstancedMesh | null = null;
  private headInst: THREE.InstancedMesh | null = null;
  private legLInst: THREE.InstancedMesh | null = null;
  private legRInst: THREE.InstancedMesh | null = null;
  private shadowInst: THREE.InstancedMesh | null = null;
  private shadowsEnabled = true;
  private peds: PedAgent[] = [];
  private marinePoliceBoat: THREE.Group | null = null;
  private marineRadarRing: THREE.Mesh | null = null;
  private marineAngle = 0;

  constructor(scene: THREE.Scene, contactShadowMat: THREE.MeshBasicMaterial | null = null) {
    this.group = new THREE.Group();
    this.group.name = 'PedestriansRoot';
    this.contactShadowMat = contactShadowMat;
    scene.add(this.group);
  }

  setShadowsEnabled(enabled: boolean): void {
    this.shadowsEnabled = enabled;
    if (this.bodyInst) this.bodyInst.castShadow = enabled;
  }

  populate(centerX: number, centerZ: number, maxCount: number, isHKMacau: boolean): void {
    this.clear();
    // Sculpted humanoid silhouette (matte clothing, grounded contact shadow blobs)
    const bodyGeo = new THREE.CapsuleGeometry(0.19, 0.44, 4, 8);
    const headGeo = new THREE.SphereGeometry(0.135, 8, 8);
    const legGeo = new THREE.CapsuleGeometry(0.075, 0.56, 3, 6);
    const bodyMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.86, metalness: 0.02 });
    const headMat = new THREE.MeshStandardMaterial({ color: '#d8ad88', roughness: 0.72 });
    const legMat = new THREE.MeshStandardMaterial({ color: '#242b36', roughness: 0.88 });

    this.bodyInst = new THREE.InstancedMesh(bodyGeo, bodyMat, maxCount);
    this.headInst = new THREE.InstancedMesh(headGeo, headMat, maxCount);
    this.legLInst = new THREE.InstancedMesh(legGeo, legMat, maxCount);
    this.legRInst = new THREE.InstancedMesh(legGeo, legMat, maxCount);
    this.bodyInst.castShadow = this.shadowsEnabled;
    this.group.add(this.bodyInst, this.headInst, this.legLInst, this.legRInst);

    if (this.contactShadowMat) {
      const shGeo = new THREE.PlaneGeometry(0.95, 0.95).rotateX(-Math.PI / 2);
      this.shadowInst = new THREE.InstancedMesh(shGeo, this.contactShadowMat, maxCount);
      this.shadowInst.userData.sharedMat = true;
      this.group.add(this.shadowInst);
    }

    const shirtPalette = [
      '#304156', '#d8dee6', '#222831', '#7d3a3a',
      '#2f5249', '#615049', '#4a5568', '#c9a66b',
    ];
    const tmpCol = new THREE.Color();

    for (let i = 0; i < maxCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 16 + Math.random() * 140;
      const dir = Math.random() * Math.PI * 2;
      this.peds.push({
        x: centerX + Math.cos(a) * r,
        z: centerZ + Math.sin(a) * r,
        vx: Math.cos(dir) * 1.4,
        vz: Math.sin(dir) * 1.4,
        panicking: false,
        phase: Math.random() * Math.PI * 2,
      });
      tmpCol.set(shirtPalette[i % shirtPalette.length]);
      this.bodyInst.setColorAt(i, tmpCol);
    }
    if (this.bodyInst.instanceColor) {
      this.bodyInst.instanceColor.needsUpdate = true;
    }

    if (isHKMacau) {
      // Marine Police Patrol Launch patrolling between Tai O (-430, 560) and Macau (-1340, 220)
      const boat = new THREE.Group();
      const hull = new THREE.Mesh(
        new THREE.BoxGeometry(3.2, 1.4, 9.5),
        new THREE.MeshStandardMaterial({ color: '#eef2f7', roughness: 0.35 })
      );
      hull.position.y = 0.7;
      boat.add(hull);
      const cabin = new THREE.Mesh(
        new THREE.BoxGeometry(2.4, 1.5, 4.2),
        new THREE.MeshStandardMaterial({ color: '#1b3d7a', roughness: 0.35 })
      );
      cabin.position.y = 2.0;
      boat.add(cabin);
      boat.position.set(-880, -3.2, 420);
      this.group.add(boat);
      this.marinePoliceBoat = boat;

      const ringGeo = new THREE.RingGeometry(40, 42, 32);
      ringGeo.rotateX(-Math.PI / 2);
      this.marineRadarRing = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({
          color: '#ff385c',
          transparent: true,
          opacity: 0.35,
          side: THREE.DoubleSide,
        })
      );
      this.marineRadarRing.position.set(-880, -2.9, 420);
      this.group.add(this.marineRadarRing);
    }
  }

  /**
   * Triggers nearby pedestrian panic scatter; returns true (20% chance) if a citizen calls police.
   */
  triggerGunshotPanic(x: number, z: number, rng: () => number = Math.random): boolean {
    let anyNearby = false;
    for (const p of this.peds) {
      const dx = p.x - x;
      const dz = p.z - z;
      const dist = Math.hypot(dx, dz);
      if (dist < 42) {
        anyNearby = true;
        p.panicking = true;
        const inv = 1 / Math.max(0.1, dist);
        p.vx = dx * inv * 4.8;
        p.vz = dz * inv * 4.8;
      }
    }
    return anyNearby && rng() < 0.2;
  }

  /**
   * Recycles the farthest pedestrian in the InstancedMesh pool to act as a fleeing hijacked driver
   * sprinting away from the vehicle on foot (zero extra draw calls!).
   */
  spawnFleeingDriver(x: number, z: number, fleeFromX: number, fleeFromZ: number): void {
    if (this.peds.length === 0) return;
    let farthest = this.peds[0];
    let maxDistSq = -1;
    for (const p of this.peds) {
      const dSq = (p.x - fleeFromX) ** 2 + (p.z - fleeFromZ) ** 2;
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        farthest = p;
      }
    }
    const dx = x - fleeFromX;
    const dz = z - fleeFromZ;
    const len = Math.max(0.2, Math.hypot(dx, dz));
    farthest.x = x;
    farthest.z = z;
    farthest.vx = (dx / len) * 5.2;
    farthest.vz = (dz / len) * 5.2;
    farthest.panicking = true;
  }

  /**
   * Returns true if at least one pedestrian is close enough to witness a street crime (e.g. carjacking).
   */
  hasWitnessNearby(x: number, z: number, radius = 34): boolean {
    const rSq = radius * radius;
    for (const p of this.peds) {
      const dSq = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (dSq <= rSq) return true;
    }
    return false;
  }

  getMarinePolicePosition(): THREE.Vector3 | null {
    return this.marinePoliceBoat ? this.marinePoliceBoat.position.clone() : null;
  }

  update(
    dt: number,
    focusPos: THREE.Vector3,
    elevation: ElevationField,
    weather: WeatherMode,
    pedDensityRatio: number,
    marineDetectionRadius: number,
    sampleMeshY?: (x: number, z: number, refY: number) => number | null
  ): { marineDetectedPlayer: boolean } {
    if (this.bodyInst && this.headInst && this.legLInst && this.legRInst) {
      const visibleCount = Math.floor(this.peds.length * pedDensityRatio);
      const dummy = new THREE.Object3D();

      for (let i = 0; i < this.peds.length; i++) {
        const p = this.peds[i];
        if (i >= visibleCount) {
          dummy.position.set(0, -500, 0);
          dummy.scale.set(0.001, 0.001, 0.001);
          dummy.updateMatrix();
          this.bodyInst.setMatrixAt(i, dummy.matrix);
          this.headInst.setMatrixAt(i, dummy.matrix);
          this.legLInst.setMatrixAt(i, dummy.matrix);
          this.legRInst.setMatrixAt(i, dummy.matrix);
          this.shadowInst?.setMatrixAt(i, dummy.matrix);
          continue;
        }

        p.x += p.vx * dt;
        p.z += p.vz * dt;
        p.phase += dt * (p.panicking ? 11 : 5.2);

        const dist = Math.hypot(p.x - focusPos.x, p.z - focusPos.z);
        const surf = elevation.sample(p.x, p.z, weather);
        if (dist > 155 || surf.kind === 'water') {
          const a = Math.random() * Math.PI * 2;
          p.x = focusPos.x + Math.cos(a) * (35 + Math.random() * 80);
          p.z = focusPos.z + Math.sin(a) * (35 + Math.random() * 80);
          p.panicking = false;
        }

        const meshY = dist < 65 && sampleMeshY ? sampleMeshY(p.x, p.z, focusPos.y) : null;
        const groundY = meshY !== null ? meshY : elevation.sample(p.x, p.z, weather).y;
        const yaw = Math.atan2(p.vx, p.vz);
        const bob = Math.abs(Math.sin(p.phase)) * 0.045;
        const swing = Math.sin(p.phase) * 0.46;
        const cosY = Math.cos(yaw);
        const sinY = Math.sin(yaw);

        dummy.scale.set(1, 1, 1);
        dummy.rotation.set(0, yaw, 0);
        dummy.position.set(p.x, groundY + 1.12 + bob, p.z);
        dummy.updateMatrix();
        this.bodyInst.setMatrixAt(i, dummy.matrix);

        dummy.position.set(p.x, groundY + 1.63 + bob, p.z);
        dummy.updateMatrix();
        this.headInst.setMatrixAt(i, dummy.matrix);

        // Articulated left/right walking legs
        dummy.rotation.set(swing, yaw, 0, 'YXZ');
        dummy.position.set(p.x - cosY * 0.1, groundY + 0.38, p.z + sinY * 0.1);
        dummy.updateMatrix();
        this.legLInst.setMatrixAt(i, dummy.matrix);

        dummy.rotation.set(-swing, yaw, 0, 'YXZ');
        dummy.position.set(p.x + cosY * 0.1, groundY + 0.38, p.z - sinY * 0.1);
        dummy.updateMatrix();
        this.legRInst.setMatrixAt(i, dummy.matrix);

        if (this.shadowInst) {
          dummy.rotation.set(0, 0, 0);
          dummy.position.set(p.x, groundY + 0.04, p.z);
          dummy.updateMatrix();
          this.shadowInst.setMatrixAt(i, dummy.matrix);
        }
      }

      this.bodyInst.instanceMatrix.needsUpdate = true;
      this.headInst.instanceMatrix.needsUpdate = true;
      this.legLInst.instanceMatrix.needsUpdate = true;
      this.legRInst.instanceMatrix.needsUpdate = true;
      if (this.shadowInst) this.shadowInst.instanceMatrix.needsUpdate = true;
    }

    let marineDetectedPlayer = false;
    if (this.marinePoliceBoat && this.marineRadarRing) {
      this.marineAngle += dt * 0.18;
      const mx = -32100 + Math.cos(this.marineAngle) * 280;
      const mz = 2620 + Math.sin(this.marineAngle) * 160;
      this.marinePoliceBoat.position.set(mx, -3.2, mz);
      this.marinePoliceBoat.rotation.y = -this.marineAngle;
      this.marineRadarRing.position.set(mx, -2.9, mz);
      const scale = marineDetectionRadius / 41;
      this.marineRadarRing.scale.set(scale, 1, scale);

      const dPlayer = Math.hypot(focusPos.x - mx, focusPos.z - mz);
      if (dPlayer < marineDetectionRadius && focusPos.y < -1.0) {
        marineDetectedPlayer = true;
      }
    }

    return { marineDetectedPlayer };
  }

  clear(): void {
    while (this.group.children.length > 0) {
      const c = this.group.children[0];
      this.group.remove(c);
      if (c instanceof THREE.Mesh || c instanceof THREE.InstancedMesh) {
        c.geometry.dispose();
        if (!c.userData.sharedMat) {
          (c.material as THREE.Material).dispose();
        }
      }
    }
    this.bodyInst = null;
    this.headInst = null;
    this.legLInst = null;
    this.legRInst = null;
    this.shadowInst = null;
    this.peds = [];
    this.marinePoliceBoat = null;
    this.marineRadarRing = null;
  }
}

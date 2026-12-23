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
  private bodyInst: THREE.InstancedMesh | null = null;
  private headInst: THREE.InstancedMesh | null = null;
  private peds: PedAgent[] = [];
  private marinePoliceBoat: THREE.Group | null = null;
  private marineRadarRing: THREE.Mesh | null = null;
  private marineAngle = 0;

  constructor(scene: THREE.Scene) {
    this.group = new THREE.Group();
    this.group.name = 'PedestriansRoot';
    scene.add(this.group);
  }

  populate(centerX: number, centerZ: number, maxCount: number, isHKMacau: boolean): void {
    this.clear();
    const bodyGeo = new THREE.BoxGeometry(0.46, 1.25, 0.28);
    const headGeo = new THREE.BoxGeometry(0.24, 0.24, 0.24);
    const bodyMat = new THREE.MeshStandardMaterial({ color: '#465466', roughness: 0.72 });
    const headMat = new THREE.MeshStandardMaterial({ color: '#d8ad88', roughness: 0.65 });

    this.bodyInst = new THREE.InstancedMesh(bodyGeo, bodyMat, maxCount);
    this.headInst = new THREE.InstancedMesh(headGeo, headMat, maxCount);
    this.group.add(this.bodyInst, this.headInst);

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

  getMarinePolicePosition(): THREE.Vector3 | null {
    return this.marinePoliceBoat ? this.marinePoliceBoat.position.clone() : null;
  }

  update(
    dt: number,
    focusPos: THREE.Vector3,
    elevation: ElevationField,
    weather: WeatherMode,
    pedDensityRatio: number,
    marineDetectionRadius: number
  ): { marineDetectedPlayer: boolean } {
    if (this.bodyInst && this.headInst) {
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
          continue;
        }

        p.x += p.vx * dt;
        p.z += p.vz * dt;
        p.phase += dt * (p.panicking ? 11 : 4.5);

        const dist = Math.hypot(p.x - focusPos.x, p.z - focusPos.z);
        const surf = elevation.sample(p.x, p.z, weather);
        if (dist > 155 || surf.kind === 'water') {
          const a = Math.random() * Math.PI * 2;
          p.x = focusPos.x + Math.cos(a) * (35 + Math.random() * 80);
          p.z = focusPos.z + Math.sin(a) * (35 + Math.random() * 80);
          p.panicking = false;
        }

        const groundY = elevation.sample(p.x, p.z, weather).y;
        const bob = Math.abs(Math.sin(p.phase)) * 0.08;
        dummy.scale.set(1, 1, 1);
        dummy.rotation.set(0, Math.atan2(p.vx, p.vz), 0);
        dummy.position.set(p.x, groundY + 0.85 + bob, p.z);
        dummy.updateMatrix();
        this.bodyInst.setMatrixAt(i, dummy.matrix);

        dummy.position.set(p.x, groundY + 1.66 + bob, p.z);
        dummy.updateMatrix();
        this.headInst.setMatrixAt(i, dummy.matrix);
      }

      this.bodyInst.instanceMatrix.needsUpdate = true;
      this.headInst.instanceMatrix.needsUpdate = true;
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
        (c.material as THREE.Material).dispose();
      }
    }
    this.bodyInst = null;
    this.headInst = null;
    this.peds = [];
    this.marinePoliceBoat = null;
    this.marineRadarRing = null;
  }
}

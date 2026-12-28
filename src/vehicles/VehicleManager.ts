import * as THREE from 'three';
import type { DriveSide, RoadNode, VehicleType, WeatherMode } from '../core/types';
import { VEHICLE_CATALOG, type VehicleSpec } from './VehicleCatalog';
import { buildVehicleMesh, type BuiltVehicleVisual } from './VehicleMeshBuilder';
import {
  createVehicleState,
  stepVehiclePhysics,
  type VehicleControlInput,
  type VehiclePhysicsState,
} from '../physics/VehiclePhysics';
import type { CollisionWorld } from '../physics/CollisionWorld';
import type { ElevationField } from '../world/ElevationField';
import type { RegionVehicleSpawn } from '../regions/IRegionDefinition';
import { AssetRegistry } from '../assets/AssetRegistry';

export interface VehicleInstance {
  id: string;
  spec: VehicleSpec;
  state: VehiclePhysicsState;
  visual: BuiltVehicleVisual;
  role: 'parked' | 'traffic' | 'police';
  currentNodeId?: string;
  nextNodeId?: string;
}

/**
 * Manages all world vehicles (hero parked cars, Dai-Fei speedboats, pooled left/right traffic AI,
 * Taiwan Scooter Waterfall, and pursuing police cruisers), garage resprays, and collision response.
 */
export class VehicleManager {
  private group: THREE.Group;
  private vehicles: VehicleInstance[] = [];
  private skidMarks: THREE.Mesh[] = [];
  private skidGeo = new THREE.PlaneGeometry(0.32, 1.35);
  private skidMat = new THREE.MeshBasicMaterial({
    color: '#0e1014',
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });
  private nextId = 1;
  private sirenClock = 0;
  private assets: AssetRegistry | null;
  private contactShadowMat: THREE.MeshBasicMaterial | null;
  private contactShadowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  private cachedRoadNodesRef: RoadNode[] | null = null;
  private cachedRoadNodeMap = new Map<string, RoadNode>();
  private shadowsEnabled = true;

  constructor(
    scene: THREE.Scene,
    assets: AssetRegistry | null = null,
    contactShadowMat: THREE.MeshBasicMaterial | null = null
  ) {
    this.skidGeo.rotateX(-Math.PI / 2);
    this.group = new THREE.Group();
    this.group.name = 'VehiclesRoot';
    scene.add(this.group);
    this.assets = assets;
    this.contactShadowMat = contactShadowMat;
  }

  setShadowsEnabled(enabled: boolean): void {
    this.shadowsEnabled = enabled;
    for (const v of this.vehicles) {
      this.applyVehicleShadowFlag(v.visual.root, enabled);
    }
  }

  private applyVehicleShadowFlag(root: THREE.Object3D, enabled: boolean): void {
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.userData.castsVehicleShadow) {
        obj.castShadow = enabled;
      }
    });
  }

  clearAll(): void {
    for (const v of this.vehicles) {
      this.group.remove(v.visual.root);
      AssetRegistry.disposeObject3D(v.visual.root);
    }
    this.vehicles = [];
    for (const s of this.skidMarks) {
      this.group.remove(s);
    }
    this.skidMarks = [];
  }

  spawnVehicle(
    type: VehicleType,
    x: number,
    y: number,
    z: number,
    yaw: number,
    role: VehicleInstance['role'] = 'parked',
    colorOverride?: string
  ): VehicleInstance {
    const spec = VEHICLE_CATALOG[type];
    const visual = buildVehicleMesh(spec, colorOverride);

    visual.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.castShadow) {
        obj.userData.castsVehicleShadow = true;
        obj.castShadow = this.shadowsEnabled;
      }
    });

    // Grounded soft contact shadow blob underneath every land vehicle
    if (this.contactShadowMat && spec.category === 'land') {
      const shadow = new THREE.Mesh(this.contactShadowGeo, this.contactShadowMat);
      shadow.scale.set(spec.width * 1.48, 1, spec.length * 1.32);
      shadow.position.set(0, 0.045, 0);
      shadow.userData.keepWithGLB = true;
      shadow.userData.sharedGeo = true;
      shadow.userData.sharedMat = true;
      visual.root.add(shadow);
    }

    // Preserve Nightwolf R34 underglow & headlight cone when Blender SubD GLB swaps in
    if (visual.headlightCone) visual.headlightCone.userData.keepWithGLB = true;
    for (const child of visual.bodyGroup.children) {
      if (child instanceof THREE.Mesh && child.material === visual.underglowMat) {
        child.userData.keepWithGLB = true;
      }
    }

    // Swap in high-poly Blender SubD .glb model when registered in manifest.json
    if (
      this.assets &&
      (type === 'nightwolf_r34' || type === 'red_crown_taxi' || type === 'police_cruiser')
    ) {
      this.assets.attachGLBTo(type, visual.bodyGroup, (glbRoot) => {
        visual.root.userData.hasGLB = true;
        // Hide procedural wheels since the Blender GLB includes sculpted 5-spoke wheels & calipers
        for (const child of visual.root.children) {
          if (child !== visual.bodyGroup && !child.userData.keepWithGLB) {
            child.visible = false;
          }
        }
        glbRoot.traverse((o) => {
          if (o instanceof THREE.Mesh) {
            o.userData.castsVehicleShadow = true;
            o.castShadow = this.shadowsEnabled;
            if (colorOverride && o.material instanceof THREE.MeshStandardMaterial) {
              if (o.material.name.includes('Paint') || o.material.name.includes('MidnightBlue')) {
                o.material = o.material.clone();
                o.material.color.set(colorOverride);
              }
            }
          }
        });
      });
    }

    const state = createVehicleState(spec, x, y, z, yaw);
    visual.root.position.set(x, y, z);
    visual.root.rotation.y = yaw;
    this.group.add(visual.root);

    const inst: VehicleInstance = {
      id: `veh_${this.nextId++}`,
      spec,
      state,
      visual,
      role,
    };
    this.vehicles.push(inst);
    return inst;
  }

  populateRegion(
    spawns: RegionVehicleSpawn[],
    roadNodes: RoadNode[],
    driveSide: DriveSide,
    maxTraffic: number,
    isTaiwan: boolean
  ): void {
    this.clearAll();
    for (const sp of spawns) {
      this.spawnVehicle(sp.type, sp.x, sp.y, sp.z, sp.yaw, 'parked', sp.colorOverride);
    }

    // Spawn pooled AI traffic respecting region driveSide (left in HK/Macau, right in Taiwan)
    const poolTypes: VehicleType[] = isTaiwan
      ? ['cygnus_scooter', 'cygnus_scooter', 'cygnus_scooter', 'red_crown_taxi', 'black_box_mpv']
      : ['red_crown_taxi', 'red_beast_minibus', 'black_box_mpv', 'double_decker', 'macau_shuttle', 'cygnus_scooter'];

    const count = Math.min(maxTraffic, Math.max(8, roadNodes.length));
    for (let i = 0; i < count; i++) {
      const node = roadNodes[i % roadNodes.length];
      if (!node || node.neighbors.length === 0) continue;
      const nextId = node.neighbors[i % node.neighbors.length];
      const nextNode = roadNodes.find((n) => n.id === nextId);
      if (!nextNode) continue;

      const t = 0.2 + ((i * 0.29) % 0.6);
      const dx = nextNode.x - node.x;
      const dz = nextNode.z - node.z;
      const len = Math.max(1, Math.hypot(dx, dz));
      const laneSign = driveSide === 'left' ? -1 : 1; // Left lane offset vs right lane offset
      const rightX = dz / len;
      const rightZ = -dx / len;
      const laneOffset = 4.2 * laneSign;

      const x = node.x + dx * t + rightX * laneOffset;
      const z = node.z + dz * t + rightZ * laneOffset;
      const yaw = Math.atan2(dx, dz);
      const vType = poolTypes[i % poolTypes.length];
      const v = this.spawnVehicle(vType, x, 0, z, yaw, 'traffic');
      v.currentNodeId = node.id;
      v.nextNodeId = nextId;
    }
  }

  findNearestVehicle(x: number, y: number, z: number, maxDist = 5.5): VehicleInstance | null {
    let best: VehicleInstance | null = null;
    let bestD = maxDist;
    for (const v of this.vehicles) {
      const d = Math.hypot(v.state.x - x, v.state.z - z, (v.state.y - y) * 0.6);
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    return best;
  }

  getVehicles(): VehicleInstance[] {
    return this.vehicles;
  }

  getPoliceVehicles(): VehicleInstance[] {
    return this.vehicles.filter((v) => v.role === 'police');
  }

  ensurePolicePursuitCount(
    desiredCount: number,
    targetX: number,
    targetZ: number,
    elevation: ElevationField,
    weather: WeatherMode,
    useSwat: boolean
  ): void {
    const active = this.getPoliceVehicles();
    if (desiredCount === 0 && active.length > 0) {
      for (const p of active) {
        this.group.remove(p.visual.root);
        AssetRegistry.disposeObject3D(p.visual.root);
      }
      this.vehicles = this.vehicles.filter((v) => v.role !== 'police');
      return;
    }

    while (this.getPoliceVehicles().length < desiredCount) {
      const angle = Math.random() * Math.PI * 2;
      const dist = 52 + Math.random() * 24;
      const px = targetX + Math.cos(angle) * dist;
      const pz = targetZ + Math.sin(angle) * dist;
      const surf = elevation.sample(px, pz, weather);
      if (surf.kind === 'water') break;
      const type: VehicleType = useSwat && this.getPoliceVehicles().length % 2 === 1 ? 'swat_armored' : 'police_cruiser';
      this.spawnVehicle(type, px, surf.y, pz, Math.atan2(targetX - px, targetZ - pz), 'police');
    }
  }

  resprayVehicle(v: VehicleInstance): string {
    const palette = ['#1b4d89', '#8f1d24', '#1d5c48', '#d9a441', '#22262e', '#d6dde6'];
    const nextColor = palette[Math.floor(Math.random() * palette.length)];
    for (const mat of v.visual.paintMaterials) {
      mat.color.set(nextColor);
    }
    v.state.hp = v.state.maxHp;
    this.updateVehicleLights(v);
    return nextColor;
  }

  updatePlayerVehicle(
    v: VehicleInstance,
    input: VehicleControlInput,
    dt: number,
    weatherGrip: number,
    weather: WeatherMode,
    elevation: ElevationField,
    collisions: CollisionWorld,
    kitFocusActive: boolean
  ): { speedKmh: number; impactForce: number; rammedGate: boolean } {
    const surf = elevation.sample(v.state.x, v.state.z, weather);
    const res = stepVehiclePhysics(v.state, v.spec, input, dt, weatherGrip, surf.kind, kitFocusActive);

    const col = collisions.resolveCircle(
      res.nextX,
      res.nextZ,
      v.state.y,
      Math.max(v.spec.width, v.spec.length * 0.42) * 0.52,
      v.spec.height
    );

    let impactForce = 0;
    let rammedGate = false;

    if (col.collided) {
      if (col.hitTag === 'gate' && v.state.speedMs > 12) {
        // Rammed through HZMB Border Barrier!
        if (col.hitId) collisions.removeBox(col.hitId);
        rammedGate = true;
        v.state.x = res.nextX;
        v.state.z = res.nextZ;
      } else {
        impactForce = v.state.speedMs;
        v.state.x = col.x;
        v.state.z = col.z;
        v.state.vx *= -0.25;
        v.state.vz *= -0.25;
        v.state.speedMs *= 0.25;
        if (impactForce > 14 && !kitFocusActive) {
          v.state.hp = Math.max(10, v.state.hp - (impactForce - 12) * 1.4);
          this.updateVehicleLights(v);
        }
      }
    } else {
      v.state.x = res.nextX;
      v.state.z = res.nextZ;
    }

    const nextSurf = elevation.sample(v.state.x, v.state.z, weather);
    // Prevent land vehicles from driving deep into water & boats onto land
    if (v.spec.category === 'land' && nextSurf.kind === 'water') {
      v.state.vx *= -0.4;
      v.state.vz *= -0.4;
    } else if (v.spec.category === 'boat' && nextSurf.kind !== 'water') {
      v.state.vx *= -0.4;
      v.state.vz *= -0.4;
    } else {
      v.state.y += (nextSurf.y - v.state.y) * Math.min(1, dt * 14);
    }

    if (res.skidIntensity > 0.35 && v.spec.category === 'land') {
      this.dropSkidMark(v.state.x, v.state.y + 0.08, v.state.z, v.state.yaw);
    }

    this.syncVisual(v, dt);
    return { speedKmh: res.speedKmh, impactForce, rammedGate };
  }

  private dropSkidMark(x: number, y: number, z: number, yaw: number): void {
    const m = new THREE.Mesh(this.skidGeo, this.skidMat);
    m.position.set(x, y, z);
    m.rotation.y = yaw;
    this.group.add(m);
    this.skidMarks.push(m);
    if (this.skidMarks.length > 75) {
      const old = this.skidMarks.shift();
      if (old) this.group.remove(old);
    }
  }

  updateTrafficAndPolice(
    dt: number,
    playerPos: THREE.Vector3,
    playerVehicleId: string | null,
    roadNodes: RoadNode[],
    driveSide: DriveSide,
    elevation: ElevationField,
    weather: WeatherMode,
    wantedStars: number
  ): { policeProximityHit: boolean } {
    this.sirenClock += dt * 9;
    const flash = Math.sin(this.sirenClock) > 0;
    let policeProximityHit = false;

    if (this.cachedRoadNodesRef !== roadNodes) {
      this.cachedRoadNodesRef = roadNodes;
      this.cachedRoadNodeMap.clear();
      for (let i = 0; i < roadNodes.length; i++) {
        this.cachedRoadNodeMap.set(roadNodes[i].id, roadNodes[i]);
      }
    }
    const nodeMap = this.cachedRoadNodeMap;
    const laneSign = driveSide === 'left' ? -1 : 1;

    for (const v of this.vehicles) {
      if (v.id === playerVehicleId) {
        v.visual.root.visible = true;
        if (!v.visual.root.userData.hasGLB) {
          for (const w of v.visual.wheels) w.visible = true;
        }
        continue;
      }

      const distSqToPlayer =
        (v.state.x - playerPos.x) ** 2 + (v.state.z - playerPos.z) ** 2;
      const isVisible = distSqToPlayer < 125 * 125;
      v.visual.root.visible = isVisible;

      if (isVisible) {
        if (!v.visual.root.userData.hasGLB) {
          const showWheels = distSqToPlayer < 55 * 55;
          for (const w of v.visual.wheels) {
            w.visible = showWheels;
          }
        }
        const wantShadow = this.shadowsEnabled && distSqToPlayer < 45 * 45;
        if (v.visual.root.userData._lastShadow !== wantShadow) {
          v.visual.root.userData._lastShadow = wantShadow;
          this.applyVehicleShadowFlag(v.visual.root, wantShadow);
        }
      }

      if (v.role === 'traffic' && v.currentNodeId && v.nextNodeId) {
        const cur = nodeMap.get(v.currentNodeId);
        const nxt = nodeMap.get(v.nextNodeId);
        if (cur && nxt) {
          const dx = nxt.x - cur.x;
          const dz = nxt.z - cur.z;
          const len = Math.max(1, Math.hypot(dx, dz));
          const rightX = dz / len;
          const rightZ = -dx / len;
          const tx = nxt.x + rightX * 4.2 * laneSign;
          const tz = nxt.z + rightZ * 4.2 * laneSign;

          const toX = tx - v.state.x;
          const toZ = tz - v.state.z;
          const dist = Math.hypot(toX, toZ);
          const distToPlayer = Math.hypot(playerPos.x - v.state.x, playerPos.z - v.state.z);

          // Brake politely near player to avoid cheap unfair rams
          const cruiseMs = distToPlayer < 11 ? 0 : 12.5;
          if (dist < 10) {
            v.currentNodeId = nxt.id;
            const choices = nxt.neighbors.filter((id) => id !== cur.id);
            v.nextNodeId = choices.length > 0 ? choices[Math.floor(Math.random() * choices.length)] : nxt.neighbors[0];
          } else if (cruiseMs > 0) {
            v.state.yaw = Math.atan2(toX, toZ);
            v.state.x += (toX / dist) * cruiseMs * dt;
            v.state.z += (toZ / dist) * cruiseMs * dt;
            v.state.y = elevation.sample(v.state.x, v.state.z, weather).y;
            v.state.wheelSpin += cruiseMs * dt * 2.4;
          }
        }
      } else if (v.role === 'police' && wantedStars > 0) {
        const dx = playerPos.x - v.state.x;
        const dz = playerPos.z - v.state.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 4.2 && dist < 280) {
          const pursueMs = Math.min(26 + wantedStars * 3.5, v.spec.maxSpeedKmh / 3.6);
          v.state.yaw = Math.atan2(dx, dz);
          const nx = v.state.x + (dx / dist) * pursueMs * dt;
          const nz = v.state.z + (dz / dist) * pursueMs * dt;
          const surf = elevation.sample(nx, nz, weather);
          if (surf.kind !== 'water') {
            v.state.x = nx;
            v.state.z = nz;
            v.state.y = surf.y;
            v.state.wheelSpin += pursueMs * dt * 2.5;
          }
        } else if (dist <= 4.4) {
          policeProximityHit = true;
        }
      }

      if (v.visual.sirenLeft && v.visual.sirenRight) {
        const active = v.role === 'police' && wantedStars > 0;
        v.visual.sirenLeft.emissiveIntensity = active && flash ? 3.5 : 0.25;
        v.visual.sirenRight.emissiveIntensity = active && !flash ? 3.5 : 0.25;
      }

      if (isVisible) {
        this.syncVisual(v, dt);
      }
    }

    return { policeProximityHit };
  }

  updateVehicleLights(v: VehicleInstance): void {
    const damagedDim = v.state.hp < v.state.maxHp * 0.45 ? 0.35 : 2.2;
    const intensity = v.state.stealthLightsOff ? 0 : damagedDim;
    for (const m of v.visual.headlightMats) {
      m.emissiveIntensity = intensity;
    }
    if (v.visual.headlightCone) {
      v.visual.headlightCone.visible = !v.state.stealthLightsOff && v.state.hp > v.state.maxHp * 0.35;
    }
    if (v.visual.underglowMat) {
      v.visual.underglowMat.opacity = v.state.stealthLightsOff ? 0 : 0.42;
    }
  }

  private syncVisual(v: VehicleInstance, _dt: number): void {
    v.visual.root.position.set(v.state.x, v.state.y, v.state.z);
    v.visual.root.rotation.y = v.state.yaw;
    v.visual.bodyGroup.rotation.x = v.state.bodyPitch;
    v.visual.bodyGroup.rotation.z = v.state.bodyRoll;

    for (const pivot of v.visual.frontWheelPivots) {
      pivot.rotation.y = v.state.steerAngle;
    }
    for (const w of v.visual.wheels) {
      w.rotation.x = v.state.wheelSpin;
    }
  }
}

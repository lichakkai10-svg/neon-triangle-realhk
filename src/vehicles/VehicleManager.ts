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
import type { StreamedRoad } from '../world/RealHKGridStreamer';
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
  /** Real streamed road polyline followed by pooled NPC traffic */
  splinePts?: Array<[number, number]>;
  splineIdx?: number;
  splineDir?: 1 | -1;
  splineLaneOffset?: number;
  targetCruiseMs?: number;
  yieldTimer?: number;
  /** Police chase anti-pinning flank state */
  stuckSec?: number;
  flankTimer?: number;
  flankDir?: 1 | -1;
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

    // Spawn pooled ring of 8–12 moving NPC vehicles (HK red taxis, green/red minibuses, double-deckers, sedans)
    const poolSpec: Array<{ type: VehicleType; color?: string }> = isTaiwan
      ? [
          { type: 'cygnus_scooter' },
          { type: 'red_crown_taxi', color: '#e5b81a' },
          { type: 'black_box_mpv', color: '#2b323d' },
          { type: 'cygnus_scooter', color: '#c43a2b' },
          { type: 'red_crown_taxi', color: '#e5b81a' },
          { type: 'black_box_mpv', color: '#cfd6df' },
        ]
      : [
          { type: 'red_crown_taxi' },
          { type: 'red_beast_minibus', color: '#1b7844' }, // HK Green Minibus (綠Van)
          { type: 'double_decker' },
          { type: 'black_box_mpv', color: '#262d38' },
          { type: 'red_crown_taxi' },
          { type: 'red_beast_minibus' }, // HK Red Minibus (紅Van)
          { type: 'black_box_mpv', color: '#bcc6d4' },
          { type: 'macau_shuttle' },
        ];

    const count = Math.max(8, Math.min(12, maxTraffic));
    const laneSign = driveSide === 'left' ? 1 : -1; // +1 = left-of-travel (uz, -ux), -1 = right-of-travel (-uz, ux)
    for (let i = 0; i < count; i++) {
      const node = roadNodes[i % Math.max(1, roadNodes.length)];
      let x = 242 + Math.cos((i / count) * Math.PI * 2) * (55 + (i % 3) * 28);
      let z = 29 + Math.sin((i / count) * Math.PI * 2) * (55 + (i % 3) * 28);
      let yaw = 0;
      let curId: string | undefined;
      let nextId: string | undefined;

      if (node && node.neighbors.length > 0) {
        const nid = node.neighbors[i % node.neighbors.length];
        const nextNode = roadNodes.find((n) => n.id === nid);
        if (nextNode) {
          const t = 0.2 + ((i * 0.27) % 0.6);
          const dx = nextNode.x - node.x;
          const dz = nextNode.z - node.z;
          const len = Math.max(1, Math.hypot(dx, dz));
          const ux = dx / len;
          const uz = dz / len;
          const laneX = uz * 2.15 * laneSign;
          const laneZ = -ux * 2.15 * laneSign;
          x = node.x + dx * t + laneX;
          z = node.z + dz * t + laneZ;
          yaw = Math.atan2(dx, dz);
          curId = node.id;
          nextId = nid;
        }
      }

      const entry = poolSpec[i % poolSpec.length];
      const v = this.spawnVehicle(entry.type, x, 0, z, yaw, 'traffic', entry.color);
      v.currentNodeId = curId;
      v.nextNodeId = nextId;
      v.targetCruiseMs = entry.type === 'double_decker' ? 8.8 : 11.2 + (i % 3) * 1.1;
      v.yieldTimer = 0;
    }
  }

  /**
   * Finds nearest enterable parked vehicle (within maxDist) or hijackable NPC traffic/police vehicle
   * (within 4.2m when stopped or slow-moving <= 30 km/h).
   */
  findNearestVehicle(x: number, y: number, z: number, maxDist = 5.5): VehicleInstance | null {
    let best: VehicleInstance | null = null;
    let bestD = maxDist;
    for (const v of this.vehicles) {
      const d = Math.hypot(v.state.x - x, v.state.z - z, (v.state.y - y) * 0.6);
      if (v.role === 'traffic' || v.role === 'police') {
        if (d > 4.2 || Math.abs(v.state.speedMs) > 8.5) continue;
      }
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    return best;
  }

  /**
   * Forces NPC driver out of a traffic/police vehicle and transfers clean player control.
   * Returns driver-door exit coordinates so PedestrianSystem can spawn the fleeing driver.
   */
  hijackVehicle(
    v: VehicleInstance,
    driveSide: DriveSide
  ): { driverX: number; driverZ: number } {
    const wasRole = v.role;
    v.role = 'parked';
    v.splinePts = undefined;
    v.splineIdx = undefined;
    v.currentNodeId = undefined;
    v.nextNodeId = undefined;
    v.stuckSec = 0;
    v.flankTimer = 0;
    v.state.speedMs *= 0.25;
    v.state.vx *= 0.25;
    v.state.vz *= 0.25;
    // Driver sits on right in HK/Macau (LHD road = RHD car) and left in Taiwan
    const sideSign = driveSide === 'left' ? -1 : 1;
    const fx = Math.sin(v.state.yaw);
    const fz = Math.cos(v.state.yaw);
    const rightX = -fz;
    const rightZ = fx;
    const exitDist = v.spec.width * 0.5 + 1.1;
    const driverX = v.state.x + rightX * sideSign * exitDist;
    const driverZ = v.state.z + rightZ * sideSign * exitDist;
    // Ensure headlights are lit and sirens off once stolen unless police
    if (wasRole === 'police' && v.visual.sirenLeft && v.visual.sirenRight) {
      v.visual.sirenLeft.emissiveIntensity = 0.25;
      v.visual.sirenRight.emissiveIntensity = 0.25;
    }
    return { driverX, driverZ };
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
      Math.max(v.spec.width, v.spec.length * 0.42) * 0.5,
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
        // Smooth tangential wall-sliding response: remove only inward normal velocity so cars glide instead of sticking!
        v.state.x = col.x;
        v.state.z = col.z;
        const nx = col.normalX;
        const nz = col.normalZ;
        const vDotN = v.state.vx * nx + v.state.vz * nz;
        const normalImpact = Math.max(0, -vDotN);
        impactForce = normalImpact;

        if (vDotN < 0) {
          v.state.vx -= nx * vDotN * 1.06;
          v.state.vz -= nz * vDotN * 1.06;
        }
        // Preserve smooth tangential slide speed with gentle wall friction
        const slideDamp = normalImpact > 10 ? 0.72 : 0.88;
        v.state.vx *= slideDamp;
        v.state.vz *= slideDamp;
        const fwdX = Math.sin(v.state.yaw);
        const fwdZ = Math.cos(v.state.yaw);
        v.state.speedMs = v.state.vx * fwdX + v.state.vz * fwdZ;

        if (normalImpact > 13.5 && !kitFocusActive) {
          v.state.hp = Math.max(10, v.state.hp - (normalImpact - 11.5) * 1.25);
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
    return { speedKmh: Math.abs(v.state.speedMs) * 3.6, impactForce, rammedGate };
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

  /**
   * Recycles an out-of-range pooled NPC traffic vehicle onto a real streamed road segment
   * inside the 30m–160m ring around the player (respecting LHD in HK/Macau & RHD in Taiwan).
   */
  private recycleTrafficOntoRoadRing(
    v: VehicleInstance,
    playerPos: THREE.Vector3,
    realRoads: StreamedRoad[] | undefined,
    roadNodes: RoadNode[],
    driveSide: DriveSide,
    elevation: ElevationField,
    weather: WeatherMode
  ): boolean {
    const laneSign = driveSide === 'left' ? 1 : -1;

    // 1. Prefer real 1:1 streamed OSM/Transport Dept road polylines within 34m–152m
    if (realRoads && realRoads.length > 0) {
      const startOff = Math.floor(Math.random() * realRoads.length);
      for (let attempt = 0; attempt < Math.min(28, realRoads.length); attempt++) {
        const road = realRoads[(startOff + attempt) % realRoads.length];
        if (!road || road.elev !== 0 || road.points.length < 2) continue;

        const segIdx = Math.floor(Math.random() * (road.points.length - 1));
        const p0 = road.points[segIdx];
        const p1 = road.points[segIdx + 1];
        const mx = (p0[0] + p1[0]) * 0.5;
        const mz = (p0[1] + p1[1]) * 0.5;
        const dPlayer = Math.hypot(mx - playerPos.x, mz - playerPos.z);
        if (dPlayer < 32 || dPlayer > 152) continue;

        const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
        const dx = dir === 1 ? p1[0] - p0[0] : p0[0] - p1[0];
        const dz = dir === 1 ? p1[1] - p0[1] : p0[1] - p1[1];
        const len = Math.hypot(dx, dz);
        if (len < 6) continue;

        const ux = dx / len;
        const uz = dz / len;
        const laneOff = Math.min(2.35, Math.max(1.55, road.width * 0.22));
        const sx = mx + uz * laneOff * laneSign;
        const sz = mz - ux * laneOff * laneSign;

        const surf = elevation.sample(sx, sz, weather);
        if (surf.kind === 'water') continue;

        // Avoid spawning on top of another vehicle
        let crowded = false;
        for (const other of this.vehicles) {
          if (other.id === v.id) continue;
          if ((other.state.x - sx) ** 2 + (other.state.z - sz) ** 2 < 16 * 16) {
            crowded = true;
            break;
          }
        }
        if (crowded) continue;

        v.splinePts = road.points;
        v.splineIdx = dir === 1 ? segIdx + 1 : segIdx;
        v.splineDir = dir;
        v.splineLaneOffset = laneOff;
        v.currentNodeId = undefined;
        v.nextNodeId = undefined;
        v.state.x = sx;
        v.state.y = surf.y;
        v.state.z = sz;
        v.state.yaw = Math.atan2(dx, dz);
        v.state.speedMs = (v.targetCruiseMs ?? 10.5) * 0.7;
        v.yieldTimer = 0;
        return true;
      }
    }

    // 2. Fallback to region RoadNode graph if streamed roads aren't loaded yet
    for (const node of roadNodes) {
      if (node.neighbors.length === 0) continue;
      const d = Math.hypot(node.x - playerPos.x, node.z - playerPos.z);
      if (d < 34 || d > 165) continue;
      const nextId = node.neighbors[Math.floor(Math.random() * node.neighbors.length)];
      const nxt = this.cachedRoadNodeMap.get(nextId);
      if (!nxt) continue;
      const dx = nxt.x - node.x;
      const dz = nxt.z - node.z;
      const len = Math.max(1, Math.hypot(dx, dz));
      const ux = dx / len;
      const uz = dz / len;
      v.splinePts = undefined;
      v.currentNodeId = node.id;
      v.nextNodeId = nextId;
      v.state.x = node.x + uz * 2.15 * laneSign;
      v.state.z = node.z - ux * 2.15 * laneSign;
      v.state.y = elevation.sample(v.state.x, v.state.z, weather).y;
      v.state.yaw = Math.atan2(dx, dz);
      v.state.speedMs = 8.0;
      return true;
    }

    return false;
  }

  /**
   * Returns true if another vehicle (or player on foot) is directly ahead in this vehicle's lane.
   */
  private isBlockedAhead(
    v: VehicleInstance,
    fwdX: number,
    fwdZ: number,
    playerPos: THREE.Vector3
  ): { blocked: boolean; slowDown: boolean } {
    const pDx = playerPos.x - v.state.x;
    const pDz = playerPos.z - v.state.z;
    const pFwd = pDx * fwdX + pDz * fwdZ;
    const pLat = Math.abs(pDx * -fwdZ + pDz * fwdX);
    // Politely brake when player stands near or in front of NPC vehicle (makes on-foot carjacking feel great!)
    if (pFwd > -1.5 && pFwd < 11.5 && pLat < 3.4) {
      return { blocked: pFwd < 7.2, slowDown: true };
    }
    if (pDx * pDx + pDz * pDz < 4.8 * 4.8) {
      return { blocked: true, slowDown: true };
    }

    for (const other of this.vehicles) {
      if (other.id === v.id || !other.visual.root.visible) continue;
      const dx = other.state.x - v.state.x;
      const dz = other.state.z - v.state.z;
      const dSq = dx * dx + dz * dz;
      if (dSq > 16 * 16) continue;
      const fwd = dx * fwdX + dz * fwdZ;
      if (fwd <= 0.5) continue;
      const lat = Math.abs(dx * -fwdZ + dz * fwdX);
      const safeGap = (v.spec.length + other.spec.length) * 0.5 + 3.2;
      if (lat < 2.65 && fwd < safeGap + 4.5) {
        return { blocked: fwd < safeGap, slowDown: true };
      }
    }
    return { blocked: false, slowDown: false };
  }

  updateTrafficAndPolice(
    dt: number,
    playerPos: THREE.Vector3,
    playerVehicleId: string | null,
    roadNodes: RoadNode[],
    driveSide: DriveSide,
    elevation: ElevationField,
    weather: WeatherMode,
    wantedStars: number,
    realRoads?: StreamedRoad[],
    collisions?: CollisionWorld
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
    const laneSign = driveSide === 'left' ? 1 : -1;

    for (const v of this.vehicles) {
      if (v.id === playerVehicleId) {
        v.visual.root.visible = true;
        if (!v.visual.root.userData.hasGLB) {
          for (const w of v.visual.wheels) w.visible = true;
        }
        continue;
      }

      let distSqToPlayer =
        (v.state.x - playerPos.x) ** 2 + (v.state.z - playerPos.z) ** 2;

      // Dynamically recycle pooled NPC traffic into the 30m–160m ring around the player
      if (v.role === 'traffic' && (distSqToPlayer > 160 * 160 || (!v.splinePts && !v.currentNodeId))) {
        if (this.recycleTrafficOntoRoadRing(v, playerPos, realRoads, roadNodes, driveSide, elevation, weather)) {
          distSqToPlayer = (v.state.x - playerPos.x) ** 2 + (v.state.z - playerPos.z) ** 2;
        }
      }

      const isVisible = distSqToPlayer < 165 * 165;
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

      if (v.role === 'traffic') {
        const baseCruise = v.targetCruiseMs ?? 10.8;
        let tx = v.state.x;
        let tz = v.state.z;
        let hasTarget = false;

        if (v.splinePts && v.splineIdx !== undefined && v.splineDir !== undefined) {
          const pts = v.splinePts;
          const idx = Math.max(0, Math.min(pts.length - 1, v.splineIdx));
          const prevIdx = Math.max(0, Math.min(pts.length - 1, idx - v.splineDir));
          const pCur = pts[idx];
          const pPrev = pts[prevIdx];
          const sdx = pCur[0] - pPrev[0];
          const sdz = pCur[1] - pPrev[1];
          const slen = Math.max(0.5, Math.hypot(sdx, sdz));
          const laneOff = v.splineLaneOffset ?? 2.15;
          tx = pCur[0] + (sdz / slen) * laneOff * laneSign;
          tz = pCur[1] - (sdx / slen) * laneOff * laneSign;
          hasTarget = true;

          const toDist = Math.hypot(tx - v.state.x, tz - v.state.z);
          if (toDist < 4.8) {
            const nextIdx = idx + v.splineDir;
            if (nextIdx >= 0 && nextIdx < pts.length) {
              v.splineIdx = nextIdx;
            } else {
              // Reached road intersection endpoint: pause briefly to yield, then pick a nearby road or reverse lane
              v.yieldTimer = 0.75;
              if (!this.recycleTrafficOntoRoadRing(v, playerPos, realRoads, roadNodes, driveSide, elevation, weather)) {
                v.splineDir = v.splineDir === 1 ? -1 : 1;
                v.splineIdx = Math.max(0, Math.min(pts.length - 1, idx + v.splineDir));
              }
            }
          }
        } else if (v.currentNodeId && v.nextNodeId) {
          const cur = nodeMap.get(v.currentNodeId);
          const nxt = nodeMap.get(v.nextNodeId);
          if (cur && nxt) {
            const dx = nxt.x - cur.x;
            const dz = nxt.z - cur.z;
            const len = Math.max(1, Math.hypot(dx, dz));
            tx = nxt.x + (dz / len) * 2.15 * laneSign;
            tz = nxt.z - (dx / len) * 2.15 * laneSign;
            hasTarget = true;

            if (Math.hypot(tx - v.state.x, tz - v.state.z) < 9) {
              v.yieldTimer = nxt.hasTrafficLight ? 0.9 : 0.3;
              v.currentNodeId = nxt.id;
              const choices = nxt.neighbors.filter((id) => id !== cur.id);
              v.nextNodeId =
                choices.length > 0
                  ? choices[Math.floor(Math.random() * choices.length)]
                  : nxt.neighbors[0];
            }
          }
        }

        if (hasTarget) {
          if ((v.yieldTimer ?? 0) > 0) {
            v.yieldTimer = Math.max(0, (v.yieldTimer ?? 0) - dt);
            v.state.speedMs = Math.max(0, v.state.speedMs - 14 * dt);
          } else {
            const toX = tx - v.state.x;
            const toZ = tz - v.state.z;
            const dist = Math.max(0.01, Math.hypot(toX, toZ));
            const fwdX = toX / dist;
            const fwdZ = toZ / dist;

            const space = this.isBlockedAhead(v, fwdX, fwdZ, playerPos);
            const desiredSpd = space.blocked ? 0 : space.slowDown ? baseCruise * 0.35 : baseCruise;
            const accel = desiredSpd < v.state.speedMs ? 14 : 6;
            v.state.speedMs += Math.sign(desiredSpd - v.state.speedMs) * Math.min(Math.abs(desiredSpd - v.state.speedMs), accel * dt);

            if (v.state.speedMs > 0.15) {
              const targetYaw = Math.atan2(fwdX, fwdZ);
              let diff = targetYaw - v.state.yaw;
              while (diff > Math.PI) diff -= Math.PI * 2;
              while (diff < -Math.PI) diff += Math.PI * 2;
              v.state.yaw += diff * Math.min(1, dt * 6.5);

              const nx = v.state.x + fwdX * v.state.speedMs * dt;
              const nz = v.state.z + fwdZ * v.state.speedMs * dt;
              const surf = elevation.sample(nx, nz, weather);
              if (surf.kind !== 'water') {
                v.state.x = nx;
                v.state.z = nz;
                v.state.y = surf.y;
                v.state.wheelSpin += v.state.speedMs * dt * 2.4;
              }
            }
          }
        }
      } else if (v.role === 'police' && wantedStars > 0) {
        const dx = playerPos.x - v.state.x;
        const dz = playerPos.z - v.state.z;
        const dist = Math.hypot(dx, dz);

        if (dist < 280) {
          const pursueMs = Math.min(25 + wantedStars * 3.2, v.spec.maxSpeedKmh / 3.6);
          let moveX = 0;
          let moveZ = 0;
          let activeSpd = 0;

          if ((v.flankTimer ?? 0) > 0) {
            // Anti-pinning flank manoeuvre: briefly reverse then steer laterally around player/wall!
            v.flankTimer = Math.max(0, (v.flankTimer ?? 0) - dt);
            const fDir = v.flankDir ?? 1;
            const fwdX = Math.sin(v.state.yaw);
            const fwdZ = Math.cos(v.state.yaw);
            const sideX = -fwdZ * fDir;
            const sideZ = fwdX * fDir;

            if (v.flankTimer > 0.78) {
              // Phase 1: reverse + turn away from bumper/wall
              moveX = (-fwdX * 0.78 + sideX * 0.62) * 8.5 * dt;
              moveZ = (-fwdZ * 0.78 + sideZ * 0.62) * 8.5 * dt;
              v.state.yaw += fDir * dt * 1.45;
              activeSpd = -8.5;
            } else {
              // Phase 2: surge laterally forward to flank cleanly
              const toLen = Math.max(0.1, dist);
              const px = dx / toLen;
              const pz = dz / toLen;
              const latX = -pz * fDir;
              const latZ = px * fDir;
              const fx = px * 0.55 + latX * 0.84;
              const fz = pz * 0.55 + latZ * 0.84;
              const fl = Math.max(0.1, Math.hypot(fx, fz));
              v.state.yaw = Math.atan2(fx / fl, fz / fl);
              moveX = (fx / fl) * (pursueMs * 0.75) * dt;
              moveZ = (fz / fl) * (pursueMs * 0.75) * dt;
              activeSpd = pursueMs * 0.75;
            }
          } else if (dist > 4.6) {
            v.state.yaw = Math.atan2(dx, dz);
            moveX = (dx / dist) * pursueMs * dt;
            moveZ = (dz / dist) * pursueMs * dt;
            activeSpd = pursueMs;
          } else {
            policeProximityHit = true;
            activeSpd = 0;
          }

          let nx = v.state.x + moveX;
          let nz = v.state.z + moveZ;
          let hitWall = false;

          if (collisions) {
            const col = collisions.resolveCircle(
              nx,
              nz,
              v.state.y,
              Math.max(v.spec.width, v.spec.length * 0.42) * 0.48,
              v.spec.height
            );
            if (col.collided) {
              nx = col.x;
              nz = col.z;
              hitWall = true;
            }
          }

          // Detect being pinned against player bumper or wall for > 1.5s -> trigger flank manoeuvre
          if ((v.flankTimer ?? 0) <= 0) {
            if (dist <= 5.4 || hitWall) {
              v.stuckSec = (v.stuckSec ?? 0) + dt;
              if (v.stuckSec > 1.5) {
                v.flankTimer = 1.45;
                v.flankDir = Math.random() < 0.5 ? 1 : -1;
                v.stuckSec = 0;
              }
            } else {
              v.stuckSec = Math.max(0, (v.stuckSec ?? 0) - dt * 1.6);
            }
          }

          const surf = elevation.sample(nx, nz, weather);
          if (surf.kind !== 'water') {
            v.state.x = nx;
            v.state.z = nz;
            v.state.y = surf.y;
            v.state.speedMs = activeSpd;
            v.state.wheelSpin += activeSpd * dt * 2.5;
          }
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

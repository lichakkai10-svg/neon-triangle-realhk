import type * as THREE from 'three';
import type {
  CurrencyCode,
  DistrictBounds,
  DriveSide,
  InteractiveZone,
  RegionId,
  RoadNode,
  StoryHookAnchor,
  Vec3Like,
  VehicleType,
} from '../core/types';
import type { ElevationField } from '../world/ElevationField';
import type { CollisionWorld } from '../physics/CollisionWorld';

export interface RegionVehicleSpawn {
  type: VehicleType;
  x: number;
  y: number;
  z: number;
  yaw: number;
  colorOverride?: string;
}

export interface CCTVNode {
  id: string;
  x: number;
  y: number;
  z: number;
  radius: number;
}

export interface RegionPreloadResult {
  loadedChunks: number;
  totalChunks: number;
  pendingChunks: string[];
  glbLoaded: number;
  glbQueued: number;
  pendingGlbs: string[];
  timedOut: boolean;
}

export interface RegionVisualDiagnostics {
  localBldgOn: boolean;
  tilesNearFine: number;
  tilesTotal: number;
  glbLoaded: number;
  glbQueued: number;
}

export interface IRegionDefinition {
  readonly id: RegionId;
  readonly nameZh: string;
  readonly nameEn: string;
  readonly driveSide: DriveSide;
  readonly defaultCurrency: CurrencyCode;
  readonly worldBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  readonly elevation: ElevationField;
  readonly districts: DistrictBounds[];
  readonly roadNodes: RoadNode[];
  readonly interactiveZones: InteractiveZone[];
  readonly cctvNodes: CCTVNode[];
  readonly vehicleSpawns: RegionVehicleSpawn[];
  readonly storyHooks: StoryHookAnchor[];
  readonly defaultSpawn: Vec3Like;

  build(sceneRoot: THREE.Group, collisions: CollisionWorld): void;
  update(dt: number, elapsed: number, typhoonT8: boolean): void;
  getDistrictAt(x: number, z: number): DistrictBounds;
  dispose(): void;
}

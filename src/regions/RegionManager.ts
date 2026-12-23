import * as THREE from 'three';
import type { DriveSide, RegionId } from '../core/types';
import type { CollisionWorld } from '../physics/CollisionWorld';
import type { IRegionDefinition } from './IRegionDefinition';
import { AssetRegistry } from '../assets/AssetRegistry';

/**
 * Manages clean loading and full GPU disposal when transitioning between
 * HK-Macau (left-hand drive) and Taiwan (right-hand drive).
 */
export class RegionManager {
  private registry = new Map<RegionId, () => IRegionDefinition>();
  private activeRegion: IRegionDefinition | null = null;
  private regionGroup: THREE.Group;
  private collisions: CollisionWorld;
  private switchCount = 0;

  constructor(parentScene: THREE.Scene, collisions: CollisionWorld) {
    this.regionGroup = new THREE.Group();
    this.regionGroup.name = 'ActiveRegionRoot';
    parentScene.add(this.regionGroup);
    this.collisions = collisions;
  }

  register(id: RegionId, factory: () => IRegionDefinition): void {
    this.registry.set(id, factory);
  }

  loadRegion(id: RegionId): IRegionDefinition {
    if (this.activeRegion?.id === id) {
      return this.activeRegion;
    }

    // 1. Dispose every geometry/material of the previous region
    if (this.activeRegion) {
      this.activeRegion.dispose();
    }
    while (this.regionGroup.children.length > 0) {
      const child = this.regionGroup.children[0];
      this.regionGroup.remove(child);
      AssetRegistry.disposeObject3D(child);
    }
    this.collisions.clear();

    // 2. Build new isolated region
    const factory = this.registry.get(id);
    if (!factory) {
      throw new Error(`Region "${id}" is not registered.`);
    }
    const region = factory();
    region.build(this.regionGroup, this.collisions);
    this.activeRegion = region;
    this.switchCount++;
    return region;
  }

  getActiveRegion(): IRegionDefinition {
    if (!this.activeRegion) {
      throw new Error('No active region loaded');
    }
    return this.activeRegion;
  }

  getRegionGroup(): THREE.Group {
    return this.regionGroup;
  }

  setExteriorVisible(visible: boolean): void {
    this.regionGroup.visible = visible;
  }

  getDriveSide(): DriveSide {
    return this.activeRegion?.driveSide ?? 'left';
  }

  getSwitchCount(): number {
    return this.switchCount;
  }
}

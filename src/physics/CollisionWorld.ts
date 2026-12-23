import type { AABB } from '../core/types';

export interface CollisionResult {
  x: number;
  z: number;
  collided: boolean;
  hitTag?: AABB['tag'];
  hitId?: string;
  normalX: number;
  normalZ: number;
}

/**
 * Spatial Hash AABB collision solver preventing vehicle/player clipping
 * while keeping per-frame checks O(1) across 4,000m x 2,500m urban worlds.
 */
export class CollisionWorld {
  private readonly cellSize = 40;
  private grid = new Map<string, AABB[]>();
  private boxes = new Map<string, AABB>();

  private key(cx: number, cz: number): string {
    return `${cx},${cz}`;
  }

  addBox(box: AABB): void {
    this.boxes.set(box.id, box);
    const minCX = Math.floor(box.minX / this.cellSize);
    const maxCX = Math.floor(box.maxX / this.cellSize);
    const minCZ = Math.floor(box.minZ / this.cellSize);
    const maxCZ = Math.floor(box.maxZ / this.cellSize);

    for (let cx = minCX; cx <= maxCX; cx++) {
      for (let cz = minCZ; cz <= maxCZ; cz++) {
        const k = this.key(cx, cz);
        let list = this.grid.get(k);
        if (!list) {
          list = [];
          this.grid.set(k, list);
        }
        list.push(box);
      }
    }
  }

  removeBox(id: string): void {
    const box = this.boxes.get(id);
    if (!box) return;
    this.boxes.delete(id);
    const minCX = Math.floor(box.minX / this.cellSize);
    const maxCX = Math.floor(box.maxX / this.cellSize);
    const minCZ = Math.floor(box.minZ / this.cellSize);
    const maxCZ = Math.floor(box.maxZ / this.cellSize);

    for (let cx = minCX; cx <= maxCX; cx++) {
      for (let cz = minCZ; cz <= maxCZ; cz++) {
        const k = this.key(cx, cz);
        const list = this.grid.get(k);
        if (!list) continue;
        const idx = list.findIndex((b) => b.id === id);
        if (idx >= 0) list.splice(idx, 1);
      }
    }
  }

  clear(): void {
    this.grid.clear();
    this.boxes.clear();
  }

  getBoxCount(): number {
    return this.boxes.size;
  }

  queryNearby(x: number, z: number, radius: number): AABB[] {
    const minCX = Math.floor((x - radius) / this.cellSize);
    const maxCX = Math.floor((x + radius) / this.cellSize);
    const minCZ = Math.floor((z - radius) / this.cellSize);
    const maxCZ = Math.floor((z + radius) / this.cellSize);
    const seen = new Set<string>();
    const results: AABB[] = [];

    for (let cx = minCX; cx <= maxCX; cx++) {
      for (let cz = minCZ; cz <= maxCZ; cz++) {
        const list = this.grid.get(this.key(cx, cz));
        if (!list) continue;
        for (const b of list) {
          if (!seen.has(b.id)) {
            seen.add(b.id);
            results.push(b);
          }
        }
      }
    }
    return results;
  }

  /**
   * Resolves horizontal circle vs AABB penetration cleanly with sliding normals.
   */
  resolveCircle(
    x: number,
    z: number,
    y: number,
    radius: number,
    height: number
  ): CollisionResult {
    let rx = x;
    let rz = z;
    let collided = false;
    let hitTag: AABB['tag'];
    let hitId: string | undefined;
    let normalX = 0;
    let normalZ = 0;

    const candidates = this.queryNearby(rx, rz, radius + 2);
    for (const box of candidates) {
      if (y + height <= box.minY || y >= box.maxY) continue;

      const closestX = Math.max(box.minX, Math.min(rx, box.maxX));
      const closestZ = Math.max(box.minZ, Math.min(rz, box.maxZ));
      const dx = rx - closestX;
      const dz = rz - closestZ;
      const distSq = dx * dx + dz * dz;

      if (distSq < radius * radius) {
        collided = true;
        hitTag = box.tag;
        hitId = box.id;

        if (distSq > 1e-6) {
          const dist = Math.sqrt(distSq);
          const push = radius - dist;
          const nx = dx / dist;
          const nz = dz / dist;
          rx += nx * push;
          rz += nz * push;
          normalX = nx;
          normalZ = nz;
        } else {
          // Center inside AABB: push out along shallowest axis
          const penLeft = Math.abs(rx - box.minX);
          const penRight = Math.abs(box.maxX - rx);
          const penTop = Math.abs(rz - box.minZ);
          const penBottom = Math.abs(box.maxZ - rz);
          const minPen = Math.min(penLeft, penRight, penTop, penBottom);
          if (minPen === penLeft) {
            rx = box.minX - radius;
            normalX = -1;
            normalZ = 0;
          } else if (minPen === penRight) {
            rx = box.maxX + radius;
            normalX = 1;
            normalZ = 0;
          } else if (minPen === penTop) {
            rz = box.minZ - radius;
            normalX = 0;
            normalZ = -1;
          } else {
            rz = box.maxZ + radius;
            normalX = 0;
            normalZ = 1;
          }
        }
      }
    }

    return { x: rx, z: rz, collided, hitTag, hitId, normalX, normalZ };
  }
}

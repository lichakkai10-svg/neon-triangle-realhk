import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  evaluateHK3DTilesQuality,
  HK3DTilesStreamer,
} from '../world/HK3DTilesStreamer';
import { LandsDLandmarkStreamer } from '../world/LandsDLandmarkStreamer';
import { CollisionWorld } from '../physics/CollisionWorld';
import { pickHKBuildingStyle } from '../assets/HKFacadeAtlasBuilder';

describe('HKFacadeAtlasBuilder district architectural diversity', () => {
  it('assigns multiple distinct Hong Kong architectural styles across Central and Mong Kok buildings', () => {
    const centralStyles = new Set<number>();
    const mongKokStyles = new Set<number>();
    for (let i = 0; i < 24; i++) {
      centralStyles.add(pickHKBuildingStyle(242 + i * 18, 29 + i * 11, 20 + (i % 6) * 28, i, i & 3, 'hk'));
      mongKokStyles.add(pickHKBuildingStyle(1180 + i * 14, -4300 + i * 9, 14 + (i % 5) * 14, i, i & 3, 'hk'));
    }
    expect(centralStyles.size).toBeGreaterThanOrEqual(5);
    expect(mongKokStyles.size).toBeGreaterThanOrEqual(4);
    // Mong Kok should include authentic weathered Tong Lau (style 4)
    expect(mongKokStyles.has(4)).toBe(true);
    // Central should include curtain-wall glass (style 0) and granite bank towers (style 1)
    expect(centralStyles.has(0)).toBe(true);
    expect(centralStyles.has(1)).toBe(true);
  });
});

describe('HK3DTilesStreamer distance + LOD quality gating', () => {
  it('never marks skylineReady on coarse root tiles even if 10+ loaded', () => {
    const coarseTiles = Array.from({ length: 12 }, (_, idx) => ({
      distXZ: 40 + idx * 10,
      geometricError: 18.0,
      isLeaf: false,
      texturesDecoded: true,
    }));
    const res = evaluateHK3DTilesQuality(coarseTiles, 150, 2.0);
    expect(res.nearFineCount).toBe(0);
    expect(res.skylineReady).toBe(false);
  });

  it('rejects fine near tiles whose textures have not finished decoding', () => {
    const undecoded = [
      { distXZ: 60, geometricError: 0.8, isLeaf: true, texturesDecoded: false },
      { distXZ: 90, geometricError: 1.2, isLeaf: true, texturesDecoded: false },
      { distXZ: 110, geometricError: 1.5, isLeaf: false, texturesDecoded: false },
    ];
    const res = evaluateHK3DTilesQuality(undecoded, 150, 2.0);
    expect(res.nearFineCount).toBe(0);
    expect(res.skylineReady).toBe(false);
  });

  it('rejects fine tiles that are all far away (> 150m from player)', () => {
    const farOnly = Array.from({ length: 10 }, (_, idx) => ({
      distXZ: 220 + idx * 30,
      geometricError: 0.5,
      isLeaf: true,
      texturesDecoded: true,
    }));
    const res = evaluateHK3DTilesQuality(farOnly, 150, 2.0);
    expect(res.nearFineCount).toBe(0);
    expect(res.skylineReady).toBe(false);
  });

  it('activates skylineReady once near-field tiles (<= 150m) refine to fine LOD with decoded textures', () => {
    const refined = [
      { distXZ: 105, geometricError: 1.6, isLeaf: false, texturesDecoded: true },
      { distXZ: 135, geometricError: 0.0, isLeaf: true, texturesDecoded: true },
    ];
    const res = evaluateHK3DTilesQuality(refined, 150, 2.0);
    expect(res.nearFineCount).toBe(2);
    expect(res.skylineReady).toBe(true);
    expect(HK3DTilesStreamer.HYBRID_NEAR_RADIUS).toBe(90.0);
  });
});

describe('LandsDLandmarkStreamer per-building exclusion invariant', () => {
  it('never emits footprint exclusion rects during init() before GLBs finish loading', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        version: 1,
        attribution: 'HKSAR LandsD',
        stats: { count: 2, totalMB: 1 },
        landmarks: [
          {
            id: 'central_a',
            sheet: '11-SW-B',
            url: './hk-3d/central_a.glb',
            x: 250,
            z: 30,
            minX: 230,
            maxX: 270,
            minZ: 10,
            maxZ: 50,
            height: 80,
            kb: 120,
          },
          {
            id: 'central_b',
            sheet: '11-SW-B',
            url: './hk-3d/central_b.glb',
            x: 300,
            z: 40,
            minX: 280,
            maxX: 320,
            minZ: 20,
            maxZ: 60,
            height: 110,
            kb: 150,
          },
        ],
      }),
    })) as unknown as typeof fetch;

    try {
      const parent = new THREE.Group();
      const collisions = new CollisionWorld();
      const onExclusion = vi.fn();
      const streamer = new LandsDLandmarkStreamer(parent, collisions, onExclusion);
      await streamer.init();
      expect(streamer.getTotalCount()).toBe(2);
      expect(streamer.getLoadedCount()).toBe(0);
      expect(onExclusion).not.toHaveBeenCalled();
      streamer.dispose();
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

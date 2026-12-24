import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

interface ManifestEntry {
  url: string;
  scale?: number;
  credit?: string;
}

interface ModelManifest {
  version: number;
  models: Record<string, ManifestEntry>;
}

/**
 * Loads and caches Blender SubD sculpted .glb hero models once, then clones them
 * cleanly onto vehicle/protagonist roots while supporting instant procedural fallback
 * and guaranteed GPU memory disposal on region switches.
 */
export class AssetRegistry {
  private loader = new GLTFLoader();
  private manifest: ModelManifest = { version: 2, models: {} };
  private templateCache = new Map<string, Promise<THREE.Group | null>>();
  private readyPromise: Promise<void> | null = null;
  private creditLog: string[] = [];

  async init(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = (async () => {
      try {
        const res = await fetch('./models/manifest.json');
        if (res.ok) {
          this.manifest = (await res.json()) as ModelManifest;
        }
      } catch {
        // Offline or unit-test environment: gracefully fall back to procedural meshes
      }
    })();
    return this.readyPromise;
  }

  private loadTemplate(assetId: string): Promise<THREE.Group | null> {
    const cached = this.templateCache.get(assetId);
    if (cached) return cached;

    const p = (async (): Promise<THREE.Group | null> => {
      await this.init();
      const entry = this.manifest.models[assetId];
      if (!entry?.url) return null;

      return new Promise((resolve) => {
        this.loader.load(
          entry.url,
          (gltf) => {
            const root = gltf.scene;
            const s = entry.scale ?? 1;
            root.scale.setScalar(s);
            root.updateMatrixWorld(true);
            // Ground every GLB template cleanly so wheels/feet sit flush at Y = 0.000m (zero sinking!)
            const box = new THREE.Box3().setFromObject(root);
            if (Number.isFinite(box.min.y) && Math.abs(box.min.y) > 0.004) {
              root.position.y -= box.min.y;
            }
            root.traverse((child) => {
              if (child instanceof THREE.Mesh) {
                child.castShadow = true;
                child.receiveShadow = true;
                child.userData.sharedAsset = true;
                const mats = Array.isArray(child.material) ? child.material : [child.material];
                for (const m of mats) {
                  if (m instanceof THREE.MeshStandardMaterial) {
                    m.envMapIntensity = 1.65;
                  }
                }
              }
            });
            if (entry.credit && !this.creditLog.includes(entry.credit)) {
              this.creditLog.push(entry.credit);
            }
            resolve(root);
          },
          undefined,
          () => resolve(null)
        );
      });
    })();

    this.templateCache.set(assetId, p);
    return p;
  }

  /**
   * Asynchronously attaches a cached clone of the Blender SubD .glb model into targetGroup,
   * hiding fallback children cleanly once the high-poly mesh is ready.
   */
  attachGLBTo(
    assetId: string,
    targetGroup: THREE.Group,
    onApplied?: (glbRoot: THREE.Group) => void
  ): void {
    void this.loadTemplate(assetId).then((tpl) => {
      if (!tpl) return;
      // Hide procedural fallback meshes (keeping non-mesh helpers or explicit kept children)
      for (const child of targetGroup.children) {
        if (!child.userData.keepWithGLB) {
          child.visible = false;
        }
      }
      const clone = tpl.clone(true);
      clone.userData.isGLBModel = true;
      targetGroup.add(clone);
      onApplied?.(clone);
    });
  }

  getLoadedCredits(): string[] {
    return [...this.creditLog];
  }

  static disposeObject3D(root: THREE.Object3D): void {
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments || obj instanceof THREE.Points) {
        const ud = obj.userData;
        if (ud?.sharedAsset) return;
        if (obj.geometry && !ud?.sharedGeo) {
          obj.geometry.dispose();
        }
        if (!ud?.sharedMat) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m && typeof m.dispose === 'function') {
              m.dispose();
            }
          }
        }
      }
    });
  }
}

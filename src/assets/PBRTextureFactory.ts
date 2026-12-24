import * as THREE from 'three';

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  return [canvas, ctx];
}

function toTexture(
  canvas: HTMLCanvasElement,
  repeatX = 1,
  repeatY = 1,
  isColor = true
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 16;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

/**
 * Loads photorealistic 1024x1024 4-map PBR texture suites (Albedo + Normal + Roughness + Emissive)
 * from public/textures/, with instant fallback materials for offline/test environments,
 * plus crisp bilingual HK / Macau / Taiwan signage and wet-puddle environment tuning.
 */
export class PBRTextureFactory {
  private loader = new THREE.TextureLoader();
  private cache = new Map<string, THREE.MeshStandardMaterial>();
  private textures: THREE.Texture[] = [];
  private roadMaterials: THREE.MeshStandardMaterial[] = [];
  private nightEmissiveMaterials: Array<{
    mat: THREE.MeshStandardMaterial;
    dayIntensity: number;
    nightIntensity: number;
  }> = [];

  private trackTex(tex: THREE.Texture): THREE.Texture {
    this.textures.push(tex);
    return tex;
  }

  private loadPhotoTex(
    url: string,
    repeatX: number,
    repeatY: number,
    isColor: boolean
  ): THREE.Texture {
    const tex = this.loader.load(url);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = 16;
    if (isColor) {
      tex.colorSpace = THREE.SRGBColorSpace;
    }
    return this.trackTex(tex);
  }

  private canLoadRemoteTextures(): boolean {
    return typeof window !== 'undefined' && typeof Image !== 'undefined' && !window.navigator.userAgent.includes('jsdom');
  }

  getRoadMaterial(
    kind: 'hk_asphalt' | 'tw_asphalt' | 'macau_cobble' | 'tunnel_asphalt'
  ): THREE.MeshStandardMaterial {
    const key = `road_${kind}`;
    const existing = this.cache.get(key);
    if (existing) return existing;

    if (this.canLoadRemoteTextures()) {
      const suite = kind === 'macau_cobble' ? 'macau_cobble' : 'hk_wet_asphalt';
      const repX = kind === 'macau_cobble' ? 2 : 1;
      const repY = kind === 'macau_cobble' ? 14 : 12;

      const mat = new THREE.MeshPhysicalMaterial({
        map: this.loadPhotoTex(`./textures/${suite}_albedo.jpg`, repX, repY, true),
        normalMap: this.loadPhotoTex(`./textures/${suite}_normal.jpg`, repX, repY, false),
        normalScale: new THREE.Vector2(kind === 'macau_cobble' ? 1.45 : 1.05, kind === 'macau_cobble' ? 1.45 : 1.05),
        roughnessMap: this.loadPhotoTex(`./textures/${suite}_roughness.jpg`, repX, repY, false),
        roughness: kind === 'macau_cobble' ? 0.34 : 0.24,
        metalness: 0.14,
        clearcoat: kind === 'macau_cobble' ? 0.45 : 0.85,
        clearcoatRoughness: 0.12,
        envMapIntensity: 2.1,
      });

      this.cache.set(key, mat);
      this.roadMaterials.push(mat);
      return mat;
    }

    // Fallback for jsdom unit tests
    const mat = new THREE.MeshStandardMaterial({
      color: kind === 'macau_cobble' ? '#9e9788' : '#1b1f25',
      roughness: 0.35,
      metalness: 0.12,
    });
    this.cache.set(key, mat);
    this.roadMaterials.push(mat);
    return mat;
  }

  getSidewalkMaterial(): THREE.MeshStandardMaterial {
    const key = 'sidewalk_hk_brick';
    const existing = this.cache.get(key);
    if (existing) return existing;

    const [c, ctx] = makeCanvas(512, 512);
    ctx.fillStyle = '#4a5058';
    ctx.fillRect(0, 0, 512, 512);
    for (let y = 0; y < 512; y += 32) {
      const offset = (y / 32) % 2 === 0 ? 0 : 16;
      for (let x = -16; x < 512; x += 32) {
        const v = 70 + ((x * 13 + y * 7) % 18);
        ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
        ctx.fillRect(x + offset + 2, y + 2, 28, 28);
      }
    }

    const mat = new THREE.MeshStandardMaterial({
      map: this.trackTex(toTexture(c, 4, 4, true)),
      roughness: 0.42,
      metalness: 0.12,
    });
    this.cache.set(key, mat);
    this.roadMaterials.push(mat);
    return mat;
  }

  getFacadeMaterial(
    style:
      | 'hk_glass'
      | 'hk_tonglau'
      | 'hk_hblock'
      | 'hk_industrial'
      | 'macau_gold'
      | 'macau_colonial'
      | 'tw_tile'
      | 'tw_101'
  ): THREE.MeshStandardMaterial {
    const key = `facade_${style}`;
    const existing = this.cache.get(key);
    if (existing) return existing;

    if (this.canLoadRemoteTextures()) {
      let suite = 'hk_glass_facade';
      let tint = '#ffffff';
      let metalness = 0.78;
      let roughness = 0.2;
      let nightIntensity = 1.4;
      let repX = 1;
      let repY = 2;

      if (style === 'hk_glass' || style === 'tw_101') {
        suite = 'hk_glass_facade';
        tint = style === 'tw_101' ? '#bce8e0' : '#edf4ff';
        metalness = 0.58;
        roughness = 0.24;
        nightIntensity = 1.35;
        repY = 2;
      } else if (style === 'hk_tonglau') {
        suite = 'hk_tonglau_facade';
        tint = '#ffffff';
        metalness = 0.08;
        roughness = 0.78;
        nightIntensity = 1.15;
        repY = 2;
      } else if (style === 'hk_hblock') {
        suite = 'hk_hblock_facade';
        tint = '#f2f5f3';
        metalness = 0.08;
        roughness = 0.76;
        nightIntensity = 1.15;
        repY = 2;
      } else if (style === 'hk_industrial') {
        suite = 'hk_commercial_facade';
        tint = '#e4ebf5';
        metalness = 0.42;
        roughness = 0.36;
        nightIntensity = 1.45;
        repY = 2;
      } else if (style === 'macau_gold') {
        suite = 'macau_gold_facade';
        tint = '#ffe8b8';
        metalness = 0.86;
        roughness = 0.22;
        nightIntensity = 1.85;
        repY = 2;
      } else if (style === 'macau_colonial') {
        suite = 'macau_gold_facade';
        tint = '#f2deb0';
        metalness = 0.18;
        roughness = 0.65;
        nightIntensity = 1.05;
        repY = 1;
      } else {
        suite = 'tw_tile_facade';
        tint = '#ffffff';
        metalness = 0.14;
        roughness = 0.68;
        nightIntensity = 1.15;
        repY = 2;
      }

      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(tint),
        map: this.loadPhotoTex(`./textures/${suite}_albedo.jpg`, repX, repY, true),
        normalMap: this.loadPhotoTex(`./textures/${suite}_normal.jpg`, repX, repY, false),
        normalScale: new THREE.Vector2(1.15, 1.15),
        roughnessMap: this.loadPhotoTex(`./textures/${suite}_roughness.jpg`, repX, repY, false),
        emissiveMap: this.loadPhotoTex(`./textures/${suite}_emissive.jpg`, repX, repY, true),
        emissive: new THREE.Color('#ffffff'),
        emissiveIntensity: nightIntensity,
        roughness,
        metalness,
        envMapIntensity: 1.5,
      });

      this.cache.set(key, mat);
      this.nightEmissiveMaterials.push({
        mat,
        dayIntensity: 0.2,
        nightIntensity,
      });
      return mat;
    }

    const mat = new THREE.MeshStandardMaterial({ color: '#455264', roughness: 0.6 });
    this.cache.set(key, mat);
    return mat;
  }

  getContainerMaterial(colorHex: string): THREE.MeshStandardMaterial {
    const key = `container_${colorHex}`;
    const existing = this.cache.get(key);
    if (existing) return existing;

    const [albedoC, aCtx] = makeCanvas(512, 256);
    const [bumpC, bCtx] = makeCanvas(512, 256);
    aCtx.fillStyle = colorHex;
    aCtx.fillRect(0, 0, 512, 256);
    bCtx.fillStyle = '#808080';
    bCtx.fillRect(0, 0, 512, 256);

    for (let x = 0; x < 512; x += 16) {
      aCtx.fillStyle = 'rgba(0,0,0,0.28)';
      aCtx.fillRect(x, 0, 6, 256);
      aCtx.fillStyle = 'rgba(255,255,255,0.14)';
      aCtx.fillRect(x + 6, 0, 4, 256);
      bCtx.fillStyle = '#222222';
      bCtx.fillRect(x, 0, 6, 256);
      bCtx.fillStyle = '#e0e0e0';
      bCtx.fillRect(x + 6, 0, 6, 256);
    }

    const mat = new THREE.MeshStandardMaterial({
      map: this.trackTex(toTexture(albedoC, 1, 1, true)),
      bumpMap: this.trackTex(toTexture(bumpC, 1, 1, false)),
      bumpScale: 0.16,
      roughness: 0.48,
      metalness: 0.58,
    });
    this.cache.set(key, mat);
    return mat;
  }

  createSignMaterial(
    zhText: string,
    subText: string,
    palette: 'hk_highway' | 'neon_red' | 'neon_cyan' | 'neon_gold' | 'tw_highway' | 'macau_tile'
  ): THREE.MeshStandardMaterial {
    const key = `sign_${palette}_${zhText}_${subText}`;
    const existing = this.cache.get(key);
    if (existing) return existing;

    const [c, ctx] = makeCanvas(512, 192);
    let bg = '#0b4ea2';
    let border = '#ffffff';
    let textColor = '#ffffff';
    let emissiveColor = '#000000';
    let emissiveIntensity = 0.35;

    if (palette === 'neon_red') {
      bg = '#1a060d';
      border = '#ff3864';
      textColor = '#ff7294';
      emissiveColor = '#ff285a';
      emissiveIntensity = 2.6;
    } else if (palette === 'neon_cyan') {
      bg = '#051a24';
      border = '#29e3ff';
      textColor = '#98f6ff';
      emissiveColor = '#14d5f5';
      emissiveIntensity = 2.5;
    } else if (palette === 'neon_gold') {
      bg = '#221506';
      border = '#ffd048';
      textColor = '#ffea9e';
      emissiveColor = '#f5a623';
      emissiveIntensity = 2.4;
    } else if (palette === 'tw_highway') {
      bg = '#0a7b48';
      border = '#ffffff';
      textColor = '#ffffff';
      emissiveColor = '#0a7b48';
      emissiveIntensity = 0.45;
    } else if (palette === 'macau_tile') {
      bg = '#f3efe6';
      border = '#1d4d8f';
      textColor = '#183f78';
      emissiveColor = '#ffffff';
      emissiveIntensity = 0.32;
    } else {
      emissiveColor = '#0b4ea2';
      emissiveIntensity = 0.45;
    }

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 192);
    ctx.strokeStyle = border;
    ctx.lineWidth = 10;
    ctx.strokeRect(10, 10, 492, 172);
    if (palette.startsWith('neon_')) {
      ctx.shadowColor = border;
      ctx.shadowBlur = 18;
    }

    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 68px "Noto Sans TC", sans-serif';
    ctx.fillText(zhText, 256, subText ? 74 : 96, 460);
    if (subText) {
      ctx.font = '700 30px "JetBrains Mono", "Noto Sans TC", sans-serif';
      ctx.fillText(subText, 256, 138, 460);
    }

    const tex = this.trackTex(toTexture(c, 1, 1, true));
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      emissiveMap: tex,
      emissive: new THREE.Color(emissiveColor),
      emissiveIntensity,
      roughness: 0.25,
      metalness: 0.3,
    });
    this.cache.set(key, mat);
    if (palette.startsWith('neon_')) {
      this.nightEmissiveMaterials.push({
        mat,
        dayIntensity: 0.75,
        nightIntensity: emissiveIntensity,
      });
    }
    return mat;
  }

  /**
   * Generates a soft radial contact shadow texture for grounding cars & characters on the road.
   */
  createContactShadowMaterial(): THREE.MeshBasicMaterial {
    const key = 'contact_shadow_blob';
    const existing = this.cache.get(key) as unknown as THREE.MeshBasicMaterial | undefined;
    if (existing) return existing;

    const [c, ctx] = makeCanvas(128, 128);
    const g = ctx.createRadialGradient(64, 64, 14, 64, 64, 62);
    g.addColorStop(0, 'rgba(0,0,0,0.82)');
    g.addColorStop(0.55, 'rgba(0,0,0,0.45)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);

    const tex = this.trackTex(toTexture(c, 1, 1, false));
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      opacity: 0.85,
    });
    this.cache.set(key, mat as unknown as THREE.MeshStandardMaterial);
    return mat;
  }

  applyEnvironmentTuning(roadRoughness: number, wetReflectionStrength: number, nightFactor: number): void {
    for (const mat of this.roadMaterials) {
      mat.roughness = roadRoughness;
      mat.envMapIntensity = wetReflectionStrength;
    }
    for (const entry of this.nightEmissiveMaterials) {
      entry.mat.emissiveIntensity =
        entry.dayIntensity + (entry.nightIntensity - entry.dayIntensity) * nightFactor;
    }
  }

  disposeAll(): void {
    for (const mat of this.cache.values()) mat.dispose();
    for (const tex of this.textures) tex.dispose();
    this.cache.clear();
    this.textures = [];
    this.roadMaterials = [];
    this.nightEmissiveMaterials = [];
  }
}

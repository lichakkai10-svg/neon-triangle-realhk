import * as THREE from 'three';
import type { GridTheme } from '../world/RealHKGridStreamer';

export interface FacadeAtlasSuite {
  albedoMap: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

/**
 * Deterministic architectural archetype picker (0..7) based on district location,
 * building height, and building hash so neighbouring Hong Kong buildings show
 * authentic architectural diversity instead of repeating identical wallpaper.
 *
 * Style IDs (4x2 Atlas):
 *  0: Central Curtain-Wall Glass Tower (IFC / Exchange Sq / Cheung Kong style)
 *  1: Prestige Granite & Bronze-Glass Bank Tower (Central / Admiralty)
 *  2: Modern Silver-Alucobond & Teal Ribbon Tower (Pacific Place / Harbour City)
 *  3: Classic HK Ginza-Style Mid-Rise Commercial Block (Wan Chai / CWB / TST)
 *  4: Authentic Weathered HK Tong Lau (Mong Kok / SSP / YMT / Sheung Wan)
 *  5: HK Private Residential Pencil Tower / Estate (Bay-Window Ceramic Tile)
 *  6: HK Public Housing Harmony / Slab Block
 *  7: HK Civic Modernist Concrete & Industrial Flatted Factory
 */
export function pickHKBuildingStyle(
  x: number,
  z: number,
  height: number,
  bldgIndex: number,
  rawStyle: number,
  theme: GridTheme
): number {
  const hash = Math.abs((bldgIndex * 2654435761 + Math.round(x * 3.1) * 97 + Math.round(z * 3.1) * 193 + rawStyle * 31) | 0);

  if (theme === 'macau') {
    if (height >= 60) return [0, 1, 2, 5][hash % 4];
    if (height >= 24) return [1, 3, 5, 4][hash % 4];
    return [4, 3, 1, 6][hash % 4];
  }

  if (theme === 'taiwan') {
    if (height >= 65) return [0, 2, 1, 5][hash % 4];
    if (height >= 26) return [3, 5, 2, 1][hash % 4];
    return [4, 3, 5, 7][hash % 4];
  }

  // Hong Kong district-aware archetype weighting
  const inCentralAdmiralty = x >= -650 && x <= 1450 && z >= -450 && z <= 750;
  const inWanChaiCWB = x > 1450 && x <= 3800 && z >= -450 && z <= 900;
  const inTstHarbour = x >= 600 && x <= 2600 && z >= -2600 && z < -900;
  const inMongKokSSP = x >= 400 && x <= 2400 && z >= -6200 && z < -2600;
  const inIndustrialHub = (x < -1200 && z < -3000) || (x > 4800 && z < -2000);

  if (inCentralAdmiralty) {
    if (height >= 72) return [0, 1, 2, 0, 1, 5][hash % 6];
    if (height >= 28) return [1, 2, 3, 0, 7, 5][hash % 6];
    return [1, 7, 3, 2, 4][hash % 5];
  }

  if (inTstHarbour || inWanChaiCWB) {
    if (height >= 68) return [0, 2, 1, 5, 3][hash % 5];
    if (height >= 26) return [3, 5, 2, 1, 4][hash % 5];
    return [3, 4, 5, 7, 1][hash % 5];
  }

  if (inMongKokSSP) {
    if (height >= 65) return [5, 2, 3, 0, 6][hash % 5];
    if (height >= 26) return [4, 3, 5, 6, 4][hash % 5];
    return [4, 3, 4, 5, 7][hash % 5];
  }

  if (inIndustrialHub) {
    if (height >= 55) return [6, 5, 7, 2][hash % 4];
    return [7, 6, 7, 3, 5][hash % 5];
  }

  // General HK fallback weighted by height
  if (height >= 70) return [0, 5, 2, 1, 6][hash % 5];
  if (height >= 28) return [5, 3, 6, 1, 4, 2][hash % 6];
  return [4, 3, 6, 7, 5][hash % 5];
}

function makeCanvas2D(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D context unavailable');
  return [c, ctx];
}

/**
 * Draws crisp tangent-space normal bevel rectangle into normal canvas:
 * recessed window cavity (inset = true) or raised ledge/pier (inset = false).
 */
function drawNormalRect(
  nCtx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  bevel: number,
  inset: boolean
): void {
  const topCol = inset ? 'rgb(128, 72, 232)' : 'rgb(128, 188, 232)';
  const botCol = inset ? 'rgb(128, 188, 232)' : 'rgb(128, 72, 232)';
  const leftCol = inset ? 'rgb(184, 128, 232)' : 'rgb(72, 128, 232)';
  const rightCol = inset ? 'rgb(72, 128, 232)' : 'rgb(184, 128, 232)';

  nCtx.fillStyle = topCol;
  nCtx.fillRect(x, y, w, bevel);
  nCtx.fillStyle = botCol;
  nCtx.fillRect(x, y + h - bevel, w, bevel);
  nCtx.fillStyle = leftCol;
  nCtx.fillRect(x, y, bevel, h);
  nCtx.fillStyle = rightCol;
  nCtx.fillRect(x + w - bevel, y, bevel, h);
}

/**
 * Builds a crisp 2048x1024 (4 cols x 2 rows = 8 distinct 512x512 tiles) orthographic PBR
 * facade atlas with synchronized Albedo, Normal, Roughness, and Emissive window-mask maps.
 */
export function buildHKFacadeAtlas(theme: GridTheme, maxAniso = 8): FacadeAtlasSuite | null {
  if (typeof document === 'undefined') return null;

  const CELL = 512;
  const COLS = 4;
  const ROWS = 2;
  const W = CELL * COLS;
  const H = CELL * ROWS;

  const [aCanvas, aCtx] = makeCanvas2D(W, H);
  const [nCanvas, nCtx] = makeCanvas2D(W, H);
  const [rCanvas, rCtx] = makeCanvas2D(W, H);
  const [eCanvas, eCtx] = makeCanvas2D(W, H);

  // Neutral initial fills
  aCtx.fillStyle = '#3a4048';
  aCtx.fillRect(0, 0, W, H);
  nCtx.fillStyle = 'rgb(128, 128, 255)';
  nCtx.fillRect(0, 0, W, H);
  rCtx.fillStyle = 'rgb(215, 215, 215)';
  rCtx.fillRect(0, 0, W, H);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, W, H);

  // Deterministic pseudo-random helper
  const hash = (s: number): number => {
    const v = Math.sin(s * 12.9898 + 78.233) * 43758.5453;
    return v - Math.floor(v);
  };

  const drawTile = (
    idx: number,
    fn: (ox: number, oy: number) => void
  ): void => {
    const col = idx % COLS;
    const row = Math.floor(idx / COLS);
    const ox = col * CELL;
    const oy = row * CELL;
    aCtx.save();
    nCtx.save();
    rCtx.save();
    eCtx.save();
    aCtx.beginPath();
    aCtx.rect(ox, oy, CELL, CELL);
    aCtx.clip();
    nCtx.beginPath();
    nCtx.rect(ox, oy, CELL, CELL);
    nCtx.clip();
    rCtx.beginPath();
    rCtx.rect(ox, oy, CELL, CELL);
    rCtx.clip();
    eCtx.beginPath();
    eCtx.rect(ox, oy, CELL, CELL);
    eCtx.clip();
    fn(ox, oy);
    aCtx.restore();
    nCtx.restore();
    rCtx.restore();
    eCtx.restore();
  };

  // --- STYLE 0: Central Curtain-Wall Glass Tower (IFC / Cheung Kong / Exchange Sq) ---
  drawTile(0, (ox, oy) => {
    const floors = 5;
    const bays = 8;
    const fh = CELL / floors;
    const bw = CELL / bays;

    aCtx.fillStyle = theme === 'macau' ? '#24221d' : '#182433';
    aCtx.fillRect(ox, oy, CELL, CELL);
    rCtx.fillStyle = 'rgb(52, 52, 52)'; // glossy glass curtain wall
    rCtx.fillRect(ox, oy, CELL, CELL);

    for (let f = 0; f < floors; f++) {
      const fy = oy + f * fh;
      // Spandrel metallic slab band
      aCtx.fillStyle = theme === 'macau' ? '#584b36' : '#2a394c';
      aCtx.fillRect(ox, fy, CELL, fh * 0.28);
      rCtx.fillStyle = 'rgb(115, 115, 115)';
      rCtx.fillRect(ox, fy, CELL, fh * 0.28);
      drawNormalRect(nCtx, ox, fy, CELL, fh * 0.28, 3, false);

      // Subtle architectural silver horizontal trim
      aCtx.fillStyle = theme === 'macau' ? '#a68d5c' : '#6f8298';
      aCtx.fillRect(ox, fy + fh * 0.26, CELL, 3);

      for (let b = 0; b < bays; b++) {
        const bx = ox + b * bw;
        const wy = fy + fh * 0.30;
        const wh = fh * 0.66;
        const wx = bx + 4;
        const ww = bw - 8;

        // Subtle glass panel reflection gradient
        const g = aCtx.createLinearGradient(wx, wy, wx, wy + wh);
        g.addColorStop(0, theme === 'macau' ? '#2d2820' : '#1d3247');
        g.addColorStop(0.55, theme === 'macau' ? '#1c1a16' : '#132030');
        g.addColorStop(1, theme === 'macau' ? '#28241d' : '#1b2b3d');
        aCtx.fillStyle = g;
        aCtx.fillRect(wx, wy, ww, wh);

        // Interior office ceiling louver strips (visible when lit at night via emissive map)
        const rVal = hash(f * 17 + b * 31 + 1);
        const blindDrop = rVal > 0.65 ? wh * 0.36 : 0;
        if (blindDrop > 0) {
          aCtx.fillStyle = 'rgba(130, 148, 168, 0.22)';
          aCtx.fillRect(wx + 2, wy + 2, ww - 4, blindDrop);
        }

        // Emissive window mask (per-building shader modulates occupancy & temperature)
        eCtx.fillStyle = rVal > 0.72 ? '#cbe0ff' : '#ffdfad';
        eCtx.fillRect(wx + 3, wy + 4 + blindDrop, ww - 6, wh - 8 - blindDrop);
        // Ceiling fluorescent strip lines inside office
        eCtx.fillStyle = 'rgba(0,0,0,0.38)';
        eCtx.fillRect(wx + 3, wy + wh * 0.56, ww - 6, 4);

        drawNormalRect(nCtx, wx, wy, ww, wh, 2, true);
      }

      // Vertical brushed aluminum mullions
      for (let b = 0; b <= bays; b++) {
        const mx = ox + b * bw - 3;
        aCtx.fillStyle = theme === 'macau' ? '#8c7852' : '#58697c';
        aCtx.fillRect(mx, oy, 6, CELL);
        rCtx.fillStyle = 'rgb(108, 108, 108)';
        rCtx.fillRect(mx, oy, 6, CELL);
      }
    }
  });

  // --- STYLE 1: Prestige Granite & Bronze-Glass Bank Tower (Central / Admiralty) ---
  drawTile(1, (ox, oy) => {
    const floors = 5;
    const bays = 6;
    const fh = CELL / floors;
    const bw = CELL / bays;

    aCtx.fillStyle = theme === 'macau' ? '#a6947a' : '#858078';
    aCtx.fillRect(ox, oy, CELL, CELL);
    rCtx.fillStyle = 'rgb(205, 205, 205)'; // matte honed granite
    rCtx.fillRect(ox, oy, CELL, CELL);

    // Ashlar stone joint grid
    aCtx.strokeStyle = 'rgba(30, 28, 25, 0.28)';
    aCtx.lineWidth = 1.5;
    for (let y = 0; y < CELL; y += 26) {
      aCtx.beginPath();
      aCtx.moveTo(ox, oy + y);
      aCtx.lineTo(ox + CELL, oy + y);
      aCtx.stroke();
    }

    for (let f = 0; f < floors; f++) {
      const fy = oy + f * fh;
      // Horizontal stone cornice band
      aCtx.fillStyle = '#979188';
      aCtx.fillRect(ox, fy, CELL, fh * 0.34);
      aCtx.fillStyle = '#5d5852';
      aCtx.fillRect(ox, fy + fh * 0.34, CELL, 4);
      drawNormalRect(nCtx, ox, fy, CELL, fh * 0.34, 4, false);

      for (let b = 0; b < bays; b++) {
        const bx = ox + b * bw;
        const wx = bx + 11;
        const ww = bw - 22;
        const wy = fy + fh * 0.39;
        const wh = fh * 0.54;

        // Recessed bronze glass
        aCtx.fillStyle = '#202226';
        aCtx.fillRect(wx, wy, ww, wh);
        rCtx.fillStyle = 'rgb(58, 58, 58)';
        rCtx.fillRect(wx, wy, ww, wh);
        drawNormalRect(nCtx, wx, wy, ww, wh, 4, true);

        // Center transom bar
        aCtx.fillStyle = '#474542';
        aCtx.fillRect(wx + ww * 0.5 - 2, wy, 4, wh);

        const rVal = hash(f * 23 + b * 11 + 2);
        eCtx.fillStyle = rVal > 0.78 ? '#dce9ff' : '#ffd89a';
        eCtx.fillRect(wx + 4, wy + 5, ww * 0.5 - 6, wh - 10);
        eCtx.fillRect(wx + ww * 0.5 + 3, wy + 5, ww * 0.5 - 7, wh - 10);
      }
    }
  });

  // --- STYLE 2: Modern Silver-Alucobond & Teal Ribbon Tower ---
  drawTile(2, (ox, oy) => {
    const floors = 5;
    const bays = 8;
    const fh = CELL / floors;
    const bw = CELL / bays;

    aCtx.fillStyle = '#8d96a2';
    aCtx.fillRect(ox, oy, CELL, CELL);
    rCtx.fillStyle = 'rgb(120, 120, 120)'; // brushed aluminum cladding
    rCtx.fillRect(ox, oy, CELL, CELL);

    for (let f = 0; f < floors; f++) {
      const fy = oy + f * fh;
      // Brushed metal horizontal spandrel with seam lines
      const sg = aCtx.createLinearGradient(ox, fy, ox, fy + fh * 0.38);
      sg.addColorStop(0, '#a3acb7');
      sg.addColorStop(0.5, '#86909c');
      sg.addColorStop(1, '#6f7986');
      aCtx.fillStyle = sg;
      aCtx.fillRect(ox, fy, CELL, fh * 0.38);
      drawNormalRect(nCtx, ox, fy, CELL, fh * 0.38, 3, false);

      // Continuous dark teal ribbon window band
      const wy = fy + fh * 0.40;
      const wh = fh * 0.56;
      aCtx.fillStyle = '#142b35';
      aCtx.fillRect(ox, wy, CELL, wh);
      rCtx.fillStyle = 'rgb(46, 46, 46)';
      rCtx.fillRect(ox, wy, CELL, wh);

      // Thin horizontal metallic sun-louvre fin
      aCtx.fillStyle = '#5c6a76';
      aCtx.fillRect(ox, wy + wh * 0.25, CELL, 3);

      for (let b = 0; b < bays; b++) {
        const bx = ox + b * bw;
        aCtx.fillStyle = '#334550';
        aCtx.fillRect(bx, wy, 4, wh);
        const rVal = hash(f * 13 + b * 29 + 3);
        eCtx.fillStyle = rVal > 0.5 ? '#d4ecff' : '#ffdfb2';
        eCtx.fillRect(bx + 6, wy + 5, bw - 10, wh - 10);
      }
    }
  });

  // --- STYLE 3: Classic HK Ginza-Style Mid-Rise Commercial Block (Wan Chai / CWB / TST) ---
  drawTile(3, (ox, oy) => {
    const floors = 5;
    const bays = 6;
    const fh = CELL / floors;
    const bw = CELL / bays;

    aCtx.fillStyle = '#9e9b93';
    aCtx.fillRect(ox, oy, CELL, CELL);
    rCtx.fillStyle = 'rgb(198, 198, 198)';
    rCtx.fillRect(ox, oy, CELL, CELL);

    // Subtle ceramic facade tile grid
    aCtx.strokeStyle = 'rgba(40, 42, 46, 0.16)';
    aCtx.lineWidth = 1;
    for (let x = 0; x < CELL; x += 16) {
      aCtx.beginPath();
      aCtx.moveTo(ox + x, oy);
      aCtx.lineTo(ox + x, oy + CELL);
      aCtx.stroke();
    }
    for (let y = 0; y < CELL; y += 16) {
      aCtx.beginPath();
      aCtx.moveTo(ox, oy + y);
      aCtx.lineTo(ox + CELL, oy + y);
      aCtx.stroke();
    }

    for (let f = 0; f < floors; f++) {
      const fy = oy + f * fh;
      // Floor concrete ledge shadow
      aCtx.fillStyle = 'rgba(30, 32, 36, 0.35)';
      aCtx.fillRect(ox, fy + fh - 6, CELL, 6);

      for (let b = 0; b < bays; b++) {
        const bx = ox + b * bw;
        const wx = bx + 9;
        const ww = bw - 18;
        const wy = fy + 18;
        const wh = fh - 34;

        aCtx.fillStyle = '#1f252c';
        aCtx.fillRect(wx, wy, ww, wh);
        rCtx.fillStyle = 'rgb(65, 65, 65)';
        rCtx.fillRect(wx, wy, ww, wh);
        drawNormalRect(nCtx, wx, wy, ww, wh, 3, true);

        // Aluminum window frames
        aCtx.strokeStyle = '#6c727a';
        aCtx.lineWidth = 3;
        aCtx.strokeRect(wx + 1, wy + 1, ww - 2, wh - 2);
        aCtx.beginPath();
        aCtx.moveTo(wx + ww * 0.5, wy);
        aCtx.lineTo(wx + ww * 0.5, wy + wh);
        aCtx.stroke();

        // Recessed louvered AC vent under every 2nd window
        if ((f + b) % 2 === 0) {
          aCtx.fillStyle = '#4e5258';
          aCtx.fillRect(wx + 4, wy + wh + 3, ww * 0.45, 10);
        }

        const rVal = hash(f * 37 + b * 19 + 4);
        eCtx.fillStyle = rVal > 0.65 ? '#e4f0ff' : '#ffd592';
        eCtx.fillRect(wx + 4, wy + 4, ww - 8, wh - 8);
      }
    }
  });

  // --- STYLE 4: Authentic Weathered HK Tong Lau (唐樓 - Mong Kok / SSP / Wan Chai) ---
  drawTile(4, (ox, oy) => {
    const floors = 5;
    const bays = 6;
    const fh = CELL / floors;
    const bw = CELL / bays;

    // Authentic muted weathered Hong Kong concrete/stucco (warm grey-stone, zero garish blue!)
    aCtx.fillStyle = theme === 'macau' ? '#9c8f78' : '#7b7870';
    aCtx.fillRect(ox, oy, CELL, CELL);
    rCtx.fillStyle = 'rgb(235, 235, 235)'; // very matte weathered plaster
    rCtx.fillRect(ox, oy, CELL, CELL);

    // Subtle vertical tropical rain weathering streaks
    for (let i = 0; i < 64; i++) {
      const sx = ox + hash(i * 7.1) * CELL;
      const sy = oy + hash(i * 13.7) * CELL;
      const sh = 35 + hash(i * 19.3) * 90;
      aCtx.fillStyle = i % 2 === 0 ? 'rgba(26, 28, 26, 0.14)' : 'rgba(220, 214, 200, 0.08)';
      aCtx.fillRect(sx, sy, 3 + (i % 4), sh);
    }

    for (let f = 0; f < floors; f++) {
      const fy = oy + f * fh;
      // Projecting concrete canopy/balcony slab ledge
      aCtx.fillStyle = '#605d56';
      aCtx.fillRect(ox, fy + 2, CELL, 10);
      aCtx.fillStyle = 'rgba(18, 18, 18, 0.42)';
      aCtx.fillRect(ox, fy + 12, CELL, 7);
      drawNormalRect(nCtx, ox, fy + 2, CELL, 10, 3, false);

      for (let b = 0; b < bays; b++) {
        const bx = ox + b * bw;
        const wx = bx + 10;
        const ww = bw - 20;
        const wy = fy + 24;
        const wh = fh - 34;

        // Deep shaded residential window recess
        aCtx.fillStyle = '#1d1e20';
        aCtx.fillRect(wx, wy, ww, wh);
        rCtx.fillStyle = 'rgb(75, 75, 75)';
        rCtx.fillRect(wx, wy, ww, wh);
        drawNormalRect(nCtx, wx, wy, ww, wh, 4, true);

        // Classic HK steel-frame multi-pane casement grille (鐵窗)
        aCtx.strokeStyle = '#4e5255';
        aCtx.lineWidth = 2;
        aCtx.strokeRect(wx + 2, wy + 2, ww - 4, wh - 4);
        aCtx.beginPath();
        aCtx.moveTo(wx + ww * 0.5, wy);
        aCtx.lineTo(wx + ww * 0.5, wy + wh);
        aCtx.moveTo(wx, wy + wh * 0.35);
        aCtx.lineTo(wx + ww, wy + wh * 0.35);
        aCtx.moveTo(wx, wy + wh * 0.7);
        aCtx.lineTo(wx + ww, wy + wh * 0.7);
        aCtx.stroke();

        // Iconic HK window-mounted AC box tucked into lower corner of ~60% of windows
        const acRoll = hash(f * 41 + b * 23 + 5);
        if (acRoll > 0.38) {
          const acW = Math.round(ww * 0.38);
          const acH = Math.round(wh * 0.28);
          const acX = acRoll > 0.7 ? wx + ww - acW - 2 : wx + 2;
          const acY = wy + wh - acH - 2;
          aCtx.fillStyle = '#9ea29e';
          aCtx.fillRect(acX, acY, acW, acH);
          aCtx.fillStyle = '#3c4044';
          aCtx.fillRect(acX + 3, acY + 3, acW - 6, acH - 6);
          drawNormalRect(nCtx, acX, acY, acW, acH, 2, false);
        }

        // Warm domestic interior glow
        eCtx.fillStyle = acRoll > 0.78 ? '#d6e6ff' : '#ffcf86';
        eCtx.fillRect(wx + 4, wy + 4, ww - 8, wh - 16);
      }
    }
  });

  // --- STYLE 5: HK Private Residential Pencil Tower / Estate (Bay-Window Ceramic Tile) ---
  drawTile(5, (ox, oy) => {
    const floors = 5;
    const bays = 6;
    const fh = CELL / floors;
    const bw = CELL / bays;

    aCtx.fillStyle = '#aba396';
    aCtx.fillRect(ox, oy, CELL, CELL);
    rCtx.fillStyle = 'rgb(185, 185, 185)'; // glazed mosaic tiles
    rCtx.fillRect(ox, oy, CELL, CELL);

    // Fine ceramic mosaic tile joints
    aCtx.strokeStyle = 'rgba(55, 50, 44, 0.14)';
    aCtx.lineWidth = 1;
    for (let y = 0; y < CELL; y += 12) {
      aCtx.beginPath();
      aCtx.moveTo(ox, oy + y);
      aCtx.lineTo(ox + CELL, oy + y);
      aCtx.stroke();
    }

    for (let f = 0; f < floors; f++) {
      const fy = oy + f * fh;
      // Subtle vertical residential accent stripe between apartment stacks
      aCtx.fillStyle = '#8b8378';
      aCtx.fillRect(ox + CELL * 0.5 - 6, fy, 12, fh);

      for (let b = 0; b < bays; b++) {
        const bx = ox + b * bw;
        const wx = bx + 8;
        const ww = bw - 16;
        const wy = fy + 16;
        const wh = fh - 34;

        // Iconic HK projecting bay window concrete sill (窗台)
        aCtx.fillStyle = '#c4bdb0';
        aCtx.fillRect(wx - 3, wy + wh, ww + 6, 9);
        aCtx.fillStyle = 'rgba(20, 22, 26, 0.38)';
        aCtx.fillRect(wx - 3, wy + wh + 9, ww + 6, 5);
        drawNormalRect(nCtx, wx - 3, wy + wh, ww + 6, 9, 2, false);

        aCtx.fillStyle = '#20262e';
        aCtx.fillRect(wx, wy, ww, wh);
        rCtx.fillStyle = 'rgb(56, 56, 56)';
        rCtx.fillRect(wx, wy, ww, wh);
        drawNormalRect(nCtx, wx, wy, ww, wh, 3, true);

        // 3-panel bay window mullions
        aCtx.fillStyle = '#5e646c';
        aCtx.fillRect(wx + ww * 0.33, wy, 2.5, wh);
        aCtx.fillRect(wx + ww * 0.67, wy, 2.5, wh);

        const rVal = hash(f * 29 + b * 43 + 6);
        eCtx.fillStyle = rVal > 0.72 ? '#e2efff' : '#ffd28e';
        eCtx.fillRect(wx + 3, wy + 4, ww - 6, wh - 8);
      }
    }
  });

  // --- STYLE 6: HK Public Housing Harmony / Slab Block (公屋) ---
  drawTile(6, (ox, oy) => {
    const floors = 5;
    const bays = 8;
    const fh = CELL / floors;
    const bw = CELL / bays;

    aCtx.fillStyle = '#9a9a94';
    aCtx.fillRect(ox, oy, CELL, CELL);
    rCtx.fillStyle = 'rgb(225, 225, 225)';
    rCtx.fillRect(ox, oy, CELL, CELL);

    for (let f = 0; f < floors; f++) {
      const fy = oy + f * fh;
      // Painted concrete corridor/parapet band
      aCtx.fillStyle = f % 2 === 0 ? '#a8a69e' : '#8f918c';
      aCtx.fillRect(ox, fy, CELL, fh * 0.36);
      drawNormalRect(nCtx, ox, fy, CELL, fh * 0.36, 3, false);

      // Horizontal public-estate corridor ventilation grille
      aCtx.fillStyle = '#5a5d60';
      aCtx.fillRect(ox, fy + fh * 0.36, CELL, 6);

      for (let b = 0; b < bays; b++) {
        const bx = ox + b * bw;
        const wx = bx + 6;
        const ww = bw - 12;
        const wy = fy + fh * 0.44;
        const wh = fh * 0.48;

        aCtx.fillStyle = '#22262b';
        aCtx.fillRect(wx, wy, ww, wh);
        rCtx.fillStyle = 'rgb(76, 76, 76)';
        rCtx.fillRect(wx, wy, ww, wh);
        drawNormalRect(nCtx, wx, wy, ww, wh, 3, true);

        // White/grey estate window grille bars
        aCtx.fillStyle = '#7c8084';
        aCtx.fillRect(wx + ww * 0.5 - 1, wy, 2, wh);
        aCtx.fillRect(wx, wy + wh * 0.5 - 1, ww, 2);

        const rVal = hash(f * 19 + b * 37 + 7);
        eCtx.fillStyle = rVal > 0.58 ? '#e2f0ff' : '#ffd898';
        eCtx.fillRect(wx + 3, wy + 3, ww - 6, wh - 6);
      }
    }
  });

  // --- STYLE 7: HK Civic Modernist Concrete & Flatted Industrial Building (工廈 / 大會堂) ---
  drawTile(7, (ox, oy) => {
    const floors = 5;
    const bays = 6;
    const fh = CELL / floors;
    const bw = CELL / bays;

    aCtx.fillStyle = '#6f7378';
    aCtx.fillRect(ox, oy, CELL, CELL);
    rCtx.fillStyle = 'rgb(230, 230, 230)';
    rCtx.fillRect(ox, oy, CELL, CELL);

    for (let f = 0; f < floors; f++) {
      const fy = oy + f * fh;
      // Heavy architectural concrete slab beam
      aCtx.fillStyle = '#7e8288';
      aCtx.fillRect(ox, fy, CELL, fh * 0.42);
      aCtx.fillStyle = '#4e5258';
      aCtx.fillRect(ox, fy + fh * 0.42, CELL, 5);
      drawNormalRect(nCtx, ox, fy, CELL, fh * 0.42, 4, false);

      // Continuous strip industrial/civic ribbon windows
      const wy = fy + fh * 0.47;
      const wh = fh * 0.48;
      aCtx.fillStyle = '#1b2229';
      aCtx.fillRect(ox, wy, CELL, wh);
      rCtx.fillStyle = 'rgb(64, 64, 64)';
      rCtx.fillRect(ox, wy, CELL, wh);

      for (let b = 0; b < bays; b++) {
        const bx = ox + b * bw;
        // Concrete structural pier every 2 bays
        if (b % 2 === 0) {
          aCtx.fillStyle = '#777b80';
          aCtx.fillRect(bx, fy, 12, fh);
          rCtx.fillStyle = 'rgb(225, 225, 225)';
          rCtx.fillRect(bx, fy, 12, fh);
          drawNormalRect(nCtx, bx, fy, 12, fh, 2, false);
        } else {
          aCtx.fillStyle = '#464d54';
          aCtx.fillRect(bx, wy, 4, wh);
        }

        const rVal = hash(f * 31 + b * 17 + 8);
        eCtx.fillStyle = rVal > 0.42 ? '#dcecff' : '#ffe0ac';
        eCtx.fillRect(bx + 14, wy + 4, bw - 18, wh - 8);
      }
    }
  });

  const makeTex = (canvas: HTMLCanvasElement, isColor: boolean): THREE.CanvasTexture => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.anisotropy = maxAniso;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    if (isColor) {
      t.colorSpace = THREE.SRGBColorSpace;
    }
    t.needsUpdate = true;
    return t;
  };

  return {
    albedoMap: makeTex(aCanvas, true),
    normalMap: makeTex(nCanvas, false),
    roughnessMap: makeTex(rCanvas, false),
    emissiveMap: makeTex(eCanvas, true),
  };
}

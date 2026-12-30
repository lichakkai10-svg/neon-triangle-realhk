import type { InteractiveZone, RoadNode, Vec3Like } from '../core/types';
import type { VehicleInstance } from '../vehicles/VehicleManager';
import type { StreamedRoad } from '../world/RealHKGridStreamer';

export interface MinimapInput {
  playerX: number;
  playerZ: number;
  playerYaw: number;
  roadNodes: RoadNode[];
  realRoads?: StreamedRoad[];
  zones: InteractiveZone[];
  police: VehicleInstance[];
  waypoint?: Vec3Like | null;
  marinePolicePos?: Vec3Like | null;
  marineRadarRadius?: number;
  isTaiwan: boolean;
}

/**
 * Rotating 2D Canvas tactical radar displaying REAL streamed Hong Kong street polylines
 * (every street, highway, roundabout & tunnel around the player), MTR stations,
 * grey-zone hubs, flashing police blips, Marine Police radar ring, and mission waypoint.
 */
export class MinimapRenderer {
  private ctx: CanvasRenderingContext2D | null;
  private size: number;

  constructor(canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d');
    this.size = canvas.width;
  }

  render(data: MinimapInput, elapsed: number): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const s = this.size;
    const half = s / 2;
    const scale = 0.28; // ~260m radar radius showing crisp real HK street blocks

    ctx.clearRect(0, 0, s, s);
    ctx.fillStyle = data.isTaiwan ? '#0d1b18' : '#08131f';
    ctx.fillRect(0, 0, s, s);

    ctx.save();
    ctx.translate(half, half);
    ctx.rotate(data.playerYaw - Math.PI);

    const toLocal = (wx: number, wz: number): [number, number] => [
      (wx - data.playerX) * scale,
      (wz - data.playerZ) * scale,
    ];

    // 1. REAL Streamed Hong Kong Street Network (when in HK)
    if (data.realRoads && data.realRoads.length > 0) {
      // Local streets first
      ctx.strokeStyle = 'rgba(155, 182, 212, 0.44)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      for (const r of data.realRoads) {
        if (r.isHighway || r.points.length < 2) continue;
        const [sx, sy] = toLocal(r.points[0][0], r.points[0][1]);
        ctx.moveTo(sx, sy);
        for (let i = 1; i < r.points.length; i++) {
          const [px, py] = toLocal(r.points[i][0], r.points[i][1]);
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();

      // Major HK highways / arterials highlighted brighter
      ctx.strokeStyle = 'rgba(110, 224, 255, 0.72)';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      for (const r of data.realRoads) {
        if (!r.isHighway || r.points.length < 2) continue;
        const [sx, sy] = toLocal(r.points[0][0], r.points[0][1]);
        ctx.moveTo(sx, sy);
        for (let i = 1; i < r.points.length; i++) {
          const [px, py] = toLocal(r.points[i][0], r.points[i][1]);
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    } else {
      // Fallback graph arterials (Macau & Taiwan)
      const nodeMap = new Map(data.roadNodes.map((n) => [n.id, n]));
      ctx.strokeStyle = 'rgba(175, 194, 218, 0.48)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (const n of data.roadNodes) {
        const [x1, y1] = toLocal(n.x, n.z);
        for (const nid of n.neighbors) {
          const nb = nodeMap.get(nid);
          if (!nb) continue;
          const [x2, y2] = toLocal(nb.x, nb.z);
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
        }
      }
      ctx.stroke();
    }

    // 2. Marine Police radar circle
    if (data.marinePolicePos && data.marineRadarRadius) {
      const [mx, my] = toLocal(data.marinePolicePos.x, data.marinePolicePos.z);
      ctx.strokeStyle = 'rgba(255, 64, 92, 0.72)';
      ctx.fillStyle = 'rgba(255, 64, 92, 0.18)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(mx, my, data.marineRadarRadius * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // 3. Interactive Zones (MTR = cyan M, Garage = green, Illicit fuel = red, Missions = gold)
    for (const z of data.zones) {
      const [zx, zy] = toLocal(z.x, z.z);
      if (Math.abs(zx) > half + 8 || Math.abs(zy) > half + 8) continue;

      if (z.kind === 'mtr') {
        ctx.fillStyle = '#29b6f6';
        ctx.fillRect(zx - 4, zy - 4, 8, 8);
      } else if (z.kind === 'garage') {
        ctx.fillStyle = '#4cd180';
        ctx.fillRect(zx - 3, zy - 3, 6, 6);
      } else if (z.kind === 'gas_illicit') {
        ctx.fillStyle = '#ff5252';
        ctx.beginPath();
        ctx.arc(zx, zy, 3.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (z.kind === 'mission_start' || z.kind === 'airport_gate' || z.kind === 'fight_club') {
        ctx.fillStyle = '#f2be42';
        ctx.beginPath();
        ctx.arc(zx, zy, 3.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (z.kind === 'm_burger' || z.kind === 'chungking' || z.kind === 'apliu_tech') {
        ctx.fillStyle = '#ffa726';
        ctx.fillRect(zx - 3, zy - 3, 6, 6);
      } else if (z.kind === 'photo_spot') {
        ctx.fillStyle = '#ff52b8';
        ctx.beginPath();
        ctx.arc(zx, zy, 3.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 4. Flashing red/blue pursuing police vehicles
    const flashRed = Math.floor(elapsed * 6) % 2 === 0;
    for (const p of data.police) {
      const [px, py] = toLocal(p.state.x, p.state.z);
      ctx.fillStyle = flashRed ? '#ff2a3c' : '#2e86ff';
      ctx.beginPath();
      ctx.arc(px, py, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // 5. Active Mission Waypoint (pulsing gold beacon clamped to radar edge if far)
    if (data.waypoint) {
      let [wx, wy] = toLocal(data.waypoint.x, data.waypoint.z);
      const dist = Math.hypot(wx, wy);
      const maxR = half - 8;
      if (dist > maxR) {
        wx = (wx / dist) * maxR;
        wy = (wy / dist) * maxR;
      }
      ctx.fillStyle = '#ffd54f';
      ctx.beginPath();
      ctx.arc(wx, wy, 5 + Math.sin(elapsed * 7) * 1.3, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();

    // Player center heading arrow
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(half, half - 7);
    ctx.lineTo(half + 5, half + 6);
    ctx.lineTo(half, half + 3);
    ctx.lineTo(half - 5, half + 6);
    ctx.closePath();
    ctx.fill();
  }
}

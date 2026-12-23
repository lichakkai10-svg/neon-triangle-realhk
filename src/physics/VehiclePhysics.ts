import type { SurfaceKind } from '../core/types';
import type { VehicleSpec } from '../vehicles/VehicleCatalog';

export interface VehicleControlInput {
  throttle: number; // -1..1
  steer: number; // -1..1 (positive = turn left)
  handbrake: boolean;
  nos: boolean;
}

export interface VehiclePhysicsState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  vx: number;
  vz: number;
  speedMs: number;
  steerAngle: number;
  bodyPitch: number;
  bodyRoll: number;
  fuel: number; // 0..100
  nosCharge: number; // 0..100
  hp: number;
  maxHp: number;
  armorLevel: number;
  stealthLightsOff: boolean;
  isDrifting: boolean;
  wheelSpin: number;
}

export interface StepVehicleResult {
  nextX: number;
  nextZ: number;
  skidIntensity: number;
  speedKmh: number;
}

export function createVehicleState(
  spec: VehicleSpec,
  x: number,
  y: number,
  z: number,
  yaw = 0
): VehiclePhysicsState {
  return {
    x,
    y,
    z,
    yaw,
    vx: 0,
    vz: 0,
    speedMs: 0,
    steerAngle: 0,
    bodyPitch: 0,
    bodyRoll: 0,
    fuel: 100,
    nosCharge: spec.hasNos ? 100 : 0,
    hp: spec.maxHp,
    maxHp: spec.maxHp,
    armorLevel: 0,
    stealthLightsOff: false,
    isDrifting: false,
    wheelSpin: 0,
  };
}

/**
 * Arcade-enhanced land & marine vehicle physics with weather grip scaling,
 * handbrake drift, NOS burst, suspension lean, and limp-home fuel protection.
 */
export function stepVehiclePhysics(
  state: VehiclePhysicsState,
  spec: VehicleSpec,
  input: VehicleControlInput,
  dt: number,
  weatherGrip: number,
  surface: SurfaceKind,
  kitFocusActive: boolean
): StepVehicleResult {
  const safeDt = Math.min(Math.max(dt, 0), 0.05);
  const fwdX = Math.sin(state.yaw);
  const fwdZ = Math.cos(state.yaw);
  const rightX = Math.cos(state.yaw);
  const rightZ = -Math.sin(state.yaw);

  // Decompose current velocity into local forward & lateral components
  let vFwd = state.vx * fwdX + state.vz * fwdZ;
  let vLat = state.vx * rightX + state.vz * rightZ;

  // Fuel check: empty fuel drops to 15 km/h limp-home crawl (never soft-locks player)
  const outOfFuel = state.fuel <= 0.01;
  const maxSpeedMs = outOfFuel ? 15 / 3.6 : spec.maxSpeedKmh / 3.6;

  // NOS boost
  const usingNos = input.nos && spec.hasNos && state.nosCharge > 1 && input.throttle > 0.1 && !outOfFuel;
  const nosMult = usingNos ? 1.38 : 1.0;
  if (usingNos) {
    state.nosCharge = Math.max(0, state.nosCharge - safeDt * 24);
  } else if (spec.hasNos) {
    state.nosCharge = Math.min(100, state.nosCharge + safeDt * 4.5);
  }

  // Boat vs Land surface compatibility
  const wrongSurface =
    (spec.category === 'boat' && surface !== 'water') ||
    (spec.category === 'land' && surface === 'water');
  const surfaceDrag = wrongSurface ? 6.5 : spec.category === 'boat' ? 1.15 : 0.42;

  // Longitudinal acceleration & braking
  const focusBoost = kitFocusActive ? 1.25 : 1.0;
  if (input.throttle > 0.05) {
    vFwd += spec.accel * input.throttle * nosMult * focusBoost * safeDt;
  } else if (input.throttle < -0.05) {
    if (vFwd > 1.5) {
      vFwd -= spec.brake * Math.abs(input.throttle) * safeDt;
    } else {
      vFwd += spec.accel * 0.5 * input.throttle * safeDt;
    }
  } else {
    // Natural rolling/water resistance
    vFwd -= vFwd * surfaceDrag * safeDt;
    if (Math.abs(vFwd) < 0.08) vFwd = 0;
  }

  if (input.handbrake && spec.category === 'land') {
    vFwd *= Math.max(0, 1 - 2.6 * safeDt);
  }

  // Clamp speed
  const topFwd = maxSpeedMs * nosMult;
  const topRev = -maxSpeedMs * 0.35;
  vFwd = Math.max(topRev, Math.min(topFwd, vFwd));

  // Steering & drift physics
  const speedRatio = Math.min(1, Math.abs(vFwd) / 6.5);
  const reverseSign = vFwd >= -0.2 ? 1 : -1;
  const steerSensitivity = (kitFocusActive ? 1.28 : 1.0) * (1 - Math.min(0.45, Math.abs(vFwd) / 78));
  const yawDelta =
    input.steer *
    spec.turnRate *
    speedRatio *
    steerSensitivity *
    reverseSign *
    (input.handbrake ? 1.32 : 1.0) *
    safeDt;

  state.yaw += yawDelta;
  state.steerAngle += (input.steer * 0.48 - state.steerAngle) * Math.min(1, safeDt * 12);

  // Lateral grip damping (affected directly by weatherGrip & handbrake!)
  const effectiveGrip =
    (input.handbrake ? spec.driftGrip * 0.35 : spec.driftGrip) *
    (kitFocusActive ? 1.35 : 1.0) *
    Math.max(0.25, weatherGrip);
  const lateralDamp = Math.min(1, effectiveGrip * 9.5 * safeDt);
  vLat *= 1 - lateralDamp;

  // Reconstruct world velocity along new heading
  const nFwdX = Math.sin(state.yaw);
  const nFwdZ = Math.cos(state.yaw);
  const nRightX = Math.cos(state.yaw);
  const nRightZ = -Math.sin(state.yaw);

  state.vx = nFwdX * vFwd + nRightX * vLat;
  state.vz = nFwdZ * vFwd + nRightZ * vLat;
  state.speedMs = Math.hypot(state.vx, state.vz);

  // Fuel consumption proportional to throttle & speed
  if (Math.abs(input.throttle) > 0.05 && state.speedMs > 1.5) {
    state.fuel = Math.max(0, state.fuel - spec.fuelBurnRate * safeDt * (usingNos ? 1.7 : 1.0));
  }

  // Suspension lean (pitch under accel/brake, roll under steering)
  const targetPitch = Math.max(-0.08, Math.min(0.08, -input.throttle * 0.045));
  const targetRoll = Math.max(-0.1, Math.min(0.1, input.steer * speedRatio * 0.075));
  state.bodyPitch += (targetPitch - state.bodyPitch) * Math.min(1, safeDt * 8);
  state.bodyRoll += (targetRoll - state.bodyRoll) * Math.min(1, safeDt * 8);
  state.wheelSpin += vFwd * safeDt * 2.6;

  const skidIntensity =
    spec.category === 'land' && (input.handbrake || Math.abs(vLat) > 4.2) && state.speedMs > 6
      ? Math.min(1, Math.abs(vLat) / 10 + (input.handbrake ? 0.4 : 0))
      : 0;
  state.isDrifting = skidIntensity > 0.25;

  return {
    nextX: state.x + state.vx * safeDt,
    nextZ: state.z + state.vz * safeDt,
    skidIntensity,
    speedKmh: state.speedMs * 3.6,
  };
}

export function getMarineRadarDetectionRadius(state: VehiclePhysicsState): number {
  // Turning off navigation lights on Dai-Fei dramatically shrinks Marine Police radar detection
  return state.stealthLightsOff ? 42 : 130;
}

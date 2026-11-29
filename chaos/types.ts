import { getStevensCreekBridgeParam } from "../rig/kin.js";

export type ChaosStage = 0 | 1 | 2 | 3;

export type DestructibleKind =
  | "tree"
  | "bench"
  | "planter"
  | "bikerack"
  | "tribins"
  | "lamp"
  | "pinwheel"
  | "flamingo"
  | "dessert"
  | "cafe_set"
  | "waymo_moving"
  | "waymo_parked";

export type DestructibleState = "intact" | "launched" | "flattened";

export type AttackKind = "none" | "wing_left" | "wing_right" | "kick" | "slam" | "laser" | "stan_stomp";

export type StanChaosState = "grounded" | "mounted" | "orbit" | "respawning";

export interface SceneDestructiblePlacement {
  id: string;
  kind: DestructibleKind;
  batchIndex: number;
  instanceIndex: number;
  x: number;
  y: number;
  z: number;
  rotY: number;
  sx: number;
  sy: number;
  sz: number;
  radiusM: number;
}

export interface DestructibleItem {
  id: string;
  kind: DestructibleKind;
  batchIndex: number;
  instanceIndex: number;
  homeX: number;
  homeY: number;
  homeZ: number;
  homeRotY: number;
  homeSx: number;
  homeSy: number;
  homeSz: number;
  radiusM: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  angVx: number;
  angVy: number;
  angVz: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  state: DestructibleState;
  respawnTimerSec: number;
  hitAgeSec: number;
}

export interface WaterZoneInfo {
  inWater: boolean;
  zoneId: "none" | "bayview_pond" | "stevens_creek" | "shoreline_bay";
  waterSurfaceY: number;
}

export interface MemePopupEvent {
  id: number;
  text: string;
  subtext: string;
  stage: ChaosStage;
  color: string;
  ttlSec: number;
}

export interface ChaosEventRecord {
  kind:
    | "wing_slap"
    | "kick"
    | "flatten"
    | "laser_fire"
    | "laser_hit"
    | "espresso_overdose"
    | "stan_stomp"
    | "stan_orbit"
    | "water_heli_enter";
  targetKind: string;
  count: number;
  speedMps: number;
  overWater: boolean;
  stanMounted: boolean;
  espressoActive: boolean;
}

export interface ChaosAudioCue {
  kind:
    | "wing_slap"
    | "kick"
    | "slam_flatten"
    | "mega_honk_laser"
    | "espresso_overdose"
    | "stan_stomp"
    | "stan_orbit"
    | "water_heli_enter"
    | "stage_up";
  stage: ChaosStage;
  intensity: number;
}

export interface AttackImpactEvent {
  seq: number;
  kind: "wing_left" | "wing_right" | "kick";
  targetX: number;
  targetY: number;
  targetZ: number;
}

export interface ChaosSnapshot {
  chaosEnabled: boolean;
  stage: ChaosStage;
  stageLabel: string;
  combo: number;
  maxCombo: number;
  score: number;
  fever: number;
  comboTimerSec: number;
  multiplier: number;
  overwaterHelicopter: boolean;
  waterZoneId: WaterZoneInfo["zoneId"];
  waterVortexIntensity: number;
  waterTurboActive: boolean;
  propellerScale: number;
  propellerOmegaOverride: number | null;
  helicopterLiftY: number;
  espressoOverdoseRemainingSec: number;
  rainbowTrailActive: boolean;
  activeAttack: AttackKind;
  attackPhase: number;
  latestAttackImpact: AttackImpactEvent | null;
  slamPulse: number;
  slamOriginX: number;
  slamOriginY: number;
  slamOriginZ: number;
  laserActive: boolean;
  laserPhase: number;
  laserOriginX: number;
  laserOriginY: number;
  laserOriginZ: number;
  laserYaw: number;
  laserLengthM: number;
  laserIsDino: boolean;
  stanState: StanChaosState;
  stanMounted: boolean;
  stanNearPrompt: boolean;
  stanX: number;
  stanY: number;
  stanZ: number;
  stanYaw: number;
  stanRotX: number;
  stanRotZ: number;
  stanScale: number;
  stanStarFlash: number;
  treesSmashed: number;
  propsSmashed: number;
  waymosSmashed: number;
  slams: number;
  lasersFired: number;
  stanOrbits: number;
  hasActiveVisualMutations: boolean;
  fovKickDeg: number;
}

export interface RustChaosSyncRequest {
  sessionId: string;
  chaosEnabled: boolean;
  dtSec: number;
  speedMps: number;
  overWater: boolean;
  stanMounted: boolean;
  espressoActive: boolean;
  events: ChaosEventRecord[];
}

export interface RustChaosSyncResponse {
  sessionId: string;
  chaosEnabled: boolean;
  stage: number;
  stageLabel: string;
  combo: number;
  maxCombo: number;
  score: number;
  fever: number;
  comboTimerSec: number;
  multiplier: number;
  treesSmashed: number;
  propsSmashed: number;
  waymosSmashed: number;
  slams: number;
  lasersFired: number;
  stanOrbits: number;
  latestBanner: string | null;
}

export const STAN_HOME_POS = Object.freeze({ x: -118.0, y: 0.0, z: -50.0, yaw: 0.92 });
export const CHAOS_STAGE_LABELS: Readonly<Record<ChaosStage, string>> = Object.freeze({
  0: "CALM",
  1: "1단계 · 각성",
  2: "2단계 · 뇌절 가속",
  3: "3단계 · 쌈@뽕 FEVER",
});

/**
 * 3-phase smooth impact envelope for deliberate 0.82s Wing-Slap (A) and Elastic Kick (B):
 * - [0.00, 0.28]: Smooth cubic ease-out swing to peak 1.0 (reduced snap speed so wing motion reads clearly)
 * - [0.28, 0.58]: Impact hold at 1.0 so the player clearly sees the 2.4x limb & arc at normal tour speed
 * - [0.58, 1.00]: Smooth cubic ease-in-out return to 0.0
 */
export function evaluateChaosAttackEnvelope(phase: number): number {
  const p = Math.max(0.0, Math.min(1.0, Number(phase) || 0.0));
  if (p <= 0.0 || p >= 1.0) return 0.0;
  if (p < 0.28) {
    const u = p / 0.28;
    return u * u * (3.0 - 2.0 * u);
  }
  if (p <= 0.58) {
    return 1.0;
  }
  const u = (p - 0.58) / 0.42;
  return 1.0 - u * u * (3.0 - 2.0 * u);
}

/**
 * Evaluates whether world coordinate `(x, z)` lies inside one of the three campus water bodies
 * (Bay View Retention Pond, Stevens Creek Channel off-bridge, or North Shoreline Tidal Bay).
 */
export function evaluateChaosWaterZone(x: number, z: number): WaterZoneInfo {
  if (x >= 166.0 && x <= 245.0 && z >= -68.0 && z <= 98.0) {
    return { inWater: true, zoneId: "bayview_pond", waterSurfaceY: 0.0 };
  }
  if (z < -95.2 && z > -151.0) {
    const br = getStevensCreekBridgeParam(x, z);
    const onBridgeCorridor = br.uRaw > -0.04 && br.uRaw < 1.04 && br.dPerp < 6.2;
    if (!onBridgeCorridor) {
      return { inWater: true, zoneId: "stevens_creek", waterSurfaceY: -0.15 };
    }
  }
  if (z < -215.0 && z > -245.0 && x >= -160.0 && x <= 180.0) {
    return { inWater: true, zoneId: "shoreline_bay", waterSurfaceY: -0.15 };
  }
  return { inWater: false, zoneId: "none", waterSurfaceY: 0.0 };
}

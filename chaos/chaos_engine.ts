import { KINETIC_PINWHEELS, MK_BOOST_PADS } from "../contract.js";
import { clamp, createMulberry32, getOpenWorldTerrainHeight } from "../rig/kin.js";
import {
  CHAOS_STAGE_LABELS,
  STAN_HOME_POS,
  evaluateChaosWaterZone,
  type AttackImpactEvent,
  type AttackKind,
  type ChaosAudioCue,
  type ChaosEventRecord,
  type ChaosSnapshot,
  type ChaosStage,
  type DestructibleItem,
  type DestructibleKind,
  type MemePopupEvent,
  type RustChaosSyncResponse,
  type SceneDestructiblePlacement,
  type StanChaosState,
} from "./types.js";

const TWO_PI = Math.PI * 2.0;
const SLAM_RADIUS_M = 5.8;
const LASER_RANGE_M = 45.0;
const LASER_HALF_WIDTH_M = 2.6;
const STAN_MOUNT_RADIUS_M = 13.5;
const STAN_STOMP_RADIUS_M = 5.0;
const DESTRUCTIBLE_RESPAWN_SEC = 11.0;

export interface ChaosStepInput {
  dt: number;
  x: number;
  y: number;
  z: number;
  headingYaw: number;
  speedMps: number;
  jumpHeightM: number;
  isAirborne: boolean;
  wasAirborne: boolean;
  sprint: boolean;
  hopJustPressed: boolean;
  waymos: ReadonlyArray<{ x: number; y: number; z: number; yaw: number; vehicleType?: string }>;
}

export class ChaosEngine {
  public readonly destructibles: DestructibleItem[] = [];
  private readonly destructibleById = new Map<string, DestructibleItem>();
  private readonly rng: () => number;

  public enabled = false;
  public stage: ChaosStage = 0;
  public combo = 0;
  public maxCombo = 0;
  public score = 0;
  public fever = 0;
  public comboTimerSec = 0;

  public treesSmashed = 0;
  public propsSmashed = 0;
  public waymosSmashed = 0;
  public slams = 0;
  public lasersFired = 0;
  public stanOrbits = 0;

  // Water Helicopter Mode
  public overwaterHelicopter = false;
  public waterZoneId: ChaosSnapshot["waterZoneId"] = "none";
  public waterVortexIntensity = 0;
  public waterTurboActive = false;
  public propellerScale = 1.0;
  public propellerOmegaOverride: number | null = null;
  public helicopterLiftY = 0.0;
  public helicopterVy = 0.0;

  // Attacks & Slam
  private slamArmed = false;
  private attackAlternate = 0;
  private nextAttackSeq = 1;
  public activeAttack: AttackKind = "none";
  public attackTimerSec = 0;
  public attackDurationSec = 0.82;
  public latestAttackImpact: AttackImpactEvent | null = null;
  public slamPulse = 0;
  public slamOriginX = 0;
  public slamOriginY = 0;
  public slamOriginZ = 0;

  // Bell Giant Beak / Dino Laser
  public laserActive = false;
  public laserTimerSec = 0;
  public laserDurationSec = 1.1;
  public laserOriginX = 0;
  public laserOriginY = 0;
  public laserOriginZ = 0;
  public laserYaw = 0;
  public laserLengthM = LASER_RANGE_M;
  public laserIsDino = false;

  // 5x Overdose Espresso Boost
  public espressoOverdoseRemainingSec = 0;
  private padCooldowns = new Map<string, number>();
  private clockSec = 0;

  // Stan T-Rex Mount / Orbit
  public stanState: StanChaosState = "grounded";
  public stanX: number = STAN_HOME_POS.x;
  public stanY: number = STAN_HOME_POS.y;
  public stanZ: number = STAN_HOME_POS.z;
  public stanYaw: number = STAN_HOME_POS.yaw;
  public stanVx = 0;
  public stanVy = 0;
  public stanVz = 0;
  public stanRotX = 0;
  public stanRotZ = 0;
  public stanScale = 1.0;
  public stanOrbitTimerSec = 0;
  public stanStarFlash = 0;
  public stanNearPrompt = false;
  private stanStepAccumM = 0;
  public stanThrowTimerSec = 0;
  private stanThrowBaseYaw = 0;

  // Queues consumed by UI, Audio, and Rust Backend Sync
  public readonly pendingEvents: ChaosEventRecord[] = [];
  public readonly pendingPopups: MemePopupEvent[] = [];
  public readonly pendingAudioCues: ChaosAudioCue[] = [];
  private nextPopupId = 1;
  private hasSceneSynced = false;

  public snapshot: ChaosSnapshot;

  constructor(seed = 0x51a9c0de) {
    this.rng = createMulberry32(seed);
    this.seedDefaultDestructibles();
    this.snapshot = this.buildSnapshot();
  }

  private seedDefaultDestructibles(): void {
    this.destructibles.length = 0;
    this.destructibleById.clear();

    // Seed KINETIC_PINWHEELS deterministically
    for (let i = 0; i < KINETIC_PINWHEELS.length; i++) {
      const pw = KINETIC_PINWHEELS[i];
      const py = getOpenWorldTerrainHeight(pw.x, pw.z);
      this.upsertDestructible({
        id: `pinwheel_${i}`,
        kind: "pinwheel",
        batchIndex: -1,
        instanceIndex: i,
        x: pw.x,
        y: py,
        z: pw.z,
        rotY: pw.phase,
        sx: 1,
        sy: 1,
        sz: 1,
        radiusM: 1.25,
      });
    }

    // Seed 5 moving Waymo slots
    for (let i = 0; i < 5; i++) {
      this.upsertDestructible({
        id: `waymo_moving_${i}`,
        kind: "waymo_moving",
        batchIndex: -1,
        instanceIndex: i,
        x: -9999,
        y: 0,
        z: -9999,
        rotY: 0,
        sx: 1,
        sy: 1,
        sz: 1,
        radiusM: 2.35,
      });
    }
  }

  public registerSceneDestructibles(items: ReadonlyArray<SceneDestructiblePlacement>): void {
    for (let i = 0; i < items.length; i++) {
      this.upsertDestructible(items[i]);
    }
    this.hasSceneSynced = true;
  }

  private upsertDestructible(p: SceneDestructiblePlacement): void {
    const existing = this.destructibleById.get(p.id);
    if (existing) {
      existing.batchIndex = p.batchIndex;
      existing.instanceIndex = p.instanceIndex;
      existing.homeX = p.x;
      existing.homeY = p.y;
      existing.homeZ = p.z;
      existing.homeRotY = p.rotY;
      existing.homeSx = p.sx;
      existing.homeSy = p.sy;
      existing.homeSz = p.sz;
      existing.radiusM = p.radiusM;
      if (existing.state === "intact") {
        existing.x = p.x;
        existing.y = p.y;
        existing.z = p.z;
        existing.rotY = p.rotY;
        existing.scaleX = p.sx;
        existing.scaleY = p.sy;
        existing.scaleZ = p.sz;
      }
      return;
    }

    const item: DestructibleItem = {
      id: p.id,
      kind: p.kind,
      batchIndex: p.batchIndex,
      instanceIndex: p.instanceIndex,
      homeX: p.x,
      homeY: p.y,
      homeZ: p.z,
      homeRotY: p.rotY,
      homeSx: p.sx,
      homeSy: p.sy,
      homeSz: p.sz,
      radiusM: p.radiusM,
      x: p.x,
      y: p.y,
      z: p.z,
      vx: 0,
      vy: 0,
      vz: 0,
      rotX: 0,
      rotY: p.rotY,
      rotZ: 0,
      angVx: 0,
      angVy: 0,
      angVz: 0,
      scaleX: p.sx,
      scaleY: p.sy,
      scaleZ: p.sz,
      state: "intact",
      respawnTimerSec: 0,
      hitAgeSec: 0,
    };
    this.destructibleById.set(p.id, item);
    this.destructibles.push(item);
  }

  public setEnabled(next: boolean): void {
    if (this.enabled === next) return;
    this.enabled = next;
    if (next) {
      this.stage = Math.max(1, this.stage) as ChaosStage;
      this.pushPopup("1단계 · 야르 모드 ON!", "물 위 헬기 / 날개 싸대기 / Space 뭉개기!", "1", "#FBBC05");
    } else {
      this.resetTransientChaos(false);
    }
    this.snapshot = this.buildSnapshot();
  }

  public reset(): void {
    this.resetTransientChaos(true);
    this.snapshot = this.buildSnapshot();
  }

  private resetTransientChaos(resetScore: boolean): void {
    if (resetScore) {
      this.combo = 0;
      this.maxCombo = 0;
      this.score = 0;
      this.treesSmashed = 0;
      this.propsSmashed = 0;
      this.waymosSmashed = 0;
      this.slams = 0;
      this.lasersFired = 0;
      this.stanOrbits = 0;
    }
    this.stage = this.enabled ? 1 : 0;
    this.fever = 0;
    this.comboTimerSec = 0;
    this.overwaterHelicopter = false;
    this.waterZoneId = "none";
    this.waterVortexIntensity = 0;
    this.waterTurboActive = false;
    this.propellerScale = 1.0;
    this.propellerOmegaOverride = null;
    this.helicopterLiftY = 0;
    this.helicopterVy = 0;
    this.slamArmed = false;
    this.activeAttack = "none";
    this.attackTimerSec = 0;
    this.latestAttackImpact = null;
    this.slamPulse = 0;
    this.laserActive = false;
    this.laserTimerSec = 0;
    this.espressoOverdoseRemainingSec = 0;
    this.padCooldowns.clear();

    this.stanState = "grounded";
    this.stanX = STAN_HOME_POS.x;
    this.stanY = STAN_HOME_POS.y;
    this.stanZ = STAN_HOME_POS.z;
    this.stanYaw = STAN_HOME_POS.yaw;
    this.stanVx = 0;
    this.stanVy = 0;
    this.stanVz = 0;
    this.stanRotX = 0;
    this.stanRotZ = 0;
    this.stanScale = 1.0;
    this.stanOrbitTimerSec = 0;
    this.stanStarFlash = 0;
    this.stanNearPrompt = false;
    this.stanStepAccumM = 0;

    for (let i = 0; i < this.destructibles.length; i++) {
      this.restoreDestructible(this.destructibles[i]);
    }
  }

  private restoreDestructible(d: DestructibleItem): void {
    d.state = "intact";
    d.x = d.homeX;
    d.y = d.homeY;
    d.z = d.homeZ;
    d.vx = 0;
    d.vy = 0;
    d.vz = 0;
    d.rotX = 0;
    d.rotY = d.homeRotY;
    d.rotZ = 0;
    d.angVx = 0;
    d.angVy = 0;
    d.angVz = 0;
    d.scaleX = d.homeSx;
    d.scaleY = d.homeSy;
    d.scaleZ = d.homeSz;
    d.respawnTimerSec = 0;
    d.hitAgeSec = 0;
  }

  public triggerEspressoOverdose(durationSec = 6.0): void {
    if (!this.enabled) return;
    this.espressoOverdoseRemainingSec = Math.max(this.espressoOverdoseRemainingSec, durationSec);
    this.fever = Math.min(100, this.fever + 18);
    this.score += 500;
    this.comboTimerSec = Math.max(this.comboTimerSec, 4.6);
    this.pendingEvents.push({
      kind: "espresso_overdose",
      targetKind: "espresso",
      count: 1,
      speedMps: 25.5,
      overWater: this.overwaterHelicopter,
      stanMounted: this.stanState === "mounted",
      espressoActive: true,
    });
    this.pendingAudioCues.push({ kind: "espresso_overdose", stage: this.stage, intensity: 1.0 });
    this.pushPopup("에스프레소 치사량!", "5x 무지개 잔상 OVERDRIVE!", "3", "#4285F4");
    this.updateStageFromMeters();
    this.snapshot = this.buildSnapshot();
  }

  public triggerBellBeam(
    heroX: number,
    heroY: number,
    heroZ: number,
    headingYaw: number
  ): { triggered: boolean; trauma: number } {
    if (!this.enabled) return { triggered: false, trauma: 0 };

    const isDino = this.stanState === "mounted";
    const rangeM = isDino ? 55.0 : LASER_RANGE_M;
    const halfWidthM = isDino ? 3.5 : LASER_HALF_WIDTH_M;

    this.laserActive = true;
    this.laserDurationSec = 1.1;
    this.laserTimerSec = this.laserDurationSec;
    this.laserOriginX = heroX;
    this.laserOriginY = heroY + (isDino ? 3.65 : 1.32);
    this.laserOriginZ = heroZ;
    this.laserYaw = headingYaw;
    this.laserLengthM = rangeM;
    this.laserIsDino = isDino;
    this.lasersFired += 1;

    this.activeAttack = "laser";
    this.attackDurationSec = 0.55;
    this.attackTimerSec = 0.55;

    const fwdX = Math.sin(headingYaw);
    const fwdZ = -Math.cos(headingYaw);
    let hits = 0;

    for (let i = 0; i < this.destructibles.length; i++) {
      const d = this.destructibles[i];
      if (d.state !== "intact" || d.x < -5000) continue;
      const dx = d.x - heroX;
      const dz = d.z - heroZ;
      const along = dx * fwdX + dz * fwdZ;
      if (along < -1.0 || along > rangeM) continue;
      const lateral = Math.abs(dx * fwdZ - dz * fwdX);
      if (lateral <= halfWidthM + d.radiusM * 0.7) {
        const pushDirX = fwdX + (dx * fwdZ - dz * fwdX) * 0.15;
        const pushDirZ = fwdZ - (dx * fwdZ - dz * fwdX) * 0.15;
        this.launchDestructible(d, pushDirX, pushDirZ, 18.0, 14.5, "laser_hit");
        hits++;
      }
    }

    // Check Stan T-Rex in laser corridor (if not currently riding him)
    if (this.stanState === "grounded") {
      const sdx = this.stanX - heroX;
      const sdz = this.stanZ - heroZ;
      const sAlong = sdx * fwdX + sdz * fwdZ;
      const sLat = Math.abs(sdx * fwdZ - sdz * fwdX);
      if (sAlong >= -2.0 && sAlong <= rangeM + 3.0 && sLat <= halfWidthM + 3.0) {
        this.launchStanIntoOrbit(fwdX, fwdZ);
      }
    }

    this.fever = Math.min(100, this.fever + 6 + hits * 2);
    this.score += 250;
    this.pendingEvents.push({
      kind: "laser_fire",
      targetKind: isDino ? "dino_laser" : "beak_laser",
      count: 1,
      speedMps: 0,
      overWater: this.overwaterHelicopter,
      stanMounted: isDino,
      espressoActive: this.espressoOverdoseRemainingSec > 0,
    });
    this.pendingAudioCues.push({ kind: "mega_honk_laser", stage: this.stage, intensity: 1.0 });
    this.pushPopup(
      isDino ? "티라노 메가 빔!!" : "야르~ 부리 빔!!",
      hits > 0 ? `${hits}개 동시 증발!` : "MEGA HONK SHOCKWAVE",
      String(this.stage),
      "#EA4335"
    );
    this.updateStageFromMeters();
    this.snapshot = this.buildSnapshot();

    return { triggered: true, trauma: isDino ? 0.85 : 0.65 };
  }

  public toggleStanMount(heroX: number, heroZ: number): {
    changed: boolean;
    mounted: boolean;
    x?: number;
    z?: number;
    yaw?: number;
    catapultLaunch?: boolean;
    launchSpeedMps?: number;
    launchVyMps?: number;
    launchHeightM?: number;
  } {
    if (!this.enabled) return { changed: false, mounted: false };

    if (this.stanState === "mounted") {
      this.stanState = "grounded";
      this.stanThrowTimerSec = 0.68;
      this.stanThrowBaseYaw = this.stanYaw;
      this.slamArmed = true;
      const dismountX = this.stanX + Math.sin(this.stanYaw) * 3.8;
      const dismountZ = this.stanZ - Math.cos(this.stanYaw) * 3.8;
      this.pendingAudioCues.push({ kind: "stan_orbit", stage: this.stage, intensity: 0.95 });
      this.pushPopup("스탠 꼬리 홈런 발사!!", "야르~ 인간 탄환 비행!", String(this.stage), "#FF2E93");
      this.snapshot = this.buildSnapshot();
      return {
        changed: true,
        mounted: false,
        x: dismountX,
        z: dismountZ,
        yaw: this.stanYaw,
        catapultLaunch: true,
        launchSpeedMps: 23.5,
        launchVyMps: 14.2,
        launchHeightM: 2.55,
      };
    }

    if (this.stanState === "grounded") {
      const dist = Math.hypot(heroX - this.stanX, heroZ - this.stanZ);
      if (dist <= STAN_MOUNT_RADIUS_M) {
        this.stanState = "mounted";
        this.stanRotX = 0;
        this.stanRotZ = 0;
        this.stanScale = 1.0;
        this.overwaterHelicopter = false;
        this.helicopterLiftY = 0;
        this.pendingAudioCues.push({ kind: "stan_stomp", stage: this.stage, intensity: 1.0 });
        this.pushPopup("스탠 탑승 완료!!", "캠퍼스 밟아 뭉개버려!", String(this.stage), "#34A853");
        this.snapshot = this.buildSnapshot();
        return {
          changed: true,
          mounted: true,
          x: this.stanX,
          z: this.stanZ,
          yaw: this.stanYaw,
        };
      }
    }
    return { changed: false, mounted: false };
  }

  public launchStanIntoOrbit(dirX: number, dirZ: number): void {
    if (this.stanState !== "grounded") return;
    const len = Math.hypot(dirX, dirZ) || 1.0;
    this.stanState = "orbit";
    this.stanVx = (dirX / len) * 14.0;
    this.stanVy = 52.0;
    this.stanVz = (dirZ / len) * 14.0;
    this.stanOrbitTimerSec = 10.0;
    this.stanStarFlash = 0;
    this.stanOrbits += 1;
    this.combo += 3;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.comboTimerSec = 5.2;
    this.fever = Math.min(100, this.fever + 32);
    this.score += 2500 * this.getMultiplier();
    this.pendingEvents.push({
      kind: "stan_orbit",
      targetKind: "stan",
      count: 1,
      speedMps: 52.0,
      overWater: this.overwaterHelicopter,
      stanMounted: false,
      espressoActive: this.espressoOverdoseRemainingSec > 0,
    });
    this.pendingAudioCues.push({ kind: "stan_orbit", stage: this.stage, intensity: 1.0 });
    this.pushPopup("STAN TO THE MOON!", "스탠 화성 갈끄니까~!", "3", "#FBBC05");
    this.updateStageFromMeters();
  }

  public applySpaceSlam(heroX: number, heroY: number, heroZ: number, fwdX: number, fwdZ: number): number {
    this.slams += 1;
    this.slamPulse = 1.0;
    this.slamOriginX = heroX;
    this.slamOriginY = heroY;
    this.slamOriginZ = heroZ;
    this.activeAttack = "slam";
    this.attackDurationSec = 0.42;
    this.attackTimerSec = 0.42;

    let flattenedCount = 0;
    for (let i = 0; i < this.destructibles.length; i++) {
      const d = this.destructibles[i];
      if (d.state !== "intact" || d.x < -5000) continue;
      const dist = Math.hypot(d.x - heroX, d.z - heroZ);
      if (dist <= SLAM_RADIUS_M + d.radiusM * 0.5) {
        this.flattenDestructible(d, "flatten");
        flattenedCount++;
      }
    }

    if (this.stanState === "grounded") {
      const sDist = Math.hypot(this.stanX - heroX, this.stanZ - heroZ);
      if (sDist <= SLAM_RADIUS_M + 3.2) {
        this.launchStanIntoOrbit(fwdX, fwdZ);
      }
    }

    this.pendingAudioCues.push({
      kind: "slam_flatten",
      stage: this.stage,
      intensity: flattenedCount > 0 ? 1.0 : 0.65,
    });
    if (flattenedCount > 0) {
      this.pushPopup("호떡 완료!", `${flattenedCount}개 납작 프레스!`, String(this.stage), "#34A853");
    } else {
      this.pushPopup("야르 SLAM!", "지면 강타!", String(this.stage), "#FBBC05");
    }
    this.updateStageFromMeters();
    this.snapshot = this.buildSnapshot();
    return flattenedCount;
  }

  public step(input: ChaosStepInput): ChaosSnapshot {
    const dt = clamp(input.dt, 0.0, 0.05);
    this.clockSec += dt;

    // Decay transient pulses even if toggled off
    if (this.slamPulse > 0) {
      this.slamPulse = Math.max(0, this.slamPulse - dt * 2.1);
    }
    if (this.laserTimerSec > 0) {
      this.laserTimerSec = Math.max(0, this.laserTimerSec - dt);
      if (this.laserTimerSec <= 0) this.laserActive = false;
    }
    if (this.attackTimerSec > 0) {
      this.attackTimerSec = Math.max(0, this.attackTimerSec - dt);
      if (this.attackTimerSec <= 0) this.activeAttack = "none";
    }

    if (!this.enabled) {
      this.propellerScale = this.lerpNum(this.propellerScale, 1.0, 1.0 - Math.exp(-10.0 * dt));
      this.propellerOmegaOverride = null;
      this.overwaterHelicopter = false;
      this.waterVortexIntensity = 0;
      this.helicopterLiftY = 0;
      this.snapshot = this.buildSnapshot();
      return this.snapshot;
    }

    // 1. Update live moving Waymo coordinates inside destructibles registry
    for (let i = 0; i < input.waymos.length && i < 5; i++) {
      const w = input.waymos[i];
      const item = this.destructibleById.get(`waymo_moving_${i}`);
      if (item && item.state === "intact") {
        item.homeX = w.x;
        item.homeY = w.y;
        item.homeZ = w.z;
        item.homeRotY = -w.yaw;
        item.x = w.x;
        item.y = w.y;
        item.z = w.z;
        item.rotY = -w.yaw;
      }
    }

    // 2. Espresso Overdose timer & MK pad triggers
    if (this.espressoOverdoseRemainingSec > 0) {
      this.espressoOverdoseRemainingSec = Math.max(0, this.espressoOverdoseRemainingSec - dt);
    }
    for (let i = 0; i < MK_BOOST_PADS.length; i++) {
      const pad = MK_BOOST_PADS[i];
      const d = Math.hypot(input.x - pad.x, input.z - pad.z);
      if (d <= pad.radiusM + 0.4) {
        const last = this.padCooldowns.get(pad.id) ?? -99;
        if (this.clockSec - last >= 5.0) {
          this.padCooldowns.set(pad.id, this.clockSec);
          this.triggerEspressoOverdose(6.0);
        }
      }
    }

    // 3. Combo & Fever decay
    if (this.comboTimerSec > 0) {
      this.comboTimerSec = Math.max(0, this.comboTimerSec - dt);
      if (this.comboTimerSec <= 0) {
        this.combo = 0;
      }
    }
    const passiveDrain =
      this.espressoOverdoseRemainingSec > 0 || this.overwaterHelicopter || this.stanState === "mounted"
        ? 1.5
        : 4.5;
    this.fever = Math.max(0, this.fever - dt * passiveDrain);

    // 4. Water Helicopter Mode detection & physics
    const wz = evaluateChaosWaterZone(input.x, input.z);
    const wasInWater = this.overwaterHelicopter;
    this.waterZoneId = wz.zoneId;
    this.overwaterHelicopter = wz.inWater && this.stanState !== "mounted";

    if (this.overwaterHelicopter) {
      if (!wasInWater) {
        this.helicopterLiftY = Math.max(this.helicopterLiftY, 1.45);
        this.helicopterVy = 1.8;
        this.pendingEvents.push({
          kind: "water_heli_enter",
          targetKind: wz.zoneId,
          count: 1,
          speedMps: input.speedMps,
          overWater: true,
          stanMounted: false,
          espressoActive: this.espressoOverdoseRemainingSec > 0,
        });
        this.pendingAudioCues.push({ kind: "water_heli_enter", stage: this.stage, intensity: 1.0 });
        this.pushPopup("야르 프로펠러 헬기!", "물 위 터보 호버 비행!", String(this.stage), "#4285F4");
      }
      this.propellerScale = this.lerpNum(this.propellerScale, 4.2, 1.0 - Math.exp(-10.0 * dt));
      this.waterTurboActive = input.sprint || this.espressoOverdoseRemainingSec > 0 || input.speedMps > 11.0;
      const targetRpmRevPerSec = this.waterTurboActive ? 25.0 : 21.0;
      this.propellerOmegaOverride = targetRpmRevPerSec * TWO_PI;

      if (input.hopJustPressed) {
        this.helicopterVy = 5.4;
      }
      const targetHoverY = (this.waterTurboActive ? 2.15 : 1.55) + 0.14 * Math.sin(this.clockSec * 5.2);
      const springAccel = (targetHoverY - this.helicopterLiftY) * 14.0 - this.helicopterVy * 4.5;
      this.helicopterVy += springAccel * dt;
      this.helicopterLiftY = clamp(this.helicopterLiftY + this.helicopterVy * dt, 0.85, 3.4);
      this.waterVortexIntensity = clamp(0.65 + (Math.abs(input.speedMps) / 20.0) * 0.35, 0.5, 1.0);

      if (Math.abs(input.speedMps) > 9.0) {
        this.fever = Math.min(100, this.fever + dt * 8.0);
        this.score += Math.floor(dt * 120);
      }
    } else {
      this.propellerScale = this.lerpNum(this.propellerScale, 1.0, 1.0 - Math.exp(-9.0 * dt));
      this.propellerOmegaOverride = null;
      this.waterTurboActive = false;
      this.waterVortexIntensity = Math.max(0, this.waterVortexIntensity - dt * 2.5);
      this.helicopterLiftY = Math.max(0, this.helicopterLiftY - dt * 4.0);
      this.helicopterVy = 0;
    }

    if (this.espressoOverdoseRemainingSec > 0 && Math.abs(input.speedMps) > 16.0) {
      this.fever = Math.min(100, this.fever + dt * 10.0);
      this.score += Math.floor(dt * 220);
    }

    // 5. Space Slam arming & touchdown trigger
    const fwdX = Math.sin(input.headingYaw);
    const fwdZ = -Math.cos(input.headingYaw);
    if (!this.overwaterHelicopter && input.isAirborne && input.jumpHeightM > 0.25) {
      this.slamArmed = true;
    }
    if (this.slamArmed && input.wasAirborne && !input.isAirborne) {
      this.slamArmed = false;
      this.applySpaceSlam(input.x, input.y, input.z, fwdX, fwdZ);
    } else if (!input.isAirborne && this.overwaterHelicopter) {
      this.slamArmed = false;
    }

    // 6. Stan T-Rex update (mounted stomp vs orbit rocket vs grounded)
    this.stanNearPrompt =
      this.stanState === "grounded" && Math.hypot(input.x - this.stanX, input.z - this.stanZ) <= STAN_MOUNT_RADIUS_M;

    if (this.stanState === "mounted") {
      this.stanX = input.x;
      this.stanY = input.y;
      this.stanZ = input.z;
      this.stanYaw = input.headingYaw;
      this.stanScale = 1.0;
      const stepDist = Math.abs(input.speedMps) * dt;
      this.stanStepAccumM += stepDist;
      if (this.stanStepAccumM >= 2.8 && Math.abs(input.speedMps) > 2.0) {
        this.stanStepAccumM = 0;
        this.pendingAudioCues.push({ kind: "stan_stomp", stage: this.stage, intensity: 0.75 });
      }
      // Continuous 5.0m Stan stomp crush radius!
      if (Math.abs(input.speedMps) > 1.0 || input.isAirborne) {
        for (let i = 0; i < this.destructibles.length; i++) {
          const d = this.destructibles[i];
          if (d.state !== "intact" || d.x < -5000) continue;
          const dist = Math.hypot(d.x - input.x, d.z - input.z);
          if (dist <= STAN_STOMP_RADIUS_M + d.radiusM * 0.5) {
            this.flattenDestructible(d, "stan_stomp");
          }
        }
      }
    } else if (this.stanState === "orbit") {
      this.stanX += this.stanVx * dt;
      this.stanY += this.stanVy * dt;
      this.stanZ += this.stanVz * dt;
      this.stanVy -= 9.81 * 0.35 * dt; // low drag high rocket launch
      this.stanRotX += 6.2 * dt;
      this.stanYaw += 8.4 * dt;
      this.stanRotZ += 5.1 * dt;
      const elapsedOrbit = 10.0 - this.stanOrbitTimerSec;
      this.stanScale = clamp(1.0 - elapsedOrbit * 0.14, 0.12, 1.0);
      this.stanStarFlash = elapsedOrbit > 1.5 && elapsedOrbit < 2.6 ? Math.sin(((elapsedOrbit - 1.5) / 1.1) * Math.PI) : 0;
      this.stanOrbitTimerSec -= dt;
      if (this.stanOrbitTimerSec <= 0) {
        this.stanState = "grounded";
        this.stanX = STAN_HOME_POS.x;
        this.stanY = STAN_HOME_POS.y;
        this.stanZ = STAN_HOME_POS.z;
        this.stanYaw = STAN_HOME_POS.yaw;
        this.stanVx = 0;
        this.stanVy = 0;
        this.stanVz = 0;
        this.stanRotX = 0;
        this.stanRotZ = 0;
        this.stanScale = 1.0;
        this.stanStarFlash = 0;
      }
    } else if (this.stanState === "grounded" && this.stanThrowTimerSec > 0) {
      this.stanThrowTimerSec = Math.max(0, this.stanThrowTimerSec - dt);
      const u = 1.0 - this.stanThrowTimerSec / 0.68;
      const whipSpin = Math.sin(u * Math.PI) * 2.75;
      this.stanYaw = this.stanThrowBaseYaw + whipSpin;
      this.stanRotX = Math.sin(u * Math.PI) * 0.42;
      this.stanRotZ = Math.sin(u * Math.PI * 2.0) * 0.18;
      if (this.stanThrowTimerSec <= 0) {
        this.stanYaw = this.stanThrowBaseYaw;
        this.stanRotX = 0;
        this.stanRotZ = 0;
      }
    }

    // 7. Contact Auto Wing-Slap / Kick against intact destructibles + Stan orbit ram
    if (this.stanState !== "mounted" && Math.abs(input.speedMps) >= 2.2) {
      const hitReach = this.espressoOverdoseRemainingSec > 0 ? 1.85 : 1.25;
      for (let i = 0; i < this.destructibles.length; i++) {
        const d = this.destructibles[i];
        if (d.state !== "intact" || d.x < -5000) continue;
        const dx = d.x - input.x;
        const dz = d.z - input.z;
        const dist = Math.hypot(dx, dz);
        if (dist <= d.radiusM + hitReach) {
          const mode: "wing_slap" | "kick" = this.attackAlternate % 3 === 2 ? "kick" : "wing_slap";
          // Determine side from target lateral relative to hero heading so wing swings toward the struck prop!
          const rightX = Math.cos(input.headingYaw);
          const rightZ = Math.sin(input.headingYaw);
          const sideDot = dx * rightX + dz * rightZ;
          const wingKind: "wing_left" | "wing_right" =
            Math.abs(sideDot) > 0.12
              ? sideDot >= 0
                ? "wing_right"
                : "wing_left"
              : this.attackAlternate % 2 === 0
                ? "wing_right"
                : "wing_left";
          const chosenAttack: "wing_left" | "wing_right" | "kick" = mode === "kick" ? "kick" : wingKind;
          this.activeAttack = chosenAttack;
          this.attackAlternate += 1;
          const dur = chosenAttack === "kick" ? 0.56 : 0.82;
          this.attackDurationSec = dur;
          this.attackTimerSec = dur;
          this.latestAttackImpact = {
            seq: this.nextAttackSeq++,
            kind: chosenAttack,
            targetX: d.x,
            targetY: d.y + 0.55,
            targetZ: d.z,
          };

          const outX = dist > 0.05 ? dx / dist : fwdX;
          const outZ = dist > 0.05 ? dz / dist : fwdZ;
          const launchHoriz = 12.0 + Math.abs(input.speedMps) * 0.65;
          const launchVy = 10.5 + (this.rng() * 5.0);
          this.launchDestructible(d, outX + fwdX * 0.45, outZ + fwdZ * 0.45, launchHoriz, launchVy, mode);
        }
      }

      // 5x Espresso ram into Stan launches Stan into orbit!
      if (
        this.stanState === "grounded" &&
        this.espressoOverdoseRemainingSec > 0 &&
        Math.abs(input.speedMps) >= 18.0 &&
        Math.hypot(this.stanX - input.x, this.stanZ - input.z) <= 6.2
      ) {
        this.launchStanIntoOrbit(fwdX, fwdZ);
      }
    }

    // 8. Step launched / flattened destructibles & auto-respawn
    for (let i = 0; i < this.destructibles.length; i++) {
      const d = this.destructibles[i];
      if (d.state === "intact") continue;
      d.hitAgeSec += dt;
      d.respawnTimerSec -= dt;

      if (d.state === "launched") {
        d.x += d.vx * dt;
        d.z += d.vz * dt;
        d.y += d.vy * dt;
        d.vy -= 18.5 * dt;
        d.rotX += d.angVx * dt;
        d.rotY += d.angVy * dt;
        d.rotZ += d.angVz * dt;
        const groundY = getOpenWorldTerrainHeight(d.x, d.z);
        if (d.y < groundY && d.vy < 0) {
          d.y = groundY;
          d.vy = -d.vy * 0.38;
          d.vx *= 0.68;
          d.vz *= 0.68;
        }
      } else if (d.state === "flattened") {
        const flattenAlpha = 1.0 - Math.exp(-22.0 * dt);
        d.scaleY = this.lerpNum(d.scaleY, Math.max(0.05, d.homeSy * 0.07), flattenAlpha);
        d.scaleX = this.lerpNum(d.scaleX, d.homeSx * 1.48, flattenAlpha);
        d.scaleZ = this.lerpNum(d.scaleZ, d.homeSz * 1.48, flattenAlpha);
      }

      if (d.respawnTimerSec <= 0) {
        this.restoreDestructible(d);
      }
    }

    this.updateStageFromMeters();
    this.snapshot = this.buildSnapshot();
    return this.snapshot;
  }

  private launchDestructible(
    d: DestructibleItem,
    dirX: number,
    dirZ: number,
    horizSpeed: number,
    vy: number,
    eventKind: "wing_slap" | "kick" | "laser_hit"
  ): void {
    const len = Math.hypot(dirX, dirZ) || 1.0;
    d.state = "launched";
    d.respawnTimerSec = DESTRUCTIBLE_RESPAWN_SEC;
    d.hitAgeSec = 0;
    d.vx = (dirX / len) * horizSpeed;
    d.vy = vy;
    d.vz = (dirZ / len) * horizSpeed;
    d.angVx = (this.rng() - 0.5) * 14.0 + 4.5;
    d.angVy = (this.rng() - 0.5) * 16.0;
    d.angVz = (this.rng() - 0.5) * 14.0;

    this.recordDestruction(d.kind, eventKind);
  }

  private flattenDestructible(d: DestructibleItem, eventKind: "flatten" | "stan_stomp"): void {
    d.state = "flattened";
    d.respawnTimerSec = DESTRUCTIBLE_RESPAWN_SEC;
    d.hitAgeSec = 0;
    d.vx = 0;
    d.vy = 0;
    d.vz = 0;
    d.scaleY = Math.max(0.05, d.homeSy * 0.07);
    d.scaleX = d.homeSx * 1.48;
    d.scaleZ = d.homeSz * 1.48;

    this.recordDestruction(d.kind, eventKind);
  }

  private recordDestruction(
    targetKind: DestructibleKind,
    eventKind: "wing_slap" | "kick" | "flatten" | "laser_hit" | "stan_stomp"
  ): void {
    this.combo += 1;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.comboTimerSec = 4.6;

    const basePts =
      targetKind === "waymo_moving" || targetKind === "waymo_parked"
        ? 450
        : targetKind === "tree"
          ? 240
          : targetKind === "dessert" || targetKind === "pinwheel"
            ? 300
            : 180;
    const kindMult =
      eventKind === "flatten" ? 2 : eventKind === "laser_hit" ? 2 : eventKind === "stan_stomp" ? 3 : 1;
    this.score += basePts * kindMult * this.getMultiplier();

    const feverGain =
      eventKind === "flatten" ? 7.5 : eventKind === "laser_hit" ? 6.0 : eventKind === "stan_stomp" ? 9.0 : 5.5;
    this.fever = Math.min(100, this.fever + feverGain);

    if (targetKind === "tree") this.treesSmashed += 1;
    else if (targetKind === "waymo_moving" || targetKind === "waymo_parked") this.waymosSmashed += 1;
    else this.propsSmashed += 1;

    this.pendingEvents.push({
      kind: eventKind,
      targetKind,
      count: 1,
      speedMps: 0,
      overWater: this.overwaterHelicopter,
      stanMounted: this.stanState === "mounted",
      espressoActive: this.espressoOverdoseRemainingSec > 0,
    });

    if (eventKind === "wing_slap") {
      this.pendingAudioCues.push({ kind: "wing_slap", stage: this.stage, intensity: 1.0 });
      this.pushPopup("날개 싸대기!", targetKind === "waymo_moving" || targetKind === "waymo_parked" ? "웨이모 컷!" : "스매시!", String(this.stage), "#FBBC05");
    } else if (eventKind === "kick") {
      this.pendingAudioCues.push({ kind: "kick", stage: this.stage, intensity: 1.0 });
      this.pushPopup("발차기 컷!", "펠리컨 킥!", String(this.stage), "#34A853");
    }
  }

  private updateStageFromMeters(): void {
    const prevStage = this.stage;
    if (!this.enabled) {
      this.stage = 0;
      return;
    }
    if (this.fever >= 78 || this.combo >= 15) {
      this.stage = 3;
    } else if (this.fever >= 40 || this.combo >= 7) {
      this.stage = 2;
    } else {
      this.stage = 1;
    }

    if (this.stage > prevStage) {
      this.pendingAudioCues.push({ kind: "stage_up", stage: this.stage, intensity: 1.0 });
      if (this.stage === 2) {
        this.pushPopup("2단계 · 뇌절 가속!", "속도선 MAX + 에스프레소 충전!", "2", "#FBBC05");
        if (this.espressoOverdoseRemainingSec < 1.5) {
          this.espressoOverdoseRemainingSec = Math.max(this.espressoOverdoseRemainingSec, 3.5);
        }
      } else if (this.stage === 3) {
        this.pushPopup("쌈@뽕 OVERDRIVE!!", "3단계 무지개 FEVER 5x 점수!", "3", "#EA4335");
        this.espressoOverdoseRemainingSec = Math.max(this.espressoOverdoseRemainingSec, 6.0);
      }
    }
  }

  public applyBackendSync(resp: RustChaosSyncResponse): void {
    if (!this.enabled || !resp.chaosEnabled) return;
    if (resp.score > this.score) this.score = resp.score;
    if (resp.maxCombo > this.maxCombo) this.maxCombo = resp.maxCombo;
  }

  public getMultiplier(): number {
    switch (this.stage) {
      case 3:
        return 5;
      case 2:
        return 3;
      case 1:
        return 2;
      default:
        return 1;
    }
  }

  private pushPopup(text: string, subtext: string, stageStr: string, color: string): void {
    const stageNum = (Number(stageStr) || this.stage) as ChaosStage;
    if (this.pendingPopups.length >= 6) {
      this.pendingPopups.shift();
    }
    this.pendingPopups.push({
      id: this.nextPopupId++,
      text,
      subtext,
      stage: stageNum,
      color,
      ttlSec: 1.45,
    });
  }

  private lerpNum(a: number, b: number, t: number): number {
    return a + (b - a) * clamp(t, 0, 1);
  }

  public buildSnapshot(): ChaosSnapshot {
    let anyMutated = false;
    for (let i = 0; i < this.destructibles.length; i++) {
      if (this.destructibles[i].state !== "intact") {
        anyMutated = true;
        break;
      }
    }

    const attackPhase =
      this.attackTimerSec > 0 && this.attackDurationSec > 0
        ? clamp(1.0 - this.attackTimerSec / this.attackDurationSec, 0.0, 1.0)
        : 0.0;
    const laserPhase =
      this.laserActive && this.laserDurationSec > 0
        ? clamp(1.0 - this.laserTimerSec / this.laserDurationSec, 0.0, 1.0)
        : 0.0;

    const fovKickDeg = !this.enabled
      ? 0.0
      : (this.espressoOverdoseRemainingSec > 0 ? 11.5 : 0.0) +
        (this.waterTurboActive ? 6.5 : 0.0) +
        (this.stage === 3 ? 4.0 : this.stage === 2 ? 2.0 : 0.0);

    return {
      chaosEnabled: this.enabled,
      stage: this.stage,
      stageLabel: CHAOS_STAGE_LABELS[this.stage],
      combo: this.combo,
      maxCombo: this.maxCombo,
      score: Math.round(this.score),
      fever: Math.round(this.fever * 100) / 100,
      comboTimerSec: Math.round(this.comboTimerSec * 100) / 100,
      multiplier: this.getMultiplier(),
      overwaterHelicopter: this.overwaterHelicopter,
      waterZoneId: this.waterZoneId,
      waterVortexIntensity: this.waterVortexIntensity,
      waterTurboActive: this.waterTurboActive,
      propellerScale: this.propellerScale,
      propellerOmegaOverride: this.propellerOmegaOverride,
      helicopterLiftY: this.helicopterLiftY,
      espressoOverdoseRemainingSec: this.espressoOverdoseRemainingSec,
      rainbowTrailActive: this.enabled && (this.espressoOverdoseRemainingSec > 0 || this.stage >= 2),
      activeAttack: this.activeAttack,
      attackPhase,
      latestAttackImpact: this.latestAttackImpact,
      slamPulse: this.slamPulse,
      slamOriginX: this.slamOriginX,
      slamOriginY: this.slamOriginY,
      slamOriginZ: this.slamOriginZ,
      laserActive: this.laserActive,
      laserPhase,
      laserOriginX: this.laserOriginX,
      laserOriginY: this.laserOriginY,
      laserOriginZ: this.laserOriginZ,
      laserYaw: this.laserYaw,
      laserLengthM: this.laserLengthM,
      laserIsDino: this.laserIsDino,
      stanState: this.stanState,
      stanMounted: this.stanState === "mounted",
      stanNearPrompt: this.stanNearPrompt,
      stanX: this.stanX,
      stanY: this.stanY,
      stanZ: this.stanZ,
      stanYaw: this.stanYaw,
      stanRotX: this.stanRotX,
      stanRotZ: this.stanRotZ,
      stanScale: this.stanScale,
      stanStarFlash: this.stanStarFlash,
      treesSmashed: this.treesSmashed,
      propsSmashed: this.propsSmashed,
      waymosSmashed: this.waymosSmashed,
      slams: this.slams,
      lasersFired: this.lasersFired,
      stanOrbits: this.stanOrbits,
      hasActiveVisualMutations: anyMutated || this.stanState !== "grounded" || this.hasSceneSynced === false,
      fovKickDeg,
    };
  }
}

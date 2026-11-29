import * as THREE from "three";
import type {
  ChaosSnapshot,
  DestructibleItem,
  DestructibleKind,
  SceneDestructiblePlacement,
} from "./types.js";
import { evaluateChaosAttackEnvelope } from "./types.js";

export interface WorldWaymoVisual {
  root: THREE.Object3D;
  instancedIndex?: number;
}

export interface WorldParkedWaymoSpec {
  id: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  chaosOverride?: {
    x: number;
    y: number;
    z: number;
    yaw: number;
    rotX: number;
    rotZ: number;
    sx: number;
    sy: number;
    sz: number;
  } | null;
}

export interface WorldBatchTransform {
  x: number;
  y: number;
  z: number;
  ry?: number;
  rotY?: number;
  s?: number;
  scale?: number;
  sx?: number;
  sy?: number;
  sz?: number;
  mat4?: THREE.Matrix4;
  _chaosOrigMat4?: THREE.Matrix4;
}

export interface WorldDynamicBatch {
  name?: string;
  category?: string;
  transforms?: WorldBatchTransform[];
  placements?: WorldBatchTransform[];
  meshes?: THREE.InstancedMesh[];
}

export interface WorldLike {
  root: THREE.Object3D;
  _cullForceRebuild?: boolean;
  treeDynamicBatches?: WorldDynamicBatch[] | null;
  propDynamicBatches?: WorldDynamicBatch[] | null;
  androidDessertsV2Group?: THREE.Object3D | null;
  pinwheelV2RotorBatches?: THREE.InstancedMesh[] | null;
  pinwheelV2Specs?: Array<{ x: number; y: number; z: number; rotY?: number }>;
  waymoVisuals?: WorldWaymoVisual[];
  parkedWaymoSpecs?: WorldParkedWaymoSpec[];
  stanEncounter?: {
    monumentRig?: THREE.Object3D | null;
    nodes?: {
      body?: THREE.Object3D | null;
      plinth?: THREE.Object3D | null;
      neckHead?: THREE.Object3D | null;
      lowerJaw?: THREE.Object3D | null;
    };
  } | null;
}

export interface StanCradleAttachmentPose {
  x: number;
  y: number;
  z: number;
  threeRotationY: number;
  pitchRad: number;
  rollRad: number;
}

interface WheelSparkSlot {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  age: number;
  maxAge: number;
  vx: number;
  vy: number;
  vz: number;
}

interface ImpactBurstParticle {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  age: number;
  maxAge: number;
  vx: number;
  vy: number;
  vz: number;
  angVx: number;
  angVy: number;
  angVz: number;
  isSplinter: boolean;
}

const _pos = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, "YXZ");
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);
const _mat4 = new THREE.Matrix4();
const _invParentMat4 = new THREE.Matrix4();
const _worldTargetPos = new THREE.Vector3();
const _cradleLocalPos = new THREE.Vector3();
const _color = new THREE.Color();

export class ChaosVfxAndWorldAdapter {
  private readonly vfxRoot: THREE.Group;
  private readonly vortexRing: THREE.Mesh;
  private readonly vortexMat: THREE.MeshBasicMaterial;
  private readonly slamRing: THREE.Mesh;
  private readonly slamMat: THREE.MeshBasicMaterial;
  private readonly laserGroup: THREE.Group;
  private readonly laserCore: THREE.Mesh;
  private readonly laserCoreMat: THREE.MeshBasicMaterial;
  private readonly laserAura: THREE.Mesh;
  private readonly laserAuraMat: THREE.MeshBasicMaterial;
  private readonly starFlash: THREE.Mesh;
  private readonly starMat: THREE.MeshBasicMaterial;

  // F-02: 24-slot Rear Wheel Contact Sparks (ground-level only, zero hero-occluding spheres!)
  private readonly wheelSparks: WheelSparkSlot[] = [];
  private sparkAccumSec = 0;
  private sparkCursor = 0;

  // F-03: Concept A (Golden-White Crescent Wing Slash Arc) & Concept B (Elastic Kick Motion Smear Arcs + Splinters)
  private readonly wingSlashGroup: THREE.Group;
  private readonly wingSlashOuterMat: THREE.MeshBasicMaterial;
  private readonly wingSlashCoreMat: THREE.MeshBasicMaterial;
  private readonly kickSmearGroup: THREE.Group;
  private readonly kickSmearPrimaryMat: THREE.MeshBasicMaterial;
  private readonly kickSmearSecondaryMat: THREE.MeshBasicMaterial;
  private readonly impactParticles: ImpactBurstParticle[] = [];
  private impactCursor = 0;
  private lastAttackImpactSeq = -1;

  // F-04: Stan T-Rex Option C (Tiny-Arms Comedy Cradle) attachment state
  private readonly cradlePoseOut: StanCradleAttachmentPose = {
    x: 0,
    y: 0,
    z: 0,
    threeRotationY: 0,
    pitchRad: 0.16,
    rollRad: 0,
  };
  private hasValidCradlePose = false;

  private worldExtracted = false;
  private treeBatchOffset = 0;
  private propBatchOffset = 1000;
  private stanOrigBodyPos: { x: number; y: number; z: number } | null = null;
  private stanOrigBodyRot: { x: number; y: number; z: number } | null = null;
  private dessertOrigStates = new Map<
    string,
    { x: number; y: number; z: number; rx: number; ry: number; rz: number; sx: number; sy: number; sz: number }
  >();

  constructor(scene: THREE.Scene) {
    this.vfxRoot = new THREE.Group();
    this.vfxRoot.name = "Chaos_Overdrive_VFX_Root";
    scene.add(this.vfxRoot);

    // 1. Water Helicopter Swirling Vortex Ring
    const vortexGeo = new THREE.RingGeometry(1.15, 2.85, 36);
    vortexGeo.rotateX(-Math.PI * 0.5);
    this.vortexMat = new THREE.MeshBasicMaterial({
      color: "#38bdf8",
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.vortexRing = new THREE.Mesh(vortexGeo, this.vortexMat);
    this.vortexRing.visible = false;
    this.vfxRoot.add(this.vortexRing);

    // 2. Space Slam Shockwave Ring
    const slamGeo = new THREE.RingGeometry(0.75, 1.45, 36);
    slamGeo.rotateX(-Math.PI * 0.5);
    this.slamMat = new THREE.MeshBasicMaterial({
      color: "#fbbc05",
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.slamRing = new THREE.Mesh(slamGeo, this.slamMat);
    this.slamRing.visible = false;
    this.vfxRoot.add(this.slamRing);

    // 3. 45m Giant Beak / Dino Laser Beam
    this.laserGroup = new THREE.Group();
    this.laserGroup.visible = false;
    const coreGeo = new THREE.CylinderGeometry(0.42, 0.24, 1.0, 14, 1, true);
    coreGeo.rotateX(-Math.PI * 0.5);
    coreGeo.translate(0, 0, -0.5);
    this.laserCoreMat = new THREE.MeshBasicMaterial({
      color: "#fff8c6",
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.laserCore = new THREE.Mesh(coreGeo, this.laserCoreMat);

    const auraGeo = new THREE.CylinderGeometry(1.45, 0.72, 1.0, 14, 1, true);
    auraGeo.rotateX(-Math.PI * 0.5);
    auraGeo.translate(0, 0, -0.5);
    this.laserAuraMat = new THREE.MeshBasicMaterial({
      color: "#ff3b8b",
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.laserAura = new THREE.Mesh(auraGeo, this.laserAuraMat);
    this.laserGroup.add(this.laserAura, this.laserCore);
    this.vfxRoot.add(this.laserGroup);

    // 4. Stan Orbit Star Flash
    const starGeo = new THREE.OctahedronGeometry(2.6, 0);
    this.starMat = new THREE.MeshBasicMaterial({
      color: "#fffbeb",
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.starFlash = new THREE.Mesh(starGeo, this.starMat);
    this.starFlash.visible = false;
    this.vfxRoot.add(this.starFlash);

    // 5. F-02: 24-Slot Rear Wheel Contact Sparks (thin ground needles behind rear tire, Y <= 0.55m)
    const sparkNeedleGeo = new THREE.BoxGeometry(0.032, 0.032, 0.28);
    for (let i = 0; i < 24; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: "#fbbc05",
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.Mesh(sparkNeedleGeo, mat);
      mesh.visible = false;
      this.vfxRoot.add(mesh);
      this.wheelSparks.push({
        mesh,
        mat,
        active: false,
        age: 0,
        maxAge: 0.24,
        vx: 0,
        vy: 0,
        vz: 0,
      });
    }

    // 6. F-03 Concept A: Subtle Golden-White Crescent Wing Slash Arc (weakened so feathered wing motion takes center stage)
    this.wingSlashGroup = new THREE.Group();
    this.wingSlashGroup.visible = false;
    const slashOuterGeo = new THREE.RingGeometry(1.04, 1.42, 24, 1, -Math.PI * 0.32, Math.PI * 0.64);
    slashOuterGeo.rotateX(-Math.PI * 0.5);
    this.wingSlashOuterMat = new THREE.MeshBasicMaterial({
      color: "#fbbc05",
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const slashCoreGeo = new THREE.RingGeometry(1.16, 1.34, 24, 1, -Math.PI * 0.28, Math.PI * 0.56);
    slashCoreGeo.rotateX(-Math.PI * 0.5);
    this.wingSlashCoreMat = new THREE.MeshBasicMaterial({
      color: "#fffbeb",
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.wingSlashGroup.add(
      new THREE.Mesh(slashOuterGeo, this.wingSlashOuterMat),
      new THREE.Mesh(slashCoreGeo, this.wingSlashCoreMat)
    );
    this.vfxRoot.add(this.wingSlashGroup);

    // 7. F-03 Concept B: Double White Cartoon Kick Motion Smear Arcs
    this.kickSmearGroup = new THREE.Group();
    this.kickSmearGroup.visible = false;
    const smearGeo1 = new THREE.RingGeometry(0.95, 1.32, 24, 1, -Math.PI * 0.42, Math.PI * 0.82);
    smearGeo1.rotateX(-Math.PI * 0.5);
    const smearGeo2 = new THREE.RingGeometry(1.38, 1.62, 24, 1, -Math.PI * 0.36, Math.PI * 0.72);
    smearGeo2.rotateX(-Math.PI * 0.5);
    this.kickSmearPrimaryMat = new THREE.MeshBasicMaterial({
      color: "#ffffff",
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.kickSmearSecondaryMat = new THREE.MeshBasicMaterial({
      color: "#fed7aa",
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const smearMesh2 = new THREE.Mesh(smearGeo2, this.kickSmearSecondaryMat);
    smearMesh2.position.y = 0.06;
    this.kickSmearGroup.add(new THREE.Mesh(smearGeo1, this.kickSmearPrimaryMat), smearMesh2);
    this.vfxRoot.add(this.kickSmearGroup);

    // 8. F-03 Impact Sparks (A) & Flying Wood/Debris Splinters (B) Pool (18 slots)
    const sparkGeo = new THREE.OctahedronGeometry(0.11, 0);
    const splinterGeo = new THREE.BoxGeometry(0.055, 0.032, 0.26);
    for (let i = 0; i < 18; i++) {
      const isSplinter = i >= 9;
      const mat = new THREE.MeshBasicMaterial({
        color: isSplinter ? "#b45309" : "#fef08a",
        transparent: true,
        opacity: 0,
        depthWrite: isSplinter,
      });
      const mesh = new THREE.Mesh(isSplinter ? splinterGeo : sparkGeo, mat);
      mesh.visible = false;
      this.vfxRoot.add(mesh);
      this.impactParticles.push({
        mesh,
        mat,
        active: false,
        age: 0,
        maxAge: 0.36,
        vx: 0,
        vy: 0,
        vz: 0,
        angVx: 0,
        angVy: 0,
        angVz: 0,
        isSplinter,
      });
    }
  }

  public getStanCradleAttachmentPose(): StanCradleAttachmentPose | null {
    return this.hasValidCradlePose ? this.cradlePoseOut : null;
  }

  public tryExtractSceneDestructibles(world: WorldLike | null): SceneDestructiblePlacement[] | null {
    if (!world || this.worldExtracted) return null;
    const hasTrees = Boolean(world.treeDynamicBatches && world.treeDynamicBatches.length > 0);
    const hasProps = Boolean(world.propDynamicBatches && world.propDynamicBatches.length > 0);
    if (!hasTrees && !hasProps) return null;

    const placements: SceneDestructiblePlacement[] = [];

    if (world.treeDynamicBatches) {
      for (let b = 0; b < world.treeDynamicBatches.length; b++) {
        const batch = world.treeDynamicBatches[b];
        const trs = batch.transforms || [];
        for (let i = 0; i < trs.length; i++) {
          const tr = trs[i];
          const sc = tr.s ?? tr.scale ?? 1.0;
          if (sc > 1.42) continue;
          if (!tr._chaosOrigMat4 && tr.mat4) {
            tr._chaosOrigMat4 = new THREE.Matrix4().copy(tr.mat4);
          }
          placements.push({
            id: `tree_${b}_${i}`,
            kind: "tree",
            batchIndex: this.treeBatchOffset + b,
            instanceIndex: i,
            x: tr.x,
            y: tr.y,
            z: tr.z,
            rotY: tr.ry ?? tr.rotY ?? 0,
            sx: tr.sx ?? sc,
            sy: tr.sy ?? sc,
            sz: tr.sz ?? sc,
            radiusM: 1.45 * sc,
          });
        }
      }
    }

    if (world.propDynamicBatches) {
      for (let b = 0; b < world.propDynamicBatches.length; b++) {
        const batch = world.propDynamicBatches[b];
        const pls = batch.placements || [];
        const nameHint = `${batch.name || ""} ${batch.category || ""} ${batch.meshes?.[0]?.name || ""}`.toLowerCase();
        const kind = classifyPropKind(nameHint);
        const rad = kind === "lamp" ? 0.95 : kind === "planter" ? 1.45 : 1.15;

        for (let i = 0; i < pls.length; i++) {
          const pl = pls[i];
          if (!pl._chaosOrigMat4 && pl.mat4) {
            pl._chaosOrigMat4 = new THREE.Matrix4().copy(pl.mat4);
          }
          const sx = pl.sx ?? pl.scale ?? 1.0;
          const sy = pl.sy ?? pl.scale ?? 1.0;
          const sz = pl.sz ?? pl.scale ?? 1.0;
          placements.push({
            id: `prop_${b}_${i}`,
            kind,
            batchIndex: this.propBatchOffset + b,
            instanceIndex: i,
            x: pl.x,
            y: pl.y,
            z: pl.z,
            rotY: pl.rotY ?? pl.ry ?? 0,
            sx,
            sy,
            sz,
            radiusM: rad,
          });
        }
      }
    }

    if (world.androidDessertsV2Group) {
      const chs = world.androidDessertsV2Group.children;
      for (let i = 0; i < chs.length; i++) {
        const ch = chs[i];
        const id = `dessert_${i}`;
        this.dessertOrigStates.set(id, {
          x: ch.position.x,
          y: ch.position.y,
          z: ch.position.z,
          rx: ch.rotation.x,
          ry: ch.rotation.y,
          rz: ch.rotation.z,
          sx: ch.scale.x,
          sy: ch.scale.y,
          sz: ch.scale.z,
        });
        placements.push({
          id,
          kind: "dessert",
          batchIndex: -2,
          instanceIndex: i,
          x: ch.position.x,
          y: ch.position.y,
          z: ch.position.z,
          rotY: ch.rotation.y,
          sx: ch.scale.x,
          sy: ch.scale.y,
          sz: ch.scale.z,
          radiusM: 1.5,
        });
      }
    }

    if (world.parkedWaymoSpecs) {
      for (let i = 0; i < world.parkedWaymoSpecs.length; i++) {
        const pk = world.parkedWaymoSpecs[i];
        placements.push({
          id: `waymo_parked_${i}`,
          kind: "waymo_parked",
          batchIndex: -3,
          instanceIndex: i,
          x: pk.x,
          y: pk.y,
          z: pk.z,
          rotY: pk.yaw,
          sx: 1,
          sy: 1,
          sz: 1,
          radiusM: 2.35,
        });
      }
    }

    this.worldExtracted = true;
    return placements;
  }

  private spawnAttackImpactBurst(
    kind: "wing_left" | "wing_right" | "kick",
    tx: number,
    ty: number,
    tz: number,
    heroYaw: number
  ): void {
    const isKick = kind === "kick";
    const fwdX = Math.sin(heroYaw);
    const fwdZ = -Math.cos(heroYaw);
    const rightX = Math.cos(heroYaw);
    const rightZ = Math.sin(heroYaw);
    const sideSign = kind === "wing_left" ? -1 : 1;

    for (let n = 0; n < 7; n++) {
      // Pick from spark half (0..8) for wing slash A, or splinter+spark mix for kick B
      const baseIdx = isKick ? 9 + ((this.impactCursor + n) % 9) : (this.impactCursor + n) % 9;
      const p = this.impactParticles[baseIdx];
      p.active = true;
      p.age = 0;
      p.maxAge = isKick ? 0.42 : 0.32;
      p.mesh.visible = true;
      p.mesh.position.set(tx, ty + 0.15 * (n % 3), tz);
      const angle = (n / 7) * Math.PI * 1.4 - Math.PI * 0.7;
      const speed = 5.5 + (n % 3) * 2.4;
      const lat = Math.cos(angle) * sideSign;
      const fwd = Math.sin(angle) + 0.4;
      p.vx = (rightX * lat + fwdX * fwd) * speed;
      p.vy = 2.8 + (n % 4) * 1.3;
      p.vz = (rightZ * lat + fwdZ * fwd) * speed;
      p.angVx = (n - 3) * 9.0;
      p.angVy = (n % 2 === 0 ? 1 : -1) * 12.0;
      p.angVz = (2 - n) * 8.0;
      if (!p.isSplinter && p.mat.color) {
        p.mat.color.set(n % 2 === 0 ? "#fffbeb" : "#fbbc05");
      } else if (p.isSplinter && p.mat.color) {
        p.mat.color.set(n % 2 === 0 ? "#d97706" : "#92400e");
      }
      p.mat.opacity = 0.95;
    }
    this.impactCursor = (this.impactCursor + 7) % 9;
  }

  public updatePostWorld(
    dt: number,
    simTime: number,
    heroX: number,
    heroY: number,
    heroZ: number,
    heroYaw: number,
    snap: ChaosSnapshot,
    destructibles: ReadonlyArray<DestructibleItem>,
    waymoStates: ReadonlyArray<{ chaosOverride?: WorldParkedWaymoSpec["chaosOverride"] }> | null,
    world: WorldLike | null
  ): StanCradleAttachmentPose | null {
    this.hasValidCradlePose = false;

    // 1. Water Vortex Ring
    if (snap.chaosEnabled && snap.overwaterHelicopter && snap.waterVortexIntensity > 0.05) {
      this.vortexRing.visible = true;
      this.vortexRing.position.set(heroX, 0.08, heroZ);
      this.vortexRing.rotation.y = simTime * (snap.waterTurboActive ? 14.0 : 9.5);
      const pulse = 1.0 + 0.14 * Math.sin(simTime * 16.0);
      this.vortexRing.scale.setScalar((snap.waterTurboActive ? 1.35 : 1.05) * pulse);
      this.vortexMat.opacity = 0.42 * snap.waterVortexIntensity;
      _color.set(snap.waterTurboActive ? "#22d3ee" : "#38bdf8");
      if (this.vortexMat.color) this.vortexMat.color.copy(_color);
    } else {
      this.vortexRing.visible = false;
    }

    // 2. Space Slam Shockwave Ring
    if (snap.slamPulse > 0.02) {
      this.slamRing.visible = true;
      const expand = 1.0 + (1.0 - snap.slamPulse) * 5.2;
      this.slamRing.position.set(snap.slamOriginX, snap.slamOriginY + 0.1, snap.slamOriginZ);
      this.slamRing.scale.setScalar(expand);
      this.slamMat.opacity = snap.slamPulse * 0.85;
    } else {
      this.slamRing.visible = false;
    }

    // 3. 45m Giant Beak / Dino Laser Beam
    if (snap.laserActive) {
      this.laserGroup.visible = true;
      this.laserGroup.position.set(snap.laserOriginX, snap.laserOriginY, snap.laserOriginZ);
      this.laserGroup.rotation.set(0, -snap.laserYaw, 0, "YXZ");
      const fade = Math.sin(Math.min(1, snap.laserPhase) * Math.PI);
      const girth = (snap.laserIsDino ? 1.5 : 1.0) * (0.75 + 0.45 * fade);
      this.laserGroup.scale.set(girth, girth, snap.laserLengthM);
      this.laserCoreMat.opacity = 0.9 * fade;
      this.laserAuraMat.opacity = 0.52 * fade;
      if (this.laserAuraMat.color) {
        this.laserAuraMat.color.setHSL((simTime * 2.2) % 1.0, 0.95, 0.58);
      }
    } else {
      this.laserGroup.visible = false;
    }

    // 4. F-02: Rear Wheel Contact Sparks Only (ground-level y <= 0.55m behind rear tire, ZERO central spheres!)
    const fwdX = Math.sin(heroYaw);
    const fwdZ = -Math.cos(heroYaw);
    const rightX = Math.cos(heroYaw);
    const rightZ = Math.sin(heroYaw);

    if (snap.chaosEnabled && snap.rainbowTrailActive && !snap.stanMounted) {
      this.sparkAccumSec += dt;
      if (this.sparkAccumSec >= 0.022) {
        this.sparkAccumSec = 0;
        for (let k = 0; k < 2; k++) {
          const slot = this.wheelSparks[this.sparkCursor];
          this.sparkCursor = (this.sparkCursor + 1) % this.wheelSparks.length;
          const sideJitter = (k === 0 ? -1 : 1) * (0.08 + (this.sparkCursor % 3) * 0.05);
          slot.active = true;
          slot.age = 0;
          slot.maxAge = 0.22;
          slot.mesh.visible = true;
          slot.mesh.position.set(
            heroX - fwdX * 0.78 + rightX * sideJitter,
            heroY + 0.10,
            heroZ - fwdZ * 0.78 + rightZ * sideJitter
          );
          slot.mesh.rotation.set(0.18, -heroYaw + sideJitter * 1.4, 0, "YXZ");
          slot.vx = -fwdX * 3.8 + rightX * sideJitter * 6.5;
          slot.vy = 0.95 + (this.sparkCursor % 3) * 0.35;
          slot.vz = -fwdZ * 3.8 + rightZ * sideJitter * 6.5;
          if (slot.mat.color) {
            slot.mat.color.setHSL((simTime * 2.4 + this.sparkCursor * 0.07) % 1.0, 0.95, 0.62);
          }
          slot.mat.opacity = 0.88;
        }
      }
    }
    for (let i = 0; i < this.wheelSparks.length; i++) {
      const sp = this.wheelSparks[i];
      if (!sp.active) continue;
      sp.age += dt;
      if (sp.age >= sp.maxAge || !snap.chaosEnabled) {
        sp.active = false;
        sp.mesh.visible = false;
      } else {
        const u = sp.age / sp.maxAge;
        sp.mesh.position.x += sp.vx * dt;
        sp.mesh.position.y = Math.min(heroY + 0.52, sp.mesh.position.y + sp.vy * dt);
        sp.mesh.position.z += sp.vz * dt;
        sp.vy -= 5.5 * dt;
        sp.mat.opacity = 0.85 * (1.0 - u);
        sp.mesh.scale.set(1.0 - u * 0.5, 1.0 - u * 0.5, 1.0 + u * 0.6);
      }
    }

    // 5. F-03: Concept A (Golden Wing Slash Arc) & Concept B (Elastic Kick Motion Smear Arcs + Impact Burst)
    if (
      snap.chaosEnabled &&
      snap.latestAttackImpact &&
      snap.latestAttackImpact.seq !== this.lastAttackImpactSeq &&
      snap.attackPhase < 0.35
    ) {
      this.lastAttackImpactSeq = snap.latestAttackImpact.seq;
      this.spawnAttackImpactBurst(
        snap.latestAttackImpact.kind,
        snap.latestAttackImpact.targetX,
        snap.latestAttackImpact.targetY,
        snap.latestAttackImpact.targetZ,
        heroYaw
      );
    }

    const attackEnv = snap.chaosEnabled ? evaluateChaosAttackEnvelope(snap.attackPhase) : 0;
    const isWingAttack = snap.activeAttack === "wing_left" || snap.activeAttack === "wing_right";
    const isKickAttack = snap.activeAttack === "kick";

    if (isWingAttack && attackEnv > 0.03) {
      const sideSign = snap.activeAttack === "wing_left" ? -1 : 1;
      this.wingSlashGroup.visible = true;
      this.wingSlashGroup.position.set(
        heroX + rightX * sideSign * 0.38 + fwdX * 0.14,
        heroY + 0.88,
        heroZ + rightZ * sideSign * 0.38 + fwdZ * 0.14
      );
      const sweepYaw = -heroYaw + sideSign * (-0.25 + snap.attackPhase * 0.62);
      this.wingSlashGroup.rotation.set(0.18, sweepYaw, sideSign * -0.22, "YXZ");
      const slashScale = 0.72 + 0.20 * attackEnv;
      this.wingSlashGroup.scale.set(sideSign * slashScale, 1.0, slashScale);
      this.wingSlashOuterMat.opacity = 0.22 * attackEnv;
      this.wingSlashCoreMat.opacity = 0.32 * attackEnv;
    } else {
      this.wingSlashGroup.visible = false;
    }

    if (isKickAttack && attackEnv > 0.03) {
      this.kickSmearGroup.visible = true;
      this.kickSmearGroup.position.set(
        heroX + rightX * 0.35 + fwdX * 0.24,
        heroY + 0.58,
        heroZ + rightZ * 0.35 + fwdZ * 0.24
      );
      const kickSweepYaw = -heroYaw + 0.25 + snap.attackPhase * 0.72;
      this.kickSmearGroup.rotation.set(0.32, kickSweepYaw, -0.36, "YXZ");
      const kickScale = 0.88 + 0.38 * attackEnv;
      this.kickSmearGroup.scale.set(kickScale, 1.0, kickScale);
      this.kickSmearPrimaryMat.opacity = 0.88 * attackEnv;
      this.kickSmearSecondaryMat.opacity = 0.72 * attackEnv;
    } else {
      this.kickSmearGroup.visible = false;
    }

    for (let i = 0; i < this.impactParticles.length; i++) {
      const p = this.impactParticles[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.maxAge || !snap.chaosEnabled) {
        p.active = false;
        p.mesh.visible = false;
      } else {
        const u = p.age / p.maxAge;
        p.mesh.position.x += p.vx * dt;
        p.mesh.position.y += p.vy * dt;
        p.mesh.position.z += p.vz * dt;
        p.vy -= 14.0 * dt;
        p.mesh.rotation.x += p.angVx * dt;
        p.mesh.rotation.y += p.angVy * dt;
        p.mesh.rotation.z += p.angVz * dt;
        p.mat.opacity = (1.0 - u) * 0.95;
      }
    }

    // 6. F-04: Stan T-Rex Inverse-Matrix World Sync + Option C (Tiny-Arms Comedy Cradle) Attachment Socket
    if (world?.stanEncounter?.nodes?.body) {
      const body = world.stanEncounter.nodes.body;
      const parentRig = body.parent || world.stanEncounter.monumentRig;
      if (!this.stanOrigBodyPos) {
        this.stanOrigBodyPos = { x: body.position.x, y: body.position.y, z: body.position.z };
        this.stanOrigBodyRot = { x: body.rotation.x, y: body.rotation.y, z: body.rotation.z };
      }

      if (!snap.chaosEnabled) {
        body.position.set(this.stanOrigBodyPos.x, this.stanOrigBodyPos.y, this.stanOrigBodyPos.z);
        if (this.stanOrigBodyRot) {
          body.rotation.set(this.stanOrigBodyRot.x, this.stanOrigBodyRot.y, this.stanOrigBodyRot.z);
        }
        body.scale.setScalar(1.0);
        body.updateMatrixWorld(true);
      } else if (parentRig) {
        parentRig.updateMatrixWorld(true);
        _invParentMat4.copy(parentRig.matrixWorld).invert();

        const isMounted = snap.stanState === "mounted";
        const stompFreq = 11.5;
        const stompBob = isMounted ? Math.abs(Math.sin(simTime * stompFreq)) * 0.26 : 0;
        const waddleRoll = isMounted ? Math.sin(simTime * stompFreq) * 0.048 : snap.stanRotZ;

        // Convert desired world position (snap.stanX, snap.stanY + stompBob, snap.stanZ) into parentRig local space!
        _worldTargetPos.set(snap.stanX, snap.stanY + stompBob, snap.stanZ);
        _worldTargetPos.applyMatrix4(_invParentMat4);

        body.position.set(
          _worldTargetPos.x,
          this.stanOrigBodyPos.y + _worldTargetPos.y,
          _worldTargetPos.z
        );

        // Stan's GLB faces +Z locally while hero headingYaw=0 faces -Z; add Math.PI and subtract parentRig.rotation.y (0.38 rad)
        const parentYaw = parentRig.rotation?.y || 0.38;
        const localYaw = -snap.stanYaw + Math.PI - parentYaw;
        body.rotation.set(snap.stanRotX, localYaw, waddleRoll, "YXZ");
        body.scale.setScalar(snap.stanScale);
        body.updateMatrixWorld(true);

        // Option C (Tiny-Arms Comedy Cradle): Lock Pelican + G-Bike directly into Stan's tiny front arms cleanly outside his front ribcage!
        if (isMounted) {
          // Placed at z = 2.06 in front of Stan's chest/tiny hands so the bronze ribcage bars stay behind the Pelican!
          _cradleLocalPos.set(0.0, 1.18, 2.06);
          body.localToWorld(_cradleLocalPos);

          this.cradlePoseOut.x = _cradleLocalPos.x;
          this.cradlePoseOut.y = _cradleLocalPos.y;
          this.cradlePoseOut.z = _cradleLocalPos.z;
          this.cradlePoseOut.threeRotationY = -snap.stanYaw;
          this.cradlePoseOut.pitchRad = 0.16 + Math.sin(simTime * stompFreq * 2.0) * 0.035;
          this.cradlePoseOut.rollRad = -waddleRoll * 0.85;
          this.hasValidCradlePose = true;
        }
      }
    }

    if (snap.stanStarFlash > 0.04) {
      this.starFlash.visible = true;
      this.starFlash.position.set(snap.stanX, Math.max(12, snap.stanY), snap.stanZ);
      this.starFlash.rotation.y = simTime * 9.0;
      this.starFlash.scale.setScalar(1.2 + snap.stanStarFlash * 3.8);
      this.starMat.opacity = snap.stanStarFlash;
    } else {
      this.starFlash.visible = false;
    }

    // 7. Sync Destructibles back to World Instanced Meshes / Moving & Parked Waymos
    if (!world) return this.getStanCradleAttachmentPose();
    let mutatedBatches = false;

    for (let i = 0; i < destructibles.length; i++) {
      const d = destructibles[i];

      if (d.batchIndex >= this.propBatchOffset && world.propDynamicBatches) {
        const bIdx = d.batchIndex - this.propBatchOffset;
        const batch = world.propDynamicBatches[bIdx];
        const pl = batch?.placements?.[d.instanceIndex];
        if (pl && pl.mat4) {
          if (d.state === "intact") {
            if (pl._chaosOrigMat4) pl.mat4.copy(pl._chaosOrigMat4);
          } else {
            _pos.set(d.x, d.y, d.z);
            _euler.set(d.rotX, d.rotY, d.rotZ, "YXZ");
            _quat.setFromEuler(_euler);
            _scale.set(d.scaleX, d.scaleY, d.scaleZ);
            pl.mat4.compose(_pos, _quat, _scale);
            mutatedBatches = true;
          }
        }
      } else if (d.batchIndex >= 0 && d.batchIndex < this.propBatchOffset && world.treeDynamicBatches) {
        const batch = world.treeDynamicBatches[d.batchIndex];
        const tr = batch?.transforms?.[d.instanceIndex];
        if (tr && tr.mat4) {
          if (d.state === "intact") {
            if (tr._chaosOrigMat4) tr.mat4.copy(tr._chaosOrigMat4);
          } else {
            _pos.set(d.x, d.y, d.z);
            _euler.set(d.rotX, d.rotY, d.rotZ, "YXZ");
            _quat.setFromEuler(_euler);
            _scale.set(d.scaleX, d.scaleY, d.scaleZ);
            tr.mat4.compose(_pos, _quat, _scale);
            mutatedBatches = true;
          }
        }
      } else if (d.batchIndex === -2 && world.androidDessertsV2Group) {
        const ch = world.androidDessertsV2Group.children[d.instanceIndex];
        const orig = this.dessertOrigStates.get(d.id);
        if (ch && orig) {
          if (d.state === "intact") {
            ch.position.set(orig.x, orig.y, orig.z);
            ch.rotation.set(orig.rx, orig.ry, orig.rz);
            ch.scale.set(orig.sx, orig.sy, orig.sz);
          } else {
            ch.position.set(d.x, d.y, d.z);
            ch.rotation.set(d.rotX, d.rotY, d.rotZ);
            ch.scale.set(d.scaleX, d.scaleY, d.scaleZ);
          }
        }
      } else if (d.batchIndex === -3 && world.parkedWaymoSpecs) {
        const pk = world.parkedWaymoSpecs[d.instanceIndex];
        if (pk) {
          pk.chaosOverride =
            d.state === "intact"
              ? null
              : {
                  x: d.x,
                  y: d.y,
                  z: d.z,
                  yaw: -d.rotY,
                  rotX: d.rotX,
                  rotZ: d.rotZ,
                  sx: d.scaleX,
                  sy: d.scaleY,
                  sz: d.scaleZ,
                };
        }
      } else if (d.kind === "waymo_moving" && waymoStates) {
        const ws = waymoStates[d.instanceIndex];
        if (ws) {
          ws.chaosOverride =
            d.state === "intact"
              ? null
              : {
                  x: d.x,
                  y: d.y,
                  z: d.z,
                  yaw: -d.rotY,
                  rotX: d.rotX,
                  rotZ: d.rotZ,
                  sx: d.scaleX,
                  sy: d.scaleY,
                  sz: d.scaleZ,
                };
        }
      } else if (d.kind === "pinwheel" && world.pinwheelV2RotorBatches) {
        for (let b = 0; b < world.pinwheelV2RotorBatches.length; b++) {
          const inst = world.pinwheelV2RotorBatches[b];
          if (d.state !== "intact" && d.instanceIndex < inst.count) {
            _pos.set(d.x, d.y + 3.1 * d.scaleY, d.z);
            _euler.set(d.rotX, d.rotY, d.rotZ, "YXZ");
            _quat.setFromEuler(_euler);
            _scale.set(d.scaleX, d.scaleY, d.scaleZ);
            _mat4.compose(_pos, _quat, _scale);
            inst.setMatrixAt(d.instanceIndex, _mat4);
            inst.instanceMatrix.needsUpdate = true;
          }
        }
      }
    }

    if (mutatedBatches || snap.hasActiveVisualMutations) {
      world._cullForceRebuild = true;
    }

    return this.getStanCradleAttachmentPose();
  }
}

function classifyPropKind(nameHint: string): DestructibleKind {
  if (nameHint.includes("bench")) return "bench";
  if (nameHint.includes("planter") || nameHint.includes("shrub") || nameHint.includes("hedge") || nameHint.includes("boulder"))
    return "planter";
  if (nameHint.includes("rack") || nameHint.includes("bike")) return "bikerack";
  if (nameHint.includes("bin") || nameHint.includes("trash")) return "tribins";
  if (nameHint.includes("lamp") || nameHint.includes("pole")) return "lamp";
  if (nameHint.includes("cafe") || nameHint.includes("umbrella")) return "cafe_set";
  return "planter";
}

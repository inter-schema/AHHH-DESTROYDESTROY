import * as THREE from "three";
import type {
  ChaosSnapshot,
  DestructibleItem,
  DestructibleKind,
  SceneDestructiblePlacement,
} from "./types.js";
import { STAN_HOME_POS } from "./types.js";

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
    nodes?: {
      body?: THREE.Object3D | null;
      plinth?: THREE.Object3D | null;
    };
  } | null;
}

interface TrailGhost {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  age: number;
}

const _pos = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, "YXZ");
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);
const _mat4 = new THREE.Matrix4();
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
  private readonly trailGhosts: TrailGhost[] = [];

  private trailAccumSec = 0;
  private trailCursor = 0;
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

    // 5. 12-Slot Rainbow Afterimage Pool for 5x Espresso & Stage 3
    const ghostGeo = new THREE.SphereGeometry(0.65, 10, 8);
    for (let i = 0; i < 12; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: "#4285f4",
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.Mesh(ghostGeo, mat);
      mesh.visible = false;
      this.vfxRoot.add(mesh);
      this.trailGhosts.push({ mesh, mat, active: false, age: 0 });
    }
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
          // Small & medium trees smashable; skip giant skyline trees above 1.42 scale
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
  ): void {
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

    // 4. Rainbow Afterimages
    if (snap.rainbowTrailActive) {
      this.trailAccumSec += dt;
      if (this.trailAccumSec >= 0.04) {
        this.trailAccumSec = 0;
        const slot = this.trailGhosts[this.trailCursor];
        this.trailCursor = (this.trailCursor + 1) % this.trailGhosts.length;
        slot.active = true;
        slot.age = 0;
        slot.mesh.visible = true;
        slot.mesh.position.set(heroX, heroY + 0.95, heroZ);
        slot.mesh.rotation.set(0, -heroYaw, 0);
        slot.mesh.scale.set(0.85, 1.15, 1.35);
        if (slot.mat.color) {
          slot.mat.color.setHSL((simTime * 1.8 + this.trailCursor * 0.08) % 1.0, 0.95, 0.62);
        }
      }
    }
    for (let i = 0; i < this.trailGhosts.length; i++) {
      const g = this.trailGhosts[i];
      if (!g.active) continue;
      g.age += dt;
      if (g.age >= 0.42) {
        g.active = false;
        g.mesh.visible = false;
      } else {
        const u = g.age / 0.42;
        g.mat.opacity = 0.55 * (1.0 - u);
        g.mesh.scale.setScalar(1.0 + u * 0.65);
      }
    }

    // 5. Stan T-Rex Body Pose (Grounded vs Mounted vs Orbit) & Star Flash
    if (world?.stanEncounter?.nodes?.body) {
      const body = world.stanEncounter.nodes.body;
      if (!this.stanOrigBodyPos) {
        this.stanOrigBodyPos = { x: body.position.x, y: body.position.y, z: body.position.z };
        this.stanOrigBodyRot = { x: body.rotation.x, y: body.rotation.y, z: body.rotation.z };
      }

      if (snap.stanState === "grounded") {
        body.position.set(this.stanOrigBodyPos.x, this.stanOrigBodyPos.y, this.stanOrigBodyPos.z);
        if (this.stanOrigBodyRot) {
          body.rotation.set(this.stanOrigBodyRot.x, this.stanOrigBodyRot.y, this.stanOrigBodyRot.z);
        }
        body.scale.setScalar(1.0);
      } else {
        // Compute offset relative to Stan's plinth center (-118, 0, -50)
        const relX = snap.stanX - STAN_HOME_POS.x;
        const relZ = snap.stanZ - STAN_HOME_POS.z;
        const stompBob = snap.stanState === "mounted" ? Math.abs(Math.sin(simTime * 10.5)) * 0.24 : 0;
        body.position.set(
          this.stanOrigBodyPos.x + relX,
          this.stanOrigBodyPos.y + snap.stanY + stompBob,
          this.stanOrigBodyPos.z + relZ
        );
        body.rotation.set(snap.stanRotX, -snap.stanYaw, snap.stanRotZ, "YXZ");
        body.scale.setScalar(snap.stanScale);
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

    // 6. Sync Destructibles back to World Instanced Meshes / Moving & Parked Waymos
    if (!world) return;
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

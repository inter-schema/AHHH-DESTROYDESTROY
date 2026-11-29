declare module "three" {
  export class Vector3 {
    x: number;
    y: number;
    z: number;
    constructor(x?: number, y?: number, z?: number);
    set(x: number, y: number, z: number): this;
    copy(v: Vector3): this;
    setScalar(s: number): this;
    applyMatrix4(m: Matrix4): this;
  }

  export class Euler {
    x: number;
    y: number;
    z: number;
    order: string;
    constructor(x?: number, y?: number, z?: number, order?: string);
    set(x: number, y: number, z: number, order?: string): this;
  }

  export class Quaternion {
    x: number;
    y: number;
    z: number;
    w: number;
    identity(): this;
    setFromEuler(euler: Euler): this;
  }

  export class Matrix4 {
    elements: Float32Array;
    compose(position: Vector3, quaternion: Quaternion, scale: Vector3): this;
    copy(m: Matrix4): this;
    invert(): this;
  }

  export class Color {
    r: number;
    g: number;
    b: number;
    constructor(color?: string | number);
    set(color: string | number): this;
    setHSL(h: number, s: number, l: number): this;
    setHex(hex: number): this;
    copy(color: Color): this;
  }

  export class Material {
    transparent: boolean;
    opacity: number;
    visible: boolean;
    depthWrite: boolean;
    side: number;
    color?: Color;
    dispose(): void;
  }

  export class MeshBasicMaterial extends Material {
    constructor(params?: {
      color?: string | number;
      transparent?: boolean;
      opacity?: number;
      side?: number;
      depthWrite?: boolean;
      blending?: number;
    });
  }

  export class BufferGeometry {
    dispose(): void;
    rotateX(angle: number): this;
    translate(x: number, y: number, z: number): this;
  }

  export class BoxGeometry extends BufferGeometry {
    constructor(
      width?: number,
      height?: number,
      depth?: number,
      widthSegments?: number,
      heightSegments?: number,
      depthSegments?: number
    );
  }

  export class RingGeometry extends BufferGeometry {
    constructor(
      innerRadius?: number,
      outerRadius?: number,
      thetaSegments?: number,
      phiSegments?: number,
      thetaStart?: number,
      thetaLength?: number
    );
  }

  export class CylinderGeometry extends BufferGeometry {
    constructor(
      radiusTop?: number,
      radiusBottom?: number,
      height?: number,
      radialSegments?: number,
      heightSegments?: number,
      openEnded?: boolean
    );
  }

  export class SphereGeometry extends BufferGeometry {
    constructor(radius?: number, widthSegments?: number, heightSegments?: number);
  }

  export class OctahedronGeometry extends BufferGeometry {
    constructor(radius?: number, detail?: number);
  }

  export class TorusGeometry extends BufferGeometry {
    constructor(radius?: number, tube?: number, radialSegments?: number, tubularSegments?: number);
  }

  export class Object3D {
    name: string;
    visible: boolean;
    position: Vector3;
    rotation: Euler;
    scale: Vector3;
    quaternion: Quaternion;
    matrix: Matrix4;
    matrixWorld: Matrix4;
    matrixAutoUpdate: boolean;
    parent: Object3D | null;
    children: Object3D[];
    userData: Record<string, unknown>;
    add(...objects: Object3D[]): this;
    remove(...objects: Object3D[]): this;
    updateMatrix(): void;
    updateMatrixWorld(force?: boolean): void;
    localToWorld(vector: Vector3): Vector3;
  }

  export class Group extends Object3D {
    constructor();
  }

  export class Mesh extends Object3D {
    geometry: BufferGeometry;
    material: Material;
    castShadow: boolean;
    receiveShadow: boolean;
    frustumCulled: boolean;
    renderOrder: number;
    constructor(geometry?: BufferGeometry, material?: Material);
  }

  export class InstancedMesh extends Mesh {
    count: number;
    instanceMatrix: { needsUpdate: boolean };
    instanceColor: { needsUpdate: boolean } | null;
    constructor(geometry: BufferGeometry, material: Material, count: number);
    setMatrixAt(index: number, matrix: Matrix4): void;
    getMatrixAt(index: number, matrix: Matrix4): void;
    setColorAt(index: number, color: Color): void;
  }

  export class Scene extends Object3D {}

  export const DoubleSide: number;
  export const AdditiveBlending: number;
}

declare module "../contract.js" {
  export interface KineticPinwheelSpec {
    readonly id: string;
    readonly x: number;
    readonly z: number;
    readonly heightM: number;
    readonly color: string;
    readonly phase: number;
  }

  export interface BoostPadSpec {
    readonly id: string;
    readonly x: number;
    readonly z: number;
    readonly radiusM: number;
    readonly label: string;
  }

  export interface ContractState {
    gameMode: string;
    currentState: string;
    chaosEnabled: boolean;
    chaosStage: number;
    chaosCombo: number;
    chaosScore: number;
    stanMounted: boolean;
    overwaterHelicopter: boolean;
    espressoOverdoseRemainingSec: number;
    audioEnabled: boolean;
    elapsedTime: number;
    hudHidden: boolean;
    isAirborne: boolean;
    boostRemainingSec: number;
    kinematics: {
      speedMps: number;
      jumpHeightM: number;
    };
  }

  export const KINETIC_PINWHEELS: readonly KineticPinwheelSpec[];
  export const MK_BOOST_PADS: readonly BoostPadSpec[];
  export const DEMO_ACTIONS: {
    readonly TOGGLE_CHAOS_MODE: string;
    readonly TOGGLE_STAN_MOUNT: string;
    readonly RING_BELL: string;
    readonly BUNNY_HOP: string;
    readonly SET_FREE_ROAM: string;
    readonly TRIGGER_BOOST: string;
  };
  export const DEMO_EVENTS: {
    readonly CHAOS_UPDATED: string;
    readonly STATE_CHANGED: string;
    readonly FREE_ROAM_CHANGED: string;
    readonly AUDIO_TOGGLED: string;
  };
  export const state: ContractState;
  export const bus: EventTarget;
  export function dispatchAction(actionType: string, payload?: Record<string, unknown>): void;
}

declare module "../rig/kin.js" {
  export function clamp(val: number, lo: number, hi: number): number;
  export function createMulberry32(seed?: number): () => number;
  export function getOpenWorldTerrainHeight(x: number, z: number): number;
  export function getStevensCreekBridgeParam(
    x: number,
    z: number
  ): {
    uRaw: number;
    uClamped: number;
    dPerp: number;
    elevationM: number;
    onDeck: boolean;
  };
}

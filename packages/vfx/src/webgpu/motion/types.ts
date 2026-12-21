import type { Mesh, Node, Object3D } from 'three/webgpu'
import type { Vec3, WorldTransform } from '../../types.ts'

export interface MotionOptions {
  readonly seed?: number
  /** Borrowed values. GPU parameter names are fixed at bind time. */
  readonly params?: Readonly<Record<string, number>>
}

/** A borrowed callback context. Copy values to retain them across callbacks. */
export interface MotionContext {
  readonly time: number
  /** Render delta for sample, fixed duration for step, zero on a restart. */
  readonly dt: number
  readonly index: number
  readonly count: number
  readonly seed: number
  readonly params: Readonly<Record<string, number>>
  /** Completed fixed ticks, or the tick being integrated inside step. */
  readonly step: number
  /** Fraction of the next tick at sample time. */
  readonly alpha: number
  /** Stable [0,1) value keyed by seed, instance and unsigned stream. */
  random(stream?: number): number
}

export interface SampleMotion {
  /** Set local transforms on the reusable Object3D. It starts at identity for each sample. */
  sample(ctx: MotionContext, target: Object3D): undefined
}
export interface SimulatedMotion<S> {
  readonly simulate: {
    /** Default 120. */
    readonly hz?: number
    /** Per-instance tick budget per seek. Default 4096. */
    readonly maxSteps?: number
    create(ctx: MotionContext): S
    /** Mutate only the supplied private instance state. */
    step(state: S, ctx: MotionContext): void
  }
  /** Sampling must leave simulation state untouched. */
  sample(ctx: MotionContext, target: Object3D, state: Readonly<S>): undefined
}

type V = Node<'vec3'>
type F = Node<'float'>
export interface GpuMotionContext {
  readonly time: F
  readonly dt: F
  readonly index: Node<'uint'>
  readonly count: Node<'uint'>
  readonly seed: Node<'uint'>
  readonly params: Readonly<Record<string, F>>
  /** Object-space vertex after existing instancing and position nodes. */
  readonly vertex: V
  readonly normal: V
  random(stream?: number): F
}
export interface GpuMotionPose {
  /** Optional replacement vertex and normal before the procedural transform. */
  readonly vertex?: V
  readonly normal?: V
  readonly position?: V
  readonly rotation?: V
  readonly scale?: number | F | V
}
export interface GpuMotion {
  gpu(ctx: GpuMotionContext): GpuMotionPose
}
export type MotionMode = 'sample' | 'simulate' | 'gpu'
export interface MotionDefinition {
  readonly mode: MotionMode
  bind(target: Mesh, options?: MotionOptions): MotionPlayer
}
export interface MotionPlayer {
  readonly mode: MotionMode
  readonly time: number
  readonly count: number
  readonly disposed: boolean
  /** Advance by a nonnegative duration in seconds. */
  update(dt: number): void
  /** Absolute time. Forward seeks integrate only new ticks. A backward seek
   * recreates state from zero with current parameters, without input history. */
  seek(time: number): void
  reset(): void
  /** World transform of the last committed CPU pose. Vertex motion is unavailable to CPU anchors. */
  anchor(index?: number, offset?: Vec3): () => WorldTransform
  dispose(): void
}

export interface MotionDriver {
  write(time: number, dt: number, restart: boolean): void
  dispose(): void
}

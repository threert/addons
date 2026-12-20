import type * as T from 'three/webgpu'
import type { VfxRuntime } from '../runtime.ts'
import type { EffectInstance } from '../../types.ts'
import type {
  FluidBox,
  FluidInputs,
  FluidPlan,
  FluidSnapshot,
  FluidSubmission,
  FluidVector,
} from '../../fluid/index.ts'
import type { GpuParticlePool } from '../pool/types.ts'

/** Resolve the current play at submission time. Never save a recycled pool. */
export interface FluidEmitter {
  readonly runtime: VfxRuntime
  readonly handle: EffectInstance
  readonly layer: string
}

export interface GpuFluid extends FluidBox {
  readonly plan: FluidPlan
  readonly frame: number
  readonly resolution: FluidVector
  readonly disposed: boolean
  /** Borrowed linear RGBA16F texture. R density, G temperature, B emission,
   * A solid fraction. Do not resize or dispose independently. */
  readonly texture: T.Storage3DTexture
  /** Normalized min-to-max box coordinates. Explicit LOD for ray marches. */
  sample(uvw: T.Node<'vec3'>): T.Node<'vec4'>
  update(dt: number, inputs?: FluidInputs): FluidSubmission
  /** Relax native or authored world-space velocities toward the MAC field. The next pool
   * step integrates these velocities. Drag is an inverse time in seconds. */
  couple(target: GpuParticlePool | FluidEmitter, dt: number, drag?: number): FluidSubmission
  /** Explicit asynchronous diagnostics, at most one pending snapshot. */
  readSnapshot(): Promise<FluidSnapshot>
  reset(): void
  dispose(): void
}

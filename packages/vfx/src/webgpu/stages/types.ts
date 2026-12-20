import type { SimulationStagePlan, StageKernelSignature } from '../../stages/index.ts'

/** Trusted host WGSL statements inside the guarded entry point. The registry
 * never comes from the authored document. Port numbers match reads and writes.
 * Buffer addresses are i32. Grid addresses are vec2i or vec3i. Out-of-range
 * reads return zero and rejected writes increment a counter. Integer outputs
 * support atomic addN(address, amount) in addition to writeN(address, value).
 *
 * All invocations have index:u32, cell:vec3i, size:vec3i, dt:f32, time:f32,
 * frame:u32, iteration:u32 and iterations:u32. A particle invocation has
 * identity:vec2u (batch, ordinal), age, lifetime, normal and particle. Only
 * particle.position, velocity, offset, size, tint and gain can be committed.
 * The final four fields modify the current draw, after pool output evaluation. */
export interface GpuStageKernel extends StageKernelSignature {
  readonly body: string
}
export type GpuStageKernels = Readonly<Record<string, GpuStageKernel>>

export interface GpuStageSubmission {
  readonly frame: number
  readonly dispatches: number
  readonly uploadedBytes: number
  readonly copiedBytes: number
  readonly clearedBytes: number
}

export interface GpuStageDiagnostics {
  readonly id: string
  readonly invalidValues: number
  readonly outOfBoundsWrites: number
}

export interface GpuSimulationStages {
  readonly plan: SimulationStagePlan
  readonly frame: number
  readonly disposed: boolean
  /** Run once immediately after the owning pool update and before drawing.
   * Supply the elapsed simulation seconds, usually submission.steps / pool.hz. */
  update(dt: number): GpuStageSubmission
  /** Borrow the current bank. Retrieve again after update or reset. */
  buffer(name: string): GPUBuffer
  /** Optional readback of accumulated per-stage counters since reset. */
  readDiagnostics(): Promise<readonly GpuStageDiagnostics[]>
  /** Clear all owned banks and counters. Never mutates the owning pool. */
  reset(): void
  dispose(): void
}

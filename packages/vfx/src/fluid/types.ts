import type { SimulationStagePlan } from '../stages/index.ts'

export type FluidVector = readonly [number, number, number]

/** Smooth, compact spherical sources. Rates are per second. */
export interface FluidSource {
  readonly position: FluidVector
  readonly radius: number
  /** World-space acceleration at the source centre. */
  readonly velocity?: FluidVector
  readonly density?: number
  readonly temperature?: number
  readonly emission?: number
}
export interface FluidBox {
  readonly min: FluidVector
  readonly max: FluidVector
}
export interface FluidInputs {
  /** Each supplied list replaces its configured default for this update only. */
  readonly sources?: readonly FluidSource[]
  readonly obstacles?: readonly FluidBox[]
  /** Uniform world-space acceleration. */
  readonly wind?: FluidVector
}
export interface FluidOptions extends FluidBox, FluidInputs {
  readonly format?: 'threert.fluid/1'
  readonly resolution: FluidVector
  /** Maximum substep duration is 1 / hz. All submitted time is integrated. */
  readonly hz?: number
  readonly maxSubsteps?: number
  readonly pressureIterations?: number
  readonly maxSources?: number
  readonly maxObstacles?: number
  /** Resident logical bytes, excluding one optional diagnostic staging buffer. */
  readonly budgetBytes?: number
  readonly velocityDissipation?: number
  readonly densityDissipation?: number
  readonly temperatureDissipation?: number
  readonly emissionDissipation?: number
  /** Y acceleration = temperature * buoyancy - density * weight. */
  readonly buoyancy?: number
  readonly weight?: number
  /** Component limit in world units/s applied before projection. */
  readonly maxVelocity?: number
}
export interface FluidPlan extends Required<FluidOptions> {
  readonly cells: number
  readonly spacing: FluidVector
  /** Shared simulation-stage dependency and allocation plan. */
  readonly stages: SimulationStagePlan
  readonly controlBytes: number
  readonly textureBytes: number
  readonly residentBytes: number
  readonly readbackBytes: number
}
export interface FluidSubmission {
  readonly frame: number
  readonly substeps: number
  readonly dispatches: number
  readonly uploadedBytes: number
}
export interface FluidSnapshot {
  readonly frame: number
  /** X is fastest. Each cell is two vec4s. Positive-face velocities XYZ,
   * zero padding, then cell-centred density, temperature, emission, solid. */
  readonly state: Float32Array
  /** Before the last pressure solve. */
  readonly divergence: Float32Array
  readonly pressure: Float32Array
}
export interface CpuFluid {
  readonly plan: FluidPlan
  readonly frame: number
  update(dt: number, inputs?: FluidInputs): FluidSubmission
  snapshot(): FluidSnapshot
  reset(): void
}

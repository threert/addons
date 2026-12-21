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
  /** Unburnt fuel per second. Requires a combustion configuration. */
  readonly fuel?: number
}

/** Local conversion of advected fuel into smoke, heat and light. */
export interface FluidCombustion {
  /** First-order fuel consumption rate in inverse seconds. Default 3. */
  readonly burnRate?: number
  /** Burn starts above this temperature and reaches full rate at twice it.
   * Zero ignites fuel immediately, even in a cold cell. Default 0.2. */
  readonly ignitionTemperature?: number
  /** Exponential fuel loss per second before combustion. Default 0. */
  readonly fuelDissipation?: number
  /** Added temperature per unit of fuel consumed. Default 1. */
  readonly heatYield?: number
  /** Added density per unit of fuel consumed. Default 0.5. */
  readonly smokeYield?: number
  /** Added emission per unit of fuel consumed. Default 2. */
  readonly emissionYield?: number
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
  /** Vortex amplification in inverse seconds. Zero skips the curl grid and force pass. */
  readonly vorticityConfinement?: number
  /** Optional fuel reaction. Reuses the fourth velocity component. */
  readonly combustion?: FluidCombustion
  /** Component limit in world units/s applied before projection. */
  readonly maxVelocity?: number
}
export interface FluidPlan extends Required<Omit<FluidOptions, 'combustion'>> {
  readonly combustion?: Required<FluidCombustion>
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
   * cell-centred fuel (zero when disabled), then cell-centred density, temperature, emission, solid. */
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

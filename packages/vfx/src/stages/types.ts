/** Dimensions are ordered X, Y, Z. Grids and linear buffers use one 32-bit scalar per cell. */
export type StageFormat = 'f32' | 'i32' | 'u32'
export type StageResource =
  | { readonly kind: 'buffer'; readonly format: StageFormat; readonly length: number }
  | {
      readonly kind: 'grid'
      readonly format: StageFormat
      readonly size: readonly [number, number] | readonly [number, number, number]
    }

export interface SimulationStage {
  readonly id: string
  /** A trusted host registration. Shader text never enters the effect. */
  readonly kernel: string
  /** A declared grid or buffer, or the live particle rows. */
  readonly iterate: string
  /** Resource order is the kernel argument order. */
  readonly reads?: readonly string[]
  readonly writes: readonly string[]
  /** Clear the specified outputs once before the first iteration of each update. */
  readonly clear?: readonly string[]
  readonly iterations?: number
}

export interface SimulationStages {
  /** The name particles is reserved for the owning emitter. */
  readonly resources: Readonly<Record<string, StageResource>>
  readonly sequence: readonly SimulationStage[]
}

export type StageDomain = 'particles' | 'buffer' | 'grid2d' | 'grid3d'
export type StagePort = 'particles' | `${Exclude<StageDomain, 'particles'>}:${StageFormat}`
export interface StageKernelSignature {
  readonly iterate: StageDomain
  readonly reads?: readonly StagePort[]
  readonly writes: readonly StagePort[]
}

export interface StageAllocation {
  readonly domain: Exclude<StageDomain, 'particles'>
  readonly format: StageFormat
  readonly size: readonly [number, number, number]
  readonly length: number
  /** A second bank isolates neighborhood reads from concurrent writers. */
  readonly banks: 1 | 2
  readonly bytesPerBank: number
}

export interface PlannedSimulationStage extends Required<SimulationStage> {
  readonly pointer: string
  readonly signature: Required<StageKernelSignature>
  readonly storageBindings: number
  readonly pingPong: readonly string[]
}

export interface StageHazard {
  readonly resource: string
  /** Read after write, write after read, or write after write. */
  readonly kind: 'RAW' | 'WAR' | 'WAW'
  readonly from: string
  readonly to: string
}

export interface SimulationStagePlan {
  readonly resources: Readonly<Record<string, StageAllocation>>
  readonly sequence: readonly PlannedSimulationStage[]
  readonly hazards: readonly StageHazard[]
  readonly dispatches: number
  /** Owned scalar storage including both banks. Excludes the borrowed pool and uniforms. */
  readonly storageBytes: number
  /** Clock, fault counters and iteration table at the portable 256-byte alignment. */
  readonly overheadBytes: number
  /** Host writes per update independent of resource and particle counts. */
  readonly uploadBytes: number
}

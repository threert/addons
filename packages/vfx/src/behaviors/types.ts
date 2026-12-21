import type { Vec3 } from '../types.ts'
import type { SimulationStages, SimulationStagePlan } from '../stages/index.ts'

/** World position in metres, or a named point replaced independently per play. */
export type BehaviorPoint = Vec3 | string
export type BehaviorAnchors = Readonly<Record<string, Vec3>>

export interface SwarmModule {
  readonly kind: 'swarm'
  readonly radius: number
  readonly spacing: number
  readonly separation: number
  readonly alignment: number
  readonly cohesion: number
  /** Hash dimensions. Distant positions sharing a bucket remain physically distant. */
  readonly buckets: readonly [number, number, number]
  /** Cosine of half the field of view. Separation remains omnidirectional. */
  readonly viewCos?: number
  /** Omit for exact interactions. A lower cap yields deterministic, reported truncation. */
  readonly maxCandidates?: number
}
export type BehaviorLeaf =
  | SwarmModule
  | {
      readonly kind: 'arrive'
      readonly target: BehaviorPoint
      readonly speed: number
      readonly slowRadius: number
      readonly stopRadius?: number
      readonly response: number
    }
  | {
      readonly kind: 'vortex'
      readonly from: BehaviorPoint
      readonly to: BehaviorPoint
      readonly radius: number
      readonly swirl: number
      readonly pull: number
      readonly lift: number
    }
  | {
      readonly kind: 'avoid'
      readonly from: BehaviorPoint
      readonly to: BehaviorPoint
      readonly radius: number
      readonly clearance: number
      readonly anticipation: number
      readonly strength: number
    }
  | {
      readonly kind: 'surface'
      readonly point: BehaviorPoint
      readonly normal: Vec3
      readonly height: number
      readonly stiffness: number
      readonly damping: number
    }

export type BehaviorUse = string | { readonly module: string; readonly weight: number }
/** Every input reads the same particle snapshot. Sum adds weighted accelerations.
 * Average divides by the weight sum. The optional cap applies before consumers
 * apply their own weights, so a branch can keep an independent force budget.
 * A program can reach 32 distinct modules, 128 links and six stack levels.
 * Multiple branches may share a single neighborhood query. */
export interface BehaviorStack {
  readonly kind: 'stack'
  readonly combine: 'sum' | 'average'
  readonly use: readonly BehaviorUse[]
  readonly maxAcceleration?: number
}
export type BehaviorModule = BehaviorLeaf | BehaviorStack

export interface BehaviorProgram {
  /** Maximum live particle count of one consuming emitter, before multiplying plays. */
  readonly capacity: number
  readonly maxSpeed: number
  readonly maxAcceleration: number
  readonly use: readonly BehaviorUse[]
}
export interface BehaviorLibrarySource {
  readonly format: 'threert.behaviors/1'
  readonly id: string
  readonly anchors?: BehaviorAnchors
  readonly modules: Readonly<Record<string, BehaviorModule>>
  readonly programs: Readonly<Record<string, BehaviorProgram>>
}

export interface BehaviorBudget {
  /** Reserve this many independent plays of each program. Defaults to one. */
  readonly copies?: number
  readonly maxBytes?: number
  readonly maxDispatches?: number
  readonly maxComparisons?: number
  readonly maxInvocations?: number
}
export interface BehaviorCost {
  /** Private stage storage plus uniforms and diagnostics. Excludes the borrowed particle pool. */
  readonly bytes: number
  readonly dispatches: number
  /** Upper bound on peer distance tests. */
  readonly comparisons: number
  /** Workgroup-rounded invocations, including inactive tail lanes. */
  readonly invocations: number
  /** Size of one optional full update of the scene input table. */
  readonly anchorBytes: number
}
/** A topologically ordered graph. An input points only to an earlier result.
 * Average weights are normalized once during compilation. */
export interface BehaviorInput {
  readonly slot: number
  readonly weight: number
}
export interface BehaviorGraph {
  readonly steps: readonly {
    readonly id: string
    readonly module: BehaviorModule
    readonly inputs: readonly BehaviorInput[]
  }[]
  readonly output: readonly BehaviorInput[]
}
export interface BehaviorProgramPlan {
  readonly graph: BehaviorGraph
  readonly source: BehaviorProgram
  readonly anchors: readonly string[]
  readonly swarm?: SwarmModule
  readonly candidates: number
  readonly stages: SimulationStages
  readonly simulation: SimulationStagePlan
  /** One play of this program. */
  readonly cost: BehaviorCost
}
export interface BehaviorLibraryPlan {
  readonly source: BehaviorLibrarySource
  readonly programs: Readonly<Record<string, BehaviorProgramPlan>>
  readonly copies: number
  /** Sum over programs and copies. */
  readonly cost: BehaviorCost
}
export interface BehaviorParticle {
  readonly position: Vec3
  readonly velocity: Vec3
}
export interface BehaviorSample extends BehaviorParticle {
  readonly acceleration: Vec3
  readonly examined: number
  readonly neighbors: number
  readonly truncated: boolean
}

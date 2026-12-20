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
export type BehaviorModule =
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
export interface BehaviorProgramPlan {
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

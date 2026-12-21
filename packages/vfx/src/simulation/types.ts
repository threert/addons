import type { BurstSample, Vec3 } from '../types.ts'
import type { SimulationStages, SimulationStagePlan } from '../stages/index.ts'
import type { FieldView } from '../data/types.ts'
import type { PathSampler, Quat, WorldTransform } from '../spatial/types.ts'
import type { SurfaceRuntime } from '../surfaces/types.ts'

/** World-space accelerations in m/s². Drag is exponential, in inverse seconds. */
export type Behavior =
  | { readonly kind: 'force' | 'gravity'; readonly value: Vec3 }
  | {
      readonly kind: 'attract'
      readonly target: Vec3 | { readonly binding: string }
      readonly strength: number
      readonly radius?: number
    }
  | { readonly kind: 'drag'; readonly rate: number }
  | { readonly kind: 'field'; readonly field: string; readonly scale?: number }

export type BehaviorDefinitions = Record<string, Behavior | readonly Behavior[]>

export interface ParticlePath {
  readonly id: string
  /** Travel by normalized age (default), stay at from, or span from..to in particle-index order. */
  readonly mode?: 'travel' | 'fixed' | 'distribute'
  readonly from?: number
  readonly to?: number
  /** Seeded +/- jitter in normalized path coordinates, clamped to [0,1]. */
  readonly spread?: number
  /** Scale X by this factor times path length (point spacing in distribute mode). */
  readonly stretchX?: number
  readonly offset?: Vec3
  /** Use the +X tangent basis for the local motion and mesh. Defaults to true. */
  readonly align?: boolean
}

export interface SurfaceSpawn {
  readonly surface: string
  /** Additional launch speed along the world normal, in m/s. */
  readonly normalSpeed?: number
  /** Distance above the surface in metres. */
  readonly offset?: number
  /** Rotate local +Y to the sampled normal. Defaults to true. */
  readonly align?: boolean
}

export interface ParticleContact {
  readonly surface: string
  readonly response: 'bounce' | 'slide' | 'kill' | 'rest'
  /** Sweep against both fixed-step snapshots of a dynamic host surface. */
  readonly continuous?: boolean
  /** Metres per second. Faster motion breaks contact and skips the swept interval. */
  readonly maxSurfaceSpeed?: number
  readonly restitution?: number
  readonly friction?: number
  /** Report only the first impact (default). Later impacts still resolve physically. */
  readonly once?: boolean
  readonly signal?: string
}

export interface EmitterSimulation {
  /** Ordered compute operations on this emitter's live rows and private resources. */
  readonly stages?: SimulationStages
  /** Fixed integration frequency. Defaults to 120 Hz. */
  readonly hz?: number
  readonly behaviors?: readonly (string | Behavior)[]
  readonly path?: ParticlePath
  readonly spawn?: SurfaceSpawn
  readonly contact?: ParticleContact
  readonly onBirth?: string
  readonly onDeath?: string
}

export interface SimulationLayer extends EmitterSimulation {
  readonly stagePlan?: SimulationStagePlan
  readonly hz: number
  readonly behaviors: readonly Behavior[]
}
export interface SimulationPlan {
  readonly layers: Readonly<Record<string, SimulationLayer>>
  readonly fields: readonly string[]
  readonly signals: readonly string[]
}

export interface SimulationOptions {
  readonly seed?: number
  readonly scale?: number
  readonly quaternion?: Quat
}
/** Subscribe only to the bursts needing fixed particle updates. A writer receives
 * birth and each committed whole tick while the head lives. Fractional poses
 * belong to the returned frame and are never fed back into this stream. */
export type StepObserver = (burst: BurstSample) => ((index: number, pose: ParticlePose) => void) | undefined
export interface SimulationInputs {
  readonly observe?: StepObserver
  readonly surfaces?: SurfaceRuntime
  readonly fields?: { at(time: number): FieldView }
  readonly paths?: Readonly<Record<string, PathSampler>>
  readonly bindings?: ReadonlyMap<string, Vec3>
  /** All heads of a kill-on-contact burst have died. End includes any retained trail. */
  readonly complete?: (burst: BurstSample, end: number) => void
  /** A batch of simultaneous events in time order. Return only their new bursts. */
  readonly route?: (events: readonly ParticleEvent[]) => readonly BurstSample[]
}

export interface ParticlePose {
  readonly id: string
  /** Seed before initial(), matching the renderer's particle identity. */
  readonly seed: number
  readonly position: Vec3
  readonly velocity: Vec3
  readonly rotation: Quat
  /** Exact launch frame before the particle rotation, for affine attachments. */
  readonly frame?: WorldTransform
  /** Authored velocity before that frame. A collapsed axis cannot be inverted. */
  readonly localVelocity?: Vec3
  readonly spin: number
  readonly life: number
  readonly age: number
  readonly normal?: Vec3
  readonly resting: boolean
  readonly stretchX?: number
}
export interface ParticleEvent {
  readonly kind: 'birth' | 'contact' | 'death'
  readonly signal?: string
  readonly id: string
  readonly particleId: string
  readonly age: number
  readonly life: number
  readonly time: number
  readonly burst: BurstSample
  readonly layer: string
  readonly index: number
  readonly position: Vec3
  /** For contacts, the incoming world velocity. */
  readonly velocity: Vec3
  /** World velocity at the impacted material point for continuous contact. */
  readonly surfaceVelocity?: Vec3
  readonly normal: Vec3
  readonly surface?: string
}
export interface SimulationStats {
  readonly particles: number
  readonly peakParticles: number
  readonly batches: number
  readonly spawned: number
  readonly motionSamples: number
  readonly steps: number
  readonly contacts: number
  readonly events: number
  readonly killed: number
  readonly disposed: boolean
}
export interface SimulationFrame {
  readonly time: number
  readonly events: readonly ParticleEvent[]
  readonly stats: SimulationStats
  particle(burst: BurstSample, index: number): ParticlePose | undefined
  /** Launch state only on the frame that first observes the burst. */
  birth(burst: BurstSample, index: number): ParticlePose | undefined
  anchor(burst: BurstSample): WorldTransform | undefined
}
export interface SimulationRuntime {
  readonly stats: SimulationStats
  advance(time: number, bursts: readonly BurstSample[], inputs?: SimulationInputs): SimulationFrame
  dispose(): void
}

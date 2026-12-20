import type { CompiledTrack } from '../../types.ts'
import type { eventSchedule, EventTiming } from '../../execution/event-schedule.ts'
import type {
  GpuParticleBurst,
  GpuParticleEventKind,
  GpuParticleInputs,
  GpuParticlePool,
  GpuParticleSubmission,
} from '../pool/types.ts'

/** One edge between prepared device pools. The control template applies to
 * every retained matching event. No event payload crosses the CPU boundary. */
export interface GpuParticleEventRoute {
  /** Produced only by eventRoutes from a validated timeline listener. */
  readonly [eventSchedule]?: EventTiming
  readonly source: string
  readonly target: string
  readonly kind: GpuParticleEventKind
  /** A callback is evaluated once per graph update, even if no event arrives. */
  readonly burst: GpuParticleBurst | (() => GpuParticleBurst)
  /** Add the event point to burst.position. Defaults to true. */
  readonly inheritPosition?: boolean
  /** Multiplier on event velocity. Default zero. Contacts carry incoming speed. */
  readonly inheritVelocity?: number
  /** Additional speed along the event normal, in world metres per second. */
  readonly normalSpeed?: number
}

export interface GpuEventGraphOptions {
  /** Per delayed/repeating listener, defaults to its producer log capacity. */
  readonly eventScheduleCapacity?: number
  /** Borrowed, distinct pools on one device, keyed by emitter name. */
  readonly pools: Readonly<Record<string, GpuParticlePool>>
  readonly routes: readonly GpuParticleEventRoute[]
}
export interface GpuEventSubmission {
  readonly pools: Readonly<Record<string, GpuParticleSubmission>>
  /** One reserved target batch per route in declaration order, even if empty. */
  readonly batches: readonly number[]
}
export interface GpuEventGraph {
  readonly order: readonly string[]
  readonly disposed: boolean
  /** Integrate, admit host bursts, then process incoming routes in declaration
   * order. Authored children use the event timestamp plus the timeline offset.
   * Newly emitted birth events can propagate in this very same submission. */
  update(dt: number, inputs?: Readonly<Record<string, GpuParticleInputs>>): GpuEventSubmission
  /** Clear attached pools, preserving monotonically increasing batch ids. */
  reset(): void
  /** Release graph resources. The caller still owns the pools. */
  dispose(): void
}

export type GpuEventBurstResolver = (
  track: CompiledTrack,
  kind: GpuParticleEventKind,
  source: string,
  signal: string,
) => GpuParticleBurst

/** One row per incoming scheduled edge, cumulative since the last reset.
 * Capacity, admitted, dropped and cancelled count activations. Fired counts
 * burst occurrences before the target's separate particle admission test. */
export interface GpuEventScheduleStats {
  readonly source: string
  readonly target: string
  readonly track: string
  readonly kind: GpuParticleEventKind
  readonly capacity: number
  readonly pending: number
  readonly peak: number
  readonly admitted: number
  readonly dropped: number
  readonly cancelled: number
  readonly fired: number
}

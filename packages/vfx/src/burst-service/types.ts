import type { Point, Vec3 } from '../types.ts'

export interface BurstHit {
  /** Stable event id, unique within the receiving effect. */
  readonly id: string
  readonly data: Readonly<Record<string, number | Point>>
  /** Absolute seconds on this service's clock. Defaults to the next update's start. */
  readonly time?: number
  /** Higher first at admission. Does not change a live receiver's draw priority. */
  readonly importance?: number
}

export interface BurstReceipt {
  readonly id: string
  readonly effect: string
  readonly time: number
  readonly key: string
  /** Signed integer cell coordinates. */
  readonly cell: Vec3
}

export interface BurstDrop extends BurstReceipt {
  /** Overlapping activations, occupied partition slots, or foreign runtime occupancy. */
  readonly reason: 'capacity' | 'cells' | 'runtime'
}

export interface BurstCell {
  readonly key: string
  readonly effect: string
  readonly cell: Vec3
  readonly serial: number
  /** VfxRuntime.playId of this receiver, scoped to its prepared generation. */
  readonly play: string
  readonly capacity: number
  readonly active: number
  readonly idle: number
}

export interface BurstStats {
  readonly frames: number
  /** Distinct submissions, including those refused at the queue boundary. */
  readonly submitted: number
  /** Total insertions into the pending queue, including later displacements. */
  readonly queued: number
  readonly accepted: number
  readonly dropped: number
  /** Pending submissions discarded during disposal. */
  readonly cancelled: number
  readonly duplicates: number
  readonly rejected: Readonly<Record<BurstDrop['reason'] | 'queue', number>>
  readonly created: number
  readonly retired: number
  /** Activations routed to a receiver after its first accepted hit. */
  readonly reused: number
  /** Receiver and event-time groups, counted once per update. */
  readonly batches: number
  readonly active: number
  readonly pending: number
  readonly cells: number
  readonly history: number
  readonly peakCells: number
  readonly peakActive: number
}

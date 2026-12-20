import type { CommandClock, PoolCommands } from './commands.ts'
import type { GraphPlan } from '../events/plan.ts'
import type { ChannelTransfer } from '../channels/transfer.ts'
import type { ChannelOwners } from '../channels/owners.ts'
import type { PoolPlan } from './plan.ts'
import type { PoolBatch } from './submissions.ts'
import type { GpuParticlePool, GpuParticleSubmission } from './types.ts'

type Step = ReturnType<PoolCommands['prepare']>

/** Shared encoder interface for composing a directed event graph into one
 * submission. Neither command arrays nor device ownership are public API. */
export interface PoolState {
  readonly attachments: Set<() => void>
  readonly graphs: Set<ReadonlySet<GpuParticlePool>>
  readonly channels?: ChannelTransfer
  /** Only while a coordinated cache owns this pool or an event-connected peer. */
  channelOwner?: ChannelOwners
  readonly publisher?: number
  checkpoint(from?: CommandClock): ReturnType<PoolCommands['checkpoint']>
  readonly device: GPUDevice
  readonly plan: PoolPlan
  readonly commands: PoolCommands
  readonly group: GPUBindGroupLayout
  readonly resources: readonly GPUBuffer[]
  mark(batch: PoolBatch, multiple: boolean): void
  encode(encoder: GPUCommandEncoder, job: Step): number
  upload(job: Step, offset?: number): void
  commit(job: Step, extraDispatches?: number, batch?: PoolBatch): GpuParticleSubmission
}
export const poolStates = new WeakMap<GpuParticlePool, PoolState>()
export const graphLayouts = new WeakMap<
  ReadonlySet<GpuParticlePool>,
  {
    readonly plan: GraphPlan
    readonly pools: ReadonlyMap<string, GpuParticlePool>
  }
>()

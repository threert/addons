import type { Channel, DataRow, DataShape } from '../../data/types.ts'
import type { GpuChannelMap } from '../../channels/index.ts'
import type { GpuParticleBurst } from '../pool/types.ts'

/** Each new retained message feeds one burst. A resolver may supply a
 * per-update host template, independent of the number of device messages. */
export interface GpuChannelSubscription extends GpuChannelMap {
  readonly burst: GpuParticleBurst | (() => GpuParticleBurst)
}

export type GpuChannelDefinitions = Readonly<Record<string, Channel>>
export interface GpuChannelMessage<S extends DataShape = DataShape> {
  /** Layer name for authored publishers, explicit source for native pools. */
  readonly source: string
  /** Distinct pool allocation, even for equal source names. */
  readonly publisher: number
  readonly batch: number
  readonly index: number
  /** Order of the commit which made this occurrence visible. */
  readonly epoch: number
  readonly time: number
  readonly data: DataRow<S>
}
export interface GpuChannelSnapshot<S extends DataShape = DataShape> {
  readonly messages: readonly GpuChannelMessage<S>[]
  readonly epoch: number
  readonly time: number
  /** Per-epoch counts. Expired items and rejected writes are separate. */
  readonly published: number
  readonly dropped: number
  readonly expired: number
  readonly faults: number
}
export interface GpuChannels<D extends GpuChannelDefinitions = GpuChannelDefinitions> {
  readonly device: GPUDevice
  readonly definitions: D
  readonly disposed: boolean
  readonly active: boolean
  /** Last committed epoch and time, independent of any pool's local clock. */
  readonly epoch: number
  readonly time: number
  readonly storageBytes: number
  /** Start an epoch. All readers use the same unexpired prior snapshot. */
  begin(dt: number): void
  /** Publish the complete epoch without waiting for GPU completion. */
  commit(): void
  /** Discard pending publications. Does not rewind participating simulations. */
  abort(): void
  /** Forget all messages and reset the registry clock. */
  reset(): void
  /** Optional asynchronous diagnostics. Never invoked by playback. */
  read<K extends keyof D & string>(channel: K): Promise<GpuChannelSnapshot<D[K]['fields']>>
  dispose(): void
}

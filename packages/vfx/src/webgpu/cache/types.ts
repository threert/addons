import type { Diagnostic } from '../../diagnostics/errors.ts'
import type { EffectProgram } from '../../types.ts'
import type { SnapshotComparison } from '../../diagnostics/compare.ts'
import type { GpuParticleEvent, GpuParticlePool } from '../pool/types.ts'
import type { GpuSimulationStages, GpuStageDiagnostics } from '../stages/types.ts'
import type { PoolSnapshot } from '../diagnostics/pool.ts'
import type { ChannelState } from '../channels/state.ts'
import type { GpuChannelDefinitions, GpuChannelSnapshot } from '../channels/types.ts'
import type { VfxRuntime } from '../runtime.ts'

/** Optional capture is explicit. Resident pages are reserved once during preparation. */
export interface SimulationCacheOptions {
  /** Total retained GPU storage, including a live backup for runtime previews. Default 64 MiB. */
  readonly maxBytes?: number
  /** Exact number of captured frames. By default up to 16, within maxBytes. */
  readonly capacity?: number
  /** Total staging budget for inspection, export and import. Default 8 MiB. */
  readonly maxReadbackBytes?: number
  readonly overflow?: 'evict-oldest' | 'error'
}
export interface SimulationCacheReadOptions {
  readonly layer?: string
  /** Particle, event and stage-cell limits apply per selected layer or resource. */
  readonly samples?: number
  readonly eventLimit?: number
  readonly stageSamples?: number
}
export interface SimulationCacheEntry {
  readonly id: number
  /** Committed shared epoch. A subscriber may still be behind this epoch. */
  readonly channels?: {
    readonly epoch: number
    readonly time: number
    readonly generation: number
    readonly bank: 0 | 1
  }
  /** Registry time for channel groups, otherwise play time or the latest native elapsed time. */
  readonly time: number
  readonly layers: Readonly<
    Record<
      string,
      {
        readonly tick: number
        readonly frame: number
        readonly issued: number
        readonly elapsed: number
        readonly stageFrames: readonly number[]
        /** Last committed channel epoch consumed by this subscriber. */
        readonly cursor?: { readonly generation: number; readonly through: number }
      }
    >
  >
}
export interface SimulationCacheStats {
  readonly mode: 'native' | 'preview'
  readonly capacity: number
  readonly count: number
  readonly maxBytes: number
  readonly frameBytes: number
  /** Shared registry banks plus clock, included once in frameBytes. */
  readonly channelBytes?: number
  readonly backupBytes: number
  readonly comparisonBytes: number
  readonly allocatedBytes: number
  readonly maxReadbackBytes: number
  readonly pendingBytes: number
  readonly readbackBytes: number
  readonly copiedBytes: number
  readonly captures: number
  readonly imports: number
  readonly exports: number
  /** File sizes include the header and metadata. */
  readonly importedBytes: number
  readonly exportedBytes: number
  readonly restores: number
  readonly comparisons: number
  readonly evicted: number
  readonly previewing: boolean
  readonly cursor?: number
  readonly disposed: boolean
  readonly excludedLayers: readonly string[]
  readonly excludedParts: readonly string[]
}
export interface CachedStageSnapshot {
  readonly frame: number
  readonly diagnostics: readonly GpuStageDiagnostics[]
  readonly resources: Readonly<
    Record<
      string,
      {
        readonly bank: number
        readonly format: string
        readonly length: number
        readonly values: readonly number[]
        readonly truncated: boolean
      }
    >
  >
}
export interface SimulationCacheSnapshot {
  readonly version: 1
  readonly entry: SimulationCacheEntry
  readonly readbackBytes: number
  readonly layers: Readonly<
    Record<
      string,
      {
        readonly pool: PoolSnapshot
        readonly events: readonly GpuParticleEvent[]
        readonly eventsTruncated: boolean
        readonly stages: readonly CachedStageSnapshot[]
        readonly issues: readonly Diagnostic[]
      }
    >
  >
}
export interface SimulationCacheDifference {
  /** The first differing 32-bit word in this buffer, in layout order. */
  readonly pointer: string
  readonly field: string
  readonly changedWords: number
  readonly expectedBits: number
  readonly actualBits: number
}
export interface SimulationCacheComparison {
  readonly version: 1
  readonly equal: boolean
  readonly expected: number
  readonly actual: number
  readonly comparedBytes: number
  readonly readbackBytes: number
  readonly changedWords: number
  /** Includes inactive storage and every stage bank. */
  readonly differences: readonly SimulationCacheDifference[]
  readonly host: SnapshotComparison
}
export interface GpuSimulationCache {
  readonly disposed: boolean
  readonly stats: SimulationCacheStats
  readonly entries: readonly SimulationCacheEntry[]
  /** Save the current state in device queue order. No particle readback. */
  capture(): SimulationCacheEntry
  /** Explicit full-frame readback to a VFXC binary file. Native caches only. */
  exportFrame(id: number): Promise<ArrayBuffer>
  /** Append a native frame to this cache. Use restore(entry.id) to apply it. */
  importFrame(bytes: ArrayBuffer | Uint8Array): SimulationCacheEntry
  /** Restore a retained id. A runtime cache previews without changing the host timeline. */
  restore(id: number): SimulationCacheEntry
  /** Time is in seconds. A duplicate time selects the newest retained capture. */
  seek(time: number, mode?: 'exact' | 'previous' | 'nearest'): SimulationCacheEntry
  /** Move backwards from the last captured or restored entry, in capture order. */
  rewind(count?: number): SimulationCacheEntry
  /** Return to the private live backup after a runtime preview. */
  resume(): boolean
  read(id: number, options?: SimulationCacheReadOptions): Promise<SimulationCacheSnapshot>
  /** Compare all retained storage on the device. Only compact results cross to the host. */
  compare(expected: number, actual: number): Promise<SimulationCacheComparison>
  clear(): void
  dispose(): void
}

/** Include every active participant. Runtime aliases expand to their active
 * channel plays, including any associated layers in those plays' slots. */
export type ChannelCacheMembers =
  | {
      readonly pools: Readonly<Record<string, GpuParticlePool>>
      readonly runtimes?: Readonly<Record<string, VfxRuntime>>
    }
  | {
      readonly pools?: Readonly<Record<string, GpuParticlePool>>
      readonly runtimes: Readonly<Record<string, VfxRuntime>>
    }

export interface GpuChannelCache<D extends GpuChannelDefinitions = GpuChannelDefinitions>
  extends GpuSimulationCache {
  /** Explicitly copy one complete saved ring, bounded by maxReadbackBytes. */
  readChannel<K extends keyof D & string>(
    id: number,
    name: K,
  ): Promise<
    GpuChannelSnapshot<D[K]['fields']> & {
      readonly readbackBytes: number
    }
  >
}

/** Private bridge between a leased runtime slot and its device-state recorder. */
export interface SimulationCacheTarget {
  /** Standalone weapon ribbon slots have a device but no particle rows. */
  readonly device?: GPUDevice
  readonly channels?: ChannelState
  readonly preview?: boolean
  readonly excludedLayers?: readonly string[]
  readonly excludedParts?: readonly string[]
  readonly program?: EffectProgram
  readonly layers: Readonly<
    Record<string, { readonly pool: GpuParticlePool; readonly stages?: GpuSimulationStages }>
  >
  readonly buffers: Readonly<Record<string, GPUBuffer>>
  valid(): boolean
  checkpoint(): { readonly time: number; readonly state?: unknown; restore(): void }
  onRelease(release: () => void): () => void
}

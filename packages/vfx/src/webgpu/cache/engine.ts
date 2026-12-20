import { check, child } from '../../error.ts'
import { decodeRing } from '../channels/snapshot.ts'
import type { GpuChannelDefinitions } from '../channels/types.ts'
import { compareSnapshots } from '../../diagnostics/compare.ts'
import { detached } from '../../diagnostics/json.ts'
import { History } from './history.ts'
import { layout, type CacheLayout } from './layout.ts'
import { createStorage, type Storage } from './memory.ts'
import { inspect } from './read.ts'
import { portable, writeFile, loadFile } from './file/index.ts'
import { collect, type Collection, type PoolCollection, type SavedFrame } from './target.ts'
import type {
  GpuChannelCache,
  SimulationCacheOptions,
  SimulationCacheReadOptions,
  SimulationCacheStats,
  SimulationCacheTarget,
} from './types.ts'

interface Lease {
  collection: Collection
  storage: Storage
  release(): void
}

class Recorder<D extends GpuChannelDefinitions> implements GpuChannelCache<D> {
  readonly #history: History<SavedFrame>
  readonly #plan: CacheLayout
  readonly #excluded: Pick<Collection, 'excludedLayers' | 'excludedParts' | 'channelBytes'>
  #lease?: Lease
  #backup?: SavedFrame
  #retired = { copiedBytes: 0, readbackBytes: 0, pendingBytes: 0, allocatedBytes: 0 }
  #restores = 0
  #comparisons = 0
  #imports = 0
  #exports = 0
  #importedBytes = 0
  #exportedBytes = 0

  constructor(collection: Collection, storage: Storage, plan: CacheLayout, onClose: () => void) {
    this.#plan = plan
    this.#history = new History(plan.capacity, plan.overflow === 'evict-oldest')
    const { excludedLayers, excludedParts, channelBytes } = collection
    this.#excluded = { excludedLayers, excludedParts, channelBytes }
    const detach = collection.attach(
      () => this.#retire(),
      () => this.dispose(),
    )
    this.#lease = {
      collection,
      storage,
      release() {
        detach()
        onClose()
      },
    }
  }
  get disposed() {
    return !this.#lease
  }
  get entries() {
    return this.#history.entries
  }
  get stats(): SimulationCacheStats {
    const { capacity, maxBytes, frameBytes, backupBytes, comparisonBytes, maxReadbackBytes } = this.#plan
    const { count, captures, evicted, cursor } = this.#history
    return Object.freeze({
      mode: backupBytes ? 'preview' : 'native',
      capacity,
      count,
      maxBytes,
      frameBytes,
      backupBytes,
      comparisonBytes,
      maxReadbackBytes,
      ...(this.#lease?.storage.stats() ?? this.#retired),
      ...this.#excluded,
      captures: captures - this.#imports,
      evicted,
      restores: this.#restores,
      comparisons: this.#comparisons,
      imports: this.#imports,
      exports: this.#exports,
      importedBytes: this.#importedBytes,
      exportedBytes: this.#exportedBytes,
      previewing: !!this.#backup,
      ...(cursor !== undefined && { cursor }),
      disposed: this.disposed,
    })
  }
  #live() {
    check(this.#lease, '/cache', 'disposed simulation cache')
    return this.#lease
  }
  capture() {
    const { storage, collection } = this.#live()
    check(!this.#backup, '/cache/preview', 'resume live playback before capturing another frame')
    const { id, slot } = this.#history.reserve()
    const saved = collection.snapshot(id)
    storage.transfer(slot)
    this.#history.commit(slot, saved)
    return saved.entry
  }

  async exportFrame(id: number) {
    const { collection, storage } = this.#live()
    portable(this.#plan, collection)
    const { slot, value } = this.#history.lookup(id)
    const bytes = await writeFile(this.#plan, collection, storage, slot, value)
    this.#exports++
    this.#exportedBytes += bytes.byteLength
    return bytes
  }
  importFrame(bytes: ArrayBuffer | Uint8Array) {
    const { collection, storage } = this.#live()
    portable(this.#plan, collection)
    const { id, slot } = this.#history.reserve()
    const saved = loadFile(this.#plan, collection, storage, slot, id, bytes)
    this.#history.commit(slot, saved)
    this.#imports++
    this.#importedBytes += bytes.byteLength
    return saved.entry
  }
  restore(id: number) {
    const { storage, collection } = this.#live()
    const { slot, value } = this.#history.lookup(id)
    const backup = this.#plan.backupBytes && !this.#backup ? collection.snapshot(0) : undefined
    if (!backup) collection.settled()
    storage.transfer(backup ? this.#plan.capacity : undefined, slot)
    if (backup) this.#backup = backup
    value.restore()
    this.#restores++
    this.#history.select(id)
    return value.entry
  }
  seek(time: number, mode: 'exact' | 'previous' | 'nearest' = 'exact') {
    this.#live()
    return this.restore(this.#history.seek(time, mode))
  }
  rewind(count = 1) {
    this.#live()
    return this.restore(this.#history.rewind(count))
  }
  resume() {
    const { storage, collection } = this.#live()
    if (!this.#backup) return false
    collection.settled()
    storage.transfer(undefined, this.#plan.capacity)
    this.#backup.restore()
    this.#restores++
    this.#backup = undefined
    this.#history.latest()
    return true
  }
  async read(id: number, options: SimulationCacheReadOptions = {}) {
    const { storage, collection } = this.#live()
    return inspect(collection, storage, this.#history.lookup(id), options)
  }
  async readChannel<K extends keyof D & string>(id: number, name: K) {
    const {
      storage,
      collection: { registry },
    } = this.#live()
    const {
      slot,
      value: { entry },
    } = this.#history.lookup(id)
    const path = '/cache/channels/read'
    const stamp = entry.channels
    check(stamp && registry, path, 'expected a coordinated channel cache')
    check(typeof name === 'string', path, 'expected a channel name')
    const ring = registry.state.rings.get(name)
    check(ring, child(path, name), 'undeclared GPU channel')
    const source = registry.banks[stamp.bank],
      size = ring.words * 4
    const segment = { source, sourceOffset: ring.base * 4, offset: 0, size }
    return storage.inspect(slot, size, [segment], bytes =>
      detached({
        ...decodeRing<D[K]['fields']>(bytes, ring, registry.state.sources, stamp.epoch, stamp.time),
        readbackBytes: size,
      }),
    )
  }
  async compare(expected: number, actual: number) {
    const { storage } = this.#live()
    const a = this.#history.lookup(expected),
      b = this.#history.lookup(actual)
    const host = compareSnapshots(a.value.host(), b.value.host())
    const result = await storage.compare(a.slot, b.slot)
    this.#comparisons++
    return detached({
      version: 1 as const,
      expected,
      actual,
      equal: host.equal && result.changedWords === 0,
      comparedBytes: this.#plan.frameBytes,
      readbackBytes: this.#plan.resultBytes,
      host,
      ...result,
    })
  }
  clear() {
    this.resume()
    this.#history.clear()
  }
  #retire() {
    const lease = this.#lease
    if (!lease) return
    this.#lease = this.#backup = undefined
    this.#history.clear()
    try {
      lease.release()
    } finally {
      lease.storage.dispose()
      this.#retired = lease.storage.stats()
    }
  }
  dispose() {
    if (this.disposed) return
    this.resume()
    this.#retire()
  }
}

export async function openCache<D extends GpuChannelDefinitions = GpuChannelDefinitions>(
  pools: PoolCollection,
  options: SimulationCacheOptions,
  runtime?: { target: SimulationCacheTarget; onClose(): void },
): Promise<GpuChannelCache<D>> {
  const source = collect(pools, runtime?.target)
  const plan = layout(
    source.sources.map(s => s.buffer.size),
    runtime?.target.preview ?? !!runtime,
    options,
    source.device.limits,
  )
  const storage = await createStorage(source.device, plan, source.sources)
  try {
    return new Recorder<D>(source, storage, plan, runtime?.onClose ?? (() => {}))
  } catch (error) {
    storage.dispose()
    throw error
  }
}

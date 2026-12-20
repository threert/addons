import { check } from '../../error.ts'
import { fields } from '../../quality/grant.ts'
import type { PerformanceSample } from '../../quality/performance.ts'

export interface PerformanceTimerOptions {
  /** auto uses native timestamps on a device with timestamp-query enabled. */
  mode?: 'auto' | 'timestamp' | 'queue'
  /** Maximum number of pending and unread observations together. */
  capacity?: number
  /** Sample the first frame and then every Nth begin(). */
  sampleEvery?: number
}

export interface PerformanceTimerStats {
  readonly mode: 'timestamp' | 'queue'
  readonly capacity: number
  readonly submitted: number
  readonly completed: number
  readonly pending: number
  readonly ready: number
  readonly skipped: number
  readonly saturated: number
  readonly cancelled: number
  readonly failed: number
  readonly lastError?: string
  readonly bufferBytes: number
  readonly queries: number
  readonly disposed: boolean
}

interface Slot {
  frame: number
  readback?: GPUBuffer
  pending?: Promise<void>
  ready?: PerformanceSample
}

const pairBytes = 16

/** Bracket a host update and the corresponding render submissions. Timestamps
 * measure the entire device timeline between the two queue markers, including
 * idle gaps. The queue fallback measures wall time from end() to the completion
 * callback, including backlog and browser scheduling. Neither measures FPS. */
export class PerformanceTimer {
  readonly mode: 'timestamp' | 'queue'
  readonly #device: GPUDevice
  readonly #every: number
  readonly #slots: Slot[] = []
  #queries?: GPUQuerySet
  #resolve?: GPUBuffer
  #active?: Slot | null
  #start = 0
  #frame = 0
  #frames = 0
  #submitted = 0
  #completed = 0
  #skipped = 0
  #saturated = 0
  #cancelled = 0
  #failed = 0
  #lastError?: string
  #disposed = false

  constructor(device: GPUDevice, options: PerformanceTimerOptions = {}) {
    const path = '/performance/timer'
    fields(options, path, ['mode', 'capacity', 'sampleEvery'])
    const { mode = 'auto', capacity = 3, sampleEvery = 1 } = options
    check(
      mode === 'auto' || mode === 'timestamp' || mode === 'queue',
      path + '/mode',
      'expected auto, timestamp or queue',
    )
    check(
      Number.isSafeInteger(capacity) && capacity >= 1 && capacity <= 32,
      path + '/capacity',
      'expected 1 to 32 slots',
    )
    check(
      Number.isSafeInteger(sampleEvery) && sampleEvery >= 1,
      path + '/sampleEvery',
      'expected a positive integer',
    )
    check(
      device?.queue &&
        typeof device.features?.has === 'function' &&
        typeof device.queue.onSubmittedWorkDone === 'function',
      path + '/device',
      'expected a WebGPU device',
    )
    const timestamps = device.features.has('timestamp-query')
    check(mode !== 'timestamp' || timestamps, path + '/mode', 'timestamp-query is not enabled on this device')
    this.mode = mode === 'auto' ? (timestamps ? 'timestamp' : 'queue') : mode
    this.#device = device
    this.#every = sampleEvery
    try {
      // Both markers and the copy are ordered on one queue. Only the mapped
      // readback buffers need a per-observation lifetime.
      if (this.mode === 'timestamp') {
        this.#queries = device.createQuerySet({ label: 'VFX frame markers', type: 'timestamp', count: 2 })
        this.#resolve = device.createBuffer({
          label: 'VFX timestamp resolve',
          size: pairBytes,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        })
      }
      for (let i = 0; i < capacity; i++) {
        const readback = this.#queries
          ? device.createBuffer({
              label: 'VFX timestamp readback',
              size: pairBytes,
              usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
            })
          : undefined
        this.#slots.push({ frame: 0, readback })
      }
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  get stats(): PerformanceTimerStats {
    let pending = 0,
      ready = 0
    for (const slot of this.#slots) {
      if (slot.pending) pending++
      if (slot.ready) ready++
    }
    return Object.freeze({
      mode: this.mode,
      capacity: this.#slots.length,
      submitted: this.#submitted,
      completed: this.#completed,
      pending,
      ready,
      skipped: this.#skipped,
      saturated: this.#saturated,
      cancelled: this.#cancelled,
      failed: this.#failed,
      lastError: this.#lastError,
      bufferBytes: this.#resolve ? pairBytes * (1 + this.#slots.length) : 0,
      queries: this.#queries ? 2 : 0,
      disposed: this.#disposed,
    })
  }

  #marker(readback?: GPUBuffer) {
    const encoder = this.#device.createCommandEncoder({ label: 'VFX performance marker' })
    const querySet = this.#queries!
    const timestampWrites = readback
      ? { querySet, beginningOfPassWriteIndex: 1 }
      : { querySet, endOfPassWriteIndex: 0 }
    encoder.beginComputePass({ timestampWrites }).end()
    if (readback) {
      encoder.resolveQuerySet(querySet, 0, 2, this.#resolve!, 0)
      encoder.copyBufferToBuffer(this.#resolve!, 0, readback, 0, pairBytes)
    }
    this.#device.queue.submit([encoder.finish()])
  }

  /** Always pair with end() or cancel(), including unsampled frames. */
  begin(frame: number) {
    check(!this.#disposed, '/performance/timer', 'timer disposed')
    check(this.#active === undefined, '/performance/timer', 'a frame is already open')
    check(
      Number.isSafeInteger(frame) && frame > this.#frame,
      '/performance/timer/frame',
      'expected an increasing frame number',
    )
    this.#frame = frame
    const measure = this.#frames++ % this.#every === 0
    const slot = measure ? this.#slots.find(item => !item.frame) : undefined
    if (!slot) {
      this.#active = null
      if (measure) this.#saturated++
      else this.#skipped++
      return false
    }
    if (this.#queries) this.#marker()
    this.#active = slot
    slot.frame = frame
    this.#start = performance.now()
    return true
  }

  async #measure(slot: Slot, cpuMs: number, submitted: number): Promise<PerformanceSample | undefined> {
    const { readback, frame } = slot
    if (!readback) {
      await this.#device.queue.onSubmittedWorkDone()
      return Object.freeze({ frame, cpuMs, queueMs: performance.now() - submitted })
    }
    this.#marker(readback)
    await readback.mapAsync(GPUMapMode.READ)
    if (this.#disposed) return
    try {
      const [start, end] = new BigUint64Array(readback.getMappedRange())
      if (end < start) throw new Error('Non-monotonic GPU timestamps')
      return Object.freeze({ frame, cpuMs, gpuMs: Number(end - start) / 1e6 })
    } finally {
      readback.unmap()
    }
  }

  /** Starts an asynchronous readback. No submission fence is awaited here. */
  end() {
    const slot = this.#active
    check(slot !== undefined, '/performance/timer', 'no open frame')
    this.#active = undefined
    if (!slot) return false
    const submitted = performance.now()
    this.#submitted++
    slot.pending = this.#measure(slot, submitted - this.#start, submitted).then(
      sample => {
        slot.pending = undefined
        if (this.#disposed || !sample) return
        slot.ready = sample
        this.#completed++
      },
      error => {
        slot.pending = undefined
        slot.frame = 0
        if (this.#disposed) return
        this.#failed++
        this.#lastError = String(error).slice(0, 512)
      },
    )
    return true
  }

  /** Discard the open frame if the host render failed. */
  cancel() {
    if (this.#active) {
      this.#active.frame = 0
      this.#cancelled++
    }
    this.#active = undefined
  }

  /** Return observations in frame order even if browser callbacks reorder. */
  poll(): PerformanceSample | undefined {
    let oldest: Slot | undefined
    for (const slot of this.#slots) if (slot.frame && (!oldest || slot.frame < oldest.frame)) oldest = slot
    if (!oldest?.ready) return
    const sample = oldest.ready
    oldest.ready = undefined
    oldest.frame = 0
    return sample
  }

  /** Optional shutdown or benchmark barrier. Never needed by a frame loop. */
  async settled() {
    await Promise.all(this.#slots.map(slot => slot.pending))
  }

  dispose() {
    if (this.#disposed) return
    this.#disposed = true
    this.cancel()
    for (const slot of this.#slots) slot.readback?.destroy()
    this.#slots.length = 0
    this.#resolve?.destroy()
    this.#queries?.destroy()
    this.#resolve = undefined
    this.#queries = undefined
  }
}

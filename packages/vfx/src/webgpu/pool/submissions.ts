import { check } from '../../error.ts'
import { maxCommands } from '../../execution/segments.ts'

/** Private tag on freshly built runtime inputs. Native pool and order calls
 * keep their own immediate submission boundary. */
export const submitWith = Symbol('pool frame encoder')
export function batchOf(input: object) {
  return (input as { [submitWith]?: PoolBatch })[submitWith]
}

export interface PoolBatchStats {
  /** Runtime slots sent through a shared encoder and those using their own path. */
  readonly slots: number
  readonly separate: number
  /** Original command buffers represented by the shared path and its actual submits. */
  readonly commands: number
  readonly submissions: number
}

export interface SlotWork<T> {
  /** Zero for stages, shared resource owners or input ranges that do not fit. */
  readonly width: number
  /** Optional first presentation with all births at the initial clock. */
  launch?(batch: PoolBatch): void
  run(batch?: PoolBatch): T
}

interface ControlSequence {
  readonly batch: PoolBatch
  readonly encoder: GPUCommandEncoder
  next(bytes: number, active: boolean): number
}

/** One synchronous update of independent pools. queue.writeBuffer immediately
 * copies private input/control bytes. Those writes can run before every pass
 * here because each destination range belongs to one step. Publish clocks and
 * draw visibility only after submitting, or after all idle counter writes. */
export class PoolBatch {
  readonly device: GPUDevice
  private encoder?: GPUCommandEncoder
  private resources = new Set<GPUBuffer>()
  private additional = 0
  private commits: (() => void)[] = []
  private cancellations: (() => void)[] = []
  private paused: ((encoder?: GPUCommandEncoder) => void)[] = []
  private submitted = false
  constructor(device: GPUDevice) {
    this.device = device
  }
  private reserve(device: GPUDevice, resource: GPUBuffer) {
    check(device === this.device && !this.submitted, '/pool/batch', 'expected this frame and device')
    check(
      !this.resources.has(resource),
      '/pool/batch',
      'cannot reuse an input or output within one submission',
    )
    this.resources.add(resource)
  }
  command(device: GPUDevice, resource: GPUBuffer) {
    this.reserve(device, resource)
    return (this.encoder ??= device.createCommandEncoder({ label: 'VFX pool | independent instances' }))
  }
  /** One input, one owner, multiple non-overlapping queue writes. The first
   * step always emits. Later steps restore their header before dispatch.
   * WebGPU forbids a self-copy, so route through this pool's scan scratch.
   * The previous pass has finished compacting, and the next advance writes
   * every scratch row that its compaction can read. */
  segments(device: GPUDevice, input: GPUBuffer, scratch: GPUBuffer, limit: number): ControlSequence {
    const encoder = this.command(device, input)
    let end = 0
    return {
      batch: this,
      encoder,
      next: (bytes: number, active: boolean) => {
        const offset = end
        end += bytes
        check(
          !this.submitted && (active || offset > 0) && end <= limit && limit <= input.size,
          '/pool/batch',
          'segment exceeds the reserved control region',
        )
        if (active && offset) {
          check(bytes <= scratch.size && scratch !== input, '/pool/batch', 'invalid segment scratch')
          encoder.copyBufferToBuffer(input, offset, scratch, 0, bytes)
          encoder.copyBufferToBuffer(scratch, 0, input, 0, bytes)
          this.additional++
        }
        return offset
      },
    }
  }
  onCommit(fn: () => void) {
    this.commits.push(fn)
  }
  onCancel(fn: () => void) {
    this.cancellations.push(fn)
  }
  onPause(device: GPUDevice, resource: GPUBuffer, fn: (encoder?: GPUCommandEncoder) => void) {
    this.reserve(device, resource)
    this.paused.push(fn)
  }
  finish() {
    check(!this.submitted, '/pool/batch', 'already submitted')
    for (const fn of this.paused) fn(this.encoder)
    if (this.encoder) this.device.queue.submit([this.encoder.finish()])
    this.submitted = true
    for (const fn of this.commits) fn()
    return this.resources.size - this.paused.length + this.additional
  }
  abort(reason: unknown): never {
    if (!this.submitted) {
      const errors = [reason]
      for (let i = this.cancellations.length - 1; i >= 0; i--)
        try {
          this.cancellations[i]()
        } catch (error) {
          errors.push(error)
        }
      if (errors.length > 1) throw new AggregateError(errors, 'Failed to cancel a pool batch')
    }
    throw reason
  }
}

// Bound the lifetime of host callbacks and the size of the command buffer.
// Flush before an isolated slot instead of moving it across previous work.
export function submitSlots<T>(device: GPUDevice, work: readonly SlotWork<T[]>[], enabled: boolean) {
  const entries: T[] = []
  let slots = 0,
    separate = 0,
    commands = 0,
    submissions = 0
  function submit(first: number, end: number, launch: boolean) {
    const batch = new PoolBatch(device)
    try {
      for (let i = first; i < end; i++) {
        if (launch) work[i].launch?.(batch)
        else entries.push(...work[i].run(batch))
      }
      const count = batch.finish()
      commands += count
      submissions += Number(count > 0)
    } catch (error) {
      batch.abort(error)
    }
  }
  for (let i = 0; i < work.length; ) {
    const first = i
    let reserved = 0,
      launch = false
    while (enabled && i < work.length) {
      const job = work[i]
      if (!(job.width > 0 && reserved + job.width <= maxCommands)) break
      reserved += job.width
      launch ||= !!job.launch
      i++
    }
    if (i === first) {
      entries.push(...work[i++].run())
      separate++
      continue
    }
    // Never write the same input twice ahead of its dispatch. When a new
    // effect starts between presentations, publish its initial births first.
    if (launch) submit(first, i, true)
    submit(first, i, false)
    slots += i - first
  }
  return { entries, batching: { slots, separate, commands, submissions } }
}

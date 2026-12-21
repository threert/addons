import { check, child } from '../../error.ts'
import { freeze, record, snapshot } from '../../source.ts'
import { micros, point, scalar, vector } from '../../data/values.ts'
import type { GpuParticleBurst, GpuParticleInputs } from './types.ts'
import { cameraWords, checkedFields, fieldWords, integer, uintMax, type PoolPlan } from './plan.ts'
import { authored, writeLaunch } from '../lifecycle/launch.ts'
import { hostPlane } from '../../surfaces/static.ts'
import { writeTranslation } from '../sampling/translation.ts'
import { attachment } from '../../execution/space.ts'
import { trajectory } from '../../execution/paths.ts'
import { inputSnapshot } from '../../execution/inputs.ts'
import { inputWriter } from '../pool-inputs/pack.ts'
import { writeSpace } from '../lifecycle/space.ts'
import { writeDepth } from './depth.ts'
import { writeOrigin } from './provenance.ts'
import { history, writeHistory } from './history.ts'
import { channelDelivery } from '../channels/step.ts'
import { frameStep, writeClock } from './frame.ts'
import type { channelCursor } from '../channels/cursor.ts'

export function birth(input: GpuParticleBurst, batch: number, path = '/pool/emit') {
  record(input, path, ['count', 'seed', 'position', 'velocity', 'lifetime', 'spread', 'size', 'tint', 'gain'])
  const { count, seed = batch, spread = 0, size = 1, gain = 1, tint = [1, 1, 1], lifetime } = input
  integer(count, path + '/count', 1, uintMax)
  integer(seed, path + '/seed', 0, uintMax)
  const position = point(input.position, path + '/position'),
    velocity = point(input.velocity, path + '/velocity')
  const color = point(tint, path + '/tint')
  const life = typeof lifetime === 'number' ? [lifetime, lifetime] : lifetime
  check(Array.isArray(life) && life.length === 2, path + '/lifetime', 'expected a number or interval')
  const [min, max] = life
  scalar(min, path + '/lifetime/0')
  scalar(max, path + '/lifetime/1')
  check(Math.fround(min) > 0 && max >= min, path + '/lifetime', 'expected a positive increasing interval')
  scalar(gain, path + '/gain')
  scalar(size, path + '/size')
  scalar(spread, path + '/spread')
  check(size >= 0 && spread >= 0 && gain >= 0, path, 'negative size, gain or velocity spread')
  for (const x of velocity) scalar(Math.abs(x) + spread, path + '/velocity')
  return {
    batch,
    count,
    first: 0,
    seed,
    position,
    velocity,
    min,
    max,
    spread,
    size,
    tint: color,
    gain,
    pose: input[authored],
  }
}

type Range = ReturnType<typeof birth>
export interface CommandClock {
  readonly frame: number
  readonly tick: number
  readonly issued: number
  readonly elapsed: number
  readonly remainder: number
  readonly fields: PoolPlan['fields']
}
interface Kill {
  batch: number
  index: number
}
export interface DeviceBirth {
  readonly template: GpuParticleBurst
  readonly path: string
  readonly eventCapacity: number
}

/** Only batch commands and authored inputs live on the host. No active-slot
 * mirrors are required, even for an individual kill after reordering. */
export class PoolCommands {
  readonly plan: PoolPlan
  private readonly data: Uint32Array<ArrayBuffer>
  private readonly floats: Float32Array<ArrayBuffer>
  private ranges: Range[] = []
  private kills: Kill[] = []
  private requested = 0
  private fieldsDirty = true
  private pending = false
  private issued = 0
  private elapsed = 0
  private remainder = 0
  private stamp = 0
  private tick = 0
  private sources: PoolPlan['fields']
  private readonly cursor?: ReturnType<typeof channelCursor>
  private readonly writer?: ReturnType<typeof inputWriter>
  constructor(plan: PoolPlan, cursor?: ReturnType<typeof channelCursor>) {
    this.plan = plan
    this.cursor = cursor
    if (cursor?.fixed !== undefined) {
      const range = birth(cursor.fixed, 1, '/pool/subscribe/burst')
      check(
        plan.channels!.rows * range.count <= uintMax,
        '/pool/subscribe/burst/count',
        'channel requests may exceed uint32',
      )
    }
    const reads = (plan.channels?.readWords ?? 0) - (plan.channels?.control ? 4 : 0)
    this.data = new Uint32Array(plan.sizes.input / 4 - reads - (plan.authoredInputs?.words ?? 0))
    if (plan.authoredInputs) this.writer = inputWriter(plan.authoredInputs, this.data.byteLength)
    this.floats = new Float32Array(this.data.buffer)
    this.sources = plan.fields
  }
  get time() {
    return this.tick / this.plan.hz
  }
  get queued() {
    return this.ranges.length + this.kills.length
  }
  get controlBytes() {
    return this.data.byteLength - this.plan.maxFields * fieldWords * 4
  }
  /** A runtime slot appends births to the existing queue. Preserve native
   * pending emissions and kills if the combined device submission fails.
   * Multiple launch instants also need provisional ticks and ids. Only
   * pending commands are copied, never a particle or an input table. */
  mark(multiple = false) {
    const n = this.ranges.length,
      issued = this.issued,
      requested = this.requested,
      pending = this.pending
    const before = multiple
      ? {
          ranges: this.ranges.slice(),
          kills: this.kills.slice(),
          elapsed: this.elapsed,
          remainder: this.remainder,
          stamp: this.stamp,
          tick: this.tick,
          sources: this.sources,
        }
      : undefined
    return () => {
      if (before) {
        this.ranges = before.ranges
        this.kills = before.kills
        this.elapsed = before.elapsed
        this.remainder = before.remainder
        this.stamp = before.stamp
        this.tick = before.tick
        this.sources = before.sources
      } else this.ranges.length = n
      this.requested = requested
      this.issued = issued
      this.pending = pending
      // A queue write can succeed before the command buffer is rejected.
      this.fieldsDirty = true
      this.writer?.reset()
    }
  }
  private settled() {
    check(
      !this.pending && !this.ranges.length && !this.kills.length,
      '/cache/commands',
      'submit or reset pending particle commands before checkpointing',
    )
  }
  checkpoint(from?: CommandClock) {
    this.settled()
    const issued = from?.issued ?? this.issued,
      elapsed = from?.elapsed ?? this.elapsed
    const remainder = from?.remainder ?? this.remainder,
      tick = from?.tick ?? this.tick
    const frame = from?.frame ?? this.stamp,
      fields = from?.fields ?? this.sources
    return Object.freeze({
      frame,
      tick,
      issued,
      elapsed,
      remainder,
      fields,
      restore: () => {
        this.settled()
        this.issued = issued
        this.elapsed = elapsed
        this.remainder = remainder
        this.stamp = frame
        this.tick = tick
        this.sources = fields
        this.fieldsDirty = true
        this.writer?.reset()
      },
    })
  }
  private reserve() {
    check(
      this.ranges.length + this.kills.length + Number(!!this.cursor) < this.plan.commandCapacity,
      '/pool/commands',
      'command capacity exceeded',
    )
  }
  emit(input: GpuParticleBurst) {
    this.reserve()
    check(this.issued < uintMax, '/pool/emit', 'batch id space exhausted')
    const request = birth(input, this.issued + 1)
    const total = this.requested + request.count
    check(total <= uintMax, '/pool/emit/count', 'queued count exceeds uint32')
    this.ranges.push(request)
    this.requested = total
    return ++this.issued
  }
  kill(batch: number, index = uintMax) {
    integer(batch, '/pool/kill/batch', 1, this.issued)
    integer(index, '/pool/kill/index', 0, uintMax)
    const all = index === uintMax
    // Cancelling a pending ordinal splits one contiguous birth range.
    // Original ordinals and RNG streams on either side are unchanged.
    if (this.ranges.some(r => r.batch === batch)) {
      if (all) {
        this.ranges = this.ranges.filter(r => r.batch !== batch)
        this.requested = this.ranges.reduce((n, r) => n + r.count, 0)
        return
      }
      const at = this.ranges.findIndex(
        r => r.batch === batch && index >= r.first && index < r.first + r.count,
      )
      if (at < 0) return
      const r = this.ranges[at],
        left = index - r.first,
        right = r.count - left - 1
      if (left && right) this.reserve()
      const pieces: Range[] = []
      if (left) pieces.push({ ...r, count: left })
      if (right) pieces.push({ ...r, first: index + 1, count: right })
      this.ranges.splice(at, 1, ...pieces)
      this.requested--
      return
    }
    if (this.kills.some(k => k.batch === batch && (k.index === index || k.index === uintMax))) return
    if (all) this.kills = this.kills.filter(k => k.batch !== batch)
    this.reserve()
    this.kills.push({ batch, index })
  }

  prepare(dt: number, inputs: GpuParticleInputs, routes: readonly DeviceBirth[] = [], force = false) {
    check(Number.isFinite(dt) && dt >= 0, '/pool/dt', 'expected a nonnegative delta')
    record(inputs as unknown, '/pool/inputs', ['fields', 'bindings', 'depth', 'surfaces'])
    const p = this.plan
    const delivery = inputs[channelDelivery]
    const segment = inputs[frameStep]
    const subscription = this.cursor?.prepare(delivery !== false && segment?.delta !== null)
    if (subscription) routes = [subscription.command, ...routes]
    check(
      this.ranges.length + this.kills.length + routes.length <= p.commandCapacity,
      '/pool/commands',
      'command capacity exceeded including incoming event routes',
    )
    check(this.issued + routes.length <= uintMax, '/pool/commands', 'batch id space exhausted')
    let maximum = this.requested
    let possibleFaults = p.capacity + Math.min(p.capacity, this.requested)
    const incoming = routes.map(({ template, path, eventCapacity }, i) => {
      const range = birth(template, this.issued + i + 1, path)
      maximum += range.count * eventCapacity
      check(maximum <= uintMax, path + '/count', 'combined host and event requests may exceed uint32')
      possibleFaults += Math.min(p.capacity, range.count * eventCapacity)
      check(
        possibleFaults <= uintMax,
        path + '/count',
        'combined integration and birth faults may exceed uint32',
      )
      return range
    })
    const y = dt - this.remainder,
      elapsed = this.elapsed + y
    const scaled = elapsed * p.hz
    const tick = Math.floor(scaled + Math.max(1e-9, 4 * Number.EPSILON * scaled))
    const steps = tick - this.tick,
      frame = this.stamp + 1
    integer(tick, '/pool/tick', 0, uintMax)
    integer(steps, '/pool/steps', 0, p.maxStepsPerUpdate)
    integer(frame, '/pool/frame', 1, uintMax)
    let sources = this.sources
    if ('fields' in inputs) {
      const fields = freeze(snapshot({ fields: inputs.fields }).fields) as PoolPlan['fields']
      sources = checkedFields(p.fieldTypes, fields, p.maxFields)
    }
    const slots = inputs.bindings ?? {}
    record(slots, '/pool/bindings')
    const data = this.data,
      f = this.floats
    const texture = writeDepth(p.depth, inputs, steps, f)
    let emit = 16 + (p.depth ? cameraWords : 0)
    const space = inputs[attachment]
    emit += writeSpace(p.attachment, space, f, emit)
    const path = inputs[trajectory]
    if (p.path) {
      check(path && path.data.length <= p.path.words, '/pool/path', 'expected the compiled path frame')
      f.set(path.data, emit)
      f[emit + 7] = Number(path.changed || space?.changed)
      emit += path.data.length
    }
    if (!p.path && p.profile?.motion.sweep?.kind === 'wake')
      emit += writeHistory(inputs[history] ?? [], p.commandCapacity, data, f, emit)
    let frameUpdate = false
    if (p.control) {
      const delta = segment?.delta === null ? 0 : (segment?.delta ?? dt)
      scalar(delta, '/pool/dt')
      check(delta >= 0, '/pool/dt', 'expected nonnegative frame duration')
      f[emit] = delta
      data[emit + 1] = subscription?.previous ?? 0
      if (p.frame) {
        frameUpdate = delta > 0
        writeClock(data, emit + 2, micros(segment?.time ?? elapsed, '/pool/time'))
      }
      emit += 4
    }
    const stride = p.commandWords
    const kill = emit + (this.ranges.length + incoming.length) * stride,
      binding = kill + this.kills.length * 4
    // The field table occupies a permanent suffix so even a changed batch
    // count cannot force static or linearly moving sources to be resent.
    const plane = binding + p.bindings.length * 4,
      field = data.length - p.maxFields * fieldWords
    const end = p.movingSurface
      ? writeTranslation(p.movingSurface, inputs.surfaces, p.hz, this.tick, steps, f, plane)
      : plane + (p.captured ? 4 : 0)
    if (p.captured && !p.movingSurface) {
      const values = inputs[hostPlane]
      check(values, '/pool/plane', 'expected a captured play plane')
      f.set(values, plane)
    }
    const live = inputs[authored]
    const authoredData = this.writer?.prepare(inputs[inputSnapshot])
    const active = !!(
      force ||
      steps ||
      frameUpdate ||
      space?.changed ||
      path?.changed ||
      this.ranges.length ||
      incoming.length ||
      this.kills.length ||
      sources !== this.sources ||
      live ||
      p.channels ||
      inputs[history] ||
      authoredData
    )
    for (let i = 0; i < p.bindings.length; i++) {
      const key = p.bindings[i],
        value = slots[key]
      if (!steps && !Object.hasOwn(slots, key)) continue
      vector(value, child('/pool/bindings', key))
      f.set(value, binding + i * 4)
    }
    let requested = 0
    for (let i = 0; i < this.ranges.length + incoming.length; i++) {
      const at = emit + i * stride
      const local = i < this.ranges.length
      const r = local ? this.ranges[i] : incoming[i - this.ranges.length]
      if (local) requested += r.count
      data[at] = local ? requested : r.count
      data[at + 1] = r.batch
      data[at + 2] = r.first
      data[at + 3] = r.seed
      f.set(r.position, at + 4)
      f[at + 7] = r.min
      f.set(r.velocity, at + 8)
      f[at + 11] = r.max
      f.set(r.tint, at + 12)
      f[at + 15] = r.gain
      f[at + 16] = r.size
      // Authored path commands use the native spread lane for the original
      // batch count. A distributed path uses it even after compaction.
      f[at + 17] = p.path ? r.count : r.spread
      if (p.profile) writeLaunch(data, f, at, r.pose, p, tick)
      if (p.provenance?.depth) writeOrigin(data, at, p.provenance, r.pose)
    }
    // Binary search in the kernel avoids an O(particles * kills) loop.
    this.kills.sort((a, b) => a.batch - b.batch || a.index - b.index)
    for (const [i, k] of this.kills.entries()) {
      data[kill + i * 4] = k.batch
      data[kill + i * 4 + 1] = k.index
    }
    // Keep the dirty flag through submission. On failure the next attempt
    // restores the last committed table, even if a queued write succeeded.
    if (sources !== this.sources) this.fieldsDirty = true
    const sendFields = active && this.fieldsDirty
    if (sendFields)
      for (const [i, source] of sources.entries()) {
        const at = field + i * fieldWords
        f.set(source.position, at)
        f[at + 3] = source.radius
        if (typeof source.value === 'number') {
          f[at + 4] = source.value
          f[at + 5] = f[at + 6] = 0
        } else f.set(source.value, at + 4)
        data[at + 7] = p.fieldNames.indexOf(source.field)
        if (source.velocity) f.set(source.velocity, at + 8)
        else f.fill(0, at + 8, at + 11)
        // The CPU field sampler rounds the query time to microseconds before
        // testing an inclusive start and exclusive end. Compare integer ticks
        // on the GPU to avoid a one-tick boundary change from float division.
        const start = micros(source.start ?? 0, '/pool/fields/start')
        const firstTick = (us: number) => Math.min(uintMax, Math.ceil(((us - 0.5) * p.hz) / 1e6))
        f[at + 11] = start / 1e6
        const finish = source.end === undefined ? Infinity : micros(source.end, '/pool/fields/end')
        if (p.frame) {
          writeClock(data, at + 12, start)
          writeClock(data, at + 14, finish)
        } else {
          data[at + 12] = firstTick(start)
          data[at + 13] = firstTick(finish)
        }
      }
    data.set(
      [
        tick,
        steps,
        requested,
        this.ranges.length,
        this.kills.length,
        sources.length,
        frame,
        0,
        emit / 4,
        kill / 4,
        field / 4,
        binding / 4,
      ],
      0,
    )
    if (live) {
      check(p.profile, '/pool/inputs', 'expected a compiled emitter')
      if (live.tint) vector(live.tint, '/pool/inputs/tint')
      if (live.gain !== undefined) scalar(live.gain, '/pool/inputs/gain')
      data[7] = Number(!!live.tint) + 2 * Number(live.gain !== undefined)
      f.set(live.tint ?? [0, 0, 0], 12)
      f[15] = live.gain ?? 0
    }
    // The two low bits still select live tint/gain. Event cohorts can
    // cross their own clock boundary between two global pool ticks.
    if (p.provenance?.cohort) data[7] |= (Math.round((segment?.time ?? elapsed) * 1e6) % 1e6) << 2
    const fieldData = sendFields ? data.subarray(field, field + sources.length * fieldWords) : undefined
    this.pending = true
    return {
      frame,
      tick,
      steps,
      time: tick / p.hz,
      active,
      requested,
      fieldData,
      authoredData,
      texture,
      consume: subscription?.consume,
      channelBatch: subscription ? incoming[0].batch : undefined,
      batches: incoming.slice(Number(!!subscription)).map(r => r.batch),
      data: data.subarray(0, active ? end : 0),
      commit: () => {
        subscription?.commit()
        authoredData?.commit()
        if (subscription?.consume && delivery) delivery()
        this.issued += incoming.length
        this.pending = false
        this.remainder = elapsed - this.elapsed - y
        this.elapsed = elapsed
        this.stamp = frame
        this.tick = tick
        this.sources = sources
        if (sendFields) this.fieldsDirty = false
        this.requested = 0
        this.ranges.length = this.kills.length = 0
      },
    }
  }
  reset() {
    this.cursor?.reset()
    this.writer?.reset()
    this.pending = false
    this.ranges.length = this.kills.length = 0
    this.fieldsDirty = true
    this.requested = 0
    this.tick = this.stamp = this.elapsed = this.remainder = 0
    this.sources = this.plan.fields
  }
}

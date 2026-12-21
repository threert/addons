import { InstanceParameters, type ParameterFrame } from '../parameters.ts'
import { HistoryCursor } from '../history.ts'
import { MinHeap } from '../heap.ts'
import { partSurfaces } from '../part-surfaces.ts'
import { createSimulation } from '../simulation/index.ts'
import type { HostExecution, HostPlan } from '../execution/host.ts'
import { EventLease } from '../execution/event-schedule.ts'
import { createSurfaces } from '../surfaces/index.ts'
import { playPlanes, type PlayPlanes } from '../surfaces/static.ts'
import { worldTransform, transformPoint } from '../spatial/index.ts'
import { samplePaths, samePathTransform } from '../spatial/snapshots.ts'
import { createData } from '../data/runtime.ts'
import { provider, partData, type DataOwner, type PartData } from '../data/sharing.ts'
import type { DataRuntime, DataFrame } from '../data/types.ts'
import { batchLimit, ticks } from '../compiler.ts'
import type { Occurrence as Event } from '../event-log.ts'
import { check, child } from '../error.ts'
import { id, record } from '../source.ts'
import { validateValue } from '../validate.ts'
import { evaluate, seedOf } from '../model.ts'
import type {
  AnchorSource,
  ArcSample,
  Binding,
  BurstSample,
  EffectDefinition,
  EffectFrame,
  EffectInstance,
  EffectOutput,
  EffectProgram,
  EffectState,
  EventArgs,
  EventInfo,
  Input,
  LightSample,
  MeshSample,
  ParameterArgs,
  PartSample,
  ParticleEvent,
  PathSampler,
  PlayOptions,
  Point,
  RibbonSample,
  SimulationFrame,
  SimulationOptions,
  SimulationRuntime,
  StopMode,
  SurfaceRuntime,
  SurfaceView,
  Value,
  Vec3,
  WorldTransform,
} from '../types.ts'
import { Schedule, releaseTime, type Job, type Subplay } from './schedule.ts'

const zero: Vec3 = Object.freeze([0, 0, 0])
const white: Vec3 = Object.freeze([1, 1, 1])
const seconds = (us: number) => us / 1_000_000
const boundary = (us: number) => (Number.isFinite(us) ? seconds(us) : null)
type Frame = {
  time: number
  parameters?: Readonly<Record<string, Value>>
  data?: DataFrame
  paths?: Readonly<Record<string, PathSampler>>
  surfaces?: SurfaceView
  simulation?: SimulationFrame
  parts: PartSample[]
  bursts: BurstSample[]
  ribbons: RibbonSample[]
  arcs: ArcSample[]
  lights: LightSample[]
  meshes: MeshSample[]
}
const empty = (time: number): Frame => ({
  time,
  parts: [],
  bursts: [],
  ribbons: [],
  arcs: [],
  lights: [],
  meshes: [],
})
function point(value: Point, path: string): Vec3 {
  const v = value && typeof value === 'object' && 'x' in value ? [value.x, value.y, value.z] : value
  check(
    Array.isArray(v) &&
      v.length === 3 &&
      Number.isFinite(v[0]) &&
      Number.isFinite(v[1]) &&
      Number.isFinite(v[2]),
    path,
    'expected a finite 3D point',
  )
  return Object.freeze([v[0], v[1], v[2]])
}
function product(a: Vec3, b: Vec3): Vec3 {
  return Object.freeze([a[0] * b[0], a[1] * b[1], a[2] * b[2]])
}

/** One playback clock, including its bound inputs, simulation and output lifetime. */
export class Instance<D extends EffectDefinition> implements EffectInstance<D> {
  readonly program: EffectProgram<D>
  readonly #execution?: HostExecution
  readonly #host?: HostPlan
  readonly #events?: EventLease
  #deviceEnd = 0
  readonly data?: DataRuntime<D> & DataOwner
  #origin: Vec3
  readonly #params: Map<string, Value>
  readonly #parameters: InstanceParameters
  readonly #globals?: ParameterFrame
  readonly #bindings = new Map<string, Binding>()
  readonly #points = new Map<string, Vec3>()
  readonly #poses = new Map<string, WorldTransform>()
  readonly #posed = new Set<string>()
  #paths?: Readonly<Record<string, PathSampler>>
  readonly #simulation?: SimulationRuntime
  readonly #surfaces?: SurfaceRuntime
  readonly #planes?: PlayPlanes
  readonly #motion: SimulationOptions
  readonly #limits: { capacity: number; active: number; peak: number; admitted: number; dropped: number }
  readonly #schedule: Schedule
  readonly #embedded: boolean
  #deadline: number
  #state: EffectState = 'playing'
  #now = 0
  #fraction = 0
  #stop = Infinity
  #tailOnly = false
  #retiring?: MinHeap<number>
  #frame = empty(0)
  #output?: EffectOutput
  #remove?: () => void

  constructor(
    p: EffectProgram<D>,
    options: PlayOptions,
    remove: () => void,
    inherited?: PartData,
    schedule?: Schedule,
    world?: SurfaceRuntime,
    execution?: HostExecution,
    globals?: ParameterFrame,
  ) {
    this.#globals = globals
    this.program = p
    this.#execution = execution
    this.#host = execution?.plans.get(p)
    if (this.#host?.scheduledOrder) this.#events = new EventLease(this.#host.scheduledOrder)
    const host = (this.#host?.program ?? p) as EffectProgram<D>
    this.#deadline = p.durationUs
    this.#remove = remove
    record(options as unknown, '', [
      'origin',
      'bindings',
      'parameters',
      'createOutput',
      'data',
      'eventHistory',
      'surfaces',
      'seed',
      'scale',
      'quaternion',
      'maxSubEmissions',
    ])
    const { maxSubEmissions: capacity = 1024 } = options
    check(
      Number.isSafeInteger(capacity) && capacity >= 0 && capacity <= 4096,
      '/maxSubEmissions',
      'expected an integer from 0 to 4096',
    )
    this.#limits = { capacity, active: 0, peak: 0, admitted: 0, dropped: 0 }
    const { seed = 0, scale = 1, quaternion } = options
    check(
      Number.isInteger(seed) && seed >= 0 && seed <= 0xffff_ffff,
      '/seed',
      'expected an unsigned 32-bit seed',
    )
    check(
      scale > 0 && Number.isFinite(scale) && Number.isFinite(Math.fround(scale)),
      '/scale',
      'expected a positive scale',
    )
    if (quaternion !== undefined)
      check(
        Array.isArray(quaternion) &&
          quaternion.length === 4 &&
          quaternion.every(Number.isFinite) &&
          Math.abs(Math.hypot(...quaternion) - 1) < 1e-5,
        '/quaternion',
        'expected a unit quaternion',
      )
    this.#motion = {
      seed,
      scale,
      quaternion:
        quaternion && Object.freeze([quaternion[0], quaternion[1], quaternion[2], quaternion[3]] as const),
    }
    this.#embedded = schedule !== undefined
    this.#schedule = schedule ?? new Schedule(p, options.eventHistory)
    check(
      options.createOutput === undefined || typeof options.createOutput === 'function',
      '/createOutput',
      'expected an output factory',
    )
    this.#origin = options.origin === undefined ? zero : point(options.origin, '/origin')
    const { bindings = {}, parameters = {} } = options
    record(bindings, '/bindings')
    record(parameters, '/parameters')
    const def = p.definition
    this.#parameters = new InstanceParameters(def.params ?? {}, parameters, globals)
    this.#params = this.#parameters.values
    for (const name of Object.keys(bindings))
      check(Object.hasOwn(def.bindings ?? {}, name), child('/bindings', name), 'unknown binding')
    for (const name of Object.keys(def.bindings ?? {})) {
      const path = child('/bindings', name)
      check(Object.hasOwn(bindings, name), path, 'required binding missing')
      const value = bindings[name]
      if (typeof value !== 'function') {
        if (value && typeof value === 'object' && 'position' in value) worldTransform(value, path)
        else point(value, path)
      }
      this.#bindings.set(name, value)
    }
    this.data = createData(host, options.data, inherited)
    if (world || host.surfaces || options.surfaces !== undefined)
      this.#surfaces = world ?? createSurfaces(host.surfaces, options.surfaces)
    if (this.#host?.planes) this.#planes = playPlanes(this.#surfaces, this.#host.planes)
    this.#simulation = createSimulation(host, this.#motion)
    if (options.createOutput) {
      const output = options.createOutput(p)
      check(typeof output?.dispose === 'function', '/createOutput/dispose', 'expected a disposal method')
      if (typeof output.update !== 'function') {
        output.dispose()
        check(false, '/createOutput/update', 'expected a frame handler')
      }
      this.#output = output
    }
  }

  get state() {
    return this.#state
  }
  get eventStats() {
    return this.#schedule.events.stats
  }
  get subEmissions() {
    return Object.freeze({ ...this.#limits })
  }
  get frame(): EffectFrame {
    return this.#frame
  }
  get time() {
    return seconds(this.#now)
  }
  get hasWork() {
    return this.#schedule.jobs.length + this.#schedule.parts.length > 0 || this.#deviceEnd > this.#now
  }
  setParameter(...args: ParameterArgs<D>) {
    const [name, value] = args as [string, Value]
    check(this.#state === 'playing', '/state', 'play has ended')
    this.#parameters.set(name, value)
  }
  resetParameter(name: ParameterArgs<D>[0]) {
    check(this.#state === 'playing', '/state', 'play has ended')
    this.#parameters.reset(name)
  }
  sendEvent(...args: EventArgs<D>): boolean {
    const [name, info] = args as [string, EventInfo]
    const path = child('/events', name),
      program = this.program
    check(this.#state === 'playing', '/state', 'play has ended')
    check(Object.hasOwn(program.definition.signals ?? {}, name), path, 'undeclared signal')
    record(info, path, ['id', 'time', 'sourceEventId', 'data'])
    id(info.id, path + '/id')
    const prior = this.#schedule.events.get(info.id)
    check(
      info.time === undefined || (typeof info.time === 'number' && info.time >= 0),
      path + '/time',
      'invalid time',
    )
    const at = info.time === undefined ? (prior?.at ?? this.#now) : ticks(info.time)
    check(Number.isSafeInteger(at), path + '/time', 'invalid time')
    const fields = info.data === undefined ? {} : info.data,
      schema = program.definition.signals![name]
    record(fields, path + '/data')
    const data: Record<string, Value> = Object.create(null)
    for (const k of Object.keys(fields))
      check(Object.hasOwn(schema, k), child(path + '/data', k), 'unexpected event field')
    for (const [key, type] of Object.entries(schema)) {
      const field = child(path + '/data', key)
      check(Object.hasOwn(fields, key), field, 'missing event field')
      const value = fields[key]
      const v = typeof value === 'number' ? value : point(value, field)
      validateValue(v, type, field)
      data[key] = v
    }
    const source = info.sourceEventId
    if (source !== undefined) id(source, path + '/sourceEventId')
    const signature = JSON.stringify([name, at, source, data])
    if (prior) {
      check(signature === prior.signature, path + '/id', 'conflicting occurrence ID')
      return false
    }
    check(at >= this.#now, path + '/time', 'event is in the past')
    this.#schedule.submit({ name, id: info.id, at, data, signature }, source, path)
    return true
  }
  #pose(v: AnchorSource): WorldTransform {
    if ('path' in v) {
      const f = this.#paths![v.path].sample(v.at, v.offset)
      return worldTransform({ position: f.position, rotation: f.rotation })
    }
    const transform = this.#poses.get(v.binding)!
    return v.offset
      ? Object.freeze({ ...transform, position: transformPoint(transform, v.offset) })
      : transform
  }
  #read(input: Input, event: Event, age: number): Value {
    if (typeof input === 'number') return input
    if ('event' in input) return event.data[input.event]
    if ('param' in input) return this.#params.get(input.param)!
    if ('binding' in input || 'path' in input) return this.#pose(input).position
    if (!('linear' in input)) return input
    let [time, v] = input.linear[0]
    for (let i = 1; i < input.linear.length; i++) {
      if (age <= ticks(time)) break
      const [t, next] = input.linear[i]
      if (age < ticks(t)) {
        const progress = (age - ticks(time)) / (ticks(t) - ticks(time))
        return v * (1 - progress) + next * progress
      }
      time = t
      v = next
    }
    return v
  }

  #sample(job: Job, frame: Frame): boolean {
    const { track, event, start, prefix } = job
    const { rule, key, periodUs: period, lifeUs: life } = track
    const now = this.#now,
      layer = this.program.layers[rule.layer]
    // On drain, a contact can still launch a finite reaction. A new
    // indefinite window or stream would have no remaining owner to stop it.
    if (
      (event.tail || this.#tailOnly) &&
      this.program.durationUs === Infinity &&
      track.durationUs === Infinity &&
      (rule.kind === 'window' || period)
    )
      return false
    const close = rule.until ? (event.ends.get(rule.until) ?? Infinity) : Infinity
    const release = Math.min(start + track.durationUs, close, event.tail ? this.#deadline : this.#stop)
    if (release <= start) return false
    if (now < start) return true
    const inputs = layer.inputs
    const vector = (v: Input | undefined, base: Vec3) =>
      v === undefined ? base : (this.#read(v, event, 0) as Vec3)
    const scalar = (v: Input | undefined, base: number, age = now - start) =>
      v === undefined ? base : (this.#read(v, event, age) as number)
    const tag = { eventId: event.id, track: key, layer: rule.layer, tint: vector(inputs?.tint, white) }
    if (rule.kind === 'burst' && layer.type === 'emitter') {
      // Stateful tracks also need births that crossed a contact or death
      // boundary between two host updates.
      const latest = period ? Math.ceil((release - start) / period) - 1 : 0
      const oldest = (t: number) =>
        period ? Math.max(0, Math.floor((t - start - life) / period) + 1) : Number(t >= start + life)
      const active = oldest(now)
      const sim = layer.simulation
      const publishDeath = this.program.data?.emitters[rule.layer]?.publish?.on === 'death'
      let first =
        sim?.contact || sim?.onBirth || sim?.onDeath || publishDeath
          ? oldest(ticks(this.#frame.time))
          : active
      const last = period ? Math.min(latest, Math.floor((now - start) / period)) : 0
      const early =
        sim?.contact?.response === 'kill' && !this.#host?.emitters.has(rule.layer)
          ? (job.early ??= { first, ends: new Map<number, number>(), remaining: 0 })
          : undefined
      if (early) {
        // Retire a contiguous prefix once. Sparse completions can follow a
        // longer-lived burst, and a trail can still outlive its last head.
        if (first > early.first) for (const i of early.ends.keys()) if (i < first) early.ends.delete(i)
        first = Math.max(first, early.first)
        while (first <= last && (early.ends.get(first) ?? Infinity) <= now) early.ends.delete(first++)
        early.first = first
        early.remaining = Number(last < latest)
      }
      if (first > latest) {
        job.ended ??= start + latest * period + life
        return false
      }
      check(
        last - first + 1 + frame.bursts.length <= batchLimit,
        child('/timeline', key),
        'too many active batches',
      )
      const pos = layer.inputs?.position
      const anchor = pos && ('binding' in pos || 'path' in pos) ? pos : undefined
      const transform =
        anchor && ('path' in anchor || this.#posed.has(anchor.binding)) ? this.#pose(anchor) : undefined
      const current = transform
        ? { position: transform.position, transform }
        : { position: vector(pos, this.#origin) }
      const dir = layer.inputs?.direction
      const direction = dir === undefined ? undefined : vector(dir, zero)
      const fixed = layer.settings.space === 'world' && (pos === undefined || !!anchor)
      const cache = fixed ? (job.origins ??= new Map()) : undefined
      if (cache) for (const i of cache.keys()) if (i < first) cache.delete(i)
      const histories =
        layer.settings.motion.sweep?.kind === 'wake'
          ? (job.histories ??= new Map<number, HistoryCursor>())
          : undefined
      if (histories) for (const i of histories.keys()) if (i < first) histories.delete(i)
      for (let n = first; n <= last; n++) {
        const completed = early?.ends.get(n)
        if (completed !== undefined && completed <= now) continue
        if (early && completed === undefined) early.remaining++
        const birth = start + n * period
        check(Number.isSafeInteger(birth + life), '/time', 'burst lifetime exceeds the clock range')
        const location = cache?.get(n) ?? current
        cache?.set(n, location)
        let history: ReturnType<HistoryCursor['push']> | undefined
        if (histories) {
          const samples = histories.get(n) ?? new HistoryCursor()
          histories.set(n, samples)
          history = samples.push(seconds(now - birth), location.position, location.transform?.segment)
        }
        frame.bursts.push({
          ...tag,
          id: prefix + n,
          index: n,
          ...location,
          ...(history && { history }),
          direction,
          count: rule.count,
          gain: scalar(inputs?.gain, 1, now - birth),
          start: seconds(birth),
          lifetime: seconds(life),
          end: seconds(completed ?? birth + life),
        })
      }
      if (early) return early.remaining > 0 || (job.ended ?? 0) > now
      if (active > latest) job.ended = start + latest * period + life
      return active <= latest
    }
    const end = release + track.tailUs
    check(release === Infinity || Number.isSafeInteger(end), '/time', 'tail exceeds the clock range')
    if (now >= end) {
      job.ended = end
      return false
    }
    const tail = now >= release
    const last = tail ? job.last : undefined
    const base = {
      ...tag,
      id: prefix + 0,
      start: seconds(start),
      release: boundary(release),
      end: boundary(end),
      phase: tail ? ('tail' as const) : ('live' as const),
      gain: scalar(inputs?.gain, 1),
    }
    if (layer.type === 'ribbon' && layer.settings) {
      const prev = last && 'path' in last ? last : undefined
      const path = prev?.path ?? frame.paths![layer.settings.path]
      const source = layer.inputs.progress
      // A timed reveal reaches its release key even when an update spans
      // the boundary. A live binding keeps the last value seen by the job.
      const held = typeof source === 'object' && 'linear' in source ? undefined : prev?.progress
      const progress = held ?? Math.min(1, Math.max(0, scalar(source, 1, Math.min(now, release) - start)))
      const to = progress === 1 ? path.to : path.sampleDistance(path.length * progress).position
      const gain = tail ? base.gain * ((end - now) / track.tailUs) : base.gain
      frame.ribbons.push(
        (job.last = {
          ...base,
          path,
          from: path.from,
          to,
          width: scalar(layer.inputs.width, 0.65),
          progress,
          gain,
        }),
      )
    } else if (layer.type === 'ribbon' || layer.type === 'arc') {
      const v = layer.inputs
      const prev = last && 'from' in last ? last : undefined
      const path = {
        ...base,
        from: prev?.from ?? vector(v.from, zero),
        to: prev?.to ?? vector(v.to, zero),
        width: scalar(v.width, 0.65),
      }
      if (layer.type === 'arc') {
        const a = layer.inputs
        frame.arcs.push(
          (job.last = {
            ...path,
            forks: scalar(a.forks, 3),
            progress: scalar(a.progress, 1),
            heat: scalar(a.heat, 0),
          }),
        )
      } else {
        // A released window keeps its last endpoints and their history, even
        // when the host rebinds the blade during the tail.
        const from = 'binding' in v.from ? this.#poses.get(v.from.binding)?.segment : undefined
        const to = 'binding' in v.to ? this.#poses.get(v.to.binding)?.segment : undefined
        const segment = prev
          ? 'segment' in prev
            ? prev.segment
            : undefined
          : from === undefined && to === undefined
            ? undefined
            : (from ?? 0) + '/' + (to ?? 0)
        frame.ribbons.push((job.last = segment === undefined ? path : { ...path, segment }))
      }
    } else if (layer.type === 'light' || layer.type === 'mesh') {
      const position =
        last && 'position' in last ? last.position : vector(layer.inputs?.position, this.#origin)
      if (layer.type === 'mesh') {
        frame.meshes.push(
          (job.last = {
            ...base,
            position,
            scale: scalar(layer.inputs?.scale, 1),
            focus: scalar(layer.inputs?.focus, 0),
          }),
        )
      } else {
        const { intensity, color, offset = zero, radius, envelope } = layer.settings
        let gain = base.gain * intensity
        if (envelope) {
          const at = envelope.duringTail === 'continue' ? now : Math.min(release, now)
          const cycle = seconds(at - start) / envelope.duration
          gain *= Math.max(0, evaluate(envelope.curve, envelope.loop ? cycle % 1 : Math.min(1, cycle)))
        }
        if (tail) gain *= (end - now) / track.tailUs
        frame.lights.push(
          (job.last = { ...base, position, offset, radius, tint: product(tag.tint, color), gain }),
        )
      }
    }
    return true
  }

  #stepPart(job: Subplay): PartSample | boolean {
    const { event, part, start } = job
    const { program, rule } = part
    const now = this.#now
    const release = releaseTime(job, event.tail ? this.#deadline : this.#stop)
    const cutoff = Math.min(start + program.durationUs, release + (rule.stop === 'kill' ? 0 : part.maxTailUs))
    if (release <= start || now >= cutoff) {
      job.ended = Math.min(now, release <= start ? release : cutoff)
      return false
    }
    if (now < start) return true

    const origin = rule.origin === undefined ? this.#origin : (this.#read(rule.origin, event, 0) as Vec3)
    if (!job.child) {
      const bindings: Record<string, Binding> = Object.create(null)
      const parameters: Record<string, Value> = Object.create(null)
      for (const [key, v] of Object.entries(rule.bindings ?? {}))
        bindings[key] = () =>
          'path' in v || ('binding' in v && this.#posed.has(v.binding))
            ? this.#pose(v)
            : (this.#read(v, event, 0) as Vec3)
      for (const [key, v] of Object.entries(rule.parameters ?? {})) parameters[key] = this.#read(v, event, 0)
      job.schedule ??= new Schedule(program, 0)
      const seed = ((this.#motion.seed ?? 0) ^ seedOf(job.id)) >>> 0
      const host = this.#execution?.plans.get(program)?.program ?? program
      const world = host.surfaces ? partSurfaces(host.surfaces, this.#surfaces, seconds(start)) : undefined
      job.child = new Instance(
        program,
        { ...this.#motion, seed, origin, bindings, parameters, maxSubEmissions: this.#limits.capacity },
        () => {},
        partData(this.data, start),
        job.schedule,
        world,
        this.#execution,
        this.#globals,
      )
      job.child.#tailOnly = program.durationUs === Infinity && (this.#tailOnly || !!event.tail)
    }
    const play = job.child
    if (play.state === 'playing') {
      play.#origin = origin
      for (const [key, v] of Object.entries(rule.parameters ?? {})) {
        if (program.definition.params![key].read === 'live' && typeof v === 'object' && 'param' in v) {
          play.setParameter(key, this.#read(v, event, 0))
        }
      }
      // A long tick can cross both the close and the tail. Apply the stop at
      // the exact event time, preserving independent child clocks.
      if (now >= release) {
        play.#move(release - start)
        play.stop('drain')
      }
    }
    if (
      play.state !== 'stopped' &&
      play.state !== 'disposed' &&
      (play.#now !== now - start || play.state === 'playing' || play.data)
    )
      play.#move(now - start)
    const state = play.#state
    if (
      state === 'stopped' ||
      state === 'disposed' ||
      (!play.hasWork &&
        (play.#tailOnly ||
          (program.durationUs === Infinity &&
            program.definition.finish !== 'manual' &&
            !part.until.length &&
            !rule.signals)))
    ) {
      job.ended = Math.min(now, start + play.#schedule.completed)
      return false
    }
    return { key: part.key, id: job.id, eventId: event.id, state, frame: play.frame }
  }

  #readBindings() {
    let loss: StopMode | undefined
    let changed: Set<string> | undefined
    for (const [name, binding] of this.#bindings) {
      const v = typeof binding === 'function' ? binding() : binding
      const p = child('/bindings', name)
      if (v == null) {
        const policy = this.program.definition.bindings![name].missing
        if (policy === 'freeze') check(this.#points.has(name), p, 'no previous point to freeze')
        else if (policy === 'kill' || !this.#points.has(name)) loss = 'kill'
        else loss ??= 'drain'
      } else {
        const pose = worldTransform(v, p)
        if (this.#paths && !samePathTransform(this.#poses.get(name), pose)) (changed ??= new Set()).add(name)
        this.#points.set(name, pose.position)
        this.#poses.set(name, pose)
        if ('position' in v) this.#posed.add(name)
        else this.#posed.delete(name)
      }
    }
    if (!loss && this.program.definition.paths)
      this.#paths = samplePaths(this.program.definition.paths, this.#poses, this.#paths, changed)
    if (loss) this.stop(loss)
    return !loss && this.#state === 'playing'
  }

  advance(dt: number) {
    if (this.#state === 'disposed' || this.#state === 'stopped') return
    const delta = dt * 1_000_000 + this.#fraction
    const whole = Math.round(delta)
    this.#fraction = delta - whole
    this.#move(this.#now + whole)
  }
  #move(next: number) {
    if (next >= this.#deadline) {
      this.#now = this.#deadline
      this.#finish('stopped')
      return
    }
    check(Number.isSafeInteger(next), '/time', 'clock precision exceeded')
    this.#now = next
    this.#schedule.events.advance(next)
    if (this.#state === 'playing') {
      this.#parameters.refresh()
      if (!this.#readBindings()) return
    }
    this.#evaluate()
  }
  // A long host update may have already evaluated a short reaction to
  // completion. Its slot is still held for events that happened before it ended.
  #releaseAt = (at?: number) => {
    if (at !== undefined && at > ticks(this.#frame.time)) {
      ;(this.#retiring ??= new MinHeap<number>((a, b) => a < b)).push(at)
    } else this.#limits.active--
  }
  #settle(through: number) {
    const heap = this.#retiring
    while (heap?.size && heap.first! <= through) {
      heap.pop()
      this.#limits.active--
    }
  }
  #emit(event: ParticleEvent) {
    const name = event.signal
    if (!name) return
    const { listeners, partListeners, forwarded } = this.program
    if (!listeners[name] && !partListeners[name] && !forwarded[name]) return
    const at = ticks(event.time)
    this.#settle(at)
    const counters = this.#limits
    if (counters.active >= counters.capacity || this.#schedule.events.full) {
      counters.dropped++
      return
    }
    // Parent and child may use identical track names and clocks. Library
    // cycles are rejected, so the producer ID distinguishes every ancestor.
    const key = '$particle/' + this.program.definition.id + '/' + event.id
    const data = { point: event.position, normal: event.normal }
    counters.admitted++
    counters.active++
    counters.peak = Math.max(counters.peak, counters.active)
    this.#schedule.submit(
      { name, at, id: key, data, signature: '', tail: this.#state === 'draining' },
      undefined,
      child('/signals', name),
      this.#releaseAt,
    )
  }
  #evaluate() {
    const next = empty(this.time)
    const names = this.program.materialPlan?.parameters
    if (names?.length)
      next.parameters = Object.freeze(Object.fromEntries(names.map(name => [name, this.#params.get(name)!])))
    if (this.#paths) next.paths = this.#paths
    this.#schedule.order()
    const { parts, jobs, activated } = this.#schedule
    let kept = 0,
      retired = false
    let owners: Map<BurstSample, Job> | undefined
    const admit = (job: Job) => {
      const start = next.bursts.length
      if (!this.#sample(job, next)) return this.#schedule.retire(job, this.#now)
      jobs[kept++] = job
      if (job.early)
        for (let i = start; i < next.bursts.length; i++) {
          const b = next.bursts[i]
          if (!job.early.ends.has(b.index)) (owners ??= new Map()).set(b, job)
        }
    }
    for (const job of jobs) admit(job)
    jobs.length = kept
    const device = this.#host && next.bursts.filter(b => this.#host!.emitters.has(b.layer))
    let early: Map<Subplay, boolean | PartSample> | undefined
    const runPart = (job: Subplay) => {
      const result = this.#stepPart(job)
      if (!result) {
        this.#schedule.disposePart(job)
        this.#schedule.retire(job, this.#now)
      }
      return result
    }
    if (this.#simulation) {
      // A child without forwarded inputs is independent. Evaluate it once
      // before admitting the next trigger, but emit it in original draw order.
      const settleParts = (from: number) => {
        for (let i = from; i < parts.length; i++) {
          const job = parts[i]
          if (job.part.rule.signals || !job.event.id.startsWith('$particle/')) continue
          early ??= new Map()
          early.set(job, runPart(job))
        }
      }
      settleParts(0)
      const complete = (burst: BurstSample, end: number) => {
        const job = owners?.get(burst)
        if (!job?.early) return
        const at = Math.min(ticks(end), ticks(burst.end))
        job.early.ends.set(burst.index, at)
        job.ended = Math.max(job.ended ?? 0, at)
        job.early.remaining--
        if (job.early.remaining === 0 && job.ended <= this.#now) {
          retired = job.released = true
          this.#schedule.retire(job, this.#now)
        }
      }
      const route = (generated: readonly ParticleEvent[]) => {
        const first = next.bursts.length,
          from = jobs.length,
          partStart = parts.length
        for (const event of generated) this.#emit(event)
        for (let i = from; i < jobs.length; i++) admit(jobs[i])
        jobs.length = kept
        settleParts(partStart)
        return next.bursts.slice(first)
      }
      next.simulation = this.#simulation.advance(next.time, next.bursts, {
        fields: this.data?.[provider].fields,
        surfaces: this.#surfaces,
        paths: next.paths,
        bindings: this.#points,
        route: this.program.simulation!.signals.length ? route : undefined,
        observe: this.data?.beginSteps?.(next.time),
        complete,
      })
      if (retired) {
        kept = 0
        for (const job of jobs) if (!job.released) jobs[kept++] = job
        jobs.length = kept
      }
      // Expired births can launch children, but cannot appear in render or data streams.
      next.bursts = next.bursts.filter(
        b => b.end > next.time && (owners?.get(b)?.early?.ends.get(b.index) ?? Infinity) > this.#now,
      )
    }
    if (this.#host && device) {
      // A long frame may cross a complete burst. Its GPU events still own
      // child births even though the source must leave the public draw list.
      if (!this.#simulation) next.bursts = next.bursts.filter(b => b.end > next.time)
      for (const b of device) {
        const tail = this.#host.tails.get(b.layer)
        if (!tail) continue
        const at = ticks(b.start)
        // Before-stop origins have already been accounted for by close().
        if (this.#events) {
          if (!Number.isFinite(this.#stop)) this.#events.observe(b.layer, at)
          else if (at <= this.#stop) continue
        }
        this.#deviceEnd = Math.max(this.#deviceEnd, at + tail)
      }
      // A submitted subscription scan can admit particles without a host job.
      // Keep their maximum lifetime and routed descendants through drain.
      // Merely preparing a play or a rejected draw does not start this tail.
      const tail = this.#host.channelTailUs
      const end = this.#now + (tail ?? 0)
      this.#execution!.frames.set(next, {
        origin: this.#origin,
        paths: next.paths,
        bursts: device,
        fields: this.data?.[provider].fields.sources ?? [],
        ...(Number.isFinite(this.#stop) && { eventStopUs: this.#stop }),
        planes: this.#planes,
        surfaces: this.#surfaces,
        ...(tail &&
          this.#state === 'playing' && {
            channelDelivery: () => {
              this.#events?.channel(end)
              this.#deviceEnd = Math.max(this.#deviceEnd, end)
            },
          }),
        bindings: Object.freeze(Object.fromEntries(this.#points)),
        parameters: Object.freeze(Object.fromEntries(this.#params)),
      })
    }
    if (this.#surfaces) next.surfaces = this.#surfaces.at(next.time)
    let pending = 0
    for (const job of parts) {
      const sample = early?.get(job) ?? runPart(job)
      if (!sample) continue
      parts[pending++] = job
      if (sample !== true) next.parts.push(sample)
    }
    parts.length = pending
    this.#settle(this.#now)
    if (
      !this.hasWork &&
      (this.#state === 'draining' || (activated && this.program.definition.finish === 'idle'))
    )
      return this.#finish('stopped')
    if (this.data) next.data = this.data.advance(next.time, next.bursts, next.simulation, next.parameters)
    this.#frame = next
    this.#output?.update(next)
  }
  stop(mode: StopMode = 'drain', maxTail?: number) {
    check(mode === 'kill' || mode === 'drain', '/stop', 'expected drain or kill')
    if (this.#state === 'disposed' || this.#state === 'stopped') return
    if (maxTail !== undefined) {
      check(
        mode === 'drain' &&
          typeof maxTail === 'number' &&
          maxTail >= 0 &&
          Number.isSafeInteger(this.#now + ticks(maxTail)),
        '/maxTail',
        'expected a nonnegative drain limit',
      )
      this.#deadline = Math.min(this.#deadline, this.#now + ticks(maxTail))
    }
    if (mode === 'kill' || this.#now >= this.#deadline) return this.#finish('stopped')
    if (this.#state === 'draining') return
    this.#stop = this.#now
    if (this.#events) this.#deviceEnd = this.#events.close(this.program, this.#stop)
    this.#state = 'draining'
    this.#bindings.clear()
    // A child's tails still own the corresponding host IDs while draining.
    if (!this.#embedded) this.#schedule.events.clear(true)
    this.#evaluate()
  }
  #finish(state: 'disposed' | 'stopped') {
    this.#state = state
    this.#deviceEnd = 0
    this.#frame = empty(this.time)
    this.#schedule.dispose()
    this.#settle(Infinity)
    this.#bindings.clear()
    this.#points.clear()
    this.#poses.clear()
    this.#posed.clear()
    this.#paths = undefined
    this.#surfaces?.dispose()
    this.#simulation?.dispose()
    this.#params.clear()
    this.data?.dispose()
    this.#remove?.()
    this.#remove = undefined
    const output = this.#output
    this.#output = undefined
    output?.dispose()
  }
  dispose() {
    if (this.#state !== 'disposed') this.#finish('disposed')
  }
}

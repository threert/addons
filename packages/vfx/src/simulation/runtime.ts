import { check, child } from '../error.ts'
import { MinHeap } from '../heap.ts'
import { micros, vec } from '../data/values.ts'
import { worldTransform } from '../spatial/transform.ts'
import type { BurstSample, EffectProgram, Vec3 } from '../types.ts'
import type { WorldTransform } from '../spatial/types.ts'
import {
  add,
  basis,
  burstSeed,
  launch,
  mul,
  place,
  sample,
  sub,
  trajectory,
  up,
  zero,
  type Basis,
  type Launch,
  type Trajectory,
} from './trajectory.ts'
import { integrate, newborn, preview, type Body, type Interval } from './solver.ts'
import type {
  ParticleEvent,
  ParticlePose,
  SimulationFrame,
  SimulationInputs,
  SimulationOptions,
  SimulationRuntime,
  SimulationStats,
} from './types.ts'

interface Particle {
  launch: Launch
  state: Body
  pending?: Interval
  contacts: number
}
interface Group {
  burst: BurstSample
  basis: Basis
  live: Particle[]
  tick: number
  end: number
}
interface Snapshot {
  burst: BurstSample
  eventBurst?: BurstSample
  births?: ParticlePose[]
  poses: (ParticlePose | undefined)[]
  anchor?: WorldTransform
}
interface Counters {
  deathChannels: ReadonlySet<string>
  spawned: number
  motionSamples: number
  steps: number
  referenceSteps: number
  contacts: number
  killed: number
  events: ParticleEvent[]
  sources: Map<BurstSample, BurstSample>
}
const particleLimit = 1 << 20,
  stepLimit = 1 << 22
const compareEvents = (a: ParticleEvent, b: ParticleEvent) =>
  a.time - b.time || a.burst.start - b.burst.start || a.index - b.index
const pathFor = (layer: string) => child('/layers', layer) + '/simulation'
const fresh = (deathChannels: ReadonlySet<string>): Counters => ({
  deathChannels,
  spawned: 0,
  motionSamples: 0,
  steps: 0,
  referenceSteps: 0,
  contacts: 0,
  killed: 0,
  events: [],
  sources: new Map(),
})

function pose(l: Launch, body: Body, age: number, stretchX?: number): ParticlePose {
  const { position, velocity, rotation, spin, normal, resting } = body
  const t = body.frame
  const frame =
    t &&
    Object.freeze({
      position: vec(...t.position),
      rotation: t.rotation,
      scale: t.scale,
      ...(t.basis && { basis: t.basis }),
    })
  const v = body.local.v
  return Object.freeze({
    id: l.id,
    seed: l.seed,
    life: l.life,
    age,
    position: vec(...position),
    velocity: vec(...velocity),
    rotation: Object.freeze(rotation),
    spin,
    resting,
    ...(frame && { frame, localVelocity: vec(v[0], v[1], -v[2]) }),
    ...(normal && { normal: vec(...normal) }),
    ...(stretchX !== undefined && { stretchX }),
  })
}

function emit(
  out: Counters,
  kind: ParticleEvent['kind'],
  signal: string | undefined,
  burst: BurstSample,
  p: Particle,
  age: number,
  position: Vec3,
  velocity: Vec3,
  normal?: Vec3,
  surface?: string,
  surfaceVelocity?: Vec3,
) {
  if (!signal && kind !== 'contact' && !(kind === 'death' && out.deathChannels.has(burst.layer))) return
  const length = Math.hypot(...velocity)
  const axis = normal ?? (length ? mul(velocity, 1 / length) : up)
  const { id: particleId, index } = p.launch
  const id = particleId + ':' + kind + (kind === 'contact' ? '/' + p.contacts : '')
  check(out.events.length < particleLimit, pathFor(burst.layer), 'simulation event budget exceeded')
  let source = out.sources.get(burst)
  if (!source) {
    source = Object.freeze({
      ...burst,
      position: vec(...burst.position),
      tint: vec(...burst.tint),
      ...(burst.direction && { direction: vec(...burst.direction) }),
      ...(burst.transform && { transform: worldTransform(burst.transform) }),
    })
    out.sources.set(burst, source)
  }
  out.events.push(
    Object.freeze({
      id,
      kind,
      particleId,
      index,
      layer: burst.layer,
      life: p.launch.life,
      age,
      time: burst.start + age,
      position: vec(...position),
      velocity: vec(...velocity),
      normal: vec(...axis),
      burst: source,
      ...(signal && { signal }),
      ...(surface && { surface }),
      ...(surfaceVelocity && { surfaceVelocity }),
    }),
  )
}

function begin(
  engine: Trajectory,
  frame: Basis,
  burst: BurstSample,
  seed: number,
  inputs: SimulationInputs,
  out: Counters,
  births: ParticlePose[],
): Group {
  const live: Particle[] = []
  const baseSeed = burstSeed(engine, burst, seed)
  out.spawned += burst.count
  out.motionSamples += burst.count
  for (let i = 0; i < burst.count; i++) {
    const l = launch(engine, frame, burst, i, baseSeed, inputs)
    const base = sample(engine, frame, burst.start, l, 0)
    const particle = { launch: l, contacts: 0, state: newborn(base) }
    live.push(particle)
    births.push(pose(l, particle.state, 0, frame.stretchX))
    emit(
      out,
      'birth',
      engine.plan.onBirth,
      burst,
      particle,
      0,
      base.position,
      base.velocity,
      base.normal,
      engine.plan.spawn?.surface,
    )
  }
  return { burst, basis: frame, live, tick: 0, end: burst.start }
}

function direct(engine: Trajectory, group: Group, p: Particle, age: number, out: Counters): Body {
  const { basis, burst } = group
  if (p.state.age === age) {
    if (engine.layer.settings.space === 'world' || p.launch.spawn) return p.state
    return { ...newborn(place(engine, basis, p.launch, age, p.state.base.local)), age }
  }
  // Complex authored paths have their own incremental motion cursor. Bound
  // otherwise invisible integration work on very large random seeks too.
  if (engine.complex) {
    out.referenceSteps += Math.ceil((age - p.state.age) * engine.plan.hz)
    check(
      out.referenceSteps + out.steps <= stepLimit,
      pathFor(burst.layer),
      'motion integration budget exceeded',
    )
  }
  out.motionSamples++
  const base = sample(engine, basis, burst.start, p.launch, age)
  return { ...newborn(base), age }
}

/** Move a local reference with a live path or socket without applying the
 * external forces again. Contact intervals stay in their sampled world so
 * moving an anchor cannot erase an impact that was already delivered. */
function follow(engine: Trajectory, frame: Basis, p: Particle) {
  function relocated(state: Body): Body {
    const base = place(engine, frame, p.launch, state.age, state.base.local)
    const position = add(state.position, sub(base.position, state.base.position))
    const velocity = add(state.velocity, sub(base.velocity, state.base.velocity))
    return { ...state, ...base, base, position, velocity }
  }
  p.state = relocated(p.state)
  if (p.pending) {
    p.pending.start = p.state
    p.pending.end = relocated(p.pending.end)
  }
}

function impact(
  engine: Trajectory,
  burst: BurstSample,
  p: Particle,
  step: Interval,
  age: number,
  out: Counters,
) {
  const c = engine.plan.contact!
  while (step.delivered < step.impacts.length) {
    const hit = step.impacts[step.delivered]
    if (hit.age > age) break
    step.delivered++
    if (hit.entry) {
      out.contacts++
      if (++p.contacts === 1 || c.once === false) {
        emit(
          out,
          'contact',
          c.signal,
          burst,
          p,
          hit.age,
          hit.position,
          hit.incoming,
          hit.normal,
          c.surface,
          hit.surfaceVelocity,
        )
      }
    }
    if (c.response === 'kill') {
      out.killed++
      emit(
        out,
        'death',
        engine.plan.onDeath,
        burst,
        p,
        hit.age,
        hit.position,
        hit.incoming,
        hit.normal,
        c.surface,
        hit.surfaceVelocity,
      )
      return true
    }
  }
  return false
}

// Visit a burst in time order so a dynamic surface snapshot can be shared by
// every particle at the same grid time. Only the final interval can be partial.
function advanceGroup(
  engine: Trajectory,
  group: Group,
  now: number,
  inputs: SimulationInputs,
  out: Counters,
  births?: ParticlePose[],
): Snapshot {
  const { plan } = engine,
    { burst, live, basis } = group
  const elapsed = (Math.round(now * 1e6) - Math.round(burst.start * 1e6)) / 1e6,
    expired = now >= burst.end
  const simulated = !!(plan.contact || plan.behaviors.length)
  const poses: (ParticlePose | undefined)[] = []
  const observe = expired ? undefined : inputs.observe?.(burst)
  check(
    observe === undefined || typeof observe === 'function',
    pathFor(burst.layer),
    'expected a step observer',
  )
  if (observe && births) for (let i = 0; i < births.length; i++) observe(i, births[i])
  let moving = simulated || !!observe
  do {
    const next = (group.tick + 1) / plan.hz
    const partial = !moving || elapsed < next
    let keep = 0,
      active = false
    for (const p of live) {
      const l = p.launch
      const target = expired || elapsed >= l.life - 1e-10 ? l.life : elapsed
      const age = moving ? Math.min(next, target) : target
      let current = p.state
      if (!simulated) {
        if (births && age === 0) {
          poses[l.index] = births[l.index]
          live[keep++] = p
          continue
        }
        current = p.state = direct(engine, group, p, age, out)
      } else if ((!p.state.resting || p.state.attachment) && age > p.state.age) {
        let step = p.pending
        if (!step) {
          check(
            ++out.steps + out.referenceSteps <= stepLimit,
            pathFor(burst.layer),
            'fixed-step simulation budget exceeded',
          )
          const end = Math.min(next, l.life)
          out.motionSamples++
          const base = sample(engine, basis, burst.start, l, end)
          step = p.pending = integrate(plan, inputs, burst.start, p.state, base, end)
        }
        if (step.impacts.length && impact(engine, burst, p, step, age, out)) {
          const hit = step.impacts[step.delivered - 1]
          group.end = Math.max(group.end, burst.start + hit.age + engine.tail * l.life)
          continue
        }
        if (age >= step.end.age) {
          current = p.state = step.end
          p.pending = undefined
        } else current = preview(step, age)
      }
      if (age >= l.life) {
        group.end = Math.max(group.end, burst.start + l.life + engine.tail * l.life)
        emit(
          out,
          'death',
          plan.onDeath,
          burst,
          p,
          l.life,
          current.position,
          current.velocity,
          current.normal,
          p.contacts ? plan.contact?.surface : plan.spawn?.surface,
        )
        continue
      }
      if (observe && !partial && age === next) {
        // Analytical and sleeping bodies also consume work when a module
        // requests every tick. Do not charge for an uncommitted preview.
        if (!simulated || (p.state.resting && !p.state.attachment))
          check(
            ++out.steps + out.referenceSteps <= stepLimit,
            pathFor(burst.layer),
            'fixed-step simulation budget exceeded',
          )
        const value = pose(l, current, age, basis.stretchX)
        observe(l.index, value)
        if (age >= target) poses[l.index] = value
      } else if (partial || age >= target) poses[l.index] = pose(l, current, target, basis.stretchX)
      live[keep++] = p
      if (!p.state.resting || p.state.attachment || observe) active = true
    }
    live.length = keep
    if (partial) break
    group.tick++
    if (elapsed <= next && !expired) break
    moving = active
  } while (live.length)
  return { burst, poses, anchor: basis.anchor, births, eventBurst: out.sources.get(burst) }
}

function snapshot(
  now: number,
  frames: Map<string, Snapshot>,
  events: ParticleEvent[],
  stats: SimulationStats,
): SimulationFrame {
  function find(burst: BurstSample) {
    const found = frames.get(burst.id)
    if (found)
      check(
        found.burst === burst || found.eventBurst === burst,
        pathFor(burst.layer),
        'burst belongs to a different frame',
      )
    return found
  }
  function particle(burst: BurstSample, index: number) {
    const found = find(burst)
    if (!found) return undefined
    check(
      Number.isInteger(index) && index >= 0 && index < burst.count,
      pathFor(burst.layer),
      'invalid particle index',
    )
    return found.poses[index]
  }
  function anchor(burst: BurstSample) {
    return find(burst)?.anchor
  }
  function birth(burst: BurstSample, index: number) {
    const found = find(burst)
    if (!found) return undefined
    check(
      Number.isInteger(index) && index >= 0 && index < burst.count,
      pathFor(burst.layer),
      'invalid particle index',
    )
    return found.births?.[index]
  }
  events.sort(compareEvents)
  return Object.freeze({ time: now, events: Object.freeze(events), stats, particle, birth, anchor })
}

export function createSimulation(
  program: EffectProgram,
  options: SimulationOptions = {},
): SimulationRuntime | undefined {
  const plan = program.simulation
  if (!plan) return undefined
  const engines = new Map<string, Trajectory>()
  const deathChannels = new Set<string>()
  for (const [key, spec] of Object.entries(plan.layers)) {
    const layer = program.layers[key]
    check(layer?.type === 'emitter', pathFor(key), 'expected an emitter')
    check(!spec.stagePlan, pathFor(key) + '/stages', 'simulation stages require a GPU particle pool')
    engines.set(key, trajectory(layer, spec))
    if (program.data?.emitters[key]?.publish?.on === 'death') deathChannels.add(key)
  }
  const seed = options.seed ?? 0
  check(
    Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff,
    '/seed',
    'expected an unsigned 32-bit seed',
  )
  if (options.scale !== undefined)
    check(typeof options.scale === 'number' && options.scale > 0, '/scale', 'expected a positive scale')
  if (options.quaternion !== undefined)
    check(
      Array.isArray(options.quaternion) &&
        options.quaternion.length === 4 &&
        options.quaternion.every(Number.isFinite) &&
        Math.abs(Math.hypot(...options.quaternion) - 1) < 1e-5,
      '/quaternion',
      'expected a unit quaternion',
    )
  const play = worldTransform({ position: zero, rotation: options.quaternion, scale: options.scale }, '')
  let groups = new Map<string, Group>(),
    previous = -1,
    disposed = false,
    advancing = false
  let stats: SimulationStats = Object.freeze({
    particles: 0,
    peakParticles: 0,
    batches: 0,
    spawned: 0,
    motionSamples: 0,
    steps: 0,
    contacts: 0,
    events: 0,
    killed: 0,
    disposed,
  })
  function advance(
    time: number,
    bursts: readonly BurstSample[],
    inputs: SimulationInputs = {},
  ): SimulationFrame {
    check(!disposed, '/simulation', 'simulation runtime disposed')
    check(!advancing, '/simulation', 'simulation runtime is already advancing')
    advancing = true
    try {
      return step(time, bursts, inputs)
    } finally {
      advancing = false
    }
  }
  function step(time: number, bursts: readonly BurstSample[], inputs: SimulationInputs): SimulationFrame {
    const tick = micros(time, '/time')
    check(tick >= previous, '/time', 'cannot rewind a live simulation')
    check(Array.isArray(bursts), '/simulation', 'expected an array of bursts')
    check(
      inputs.observe === undefined || typeof inputs.observe === 'function',
      '/simulation/observe',
      'expected a synchronous step observer',
    )
    check(
      inputs.complete === undefined || typeof inputs.complete === 'function',
      '/simulation/complete',
      'expected a synchronous completion handler',
    )
    check(
      inputs.route === undefined || typeof inputs.route === 'function',
      '/simulation/route',
      'expected a synchronous event router',
    )
    const now = tick / 1e6,
      out = fresh(deathChannels),
      frames = new Map<string, Snapshot>(),
      next = new Map<string, Group>()
    let requested = 0,
      particles = 0,
      batches = 0
    const seen = new Set<string>()
    function validate(burst: BurstSample, generation: number) {
      check(
        burst && typeof burst.layer === 'string' && typeof burst.id === 'string',
        '/simulation',
        'expected a burst sample',
      )
      if (!engines.has(burst.layer)) return
      const path = pathFor(burst.layer)
      check(!seen.has(burst.id), path, 'duplicate burst identity')
      seen.add(burst.id)
      check(
        generation < engines.size,
        '/simulation/route',
        'particle generations exceed the acyclic layer count',
      )
      check(Number.isSafeInteger(burst.count) && burst.count > 0, path, 'invalid particle count')
      check(micros(burst.start, path) <= tick, path, 'burst cannot start in the future')
      requested += burst.count
      check(requested <= particleLimit, path, 'simulation particle budget exceeded')
    }
    function process(burst: BurstSample) {
      const engine = engines.get(burst.layer)
      if (!engine) return
      let group = groups.get(burst.id)
      let births: ParticlePose[] | undefined
      if (!group || group.burst.start !== burst.start) {
        births = []
        group = begin(engine, basis(burst, engine.plan, play, inputs), burst, seed, inputs, out, births)
      } else {
        check(
          group.burst.layer === burst.layer && group.burst.count === burst.count,
          pathFor(burst.layer),
          'burst identity changed',
        )
        group.burst = burst
        if (engine.layer.settings.space === 'local') {
          group.basis = basis(burst, engine.plan, play, inputs)
          const { spawn, contact, behaviors } = engine.plan
          if (!spawn && !contact && behaviors.length)
            for (const particle of group.live) follow(engine, group.basis, particle)
        }
      }
      frames.set(burst.id, advanceGroup(engine, group, now, inputs, out, births))
      next.set(burst.id, group)
      particles += group.live.length
      if (group.live.length) batches++
      else if (engine.plan.contact?.response === 'kill') inputs.complete?.(burst, group.end)
    }
    function execute(batch: readonly BurstSample[], generation: number) {
      for (const b of batch) validate(b, generation)
      for (const b of batch) process(b)
    }
    execute(bursts, 0)
    if (inputs.route && out.events.length) {
      // Process the earliest logical time first, so a child created and
      // retired between two host frames can release its slot before the
      // next activation. Depth breaks ties between simultaneous generations.
      const depth: number[] = [],
        events = out.events
      const pending = new MinHeap<number>((a, b) => {
        const x = events[a],
          y = events[b]
        return (x.time - y.time || depth[a] - depth[b] || compareEvents(x, y) || a - b) < 0
      })
      let generation = 0
      for (;;) {
        for (let i = depth.length; i < events.length; i++) {
          depth.push(generation)
          pending.push(i)
        }
        if (!pending.size) break
        const start = pending.pop()!,
          batch = [events[start]]
        generation = depth[start] + 1
        while (pending.size) {
          const i = pending.first!
          if (events[i].time !== events[start].time || depth[i] !== depth[start]) break
          batch.push(events[pending.pop()!])
        }
        const more = inputs.route(Object.freeze(batch))
        check(!disposed, '/simulation', 'simulation disposed during routing')
        check(Array.isArray(more), '/simulation/route', 'expected an array of new bursts')
        execute(more, generation)
      }
    }
    previous = tick
    groups = next
    stats = Object.freeze({
      particles,
      peakParticles: Math.max(stats.peakParticles, particles),
      batches,
      spawned: out.spawned,
      motionSamples: out.motionSamples,
      steps: out.steps,
      contacts: out.contacts,
      events: out.events.length,
      killed: out.killed,
      disposed,
    })
    return snapshot(now, frames, out.events, stats)
  }
  function dispose() {
    if (disposed) return
    disposed = true
    groups.clear()
    engines.clear()
    stats = Object.freeze({ ...stats, disposed, particles: 0, batches: 0 })
  }
  return Object.freeze({
    get stats() {
      return stats
    },
    advance,
    dispose,
  })
}

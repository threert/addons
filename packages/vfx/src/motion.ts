import { DEFAULT_STEP } from './timing.ts'
import { child, fail as invalid } from './error.ts'
import { sampleSweep, sweepTime, type Sweep, type SweepSeed } from './execution/sweep.ts'

// Scalars use seconds, metres and radians. Spawn and velocity are emitter-local.
// The output frame (including gravity) is the fixed, upright effect root.
type Vec3 = [number, number, number]
type Quat = [number, number, number, number]
type Vector = Readonly<Vec3>
type Range = readonly [number, number]
type Axes = readonly [Range, Range, Range]
type Basis = { offset: Vector; angles: Vector; scale: Vector }
type Shell = Basis & { radius: number; thickness: number }
type Shape =
  | { kind: 'point' }
  | (Basis & { kind: 'box' })
  | (Shell & { kind: 'sphere' })
  | (Shell & { kind: 'circle'; arc: number })
  | (Shell & { kind: 'cone'; arc: number; angle: number })

type Velocity = {
  linear: Vector
  orbital: Vector
  center: Vector
  radial: number
  multiplier: number
}
type Limit = {
  speed: number
  dampen: number
  drag: number
  bySize: boolean
  bySpeed: boolean
}
type Noise = {
  strength: number
  frequency: number
  scroll: number
  damping: boolean
}
export type Motion = {
  position: Vector
  rotation: Readonly<Quat>
  shape: Shape
  speed: Range
  startRotation: Axes
  angularVelocity: Axes
  gravity: Vector
  velocity?: Velocity
  limit?: Limit
  noise?: Noise
  sweep?: Sweep
}
export type MotionSample = { p: Vec3; v: Vec3; q: Quat; spin: number; phase?: number; period?: number }

const TAU = 2 * Math.PI

function num(x: unknown, path: string, min = -Infinity, max = Infinity): number {
  if (typeof x !== 'number' || !Number.isFinite(Math.fround(x))) invalid(path, 'expected a finite float')
  if (x < min || x > max) invalid(path, 'value outside [' + min + ', ' + max + ']')
  return x
}
function flag(x: unknown, path: string): boolean {
  if (typeof x !== 'boolean') invalid(path, 'expected a boolean')
  return x
}
function record(x: unknown, path: string, keys: string[], optional: string[] = []) {
  if (
    x === null ||
    typeof x !== 'object' ||
    Array.isArray(x) ||
    (Object.getPrototypeOf(x) !== Object.prototype && Object.getPrototypeOf(x) !== null)
  ) {
    invalid(path, 'expected a plain object')
  }
  for (const k of Object.keys(x)) {
    if (!keys.includes(k) && !optional.includes(k)) invalid(child(path, k), 'unknown property')
    if ((x as Record<string, unknown>)[k] === undefined) invalid(child(path, k), 'expected a defined value')
  }
  for (const k of keys) if (!Object.hasOwn(x, k)) invalid(child(path, k), 'missing property')
  return x as Record<string, unknown>
}
function tuple(x: unknown, p: string, n: number): unknown[] {
  if (!Array.isArray(x) || x.length !== n) invalid(p, 'expected ' + n + ' components')
  return x
}
function vector(x: unknown, p: string): Vec3 {
  const a = tuple(x, p, 3)
  return [num(a[0], p + '/0'), num(a[1], p + '/1'), num(a[2], p + '/2')]
}
function range(x: unknown, p: string): Range {
  const a = tuple(x, p, 2)
  const lo = num(a[0], p + '/0')
  return [lo, num(a[1], p + '/1', lo)]
}
function axes(x: unknown, p: string): Axes {
  const a = tuple(x, p, 3)
  return [range(a[0], p + '/0'), range(a[1], p + '/1'), range(a[2], p + '/2')]
}
function shape(x: unknown, p: string): Shape {
  const kind = (x as Partial<Shape> | null)?.kind
  if (kind !== 'point' && kind !== 'box' && kind !== 'sphere' && kind !== 'circle' && kind !== 'cone') {
    invalid(p + '/kind', 'unknown shape')
  }
  const keys = ['kind']
  if (kind !== 'point') keys.push('offset', 'angles', 'scale')
  if (kind === 'sphere' || kind === 'cone' || kind === 'circle') keys.push('radius', 'thickness')
  if (kind === 'cone' || kind === 'circle') keys.push('arc')
  if (kind === 'cone') keys.push('angle')
  const s = record(x, p, keys)
  if (kind === 'point') return { kind }
  const basis = {
    offset: vector(s.offset, p + '/offset'),
    angles: vector(s.angles, p + '/angles'),
    scale: vector(s.scale, p + '/scale'),
  }
  if (kind === 'box') return { kind, ...basis }
  const shell = {
    ...basis,
    radius: num(s.radius, p + '/radius', 0),
    thickness: num(s.thickness, p + '/thickness', 0, 1),
  }
  if (kind === 'sphere') return { kind, ...shell }
  const arc = num(s.arc, p + '/arc', 0, TAU)
  if (kind === 'circle') return { kind, ...shell, arc }
  return { kind, ...shell, arc, angle: num(s.angle, p + '/angle', 0, Math.PI / 2) }
}

// Take a checked snapshot so edits to authoring data cannot change a replay.
function checked(value: unknown, path: string): Motion {
  const c = record(
    value,
    path,
    ['position', 'rotation', 'speed', 'shape', 'gravity', 'startRotation', 'angularVelocity'],
    ['velocity', 'limit', 'noise', 'sweep'],
  )
  const p = path + '/rotation'
  const r = tuple(c.rotation, p, 4)
  const q = [num(r[0], p + '/0'), num(r[1], p + '/1'), num(r[2], p + '/2'), num(r[3], p + '/3')]
  const length = Math.hypot(...q)
  if (length < 1e-8) invalid(p, 'degenerate quaternion')
  const out: Motion = {
    position: vector(c.position, path + '/position'),
    rotation: [q[0] / length, q[1] / length, q[2] / length, q[3] / length],
    speed: range(c.speed, path + '/speed'),
    shape: shape(c.shape, path + '/shape'),
    gravity: vector(c.gravity, path + '/gravity'),
    startRotation: axes(c.startRotation, path + '/startRotation'),
    angularVelocity: axes(c.angularVelocity, path + '/angularVelocity'),
  }
  if (c.velocity !== undefined) {
    const p = path + '/velocity',
      v = record(c.velocity, p, ['linear', 'orbital', 'center', 'radial', 'multiplier'])
    out.velocity = {
      linear: vector(v.linear, p + '/linear'),
      orbital: vector(v.orbital, p + '/orbital'),
      center: vector(v.center, p + '/center'),
      radial: num(v.radial, p + '/radial'),
      multiplier: num(v.multiplier, p + '/multiplier'),
    }
  }
  if (c.limit !== undefined) {
    const p = path + '/limit',
      l = record(c.limit, p, ['speed', 'dampen', 'drag', 'bySize', 'bySpeed'])
    out.limit = {
      speed: num(l.speed, p + '/speed', 0),
      dampen: num(l.dampen, p + '/dampen', 0, 1),
      drag: num(l.drag, p + '/drag', 0),
      bySize: flag(l.bySize, p + '/bySize'),
      bySpeed: flag(l.bySpeed, p + '/bySpeed'),
    }
  }
  if (c.noise !== undefined) {
    const p = path + '/noise',
      n = record(c.noise, p, ['strength', 'frequency', 'scroll', 'damping'])
    out.noise = {
      strength: num(n.strength, p + '/strength'),
      frequency: num(n.frequency, p + '/frequency', 0),
      scroll: num(n.scroll, p + '/scroll'),
      damping: flag(n.damping, p + '/damping'),
    }
  }
  if (c.sweep !== undefined) {
    const p = path + '/sweep',
      kind = (c.sweep as Partial<Sweep> | null)?.kind
    if (kind !== 'stream' && kind !== 'converge' && kind !== 'burst' && kind !== 'wake')
      invalid(p + '/kind', 'unknown sweep')
    if (out.noise || out.limit || out.velocity) invalid(p, 'sweep replaces velocity, limit and noise')
    const keys =
      kind === 'stream'
        ? ['length', 'turns', 'expand']
        : kind === 'converge'
          ? ['turns', 'power']
          : kind === 'burst'
            ? ['drag']
            : []
    const s = record(c.sweep, p, ['kind', 'wobble', ...keys], ['cycle'])
    const wobble = num(s.wobble, p + '/wobble', 0, 1e4)
    out.sweep =
      kind === 'stream'
        ? {
            kind,
            wobble,
            length: num(s.length, p + '/length', 0, 1e5),
            turns: num(s.turns, p + '/turns', -1e3, 1e3),
            expand: num(s.expand, p + '/expand', -1, 1e3),
          }
        : kind === 'converge'
          ? {
              kind,
              wobble,
              turns: num(s.turns, p + '/turns', -1e3, 1e3),
              power: num(s.power, p + '/power', 1, 64),
            }
          : kind === 'burst'
            ? { kind, wobble, drag: num(s.drag, p + '/drag', 0, 1e4) }
            : { kind, wobble }
    if (s.cycle !== undefined) {
      const b = p + '/cycle',
        cycle = record(s.cycle, b, ['period', 'repeat'])
      const period = range(cycle.period, b + '/period')
      if (period[0] < 0.001 || period[1] > 120)
        invalid(b + '/period', 'expected periods from 0.001 to 120 seconds')
      out.sweep.cycle = { period, repeat: flag(cycle.repeat, b + '/repeat') }
    }
  }
  return out
}

export function validateMotion(value: unknown, path = 'motion'): asserts value is Motion {
  checked(value, path)
}

function rotateInPlace(q: Readonly<Quat>, out: Vec3): Vec3 {
  const [x, y, z, w] = q,
    [a, b, c] = out
  const u = 2 * (y * c - z * b),
    v = 2 * (z * a - x * c),
    t = 2 * (x * b - y * a)
  out[0] = a + w * u + y * t - z * v
  out[1] = b + w * v + z * u - x * t
  out[2] = c + w * t + x * v - y * u
  return out
}

function compose(q: Readonly<Quat>, r: Readonly<Quat>): Quat {
  const [x, y, z, w] = q,
    [a, b, c, d] = r
  return [
    w * a + x * d + y * c - z * b,
    w * b - x * c + y * d + z * a,
    w * c + x * b - y * a + z * d,
    w * d - x * a - y * b - z * c,
  ]
}

// Apply local Z, then X, then Y. The quaternion product is Y * X * Z.
function euler(x: number, y: number, z: number): Quat {
  const sx = Math.sin(0.5 * x),
    sy = Math.sin(0.5 * y),
    sz = Math.sin(0.5 * z)
  const cx = Math.cos(0.5 * x),
    cy = Math.cos(0.5 * y),
    cz = Math.cos(0.5 * z)
  return [
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz - sx * sy * cz,
    cx * cy * cz + sx * sy * sz,
  ]
}

// Each random property has a permanent stream. Toggling an optional module
// cannot reshuffle launch angles, speeds or the other rotation axes.
function random(seed: number, stream: number) {
  let x = (seed + Math.imul(0x9e3779b9, stream)) | 0
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d)
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b)
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296
}
function pick(r: Range, seed: number, stream: number) {
  return r[0] === r[1] ? r[0] : r[0] + (r[1] - r[0]) * random(seed, stream)
}

/** The compute path stores these six immutable launch values once per birth. */
export function motionAngles(c: Motion, seed: number) {
  return {
    angles: c.startRotation.map((r, i) => pick(r, seed, 5 + i)),
    rates: c.angularVelocity.map((r, i) => pick(r, seed, 8 + i)),
  }
}

// Four random channels describe direction, initial radius and lifetime in
// the wake shader. Pair 12-bit channels in each of two exactly representable
// f32 fractions so the existing six-vec4 birth record still fits.
function wakeUnit(seed: number, stream: number) {
  return Math.floor(random(seed, stream) * 4096) / 4096
}

export function sweepSeeds(s: Sweep, seed: number, life: number): SweepSeed {
  if (s.kind === 'wake') {
    const a = wakeUnit(seed, 2),
      b = wakeUnit(seed, 1),
      c = wakeUnit(seed, 3),
      d = wakeUnit(seed, 27)
    const [lo, hi] = s.cycle?.period ?? [life, life]
    const ticks = Math.max(1, Math.fround(Math.round((lo + (hi - lo) * d) * 1e6)))
    const offset = s.cycle?.repeat ? Math.fround(Math.floor(((7 * c + a) % 1) * ticks)) : 0
    return [a + c / 4096, b + d / 4096, ticks, offset]
  }
  const period = s.cycle ? pick(s.cycle.period, seed, 27) : life
  const ticks = Math.max(1, Math.fround(Math.round(period * 1e6)))
  const offset = s.cycle?.repeat ? Math.fround(Math.floor(random(seed, 28) * ticks)) : 0
  return [Math.fround(random(seed, 25)), Math.fround(random(seed, 26)), ticks, offset]
}

export function sampleSweepTime(s: Sweep, seed: number, life: number, age: number) {
  return sweepTime(s, sweepSeeds(s, seed, life), age)
}

/** The GPU sweep consumes local launch coordinates, before applying the
 * emitter rotation, position and effect-root gravity. */
export function createSweepLaunch(config: Motion) {
  const c = checked(config, 'motion')
  const spawn = emitter(c.shape, c.sweep?.kind === 'wake')
  return (seed: number) => spawn(seed, pick(c.speed, seed, 4))
}

type State = { p: Vec3; v: Vec3 }

function emitter(s: Shape, wake = false) {
  if (s.kind === 'point')
    return (_seed: number, speed: number): State => ({
      p: [0, 0, 0],
      v: [0, 0, speed],
    })
  const orientation = euler(...s.angles)
  const slope = s.kind === 'cone' ? Math.tan(s.angle) : 0
  const unit = wake && s.kind === 'sphere' ? wakeUnit : random
  return (seed: number, speed: number): State => {
    let p: Vec3, v: Vec3
    const u = unit(seed, 1),
      r = unit(seed, 2)
    if (s.kind === 'box') {
      p = [u - 0.5, r - 0.5, random(seed, 3) - 0.5]
      v = [0, 0, speed]
    } else {
      const a = u * (s.kind === 'sphere' ? TAU : s.arc)
      const x = Math.cos(a),
        y = Math.sin(a),
        inner = 1 - s.thickness
      if (s.kind === 'sphere') {
        const z = 2 * r - 1,
          d = Math.sqrt(1 - z * z),
          volume = unit(seed, 3)
        // The wake profile describes a uniform interval of radii. Other
        // sphere emitters distribute births uniformly through shell volume.
        const radius =
          s.radius * (wake ? inner + volume * s.thickness : Math.cbrt(volume + (1 - volume) * inner ** 3))
        const dy = wake ? z : y * d,
          dz = wake ? y * d : z
        p = [x * d * radius, dy * radius, dz * radius]
        v = [x * d * speed, dy * speed, dz * speed]
      } else {
        // Sampling radius squared gives uniform area. Keep cone births
        // clear of the degenerate centre, as in the source cone sampler.
        const k =
          s.kind === 'cone'
            ? Math.sqrt(1 - r * Math.min(0.999, 1 - inner * inner))
            : Math.sqrt(r + (1 - r) * inner * inner)
        p = [x * k * s.radius, y * k * s.radius, 0]
        // Cone rays pass through a common apex behind the base.
        const tilt = k * slope
        const axial = s.kind === 'cone' ? speed / Math.sqrt(1 + tilt * tilt) : 0
        const lateral = s.kind === 'cone' ? axial * tilt : speed
        v = [x * lateral, y * lateral, axial]
      }
    }
    for (let i = 0; i < 3; i++) p[i] *= s.scale[i]
    rotateInPlace(orientation, p)
    for (let i = 0; i < 3; i++) p[i] += s.offset[i]
    return { p, v: rotateInPlace(orientation, v) }
  }
}

// A coherent, single-octave approximation. The vector field is stationary
// in the emitter frame, so nearby particles get similar instantaneous drift.
function turbulence(n: Noise, p: Vector, t: number, velocity: Vec3) {
  // Offset the lattice so the gradient does not vanish at emitter origin.
  // Frequency and gain are calibrated to the measured spatial variation
  // and RMS speed. Individual trajectories remain an approximation.
  const f = 1.25 * n.frequency
  const x = p[0] * f + 0.25,
    y = p[1] * f + 0.25,
    z = p[2] * f + 0.25 + t * n.scroll
  const i = Math.floor(x),
    j = Math.floor(y),
    k = Math.floor(z)
  const u = x - i,
    v = y - j,
    w = z - k
  const a = u * u * (3 - 2 * u),
    b = v * v * (3 - 2 * v),
    c = w * w * (3 - 2 * w)
  const dy = 0x1b873593,
    dz = 0x85ebca6b
  const key = i + Math.imul(j, dy) + Math.imul(k, dz)
  const gain = n.damping && n.frequency > 0 ? n.strength / n.frequency : n.strength
  for (let axis = 0; axis < 3; axis++) {
    const stream = 22 + axis
    const lo =
      (1 - b) * ((1 - a) * random(key, stream) + a * random(key + 1, stream)) +
      b * ((1 - a) * random(key + dy, stream) + a * random(key + dy + 1, stream))
    const hi =
      (1 - b) * ((1 - a) * random(key + dz, stream) + a * random(key + dz + 1, stream)) +
      b * ((1 - a) * random(key + dy + dz, stream) + a * random(key + dy + dz + 1, stream))
    velocity[axis] += 1.8 * gain * (2 * ((1 - c) * lo + c * hi) - 1)
  }
}

// Reference seeks divide emitter time into equal steps with a 30 ms
// ceiling. Ordinary playback instead uses a fixed grid and interpolates
// between its adjacent states, independent of the display refresh rate.
const MAX_STEP = Math.fround(0.03)
// One emitter-local step per live particle. Keep the raw end velocity for
// integration and both ends of the last interval for exact interpolation.
type Checkpoint = State & {
  owner?: Motion
  seed: number
  ordinal: number
  life: number
  size: number
  birth: number
  step: number
  age: number
  index: number
  from: Vec3
  prior: Vec3
  total: Vec3
}
const progress = Symbol('motion')
export type MotionCursor = { readonly [progress]: Checkpoint }

export function createMotionCursor(): MotionCursor {
  return {
    [progress]: {
      seed: 0,
      ordinal: 0,
      life: 0,
      size: 0,
      birth: 0,
      step: 0,
      age: 0,
      index: -1,
      p: [0, 0, 0],
      v: [0, 0, 0],
      from: [0, 0, 0],
      prior: [0, 0, 0],
      total: [0, 0, 0],
    },
  }
}

function resume(
  cursor: MotionCursor,
  c: Motion,
  ordinal: number,
  seed: number,
  age: number,
  life: number,
  size: number,
  birth: number,
  step: number,
) {
  const s = cursor[progress]
  if (!step || !(c.velocity || c.limit || c.noise)) {
    s.index = -1
    return
  }
  if (
    s.owner !== c ||
    s.ordinal !== ordinal ||
    s.seed !== seed ||
    s.age > age ||
    s.life !== life ||
    s.size !== size ||
    s.birth !== birth ||
    s.step !== step
  ) {
    s.index = -1
    s.owner = c
    s.ordinal = ordinal
    s.seed = seed
    s.life = life
    s.size = size
    s.birth = birth
    s.step = step
  }
  s.age = age
  return s
}

function travel(c: Motion, gravity: Vec3, sizeFactor: (u: number) => number) {
  const { velocity: flow, limit, noise } = c
  function turn(dt: number) {
    if (!flow) return
    const [x, y, z] = flow.orbital
    const t = dt * flow.multiplier
    return euler(x * t, y * t, z * t)
  }
  const defaultRotation = turn(DEFAULT_STEP)

  return (
    { p, v }: State,
    age: number,
    life: number,
    size: number,
    birth: number,
    stepSeconds: number,
    saved?: Checkpoint,
  ) => {
    // Treat sub-microsecond residue left by a converted birth as a newborn.
    if (!age || (flow && age < 1e-6)) {
      if (flow) for (let i = 0; i < 3; i++) v[i] = (v[i] + flow.linear[i]) * flow.multiplier
      return
    }
    const time = age + Math.max(0, birth)
    const step = stepSeconds || time / Math.max(1, Math.ceil(Math.fround(Math.fround(time) / MAX_STEP)))
    // A birth between two boundaries gets one shorter first step.
    const phase = birth / step
    const fraction = phase - Math.floor(phase)
    const first = fraction < 1e-9 || fraction > 1 - 1e-9 ? step : (1 - fraction) * step
    const full = Math.max(0, Math.ceil((age - first) / step - 1e-9))
    if (!Number.isFinite(full) || full > 1e6) throw RangeError('Motion integration budget exceeded')
    const end = first + full * step
    const tail = Math.min(1, Math.max(0, (end - age) / (full ? step : first)))
    if (!flow && !limit && !noise) {
      // Closed form of semi-implicit Euler including the partial birth step.
      const weight = 0.5 * (end * end + first * first + full * step * step) - end * (end - age)
      for (let i = 0; i < 3; i++) {
        p[i] += v[i] * age + gravity[i] * weight
        v[i] += gravity[i] * age
      }
      return
    }
    const rotation = step === DEFAULT_STEP ? defaultRotation : turn(step)
    const total: Vec3 = saved?.total ?? [0, 0, 0],
      prior: Vec3 = saved?.prior ?? [0, 0, 0]
    const next: Vec3 = [0, 0, 0]
    const start = saved ? saved.index + 1 : 0
    if (saved) saved.index = -1 // A throwing size curve must not leave a partial checkpoint.
    for (let k = start; k <= full; k++) {
      const t = k === 0 ? 0 : first + (k - 1) * step
      const dt = k === 0 ? first : step
      for (let i = 0; i < 3; i++) {
        if (k === full) {
          if (saved) saved.from[i] = p[i]
          if (tail > 0) prior[i] = k ? total[i] : flow ? (v[i] + flow.linear[i]) * flow.multiplier : v[i]
        }
        v[i] += dt * gravity[i]
        total[i] = v[i]
      }
      if (flow && rotation) {
        const [x, y, z] = flow.center
        next[0] = p[0] - x
        next[1] = p[1] - y
        next[2] = p[2] - z
        rotateInPlace(dt === step ? rotation : turn(dt)!, next)
        next[0] += x
        next[1] += y
        next[2] += z
        // Radial motion uses the rotated position. Stretched billboards need
        // the last displacement per second, including this orbital term.
        const radius = Math.sqrt(next[0] ** 2 + next[1] ** 2 + next[2] ** 2)
        const radial = radius > 0 ? flow.radial / radius : 0
        for (let i = 0; i < 3; i++) {
          const orbit = (next[i] - p[i]) / dt
          total[i] = orbit + (v[i] + flow.linear[i] + radial * next[i]) * flow.multiplier
        }
      }
      if (noise) turbulence(noise, p, t + birth, total)
      if (limit) {
        const speed = Math.sqrt(total[0] ** 2 + total[1] ** 2 + total[2] ** 2)
        let drag = limit.drag
        if (limit.bySize && drag) {
          // Initial drag sees the launch diameter. Later steps use the last
          // evaluated size, with cross-section proportional to diameter².
          const diameter = k === 0 ? size : size * num(sizeFactor(t / life), 'sizeFactor')
          drag *= Math.PI * 0.25 * diameter ** 2
        }
        if (limit.bySpeed) drag *= speed
        let f = Math.max(0, 1 - drag * dt)
        if (speed > limit.speed && limit.dampen) {
          const damp = 1 - (1 - limit.dampen) ** (dt * 60)
          f *= 1 - damp * (1 - limit.speed / speed)
        }
        for (let i = 0; i < 3; i++) {
          v[i] += (f - 1) * total[i]
          total[i] *= f
        }
      }
      const elapsed = !saved && k === full ? dt * (1 - tail) : dt
      for (let i = 0; i < 3; i++) p[i] += elapsed * total[i]
    }
    if (saved) {
      const elapsed = (full ? step : first) * (1 - tail)
      for (let i = 0; i < 3; i++) {
        saved.p[i] = p[i]
        saved.v[i] = v[i]
        if (tail > 0) p[i] = saved.from[i] + elapsed * total[i]
      }
      saved.index = full
    }
    for (let i = 0; i < 3; i++) v[i] = total[i] + ((tail > 0 ? prior[i] : 0) - total[i]) * tail
  }
}

/**
 * sizeFactor, when supplied, is a pure function of normalized particle age.
 * sample takes an integer seed, age and life in seconds, initial diameter,
 * emission time and simulation step in seconds. The step defaults to 1/120.
 * Use zero for a fresh reference seek with the project timestep ceiling.
 * For sequential playback, pass an optional cursor and particle ordinal.
 * A backward seek or a different launch restarts integration. Forward
 * skips advance the missing steps in order, preserving the random-access result.
 * The caller owns scheduling and lifetime culling.
 * q is the mesh orientation (xyzw). spin is camera-facing roll in radians.
 */
export function createMotion(config: Motion, sizeFactor: (normalizedAge: number) => number = () => 1) {
  if (typeof sizeFactor !== 'function') throw TypeError('Expected a size curve')
  const c = checked(config, 'motion')
  const spawn = emitter(c.shape, c.sweep?.kind === 'wake')
  const [x, y, z, w] = c.rotation
  const rotating = [...c.startRotation, ...c.angularVelocity].some(r => r[0] !== 0 || r[1] !== 0)
  const advance = travel(c, rotateInPlace([-x, -y, -z, w], [...c.gravity]), sizeFactor)
  return {
    sample(
      seed: number,
      age: number,
      life: number,
      startSize = 1,
      birth = 0,
      stepSeconds = DEFAULT_STEP,
      cursor?: MotionCursor,
      ordinal = 0,
    ): MotionSample {
      if (!Number.isInteger(seed)) throw TypeError('Expected an integer particle seed')
      num(seed, 'seed', -0x80000000, 0xffffffff)
      num(life, 'life', Number.MIN_VALUE)
      num(age, 'age', 0, life)
      num(startSize, 'startSize', 0)
      num(birth, 'birth')
      num(stepSeconds, 'stepSeconds', 0)
      const saved = cursor && resume(cursor, c, ordinal, seed, age, life, startSize, birth, stepSeconds)
      // Returned poses can be freely transformed or mutated by the caller.
      const state: State =
        saved && saved.index >= 0
          ? { p: [saved.p[0], saved.p[1], saved.p[2]], v: [saved.v[0], saved.v[1], saved.v[2]] }
          : spawn(seed, pick(c.speed, seed, 4))
      const sweep = c.sweep && sampleSweep(c.sweep, state, sweepSeeds(c.sweep, seed, life), age)
      if (!sweep) advance(state, age, life, startSize, birth, stepSeconds, saved)
      const { p, v } = state
      rotateInPlace(c.rotation, p)
      rotateInPlace(c.rotation, v)
      for (let i = 0; i < 3; i++) {
        if (sweep) {
          const g = c.gravity[i]
          p[i] += 0.5 * g * sweep.t * sweep.t
          v[i] = sweep.held ? 0 : v[i] + g * sweep.t
        }
        p[i] += c.position[i]
        if (!Number.isFinite(Math.fround(p[i])) || !Number.isFinite(Math.fround(v[i]))) {
          throw RangeError('Motion exceeds float range')
        }
      }
      const timing = sweep && { phase: sweep.phase, period: sweep.period }
      if (!rotating) return { p, v, q: [x, y, z, w], spin: 0, ...timing }
      const a = c.startRotation,
        b = c.angularVelocity
      const angles: Vec3 = [0, 0, 0]
      for (let i = 0; i < 3; i++) {
        angles[i] = pick(a[i], seed, 5 + i) + age * pick(b[i], seed, 8 + i)
      }
      const q = compose(c.rotation, euler(...angles))
      return { p, v, q, spin: angles[2], ...timing }
    },
  }
}

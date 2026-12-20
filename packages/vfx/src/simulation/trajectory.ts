import { autoId } from '../compiler.ts'
import { retainedTrail } from '../trail.ts'
import { sampleHistory } from '../history.ts'
import { check, child } from '../error.ts'
import { vec, vector } from '../data/values.ts'
import { createMotion, createMotionCursor, type MotionCursor, type MotionSample } from '../motion.ts'
import { evaluate, initial, mix, seedOf, xSize } from '../model.ts'
import { composeRotation, composeTransform, transformPoint, transformVector } from '../spatial/transform.ts'
import type { BurstSample, CompiledEmitter, Vec3 } from '../types.ts'
import type { PathSampler, Quat, WorldTransform } from '../spatial/types.ts'
import type { SimulationInputs, SimulationLayer } from './types.ts'

export const zero = vec(0, 0, 0),
  up = vec(0, 1, 0)
const one = vec(1, 1, 1),
  negativeZ = vec(0, 0, -1),
  identity: Quat = Object.freeze([0, 0, 0, 1])
export const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const mul = (v: Vec3, k: number): Vec3 => [v[0] * k, v[1] * k, v[2] * k]
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

function align(a: Vec3, b: Vec3): Quat {
  const n = Math.hypot(...b)
  if (!n) return identity
  const w = n + dot(a, b)
  if (w <= Number.EPSILON * n) return [0, -a[2], a[1], 0] // Both supported source axes have x=0.
  const x = a[1] * b[2] - a[2] * b[1],
    y = a[2] * b[0] - a[0] * b[2],
    z = a[0] * b[1] - a[1] * b[0]
  const h = Math.hypot(x, y, z, w)
  return [x / h, y / h, z / h, w / h]
}

export interface Trajectory {
  layer: CompiledEmitter
  plan: SimulationLayer
  motion: ReturnType<typeof createMotion>
  complex: boolean
  tail: number
}
export function trajectory(layer: CompiledEmitter, plan: SimulationLayer): Trajectory {
  const profile = layer.settings,
    size = xSize(profile),
    m = profile.motion
  return {
    layer,
    plan,
    tail: retainedTrail(profile),
    motion: createMotion(m, size ? t => evaluate(size, t) : undefined),
    complex: !!(m.velocity || m.limit || m.noise),
  }
}

export interface Basis {
  transform: WorldTransform
  history?: BurstSample['history']
  path?: PathSampler
  stretchX?: number
  anchor?: WorldTransform
}
// A world-space anchor replaces translation only. When a skinned or parented
// socket supplied full matrix columns, rotate those columns with the frame.
function attach(t: WorldTransform, position: Vec3, rotation?: Quat): WorldTransform {
  if (!rotation) return { ...t, position }
  if (t.basis) return composeTransform({ position, rotation, scale: one }, { ...t, position: zero })
  return { position, scale: t.scale, rotation: composeRotation(rotation, t.rotation) }
}
export function basis(
  burst: BurstSample,
  plan: SimulationLayer,
  play: WorldTransform,
  inputs: SimulationInputs,
): Basis {
  const t = burst.transform
  const local = t
    ? { ...t, position: zero }
    : { position: zero, scale: one, rotation: burst.direction ? align(negativeZ, burst.direction) : identity }
  const transform = Object.freeze({ ...composeTransform(play, local), position: vec(...burst.position) })
  if (!plan.path) return { transform, history: burst.history }
  const p = plan.path,
    path = inputs.paths?.[p.id]
  check(path, child('/paths', p.id), 'missing path snapshot')
  const first = path.sample(p.mode === 'fixed' ? (p.from ?? 0) : 0, p.offset)
  const anchor = Object.freeze(
    attach(transform, first.position, p.align === false ? undefined : first.rotation),
  )
  const span =
    p.mode === 'distribute' ? Math.abs((p.to ?? 1) - (p.from ?? 0)) / Math.max(1, burst.count - 1) : 1
  const stretchX = p.stretchX === undefined ? undefined : p.stretchX * path.length * span
  if (stretchX !== undefined)
    check(Number.isFinite(Math.fround(stretchX)), '/stretchX', 'path scale exceeds float range')
  return { transform, path, anchor, stretchX }
}

export interface Launch {
  id: string
  seed: number
  index: number
  ordinal: number
  life: number
  size: number
  motionSeed: number
  offset: number
  rate: number
  cursor?: MotionCursor
  spawn?: WorldTransform
  normal?: Vec3
}
export function burstSeed(engine: Trajectory, burst: BurstSample, playSeed: number) {
  const event = burst.eventId === autoId ? 0 : seedOf(burst.eventId)
  return playSeed ^ event ^ engine.layer.salt
}
export function launch(
  engine: Trajectory,
  frame: Basis,
  burst: BurstSample,
  index: number,
  baseSeed: number,
  inputs: SimulationInputs,
): Launch {
  const { layer, plan } = engine
  const ordinal = Math.imul(burst.index, burst.count) + index
  const seed = mix(baseSeed, ordinal)
  const init = initial(layer.settings, seed)
  const result: Launch = {
    id: burst.id + '@' + Math.round(burst.start * 1e6) + '/' + index,
    index,
    ordinal,
    seed,
    life: init.life,
    motionSeed: init.seed,
    size: init.size[0],
    offset: 0,
    rate: 0,
    cursor: engine.complex ? createMotionCursor() : undefined,
  }
  if (plan.spawn) {
    const s = plan.spawn
    check(inputs.surfaces, child('/surfaces', s.surface), 'missing surface runtime')
    const point = inputs.surfaces.at(burst.start).sample(s.surface, seed, index)
    result.normal = point.normal
    const t = frame.transform
    result.spawn = attach(
      t,
      add(point.position, point.normal, s.offset ?? 0),
      s.align === false ? undefined : align(up, point.normal),
    )
  }
  if (plan.path) {
    const p = plan.path,
      from = p.from ?? 0,
      range = (p.to ?? 1) - from
    const jitter = ((2 * mix(seed, 7)) / 4294967296 - 1) * (p.spread ?? 0)
    result.offset = from + jitter
    if (p.mode === 'distribute') result.offset += (range * index) / Math.max(1, burst.count - 1)
    else if (p.mode !== 'fixed') result.rate = range / init.life
  }
  return result
}

export interface Reference {
  local: MotionSample
  frame?: WorldTransform
  position: Vec3
  velocity: Vec3
  rotation: Quat
  spin: number
  normal?: Vec3
}

/** Evaluate the authored motion once in its own coordinates. Only here do we
 * cross the renderer's Z reflection and convert to the world simulation frame. */
export function sample(engine: Trajectory, frame: Basis, birth: number, l: Launch, age: number): Reference {
  const m = engine.motion.sample(
    l.motionSeed,
    age,
    l.life,
    l.size,
    birth,
    1 / engine.plan.hz,
    l.cursor,
    l.ordinal,
  )
  return place(engine, frame, l, age, m)
}

/** Reuse a local sample if a live socket moves during a partial grid step. */
export function place(engine: Trajectory, frame: Basis, l: Launch, age: number, m: MotionSample): Reference {
  const { plan } = engine
  let t = l.spawn ?? frame.transform,
    normal = l.normal,
    drift: Vec3 = zero
  const p: Vec3 = [m.p[0], m.p[1], -m.p[2]]
  if (frame.history) {
    const delay = (m.phase ?? age / l.life) * (m.period ?? l.life)
    t = { ...t, position: sampleHistory(frame.history, delay) }
  }
  if (frame.path && plan.path) {
    const path = frame.path,
      settings = plan.path,
      u = l.offset + l.rate * age
    const locate = (v: number) => {
      const f = path.sample(v, settings.offset)
      return {
        ...attach(frame.transform, f.position, settings.align === false ? undefined : f.rotation),
        normal: f.normal,
      }
    }
    const current = locate(u)
    t = current
    normal = current.normal
    if (l.rate && u >= 0 && u <= 1) {
      // Differentiate the offset point, including rotation of the path frame.
      const a = Math.max(0, u - 1e-5),
        b = Math.min(1, u + 1e-5)
      drift = mul(sub(transformPoint(locate(b), p), transformPoint(locate(a), p)), l.rate / (b - a))
    }
  }
  let position = transformPoint(t, p)
  if (l.normal && plan.spawn?.normalSpeed) {
    drift = mul(l.normal, plan.spawn.normalSpeed)
    position = add(position, drift, age)
  }
  const velocity = add(transformVector(t, [m.v[0], m.v[1], -m.v[2]]), drift)
  vector(position, '/simulation/position')
  vector(velocity, '/simulation/velocity')
  const rotation = composeRotation(t.rotation, [-m.q[0], -m.q[1], m.q[2], m.q[3]])
  const [x, y, z] = t.scale
  const affine = t.basis || x !== y || y !== z || x <= 0
  return { local: m, position, velocity, rotation, spin: m.spin, normal, ...(affine && { frame: t }) }
}

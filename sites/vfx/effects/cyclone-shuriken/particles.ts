import * as T from 'three/webgpu'
import type { Frame } from '../../stage/cast.ts'
import { clamp, DEG, mix, TAU } from './data.ts'
import type { Bank, Emitter, Start } from './data.ts'
import { facing, worldPoint } from './motion.ts'
import type { Motion, Pose, Rotor } from './motion.ts'
import { batch } from './universal.ts'
import type { Batch } from './universal.ts'

// Piecewise cubic Hermite interpolation with the actual in/out tangent of each
// source keyframe. Gradients use the original quantized, linearly blended keys.
function curve(keys: number[], u: number) {
  if (keys.length === 0) return 0
  let i = 4
  while (i < keys.length && u > keys[i]) i += 4
  if (i >= keys.length) return keys[i - 3]
  const dt = keys[i] - keys[i - 4],
    t = clamp((u - keys[i - 4]) / dt),
    s = 1 - t
  return (
    keys[i - 3] * s * s * (1 + 2 * t) +
    keys[i + 1] * t * t * (1 + 2 * s) +
    dt * (t * s * s * keys[i - 1] - t * t * s * keys[i + 2])
  )
}
function grad(keys: number[], u: number) {
  let i = 2
  while (i < keys.length && u > keys[i]) i += 2
  if (i >= keys.length) return keys[i - 1]
  return mix(keys[i - 1], keys[i + 1], clamp((u - keys[i - 2]) / (keys[i] - keys[i - 2])))
}
const tone: Record<string, number> = {
  WindRing: 0.48,
  RimBowl: 0.86,
  Torn: 0.49,
  Swirl: 0.62,
  Shed: 0.31,
  Whirl: 0.115,
  WhirlInner: 0.096,
  Glow: 0.32,
  Cuts: 0.78,
  CutsWide: 0.83,
  WaveHard: 0.054,
  WaveRing: 0.05,
  WaveInner: 0.11,
  WaveSoft: 0.087,
  Wall: 0.038,
  Line: 0.16,
  LineB: 0.14,
  Star: 0.14,
  Core: 0.094,
  Arcs: 0.22,
  Shell: 0.065,
  ShellOuter: 0.046,
  Flash: 0.44,
  Flare: 0.19,
  Rays: 0.52,
  Shards: 0.54,
  GroundRing: 0.42,
  Needles: 0.53,
}
const toned = new Set(['Vortex', 'Throw', 'FlyTrail', 'Slash', 'FullBurst', 'FinalSlash', 'FinalBurst'])
interface Unit {
  name: string
  start: number
  stop: number
  fade: number
  fixed?: Pose
}
interface Particle {
  birth: number
  life: number
  size: number
  colour: T.Vector3
  offset: T.Vector3
  velocity: T.Vector3
  rotation: T.Vector3
  spin: T.Vector3
  speed: number
  direction: number
  distance: number
  seed: number
  tile: number
  pose?: Pose
  advanced?: number
}
const identity = new T.Quaternion()
const p = new T.Vector3(),
  velocity = new T.Vector3(),
  angle = new T.Vector3()
const q = new T.Quaternion(),
  euler = new T.Euler(),
  matrix = new T.Matrix4(),
  scale = new T.Vector3()
const local = (a: T.Vector3, pose: Pose) => a.setZ(-a.z).multiplyScalar(pose.r).applyQuaternion(pose.q)

function writeMesh(b: Batch, i: number, pos: T.Vector3, orientation: T.Quaternion, s: T.Vector3) {
  const m = matrix.compose(pos, orientation, s).elements
  const d = b.data
  for (let j = 0; j < 3; j++) {
    d[i + j * 4] = m[j]
    d[i + j * 4 + 1] = m[j + 4]
    d[i + j * 4 + 2] = m[j + 8]
    d[i + j * 4 + 3] = m[j + 12]
  }
}
function writeTint(
  b: Batch,
  i: number,
  c: T.Vector3,
  alpha: number,
  custom: number,
  u: number,
  tile: number,
  k: number,
) {
  const d = b.data
  d[i + 12] = c.x
  d[i + 13] = c.y
  d[i + 14] = c.z
  d[i + 15] = alpha
  d[i + 16] = custom
  d[i + 17] = u
  d[i + 18] = tile
  d[i + 19] = k
}

function randomSource(value = 395201, advance?: () => number) {
  return () => {
    advance?.()
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0
    return value / 4294967296
  }
}
function makeParticle(cfg: Emitter, unit: Unit, birth: number, random: () => number, m: Motion): Particle {
  const choose = (range: number[]) => mix(range[0], range[1], random())
  const direction = TAU * random()
  const { radius, thickness, colour } = cfg
  const offset = new T.Vector3(),
    velocity = new T.Vector3()
  const speed = choose(cfg.speed)
  let distance = 0
  switch (cfg.shape) {
    case 0: {
      const y = random() * 2 - 1,
        r = Math.sqrt(1 - y * y)
      velocity.set(Math.cos(direction) * r, y, Math.sin(direction) * r)
      offset.copy(velocity).multiplyScalar(radius * Math.cbrt(mix((1 - thickness) ** 3, 1, random())))
      break
    }
    case 4: {
      const k = Math.sqrt(random()),
        a = k * cfg.angle * DEG
      offset.set(Math.cos(direction) * radius * k, Math.sin(direction) * radius * k, 0)
      velocity.set(Math.cos(direction) * Math.sin(a), Math.sin(direction) * Math.sin(a), Math.cos(a))
      break
    }
    case 5:
      offset.set(
        (random() - 0.5) * cfg.box[0] + cfg.offset[0],
        (random() - 0.5) * cfg.box[1] + cfg.offset[1],
        (random() - 0.5) * cfg.box[2] + cfg.offset[2],
      )
      break
    case 10:
      distance = radius * Math.sqrt(mix((1 - thickness) ** 2, 1, random()))
      velocity.set(Math.cos(direction), Math.sin(direction), 0)
      offset.copy(velocity).multiplyScalar(distance)
      break
  }
  velocity.multiplyScalar(speed)
  const rotation = new T.Vector3().fromArray(cfg.rotation.map(choose))
  const spin = cfg.spin ? new T.Vector3().fromArray(cfg.spin.map(choose)) : new T.Vector3()
  const c = new T.Vector3().fromArray(colour).lerp(new T.Vector3().fromArray(colour, 3), random())
  return {
    birth,
    life: choose(cfg.life),
    size: choose(cfg.size),
    colour: c,
    offset,
    velocity,
    rotation,
    spin,
    direction,
    distance,
    speed,
    seed: random() * TAU,
    tile: cfg.tiles === 1 ? -1 : Math.floor(random() * cfg.tiles * cfg.tiles),
    pose: unit.name === 'FlyTrail' && cfg.world ? m.sample(birth) : undefined,
  }
}
// Integrate from the random initial conditions chosen by SC. This is independent
// of the camera and the host's frame rate.
function withSeed(item: Particle, seed: Start, cfg: Emitter) {
  item.life = seed.life
  item.size = seed.size
  item.offset.fromArray(seed.position)
  if (seed.rotation) {
    if (seed.spin) item.spin.fromArray(seed.spin).multiplyScalar(DEG)
    item.rotation.fromArray(seed.rotation).multiplyScalar(DEG).addScaledVector(item.spin, -seed.age)
  }
  if (seed.velocity) {
    item.advanced = seed.age
    item.velocity.fromArray(seed.velocity)
    item.speed = item.velocity.length()
  }
  if (cfg.world && item.pose) {
    // Shed positions are absolute, but Local alignment follows the rotating hub.
    item.pose = { p: item.offset.clone().multiply(new T.Vector3(1, 1, -1)), q: identity, r: item.pose.r }
    item.offset.set(0, 0, 0)
  }
  return item
}
function makeSystem(unit: Unit, cfg: Emitter, m: Motion, random: () => number, seeds?: Start[]) {
  const list: Particle[] = []
  const haze = unit.name === 'FinalSlash' && cfg.name === 'Dust'
  if (haze) random = randomSource(72480)
  // Match the finishing spray while preserving the shared stream for debris.
  if (unit.name === 'FinalSlash' && cfg.name === 'Shards') random = randomSource(360185, random)
  const start = unit.start + cfg.delay
  const spawn = (t: number) => list.push(makeParticle(cfg, unit, t, random, m))
  if (seeds) {
    for (const seed of seeds) list.push(withSeed(makeParticle(cfg, unit, seed.birth, random, m), seed, cfg))
  } else if (unit.name === 'ChargeWind') {
    for (const t of m.windBirths(cfg.rate)) spawn(t)
  } else if (cfg.rate > 0) {
    const begin = start - (cfg.prewarm ? cfg.duration : 0)
    for (let i = 1; begin + i / cfg.rate <= unit.stop + 0.00001; i++) spawn(begin + i / cfg.rate)
  }
  if (!seeds) for (const [delay, n] of cfg.bursts) for (let j = 0; j < n; j++) spawn(start + delay - 1 / 60)
  // The single star has a random ±10° roll. Preserve the cast's angle.
  if (unit.name === 'FinalSlash' && cfg.name === 'Star') for (const item of list) item.rotation.z = 3.1 * DEG
  let factor = toned.has(unit.name) ? (tone[cfg.name] ?? 1) : 1
  if (unit.name === 'Summon' && cfg.name === 'Core') factor = 1.28
  if (unit.name === 'FinalSlash' || unit.name === 'FinalBurst') factor *= 0.87
  const at = new T.Vector3().fromArray(cfg.p)
  const orient = new T.Quaternion().fromArray(cfg.q)
  const key = cfg.mesh + '/' + cfg.material
  return { unit, cfg, list, at, orient, key, factor, opacity: haze ? 1.28 : 1 }
}
type System = ReturnType<typeof makeSystem>

function simulate(s: System, b: Batch, pose: Pose, t: number) {
  const { cfg: c, unit, orient, at, factor } = s
  if (t < unit.start || t >= unit.stop + unit.fade) return
  for (const item of s.list) {
    const dt = t - item.birth,
      life = dt / item.life
    if (life < 0 || life >= 1) continue
    const other = item.pose ?? pose
    if (item.pose && c.mode === 4) {
      other.q = pose.q
      other.r = pose.r
    }
    const alpha = grad(c.alpha, life) * s.opacity
    if (alpha < 0.0001 && c.material !== 'Dust') continue
    // source scales drag by the particle's cross-sectional area and speed.
    // Reintegrate fixed ticks from the birth state, so backwards seeks are exact.
    const drag = c.drag * Math.PI * 0.25 * item.size * item.size * item.speed
    const elapsed = dt - (item.advanced ?? 0)
    let path = elapsed,
      ratio = 1
    if (drag > 1e-7 && elapsed > 0) {
      const count = Math.floor(elapsed * 60 + 1e-5)
      path = 0
      for (let j = 0; j < count; j++) {
        ratio *= Math.max(0, 1 - (drag * ratio) / 60)
        path += ratio / 60
      }
      const tail = elapsed - count / 60
      ratio *= Math.max(0, 1 - tail * drag * ratio)
      path += ratio * tail
    }
    p.copy(item.offset).addScaledVector(item.velocity, path)
    velocity.copy(item.velocity).multiplyScalar(ratio)
    if (c.velocity) {
      const v = c.velocity,
        theta = item.direction + v[3] * dt
      const radius = item.distance + v[4] * dt
      const x = Math.cos(theta),
        y = Math.sin(theta)
      p.set(x * radius + v[0] * dt, y * radius + v[1] * dt, v[2] * dt)
      velocity.set(x * v[4] - y * radius * v[3] + v[0], y * v[4] + x * radius * v[3] + v[1], v[2])
    }
    if (c.noise) {
      const f = dt * (2 + c.noise[1]) * 3,
        r = item.seed,
        a = c.noise[0] * 0.23
      p.x += a * (Math.sin(f + r) - Math.sin(r))
      p.y += a * (Math.cos(f * 1.2 + r) - Math.cos(r))
      p.z += a * (Math.sin(f * 0.7 - r) + Math.sin(r))
    }
    p.applyQuaternion(orient).add(at)
    worldPoint(other, p)
    local(velocity.applyQuaternion(orient), other)
    p.y -= c.gravity * 4.905 * dt * dt
    velocity.y -= c.gravity * 9.81 * dt
    const u = c.scale ? curve(c.scale[0], life) : 1
    const v = c.scale && c.scale.length > 1 ? curve(c.scale[1], life) : u
    const w = c.scale && c.scale.length > 1 ? curve(c.scale[2], life) : u
    scale
      .set(item.size * u, (c.sizeYZ?.[0] ?? item.size) * v, -(c.sizeYZ?.[1] ?? item.size) * w)
      .multiplyScalar(other.r)
    angle.copy(item.rotation).addScaledVector(item.spin, dt)
    const i = b.instance()
    if (c.mode === 4) {
      q.setFromEuler(euler.set(angle.x, angle.y, angle.z, 'YXZ')).premultiply(orient)
      q.set(-q.x, -q.y, q.z, q.w).premultiply(other.q)
      writeMesh(b, i, p, q, scale)
    } else if (c.mode === 2) {
      const d = b.data
      d[i] = scale.x
      d[i + 1] = angle.z
      d[i + 2] = -1
      d[i + 3] = p.x
      d[i + 4] = scale.y
      d[i + 7] = p.y
      d[i + 11] = p.z
    } else {
      const d = b.data
      d[i] = scale.x
      d[i + 1] = c.mode === 1 ? c.stretch : angle.z
      d[i + 2] = c.mode === 1 ? c.length : 0
      d[i + 3] = p.x
      d[i + 4] = scale.y
      d[i + 7] = p.y
      d[i + 8] = velocity.x
      d[i + 9] = velocity.y
      d[i + 10] = velocity.z
      d[i + 11] = p.z
    }
    const dissolve = c.custom ? curve(c.custom[0], life) : 0
    const offset = c.custom ? curve(c.custom[1], life) : 0
    writeTint(b, i, item.colour, alpha, dissolve, offset, item.tile, factor)
  }
}

export function particles(root: T.Group, bank: Bank, m: Motion, depth?: T.Node) {
  const random = randomSource()
  const systems: System[] = []
  const capacity = new Map<string, number>()
  function add(name: string, start: number, stop: number, fade: number, fixed?: Pose) {
    const unit = { name, start, stop, fade, fixed }
    for (const cfg of bank.emitters[name]) {
      const s = makeSystem(unit, cfg, m, random, bank.starts[name + ':' + cfg.name])
      if (name === 'Hit_Debris' && cfg.name.startsWith('Glow')) {
        for (const item of s.list) item.colour.set(0.734, 0.965, 1)
      }
      if (name === 'Scar_Spark') {
        for (const item of s.list) item.colour.set(0.289, 0.378, 0.468)
      }
      systems.push(s)
      // Reserve the maximum number simultaneously alive, including overlapping hit pulses.
      const max = cfg.rate > 0 ? Math.ceil(cfg.rate * cfg.life[1]) + 3 : s.list.length
      capacity.set(s.key, (capacity.get(s.key) ?? 0) + max)
    }
  }
  add('Summon', 0, 1.2, 0, m.summon)
  add('Blade', 0.175, m.burst + 0.08, 0)
  add('ChargeWind', 0, m.launch, 0.8)
  add('Vortex', m.vortexStart, m.burst, 0.6)
  add('GroundArc', m.groundStart, m.launch, 0.5)
  add('FullBurst', m.full, m.full + 1.4, 0, m.flash)
  add('Throw', m.launch, m.launch + 1.2, 0, m.throwing)
  add('FlyTrail', m.launch, m.cut, 0.5)
  add('Slash', m.cut, m.burst, 0.45)
  for (const hit of m.hits) add('HitSpark', hit.t, hit.t + 0.7, 0, hit)
  add('FinalBurst', m.burst, m.burst + 2.4, 0, m.finish)
  add('FinalSlash', m.burst, m.burst + 2, 0, m.wave)
  for (const hit of bank.contacts) {
    if (hit.kind === 'Strike') continue
    const p = new T.Vector3().fromArray(hit.p)
    const q = facing(new T.Vector3().fromArray(hit.n))
    const crush = hit.kind === 'Break_Stone',
      giant = hit.kind === 'GiantCut'
    const r = crush
      ? T.MathUtils.clamp(hit.size * 0.22, 0.8, 5)
      : giant
        ? T.MathUtils.clamp(hit.size * 0.26, 1.5, 4)
        : T.MathUtils.clamp(hit.size * 0.3, 0.6, 2.6)
    add(crush ? 'Break_Stone' : 'Hit_Debris', hit.t, hit.t + 2.01, 0, { p, q, r })
  }
  const { dx, dz } = m.gashes[0]
  const scarPoint = m.target
    .clone()
    .setY(0.08)
    .addScaledVector(new T.Vector3(dx, 0, -dz), 4 * m.radius)
  const tangent = new T.Vector3(dz, 1.2, dx).normalize()
  add('Scar_Spark', m.burst, m.burst + 0.61, 0, { p: scarPoint, q: facing(tangent), r: 4 })
  const banks = new Map<string, Batch>()
  for (const [key, n] of capacity) {
    const [geo, mat] = key.split('/')
    banks.set(key, batch(root, bank, geo, mat, n, depth))
  }
  const body = batch(root, bank, 'ShurikenDisc', 'SmearBody', 1)
  const edge = batch(root, bank, 'ShurikenDisc', 'SmearEdge', 1)
  const all = [...banks.values(), body, edge]
  const emitters = systems.map(system => ({ system, batch: banks.get(system.key)! }))
  const white = new T.Vector3(1, 1, 1)
  function smear(b: Batch, spin: Pose, h: number, r: number, alpha: number) {
    if (alpha <= 0.005) return
    const i = b.instance()
    worldPoint(spin, p.set(0, h, 0))
    writeMesh(b, i, p, spin.q, scale.set(1, 1, -1).multiplyScalar(r * spin.r))
    writeTint(b, i, white, alpha, 0, 0, -1, 1)
  }
  const wind: Pose = { p: m.first.hero, q: identity, r: 1 }
  const ground: Pose = { p: m.ground, q: identity, r: 1 }
  return {
    draw(f: Frame, current: Rotor) {
      for (const b of all) b.begin()
      wind.p = f.t < m.launch ? f.hero : m.first.hero
      ground.p = f.marks.bladeGround ?? m.ground
      for (const x of emitters) {
        const { unit } = x.system
        const pose =
          unit.fixed ?? (unit.name === 'ChargeWind' ? wind : unit.name === 'GroundArc' ? ground : current)
        simulate(x.system, x.batch, pose, f.t)
      }
      const spin = m.spinPose(current)
      const w = current.blur * (1 - current.dissolve)
      smear(body, spin, 0.012, 1.02, 0.85 * 0.62 * w)
      smear(edge, spin, 0.02, 1.03, 0.37 * w)
      for (const b of all) b.end(current.time)
    },
    dispose() {
      for (const b of all) b.dispose()
    },
  }
}

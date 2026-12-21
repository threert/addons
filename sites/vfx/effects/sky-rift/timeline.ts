import * as T from 'three/webgpu'
import type { Frame, Host, Sample } from '../../stage/cast.ts'

export const V = T.Vector3,
  up = new V(0, 1, 0)
export const clamp = (v: number, min = 0, max = 1) => Math.max(min, Math.min(v, max))
export const smooth = (a: number, b: number, v: number) => {
  const x = clamp((v - a) / (b - a))
  return x * x * (3 - 2 * x)
}
export const Stage = {
  Aim: -2,
  Launch: -1,
  Crack: 0,
  Black: 1,
  Invert: 2,
  Reveal: 3,
  Rain: 4,
  Close: 5,
  Done: 6,
} as const

export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

export interface Meteor {
  sourceId?: string
  from: T.Vector3
  to: T.Vector3
  via?: T.Vector3
  start: number
  fly: number
  width: number
  head: number
  bright: number
  seed: number
  kind: number
  // Time on the replay clock, for unscaled impulses in the camera pass.
  landed: number
  landClock?: number
  strikeId?: number
}

export function point(m: Meteor, k: number, out: T.Vector3) {
  if (!m.via) return out.lerpVectors(m.from, m.to, k)
  const u = 1 - k
  return out
    .copy(m.from)
    .multiplyScalar(u * u)
    .addScaledVector(m.via, 2 * u * k)
    .addScaledVector(m.to, k * k)
}
export const travel = (k: number) => k * (0.62 + 0.38 * k)
const gameTime = (s: Sample) =>
  s.marks.clock?.x ?? s.marks.game?.x ?? (s.marks.phase ? Math.abs(s.marks.phase.z) : s.t + 1.25)
export const realTime = (s: Sample) => (s.marks.game ? Math.abs(s.marks.game.z) / 60 : s.t)
const hasPoint = (p: T.Vector3 | undefined): p is T.Vector3 => !!p && p.lengthSq() > 0.0001
const fallbackDir = (s: Sample) =>
  s.forward
    .clone()
    .setY(0)
    .normalize()
    .multiplyScalar(Math.cos((46 * Math.PI) / 180))
    .setY(Math.sin((46 * Math.PI) / 180))

function hand(s: Sample, target: T.Vector3) {
  const p = s.bones.RightHand ?? s.hero.clone().addScaledVector(up, 1.52)
  return hasPoint(s.marks.anchor)
    ? s.marks.anchor.clone()
    : p.clone().addScaledVector(target.clone().sub(p).normalize(), 0.2)
}

// The stage clock is monotonic during hit stops. Gameplay time freezes. Derive
// events once from the recorded states so scrubbing never advances a simulation.
export class Trace {
  readonly phases: number[] = []
  readonly starts: number[] = []
  readonly launch: Meteor
  readonly meteors: Meteor[] = []
  readonly target: T.Vector3
  readonly ground: T.Vector3
  readonly outward: T.Vector3
  readonly right: T.Vector3
  readonly top: T.Vector3
  readonly epoch: number
  readonly fired: number
  readonly firedWall: number
  readonly unscaled: number[] = []
  readonly shotReal: number
  readonly step: number
  readonly samples: Sample[]
  readonly baseY: number
  readonly scopeSize: number
  readonly riftRadius: number
  readonly impactSize: number
  private readonly aimPoint = new V()
  private readonly palm = new V()

  constructor(h: Host) {
    this.scopeSize = h.params.scopeSize ?? 1
    this.riftRadius = 150 * (h.params.riftSize ?? 1)
    this.impactSize = h.params.impactSize ?? 1
    const samples = h.samples
    this.samples = samples
    const base = samples[0] ?? h.at(0)
    this.epoch = gameTime(base) - base.t
    this.step = samples.length > 1 ? Math.max(1 / 240, samples[1]!.t - base.t) : 1 / 60
    const shot = samples.find(s => (s.marks.state?.x ?? 0) > 0.5) ?? h.at(Math.max(h.release, 0.45))
    this.fired = gameTime(shot)
    this.firedWall = shot.t
    this.shotReal = realTime(shot)
    const arrival = samples.find(s => (s.marks.state?.y ?? 0) > 0.5 || s.marks.phase)
    this.target = hasPoint(shot.marks.target)
      ? shot.marks.target.clone()
      : shot.hero.clone().addScaledVector(fallbackDir(shot), 260)
    this.outward = this.target
      .clone()
      .sub((arrival ?? shot).hero)
      .normalize()
    this.right = this.outward.clone().cross(up).normalize()
    this.top = this.right.clone().cross(this.outward).normalize()
    const from = hasPoint(shot.marks.from) ? shot.marks.from.clone() : hand(shot, this.target)
    const via = hasPoint(shot.marks.via)
      ? shot.marks.via.clone()
      : from
          .clone()
          .lerp(this.target, 0.3)
          .addScaledVector(
            this.right.clone().multiplyScalar(0.8).addScaledVector(up, 0.45).normalize(),
            from.distanceTo(this.target) * 0.2,
          )
    this.launch = {
      from,
      via,
      to: this.target,
      fly: 0.9,
      start: this.fired,
      width: 0.011,
      head: 0.1,
      bright: 1.25,
      // The initial throw has its own SkyMeteors instance. The head's
      // observed 31 rad/s twinkle gives the phase modulo one revolution.
      kind: 3,
      seed: 2.02,
      landed: arrival ? realTime(arrival) : shot.t + 0.9,
      landClock: arrival ? gameTime(arrival) : this.fired + 0.9,
    }
    const durations = [0.9, 0.85, 0.066, 0.066, 1.55, 4.55, 1.6]
    for (let i = 0; i < durations.length; i++) {
      const s = samples.find(s => s.marks.phase && Math.round(s.marks.phase.x) === i)
      const prevT = i ? this.phases[i - 1]! : shot.t
      const prevClock = i ? this.starts[i - 1]! : this.fired
      this.phases[i] = s?.t ?? prevT + durations[i]!
      this.unscaled[i] = s ? realTime(s) : this.phases[i]!
      this.starts[i] = s ? gameTime(s) - s.marks.phase!.y : prevClock + durations[i]!
    }
    const startRain = h.at(Math.min(this.phases[Stage.Rain]!, h.duration))
    const center = startRain.hero.clone().addScaledVector(this.outward.clone().setY(0).normalize(), 30)
    const byId = new Map<string, Meteor>()
    for (const s of samples) {
      for (const key in s.marks) {
        if (!key.startsWith('m') || !key.endsWith('Info')) continue
        const id = key.slice(0, -4),
          info = s.marks[key],
          seed = s.marks[id + 'Seed'],
          shape = s.marks[id + 'Shape']
        const a = s.marks[id + 'From'],
          b = s.marks[id + 'To']
        if (!a || !b || !info || info.y <= 0) continue
        let m = byId.get(id)
        if (m) {
          if (info.x >= info.y && m.landed < 0) {
            m.landed = realTime(s)
            m.landClock = gameTime(s)
          }
          continue
        }
        const kind = Math.round(Math.abs(info.z)),
          scale = kind === 2 ? 3.6 : kind === 1 ? 2 : 1
        m = {
          sourceId: id,
          from: a.clone(),
          to: b.clone(),
          start: gameTime(s) - info.x,
          fly: info.y,
          kind,
          seed: seed?.x ?? byId.size * 13.83,
          width: seed?.y ?? 0.9 * scale,
          head: Math.abs(seed?.z ?? 5 * scale),
          bright: shape?.x ?? (kind === 0 ? 0.85 : 1.2),
          via: (shape?.y ?? 0) > 0.5 ? s.marks[id + 'Via']?.clone() : undefined,
          landed: -1,
        }
        byId.set(id, m)
      }
    }
    this.meteors.push(...byId.values())
    this.meteors.sort((a, b) => a.start - b.start)
    // The impact deformations are local to each crater. Recover the undamaged
    // elevation from the median ground hit instead of the deepest cavity.
    const groundHits = this.meteors
      .map(m => m.to.y)
      .filter(y => y < 1.2)
      .sort((a, b) => a - b)
    this.baseY = groundHits[groundHits.length >> 1] ?? 0
    this.ground = center.setY(this.baseY)
    if (!this.meteors.length) this.fallback(startRain.hero)
    // Thin only the background shower. Preserve all major strikes and use
    // the same event list for flight, impact, pressure waves and craters.
    const density = (h.params.meteorDensity ?? 100) / 100
    if (density < 1) {
      const rng = random(24076)
      const minor = this.meteors.filter(m => m.kind === 0).map(m => ({ m, rank: rng() }))
      minor.sort((a, b) => a.rank - b.rank)
      const keep = new Set(minor.slice(0, Math.round(minor.length * density)).map(entry => entry.m))
      this.meteors = this.meteors.filter(m => m.kind !== 0 || keep.has(m))
    }
    const size = h.params.meteorSize ?? 1
    for (const m of this.meteors) {
      m.width *= size
      m.head *= size
    }
    for (const m of this.meteors)
      if (m.landed < 0) m.landed = this.unscaled[4]! + m.start + m.fly - this.starts[4]!
  }

  // Used for an uncaptured, free-camera invocation. Recorded takes use actual
  // launch, collision and arrival points, including moving drone intersections.
  private fallback(hero: T.Vector3) {
    const rng = random(24075)
    for (let i = 0; i <= 56; i++) {
      const kind = i === 56 ? 2 : i % 9 === 4 && i < 54 ? 1 : 0,
        scale = kind === 2 ? 3.6 : kind === 1 ? 2 : 1
      const a = rng() * Math.PI * 2,
        r = i === 56 ? 0 : Math.sqrt(rng()) * 27
      const to = this.ground.clone().add(new V(Math.cos(a) * r, 0, -Math.sin(a) * r))
      const away = to.clone().sub(hero).setY(0)
      if (away.length() < 5) to.copy(hero).addScaledVector(away.normalize(), 5).setY(this.baseY)
      const b = rng() * Math.PI * 2,
        d = Math.sqrt(rng()) * 16.5
      const from = this.target
        .clone()
        .addScaledVector(this.outward, 45)
        .addScaledVector(this.right, d * Math.cos(b))
        .addScaledVector(this.top, d * Math.sin(b))
      const start = this.starts[4]! + (i === 56 ? 3.55 : ((i + rng() * 0.7) / 56) * 3.2)
      this.meteors.push({
        from,
        to,
        start,
        fly: i === 56 ? 1 : 0.85 + rng() * 0.3,
        width: 0.9 * scale,
        head: 5 * scale,
        bright: kind ? 1.2 : 0.85,
        seed: rng() * 50,
        kind,
        landed: -1,
      })
    }
  }

  trace(f: Frame) {
    let stage = f.t + 1e-5 < this.firedWall ? -2 : -1
    for (let i = 0; i < this.phases.length; i++) if (f.t + 1e-5 >= this.phases[i]!) stage = i
    // Interpolate clocks and anchors between capture ticks just like the camera.
    // A hit stop advances the unscaled optics faster than particles and flight.
    let lo = 0,
      hi = this.samples.length - 1
    while (hi - lo > 1) {
      const mid = (hi + lo) >>> 1
      if (this.samples[mid]!.t <= f.t) lo = mid
      else hi = mid
    }
    const a = this.samples[lo] ?? f,
      b = this.samples[hi] ?? f
    const k = clamp((f.t - a.t) / Math.max(0.000001, b.t - a.t))
    const lerp = (x: number, y: number) => x + (y - x) * k
    const clock = lerp(gameTime(a), gameTime(b))
    const real = lerp(realTime(a), realTime(b))
    const age =
      stage < 0
        ? clock - (stage === -2 ? this.epoch : this.fired)
        : Math.max(0, stage === 1 || stage === 2 ? real - this.unscaled[stage]! : clock - this.starts[stage]!)
    const t = Math.max(0, clock - this.epoch)
    const aiming = stage === Stage.Aim
    const target =
      aiming && hasPoint(a.marks.target) && hasPoint(b.marks.target)
        ? this.aimPoint.lerpVectors(a.marks.target, b.marks.target, k)
        : this.target
    const anchor = !aiming
      ? this.launch.from
      : hasPoint(a.marks.anchor) && hasPoint(b.marks.anchor)
        ? this.palm.lerpVectors(a.marks.anchor, b.marks.anchor, k)
        : hand(f, target)
    const held = Math.min(this.fired - this.epoch, t + this.step)
    const charge = aiming ? clamp(lerp(a.marks.clock?.y ?? held, b.marks.clock?.y ?? held) / 0.9) : 1
    const phase = 0.08 * held + 0.25 * (Math.min(held, 0.9) ** 2 / 1.8 + Math.max(0, held - 0.9))
    const spin = Math.abs(lerp(a.marks.state?.z ?? phase, b.marks.state?.z ?? phase))
    return { f, t, clock, real, stage, age, target, anchor, charge, spin }
  }
}

export type Moment = ReturnType<Trace['trace']>

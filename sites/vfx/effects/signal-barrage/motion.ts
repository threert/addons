import * as T from 'three/webgpu'
import type { Host, Sample } from '../../stage/cast.ts'

export const V = T.Vector3
export const tau = Math.PI * 2
export const rad = Math.PI / 180
export const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(x, b))
export const sat = (x: number) => clamp(x, 0, 1)
export const mix = (a: number, b: number, x: number) => a + (b - a) * x
export const smooth = (a: number, b: number, t: number) => {
  const u = sat((t - a) / (b - a))
  return u * u * (3 - 2 * u)
}

// Stable, per-emitter seeds let scrubbing return exactly the same particle set.
export function rand(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function anchor(s: Sample): T.Vector3 {
  if (s.marks.anchor) return s.marks.anchor
  const a = s.bones.RightHand,
    b = s.bones.LeftHand
  return a && b
    ? new V().lerpVectors(a, b, 0.5).addScaledVector(s.forward, 0.1)
    : s.hero
        .clone()
        .add(new V(0, 1.2, 0))
        .addScaledVector(s.forward, 0.35)
}

export class Path {
  times: number[] = []
  points: T.Vector3[] = []
  add(t: number, p: T.Vector3) {
    this.times.push(t)
    this.points.push(p)
  }
  get start() {
    return this.times[0]
  }
  get stop() {
    return this.times[this.times.length - 1]
  }
  get first() {
    return this.points[0]
  }
  get last() {
    return this.points[this.points.length - 1]
  }
  sample(t: number, p: T.Vector3) {
    if (t <= this.start) return p.copy(this.first)
    if (t >= this.stop) return p.copy(this.last)
    let i = 0,
      j = this.times.length - 1
    while (j > i + 1) {
      const k = (i + j) >>> 1
      if (t < this.times[k]) j = k
      else i = k
    }
    const u = (t - this.times[i]) / (this.times[j] - this.times[i])
    return p.lerpVectors(this.points[i], this.points[j], u)
  }
}

export class Lock extends Path {
  release = Infinity
  hits = 0
  readonly id: number
  constructor(id: number) {
    super()
    this.id = id
  }
}

const up = new V(0, 1, 0)
const p0 = new V(),
  p1 = new V(),
  dst = new V()
export class Shot {
  id: number
  target: Lock
  big = false
  birth: number
  hover: number
  flight: number
  start: T.Vector3
  control: T.Vector3
  seed: number
  endScale: number
  back: T.Vector3
  spin: T.Quaternion
  hit = Infinity
  impact = new V()
  wake = Infinity
  path?: Path
  scales?: Path

  constructor(
    id: number,
    lock: Lock,
    t: number,
    start: T.Vector3,
    control: T.Vector3,
    hover: number,
    flight: number,
    seed: number,
    endScale: number,
    dest: T.Vector3,
  ) {
    this.id = id
    this.target = lock
    this.birth = t
    this.start = start
    this.control = control
    this.hover = hover
    this.flight = flight
    this.seed = seed
    this.endScale = endScale
    this.back = start.clone().sub(dest).normalize()
    this.spin = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().lookAt(start, dest, up))
  }

  pose(t: number, out: T.Vector3, dir?: T.Vector3): number {
    if (t >= this.hit) {
      out.copy(this.impact)
      return this.endScale * 1.25
    }
    const age = Math.max(0, t - this.birth)
    if (this.path && this.scales) {
      this.path.sample(t, out)
      if (dir) {
        this.path.sample(t - 0.009, p0)
        this.path.sample(t + 0.009, p1)
        dir.subVectors(p1, p0)
      }
      return this.scales.sample(t, p0).x
    }
    if (age < 1e-6) {
      out.copy(this.start)
      if (dir) dir.copy(this.back).negate()
      return 0
    }
    if (age < this.hover) {
      const a = sat(age / 0.12)
      const pull = sat((age - this.hover + 0.14) / 0.14)
      out.copy(this.start).addScaledVector(this.back, pull * pull * 0.15)
      out.y += Math.sin((age + this.seed) * 7) * 0.036
      if (dir) dir.copy(this.back).negate()
      return 0.3 * Math.sin(a * Math.PI * 0.5) * mix(1.5, 1, a)
    }
    const e = sat((age - this.hover) / this.flight) ** 2.1
    // SkillScan updates LastPos before DroneActor moves. InfoBullet and
    // ScanTargetMark read the live transform one simulation tick later.
    this.target.sample(t + 1 / 60, dst)
    p0.copy(this.start).addScaledVector(this.back, 0.15).lerp(this.control, e)
    p1.lerpVectors(this.control, dst, e)
    if (dir) dir.subVectors(p1, p0)
    out.lerpVectors(p0, p1, e)
    return mix(0.3, this.endScale, e) * mix(1, 1.25, e)
  }

  finalize(h: Host, lastSeen?: number) {
    const nominal = this.birth + this.hover + this.flight
    this.hit =
      (lastSeen !== undefined ? h.samples.find(s => s.t > lastSeen) : h.samples.find(s => s.t >= nominal))
        ?.t ?? nominal
    this.target.sample(this.hit + 1 / 60, this.impact)
    const p = new V()
    for (const s of h.samples) {
      if (s.t < this.birth + this.hover || s.t >= this.hit) continue
      this.pose(s.t, p)
      if (p.distanceToSquared(this.start) > 0.24 * 0.24) {
        this.wake = s.t
        break
      }
    }
    this.target.hits++
    this.target.release = Math.max(Number.isFinite(this.target.release) ? this.target.release : 0, this.hit)
  }
}

function distanceScale(scene: Sample, dest: T.Vector3) {
  return 1 + 2.2 * sat(((scene.marks.view ?? scene.hero).distanceTo(dest) - 18) / 102)
}

// Deterministic replay when a take has target tracks but no projectile metadata.
function generate(h: Host, locks: Lock[]): Shot[] {
  const rng = rand(20240611)
  const shots: Shot[] = []
  for (const lock of locks) {
    const spin = rng() * tau
    for (let j = 0; j < 5; j++) {
      const y = 1 - (2 * (j + 0.5)) / 5,
        r = Math.sqrt(1 - y * y),
        a = j * 2.39996323 + spin
      const scatter = new V()
      do scatter.set(2 * rng() - 1, 2 * rng() - 1, 2 * rng() - 1)
      while (scatter.lengthSq() > 1)
      const dir = new V(r * Math.cos(a), y, r * Math.sin(a)).addScaledVector(scatter, 0.25).normalize()
      const birth = h.release + 0.12 + lock.id * 0.1 + j * 0.11
      const f = h.at(birth),
        centre = lock.sample(birth, new V())
      const fwd = centre.clone().sub(f.hero).setY(0)
      if (fwd.lengthSq() < 1e-4) fwd.copy(f.forward)
      else fwd.normalize()
      const right = new V().crossVectors(fwd, up)
      const yy = dir.y * 0.5 + 0.5
      const wing = (dir.x >= 0 ? 1 : -1) * mix(0.45, 1, Math.abs(dir.x))
      const start = f.hero
        .clone()
        .addScaledVector(up, mix(1.5, 3.6, yy))
        .addScaledVector(right, wing * 2.8)
        .addScaledVector(fwd, -0.6 - Math.abs(dir.z) * 0.5)
      const side = right
        .multiplyScalar(dir.x)
        .addScaledVector(up, 0.35 + 0.65 * yy)
        .normalize()
      const dist = start.distanceTo(centre)
      const control = start
        .clone()
        .lerp(centre, 0.3)
        .addScaledVector(side, Math.min(dist * 0.55 * 0.4, 14))
      const shot = new Shot(
        shots.length,
        lock,
        birth,
        start,
        control,
        mix(0.28, 0.42, rng()),
        mix(0.42, 0.58, rng()) * clamp(dist / 25, 1, 1.5),
        10 * rng(),
        distanceScale(f, centre),
        centre,
      )
      shot.big = j === 4
      shot.finalize(h)
      shots.push(shot)
    }
  }
  return shots
}

export function collect(h: Host) {
  const targets = new Map<number, Lock>()
  const bullets = new Map<string, { initial: Sample; path: Path; scales: Path }>()
  for (const sample of h.samples) {
    const marks = sample.marks
    for (const [key, p] of Object.entries(marks)) {
      if (/^target\d+$/.test(key)) {
        const id = Number(key.slice(6))
        if (!targets.has(id)) targets.set(id, new Lock(id))
        targets.get(id)!.add(sample.t, p)
      } else if (/^bullet-?\d+$/.test(key)) {
        const id = key.slice(6)
        if (!bullets.has(id)) bullets.set(id, { initial: sample, path: new Path(), scales: new Path() })
        const entry = bullets.get(id)!
        entry.path.add(sample.t, p)
        const scale = marks['scale' + id]
        if (scale) entry.scales.add(sample.t, scale)
      }
    }
  }
  const locks = [...targets.values()].sort((a, b) => a.id - b.id)
  if (!locks.length || !bullets.size) return { locks, shots: generate(h, locks) }
  const shots: Shot[] = []
  for (const [id, { initial, path, scales }] of bullets) {
    const marks = initial.marks
    const start = marks['start' + id] ?? path.first
    const control = marks['control' + id],
      dest = marks['dest' + id]
    const flight = marks['flight' + id],
      state = marks['state' + id]
    const eta = dest ? path.start : path.stop
    const end = dest ?? path.last
    let lock = locks[0],
      best = Infinity
    const tmp = new V()
    for (const l of locks) {
      const d = l.sample(eta, tmp).distanceToSquared(end)
      if (d < best) {
        lock = l
        best = d
      }
    }
    const to = dest ?? lock.sample(path.start, new V())
    const bias = state?.x ?? 0
    const hover =
      flight?.x ?? (scales.times.find((_, i) => scales.points[i].y > 0.5) ?? path.start + 0.35) - path.start
    const shot = new Shot(
      shots.length,
      lock,
      path.start - bias,
      start,
      control ?? start.clone().lerp(to, 0.3),
      hover,
      flight?.y ?? Math.max(0.05, path.stop - path.start - hover),
      flight?.z ?? 0,
      state?.y ?? distanceScale(initial, to),
      to,
    )
    shot.big = state ? state.z > 0.5 : lock.hits === 4
    const lastSeen = path.stop
    if ((!flight || !control) && scales.times.length > 0) {
      shot.path = path
      shot.scales = scales
      const next = h.samples.find(s => s.t > path.stop)
      if (next) {
        path.add(next.t, lock.sample(next.t, new V()))
        scales.add(next.t, new V(shot.endScale * 1.25, 1, 0))
      }
    }
    shot.finalize(h, lastSeen)
    shots.push(shot)
  }
  return { locks, shots }
}

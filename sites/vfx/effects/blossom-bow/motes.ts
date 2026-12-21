import type { Stage } from './stage.ts'
import type { C, V } from './math.ts'
import {
  abs,
  add,
  blush,
  burst,
  cos,
  cross,
  deep,
  draw,
  drop,
  exp,
  fade,
  full,
  gather,
  land,
  light,
  linear,
  magenta,
  max,
  min,
  mix,
  openCount,
  orbit,
  petalTime,
  release,
  right,
  rose,
  sat,
  scale,
  sin,
  smooth,
  solid,
  sqrt,
  sub,
  tau,
  up,
  vec,
  warm,
  white,
} from './math.ts'

const dot = 0,
  shard = 3,
  flake = 4,
  dt = 1 / 60
const rates = 6,
  seed = 0x1852c39b
interface Mote {
  p: V
  v: V
  age: number
  axis: V
  life: number
  size: number
  col: C
  drag: number
  gravity: number
  goal: number
  pull: number
  swirl: number
  flutter: number
  kind: number
  seed: number
  spin: number
}
interface Checkpoint {
  rng: number
  emit: number[]
  particles: Mote[]
}
function copy(m: Mote): Mote {
  return { ...m, p: m.p.clone(), v: m.v.clone() }
}

// Keep the physics clock independent of rendering. Half-second checkpoints make a backward
// scrub deterministic without storing any camera projections, images or precomputed motion.
export class Motes {
  private rng = seed
  private emit = new Array<number>(rates).fill(0)
  private particles: Mote[] = []
  private checkpoints: Checkpoint[] = []
  private tick = 0
  private rnd() {
    let x = this.rng
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    this.rng = x >>> 0
    return this.rng / 4294967296
  }
  private range(lo: number, hi: number) {
    return mix(lo, hi, this.rnd())
  }
  private sphere(inside = false) {
    const h = this.range(-1, 1),
      a = this.rnd() * tau,
      r = sqrt(max(0, 1 - h * h))
    const p = vec(cos(a) * r, h, -sin(a) * r)
    return inside ? p.multiplyScalar(Math.cbrt(this.rnd())) : p
  }
  private spawn(
    kind: number,
    p: V,
    v: V,
    life: number,
    size: number,
    col: C,
    drag = 0,
    gravity = 0,
    goal = 0,
    pull = 0,
    swirl = 0,
    flutter = 0,
  ) {
    if (this.particles.length >= 4200) return
    this.particles.push({
      p,
      v,
      age: 0,
      life,
      size,
      col,
      drag,
      gravity,
      goal,
      pull,
      swirl,
      flutter,
      kind,
      seed: this.rnd(),
      spin: (this.rnd() - 0.5) * 14,
      axis: this.sphere(),
    })
  }
  private amount(index: number, rate: number) {
    const total = this.emit[index] + dt * rate,
      n = Math.floor(total)
    this.emit[index] = total - n
    return n
  }
  private step(s: Stage, t: number) {
    const { target, front, side, aim, launch, burstAt } = s
    const crossed = (time: number) => this.tick === Math.ceil(time * 60 - 1e-6)
    const rnd = () => this.rnd(),
      range = (a: number, b: number) => this.range(a, b)
    const sample = s.host.at(max(0, t - 2 * dt))
    const point = s.tip(sample),
      arrow = sample.marks.m_ArrowDir ?? aim
    const heart = add(target, up, 2.3),
      ring = add(target, up, 5.6)
    const goals = [point, heart, ring]
    for (let i = 0; i < 6; i++) {
      if (!crossed(petalTime(i))) continue
      for (let n = 0; n < 16; n++) {
        const d = this.sphere()
        d.addScaledVector(arrow, -min(0, d.dot(arrow)) * 1.6)
        this.spawn(
          n % 3 ? shard : dot,
          add(point, d, 0.1),
          d.normalize().multiplyScalar(range(1.2, 3.6)),
          range(0.35, 0.7),
          range(0.02, 0.05),
          light(n % 2 ? white : blush, 1.2),
          3.5,
        )
      }
    }
    if (crossed(full)) {
      for (let n = 0; n < 60; n++) {
        const d = this.sphere()
        this.spawn(
          n % 2 ? shard : dot,
          add(point, d, 0.15),
          scale(d, range(2, 6)),
          range(0.4, 0.9),
          range(0.025, 0.06),
          light(n % 3 ? blush : white, 1.3),
          4,
        )
      }
    }
    if (crossed(release)) {
      for (let n = 0; n < 150; n++) {
        const d = this.sphere()
        this.spawn(
          n % 3 ? dot : shard,
          add(burstAt, d, range(0.1, 0.5)),
          linear(d, range(1.5, 7), aim, 3),
          range(0.4, 1),
          range(0.02, 0.06),
          light(n % 2 ? blush : warm, range(1.2, 2.4)),
          3.5,
        )
      }
      for (let n = 0; n < 110; n++) {
        const d = add(aim, this.sphere(true), 0.55).normalize()
        const kind = n % 3 === 0 ? dot : n % 3 === 1 ? shard : flake
        this.spawn(
          kind,
          add(launch, d, range(0, 0.6)),
          scale(d, range(5, 22)),
          range(0.35, 0.9),
          kind === flake ? range(0.06, 0.14) : range(0.03, 0.07),
          kind === flake ? solid(blush, 0.85) : light(n % 2 ? blush : white, 1.3),
          2.6,
          kind === flake ? 2 : 0,
        )
      }
    }
    if (t >= release && t <= land) {
      const k = s.flight(t - dt)
      const head = s.path(k),
        velocity = s.direction(k).multiplyScalar(target.distanceTo(launch) / (land - release))
      for (let n = this.amount(1, 150); n > 0; n--) {
        const d = this.sphere(true)
        this.spawn(
          rnd() < 0.8 ? flake : dot,
          add(head, d, 0.35),
          linear(velocity, 0.18, d, 1.6),
          range(0.8, 1.7),
          range(0.09, 0.24),
          solid(rnd() < 0.5 ? blush : rose, 0.85, 1.1),
          1.6,
          1.6,
          0,
          0,
          0,
          3,
        )
      }
    }
    if (crossed(land)) {
      for (let n = 0; n < 220; n++) {
        const d = orbit(side, front, rnd() * tau)
          .multiplyScalar(range(0.3, 1))
          .addScaledVector(up, range(0.25, 1.3))
        const kind = n % 4 === 0 ? dot : n % 4 === 1 ? flake : shard
        this.spawn(
          kind,
          add(target, up, 0.3).addScaledVector(d, 0.4),
          d.normalize().multiplyScalar(range(4, 17)),
          range(0.5, 1.2),
          kind === flake ? range(0.08, 0.2) : range(0.04, 0.1),
          kind === flake ? solid(rose, 0.85) : light(n % 2 ? blush : white, 1.3),
          2.2,
          5,
        )
      }
    }
    if (crossed(burst)) {
      const count = s.host.params.burstMotes ?? 900
      for (let n = 0; n < count; n++) {
        const a = rnd() * tau,
          e = range(0.04, 1.25)
        const d = orbit(side, front, a).multiplyScalar(cos(e)).addScaledVector(up, sin(e))
        const kind = n % 5 === 0 ? dot : n % 5 === 1 ? shard : flake
        const speed = range(6, 34)
        this.spawn(
          kind,
          add(target, up, 2).addScaledVector(d, range(0.5, 2.5)),
          scale(d, speed),
          range(1, 2.3),
          kind === flake ? range(0.14, 0.42) : range(0.05, 0.14),
          kind === flake ? solid(n % 2 ? rose : blush, 0.9) : light(n % 3 ? rose : white, 1.1),
          kind === flake ? 2.4 : 1.6,
          kind === flake ? 3 : 4,
          0,
          0,
          0,
          kind === flake ? 5 : 0,
        )
      }
    }

    if (t > draw && t < release) {
      for (let n = this.amount(0, 40 + 38 * openCount(t)); n > 0; n--) {
        const d = this.sphere()
        d.addScaledVector(arrow, -max(0, d.dot(arrow)) * 1.5).normalize()
        this.spawn(
          dot,
          add(point, d, range(1.6, 3.4)),
          scale(cross(d, up), 1.5),
          range(0.5, 0.9),
          range(0.018, 0.04),
          light(rnd() < 0.4 ? white : blush, 1.2),
          1.2,
          0,
          0,
          16,
          3,
        )
      }
    }
    if (t > gather - 0.2 && t < burst - 0.1) {
      for (let n = this.amount(2, 150 * smooth(gather - 0.2, gather + 0.5, t)); n > 0; n--) {
        const p = add(target, orbit(side, front, rnd() * tau), range(7, 17)).addScaledVector(
          up,
          range(0.1, 1.6),
        )
        const leaf = rnd() < 0.35
        this.spawn(
          leaf ? flake : dot,
          p,
          vec(),
          range(0.9, 1.5),
          leaf ? range(0.08, 0.18) : range(0.03, 0.07),
          leaf ? solid(rose, 0.8) : light(rnd() < 0.3 ? white : blush, 1.2),
          0.9,
          0,
          1,
          26,
          9,
        )
      }
    }
    if (t > drop - 0.3 && t < burst) {
      for (let n = this.amount(3, 170); n > 0; n--) {
        const round = orbit(side, front, rnd() * tau)
        const p = add(target, round, range(1.8, 5.5)).addScaledVector(up, range(0.2, 3))
        this.spawn(
          dot,
          p,
          linear(cross(up, round), 7, up, 2),
          range(0.8, 1.3),
          range(0.03, 0.06),
          light(rnd() < 0.35 ? white : rose, 1.25),
          0.8,
          0,
          2,
          14,
          16,
        )
      }
    }
    if (t > burst + 0.3 && t < fade + 0.5) {
      for (let n = this.amount(0, 110); n > 0; n--) {
        const p = add(target, orbit(side, front, rnd() * tau), sqrt(rnd()) * 16).addScaledVector(
          up,
          range(4, 13),
        )
        this.spawn(
          flake,
          p,
          vec(range(-1, 1), -1.5, range(-1, 1)),
          range(1.4, 2.6),
          range(0.1, 0.46),
          solid(rnd() < 0.3 ? deep : rnd() < 0.5 ? blush : rose, 0.9, range(0.45, 1.5)),
          1.2,
          2.2,
          0,
          0,
          0,
          5,
        )
      }
    }
    if (t >= land && t < fade + 0.3) {
      const open = t >= burst
      const rate = 60 + 90 * smooth(drop, burst, t) + (open ? 60 + 190 * exp(-(t - burst) * 0.9) : 0)
      for (let n = this.amount(4, rate); n > 0; n--) {
        const p = add(target, orbit(side, front, rnd() * tau), sqrt(rnd()) * (open ? 15 : 6)).addScaledVector(
          up,
          range(0.1, open ? 5 : 2.5),
        )
        const pick = rnd()
        this.spawn(
          dot,
          p,
          vec(range(-0.7, 0.7), range(1.2, 4.6), range(-0.7, 0.7)),
          range(1.2, 2.6),
          rnd() > 0.9 ? range(0.09, 0.17) : range(0.02, 0.06),
          light(pick < 0.35 ? warm : pick < 0.65 ? blush : rose, range(0.7, 2.6)),
          0.5,
          -0.8,
          0,
          0,
          0,
          3.5,
        )
      }
      if (open) {
        const eye = sample.marks.m_Eye ?? add(sample.hero, front, -7).addScaledVector(up, 3)
        const view = sample.marks.m_CamF ?? sub(heart, eye).normalize()
        const r = cross(up, view).normalize(),
          u = cross(view, r)
        for (let n = this.amount(5, 16); n > 0; n--) {
          const p = add(eye, view, range(2.5, 7))
            .addScaledVector(r, range(-3.5, 3.5))
            .addScaledVector(u, range(0.6, 2.4))
          this.spawn(
            flake,
            p,
            vec(range(-1, 1), -1.2, range(-1, 1)),
            range(1.2, 2),
            range(0.06, 0.13),
            solid(rnd() < 0.5 ? deep : magenta, 0.92, range(0.5, 1.3)),
            1.2,
            1.8,
            0,
            0,
            0,
            5,
          )
        }
      }
    }
    const all = this.particles,
      to = vec()
    for (let i = 0; i < all.length; i++) {
      const m = all[i]
      m.age += dt
      let dead = m.age >= m.life
      if (!dead && (m.pull || m.swirl)) {
        to.copy(goals[m.goal]).sub(m.p)
        const d = to.length()
        if (m.pull > 0 && d < 0.22) dead = true
        else {
          to.divideScalar(max(d, 0.0001))
          m.v.addScaledVector(to, m.pull * dt)
          m.v.x -= to.z * m.swirl * dt
          m.v.z += to.x * m.swirl * dt
        }
      }
      if (dead) {
        all[i] = all[all.length - 1]
        all.pop()
        i--
        continue
      }
      m.v.y -= m.gravity * dt
      if (m.flutter) {
        const a = m.age * (3.1 + m.seed * 2.3) + m.seed * 40
        m.v.x += sin(a) * m.flutter * dt
        m.v.y += sin(a * 1.31 + 1.7) * 0.35 * m.flutter * dt
        m.v.z -= cos(a * 0.83) * m.flutter * dt
      }
      m.v.divideScalar(1 + m.drag * dt)
      m.p.addScaledVector(m.v, dt)
    }
  }

  draw(s: Stage) {
    const { t, glow, view } = s
    if (t < draw || t >= 11.8) return
    const target = Math.floor(t * 60 + 0.0001)
    const block = Math.floor(target / 30)
    if (target < this.tick || (this.tick < block * 30 && this.checkpoints[block])) {
      const snapshot = this.checkpoints[block]
      this.tick = snapshot ? block * 30 : 0
      this.rng = snapshot?.rng ?? seed
      this.emit = snapshot?.emit.slice() ?? new Array<number>(rates).fill(0)
      this.particles = snapshot?.particles.map(copy) ?? []
    }
    while (this.tick < target) {
      this.tick++
      this.step(s, this.tick / 60)
      if (this.tick % 30 === 0 && !this.checkpoints[this.tick / 30]) {
        this.checkpoints[this.tick / 30] = {
          rng: this.rng,
          emit: this.emit.slice(),
          particles: this.particles.map(copy),
        }
      }
    }
    const partial = max(0, t - target / 60)
    for (const m of this.particles) {
      const age = m.age + partial,
        k = age / m.life
      const fade = sat(k * 8) * sat((1 - k) * 3.2)
      const c = solid(m.col, m.col[3] * fade, fade)
      const p = add(m.p, m.v, partial)
      if (m.kind === dot) {
        const sv = add(m.v, view, -m.v.dot(view)),
          speed = sv.length()
        const along = speed > 0.05 ? sv.divideScalar(speed) : s.right
        const across = cross(along, view)
        const len = m.size * (1 + min(speed * 0.09, 7))
        glow.quad(p, scale(along, len), scale(across, m.size), 0, m.seed, [2.2, 0.45, 1.5, 0], c)
      } else {
        const angle = m.spin * age + m.seed * 6.283
        const a = cross(m.axis, abs(m.axis.y) < 0.9 ? up : right).normalize(),
          b = cross(m.axis, a)
        const size = m.size * (0.4 + 0.6 * sat(k * 10) * sat((1 - k) * 2.5))
        const r = orbit(a, b, angle).multiplyScalar(size * (m.kind === shard ? 0.5 : 0.62))
        const u = linear(m.axis, 0.82, linear(b, cos(angle), a, -sin(angle)), 0.57)
          .normalize()
          .multiplyScalar(size)
        glow.quad(p, r, u, m.kind, m.seed, [0, 0, 0, 0], c)
      }
    }
  }

  dispose() {
    this.checkpoints.length = this.particles.length = 0
  }
}

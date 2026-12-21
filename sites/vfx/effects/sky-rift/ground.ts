import type * as T from 'three/webgpu'
import type { Cards } from './batch.ts'
import type { Host } from '../../stage/cast.ts'
import type { Layer } from './shared.ts'
import { crust } from './crust.ts'
import { Kind, groundRight, groundUp, tau, airDrag, sphere, curve, alpha } from './motion.ts'
import type { lightState } from './motion.ts'
import { Stage, V, up, clamp, random } from './timeline.ts'
import type { Meteor, Moment, Trace } from './timeline.ts'

function hash(k: number) {
  const n = (Math.imul(k, 747796405) + 2891336453) >>> 0
  return (Math.imul(n ^ (n >>> 16), 2246822519) & 65535) / 65536
}

interface Strike {
  point: T.Vector3
  time: number
  size: number
  scale: number
  radius: number
  big: boolean
  seed: number
  index: number
  floor: boolean
  scar: boolean
  spark: boolean
}

function impacts(meteors: Meteor[], baseY: number, impactSize: number) {
  const events: Strike[] = meteors.map((m, i) => {
    const big = m.kind > 0,
      scale = impactSize * (m.kind === 2 ? 1.8 : 1),
      size = scale * (big ? 2 : 1)
    return {
      point: m.to,
      time: m.landClock ?? m.start + m.fly,
      size,
      scale,
      radius: size * 3.2,
      big,
      seed: m.seed,
      index: i,
      floor: m.to.y - baseY < 1.2,
      scar: false,
      spark: false,
    }
  })
  events.sort((a, b) => a.time - b.time || b.index - a.index)
  let lastSpark = -1,
    serial = 0
  for (const hit of events) {
    if (!hit.floor) continue
    meteors[hit.index]!.strikeId = ++serial
    hit.index = serial
    hit.scar = !events.some(
      e => e.scar && hit.time - e.time < 0.35 && e.point.distanceTo(hit.point) < hit.size * 1.9 * 0.4,
    )
    if (hit.scar && hit.time - lastSpark >= 0.06) {
      lastSpark = hit.time
      hit.spark = true
    }
  }
  return events
}

export function landings(
  layer: Layer,
  h: Host,
  trace: Trace,
  added: Cards,
  smoke: Cards,
  impact: Cards,
  scars: Cards,
  lighting: ReturnType<typeof lightState>,
) {
  const events = impacts(trace.meteors, trace.baseY, trace.impactSize)
  const p = new V(),
    v = new V(),
    axis = new V(),
    center = new V(),
    toward = new V(),
    source = new V()
  const bed = crust(layer, h, scars, events)

  function hot(e: Strike, age: number) {
    const { point, size, scale, big } = e
    const u = age / (big ? 0.16 : 0.12)
    if (u < 1) {
      const w = 5.5 * size * curve(u, 0.4, 0.25, 1, 0.3)
      added.billboard(
        p.copy(point).addScaledVector(up, 0.4 * scale),
        w,
        w,
        0,
        Kind.Star,
        clamp(2 - 2 * u),
        3.4,
      )
    }
    const g = age / (big ? 0.4 : 0.2)
    if (g < 1) {
      added.billboard(
        p.copy(point).addScaledVector(up, 0.3 * scale),
        3.6 * size,
        3.6 * size,
        0,
        Kind.Ice,
        0.8 * (1 - g),
      )
      added.billboard(
        p.copy(point).addScaledVector(up, 4 * size),
        0.7 * size * (1 - 0.9 * g),
        9 * size * curve(g, 0.5, 0.3, 1, 1.2),
        0,
        Kind.Column,
        1 - g,
      )
    }
    const r = age / (big ? 0.72 : 0.36)
    if (r < 1) {
      const w = 7 * size * (0.15 + 0.85 * r)
      added.plane(
        p.copy(point).addScaledVector(up, 0.08 * scale),
        groundRight,
        groundUp,
        w,
        w,
        0,
        Kind.Shock,
        1 - r,
      )
    }
    if (big && age > 0.06 && age < 0.66) {
      const q = (age - 0.06) / 0.6,
        w = 20 * scale * (0.2 + 0.8 * q)
      added.plane(
        p.copy(point).addScaledVector(up, 0.1 * scale),
        groundRight,
        groundUp,
        w,
        w,
        0,
        Kind.Shock,
        0.7 * (1 - q),
      )
    }
    const flash = age / (big ? 0.45 : 0.28)
    if (flash < 1) lighting.lamp(point, big ? 22 : 11, (big ? 20 : 9) * curve(flash, 1, 0.3, 0.5, 0))
  }

  function jet(e: Strike, age: number, scar = false) {
    const size = scar ? clamp(e.size * 1.9 * 0.45, 0.6, 4) : e.size
    const rng = random(((e.seed * 1e5) | 0) + (scar ? 533 : 0))
    const total = scar ? 9 : e.big ? 70 : 26
    const drag = scar ? 1.5 : 0.6,
      gravity = scar ? 12.753 : 17.658
    const reach = airDrag(age, drag),
      drop = ((age - reach) * gravity) / drag
    if (scar) source.copy(e.point).setY(0.08)
    else source.copy(e.point).addScaledVector(up, 0.1 * e.scale)
    for (let j = 0; j < total; j++) {
      const u = age / (scar ? 0.25 + 0.35 * rng() : 0.4 + 0.5 * rng())
      const w = size * (scar ? 0.04 + 0.05 * rng() : 0.05 + 0.07 * rng())
      const speed = size * (scar ? 4 + 7 * rng() : 6 + 9 * rng())
      const a = rng() * tau,
        r = Math.sqrt(rng()),
        sin = Math.sin(a),
        cos = Math.cos(a)
      if (u >= 1) continue
      const tilt = r * (scar ? 0.781286 : 0.900404)
      axis.set(cos * tilt, 1, sin * tilt).normalize()
      const radius = r * size * (scar ? 0.35 : 0.3)
      p.set(radius * cos, -drop * e.scale, radius * sin)
        .add(source)
        .addScaledVector(axis, speed * reach)
      v.copy(axis)
        .multiplyScalar(speed * Math.exp(-age * drag))
        .addScaledVector(up, -gravity * reach * e.scale)
      const length = (scar ? 2.2 : 1.5) * w + (scar ? 0.04 : 0.05) * v.length()
      added.line(
        p,
        v.normalize(),
        length,
        w,
        scar ? Kind.ScarSpark : Kind.Spark,
        scar ? clamp(2 - 2 * u) : alpha(u, 1, 0.6, 0.9, 0),
        -0.35,
      )
    }
    if (scar && age < 0.2) {
      const q = age / 0.2,
        w = 3.2 * size * curve(q, 0.4, 0.3, 1, 1.2)
      added.plane(source, groundRight, groundUp, w, w, 0, Kind.Ice, 0.55 * (1 - q))
    }
  }

  function haze(e: Strike, age: number) {
    const rng = random(((e.seed * 1e5) | 0) + 7933)
    const reach = airDrag(age, 1.5)
    for (let j = 0; j < (e.big ? 14 : 7); j++) {
      const u = age / (0.8 + 0.7 * rng()),
        w = (2.2 + 1.4 * rng()) * e.size
      sphere(axis, rng(), tau * rng())
      const radius = e.size * (0.8 * Math.cbrt(rng()) + (1 + 2.2 * rng()) * reach)
      const angle = tau * rng() + (((rng() - 0.5) * Math.PI) / 3) * age
      if (u >= 1) continue
      p.copy(e.point)
        .addScaledVector(up, 0.5 * e.size)
        .addScaledVector(axis, radius)
      const d = w * curve(u, 0.5, 0.3, 0.9, 1.3)
      const a = u < 0.12 ? (0.5 * u) / 0.12 : u < 0.5 ? 0.5 - (0.2 * (u - 0.12)) / 0.38 : 0.6 * (1 - u)
      smoke.billboard(p, d, d, angle, Kind.Dust, a)
    }
    for (let j = 0; j < (e.big ? 40 : 14); j++) {
      const u = age / (0.7 + 0.9 * rng()),
        w = (0.04 + 0.06 * rng()) * e.scale
      sphere(axis, rng(), tau * rng())
      const radius = e.size * 1.2 * Math.cbrt(rng()) + (0.5 + (3 * e.size - 0.5) * rng()) * age
      const phase = rng() * tau
      if (u >= 1) continue
      p.copy(e.point)
        .addScaledVector(axis, radius)
        .addScaledVector(up, 0.8 * age)
      p.x += Math.sin(phase + age * 4.4) * 0.6 * age
      p.z += Math.cos(phase + age * 3.1) * 0.6 * age
      added.billboard(p, w * (1 - u), w * (1 - u), 0, Kind.Ice, alpha(u, 1, 0.6, 0.7, 0))
    }
  }

  function forward(e: Strike, age: number, eye: T.Vector3, serial: number) {
    const r = e.radius,
      u = age / 0.54,
      fade = 1 - u,
      flash = Math.exp(-8.4 * u)
    const size = Math.min(r * 0.56, 3.2) * (0.51 + 0.49 * flash)
    center.copy(e.point).setY(trace.baseY)
    const dist = toward.copy(eye).sub(center).length()
    center.addScaledVector(toward.normalize(), Math.min(0.23, dist * 0.016))
    impact.billboard(center, 2 * size, 2 * size, 0, 0, flash * fade * 3.7)
    for (let j = 0; j < 14; j++) {
      const id = ((serial * 17) % 971) + j * 37,
        h = hash(id),
        g = hash(id + 1),
        b = hash(id + 2)
      const a = j * 2.4 + g * 0.71
      axis.set(Math.cos(a), 1.25 + g * 2, -Math.sin(a)).normalize()
      const extent = r * (0.26 + 0.83 * b)
      const length = extent * 0.17 * (1 - 0.72 * u)
      p.copy(center)
        .addScaledVector(axis, extent * u * (1.68 - 0.68 * u))
        .addScaledVector(up, -0.41 * u * u)
      impact.line(p, axis, length, 0.084 + 0.11 * h, 1, 1.15 * (1.1 + g * 5.3) * fade * fade, 0.5)
    }
  }

  return (m: Moment) => {
    bed(m.clock)
    if (m.stage < Stage.Rain) return
    for (const e of events) {
      const time = m.clock - e.time
      if (time < -0.00001) continue
      const age = Math.max(0, time) + trace.step
      if (age < 0.75) hot(e, age)
      if (age < 0.9) jet(e, age)
      if (age < 1.6) haze(e, age)
      if (!e.floor) continue
      if (time < 0.54) forward(e, Math.max(0, time), m.f.camera.position, e.index)
      if (e.scar) {
        if (e.spark && age < 0.6) jet(e, age, true)
        const life = e.big ? 6.3 : 4.5
        if (age <= life) {
          const w = 3.8 * e.size
          p.copy(e.point).setY(0.03)
          scars.plane(p, groundRight, groundUp, w, w, e.seed * tau, age, life, e.seed % 1)
        }
      }
    }
  }
}

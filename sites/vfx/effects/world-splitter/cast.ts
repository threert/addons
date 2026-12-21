import * as T from 'three/webgpu'
import type { Host, Sample } from '../../stage/cast.ts'
import { hit, eruption } from './geometry.ts'
import { basis, up, type Basis } from './sheets.ts'

export const clamp = T.MathUtils.clamp
export const lerp = T.MathUtils.lerp
export const rad = Math.PI / 180
export const swing = 4.54
export function smooth(a: number, b: number, t: number) {
  const u = clamp((t - a) / (b - a), 0, 1)
  return u * u * (3 - 2 * u)
}
export function bell(t: number, c: number, w: number) {
  const u = (t - c) / w
  return Math.exp(-u * u)
}
export function shifted(p: T.Vector3, v: T.Vector3, d: number) {
  return p.clone().addScaledVector(v, d)
}
export function grip(sample: Sample) {
  const { bones, marks } = sample
  if (marks.grip) return marks.grip
  if (bones.RightHand && bones.RightForeArm) {
    return shifted(bones.RightHand, bones.RightHand.clone().sub(bones.RightForeArm).normalize(), 0.059)
  }
  return bones.RightHand ?? shifted(sample.hero, up, 1.2)
}

export function castBasis(h: Host) {
  const seed = h.at(0.35)
  const front = (seed.marks.front ?? seed.forward).clone().setY(0).normalize()
  const frame = basis(front)
  const side = frame[0]
  const base = seed.marks.base ?? seed.hero.clone().setY(0)
  const start = shifted(base, front, 1.2)
  const V = (x: number, y: number, z: number) =>
    new T.Vector3(0, y, 0).addScaledVector(side, x).addScaledVector(front, z)
  const B = (x: number, y: number, z: number) => V(x, y, z).add(base)
  const colossus = h.at(6.5).marks.colossus
  const extent = h.at(6.5).marks.extent
  const length = extent?.x || 620
  const height = extent?.y ?? 0
  const clockShift = (seed.marks.clock?.x ?? seed.t) - seed.t
  const sample = (t: number) => h.at(Math.max(0, t - clockShift))
  const clock = (f: Sample) => {
    const tick = f.marks.clock?.x
    return tick !== undefined && tick < 9.36 && f.t < 9.36 - clockShift ? tick : f.t + clockShift
  }
  return { V, B, frame, front, side, base, start, length, height, colossus, sample, clock }
}
export type Cast = ReturnType<typeof castBasis>

export function swordBasis(t: number, c: Cast): Basis {
  const theta =
    rad *
    (t < 3.7
      ? 0
      : t < 4.32
        ? -7 * smooth(3.7, 4.32, t)
        : t < swing
          ? lerp(-7, -35, smooth(4.32, swing, t))
          : t < hit
            ? lerp(-35, 125, ((t - swing) / (hit - swing)) ** 1.7)
            : lerp(125, 150, smooth(7.86, 8.72, t)))
  const dir = c.V(0, Math.cos(theta), Math.sin(theta))
  const normal = c.V(0, -Math.sin(theta), Math.cos(theta))
  const turn = rad * lerp(-31 * (1 - smooth(1.43, 1.87, t)), 90, smooth(3.7, 4.4, t))
  const z = normal.multiplyScalar(Math.cos(turn)).addScaledVector(c.side, Math.sin(turn))
  return basis(z, dir)
}

// The cast sizes its folded sheets from the authored dolly before shake and lens handoff.
// Keep this frame stable when the viewer orbits the action.
export function shot(t: number, f: Sample, c: Cast) {
  const s = (a: number, b: number) => smooth(a, b, t)
  const pulse = (center: number, w: number) => bell(t, center, w)
  const pull = s(1.43, 1.87),
    lock = s(3.53, 4.32)
  const dist = 3.02 + 14.79 * pull + 2.1 * s(1.9, 3.48) - 13.31 * lock
  let fov = 43 + 9 * pull - 5 * lock + 3.6 * pulse(1.8, 0.102) + 2.8 * pulse(2.84, 0.09)
  const axis = shifted(c.front, c.side, -0.76 * (1 - pull)).normalize()
  const g = grip(f)
  const focus = shifted(f.hero, up, 0.48).lerp(g, s(0.11, 0.56) * (1 - lock))
  const pos = shifted(focus, axis, -dist).addScaledVector(up, lerp(0.24, -0.64, pull))
  pos.y = Math.max(pos.y, c.base.y + 0.38)
  const offset = lerp(0.19 + 0.22 * s(0.15, 0.74), 0.658, pull) - 0.385 * lock
  const elevation = Math.atan2(focus.y - pos.y, dist) + Math.atan(offset * Math.tan(0.5 * fov * rad))
  const view = shifted(axis, up, Math.tan(elevation)).normalize()
  const down = s(4.44, 4.88),
    travel = s(hit, 5.56)
  const kick = pulse(hit + 0.07, 0.12) + 1.12 * pulse(eruption + 0.12, 0.149)
  const chase = c.V(2.1 + 0.78 * travel, 2.52 + 3.53 * travel, -9.8 - 3.6 * travel - 1.56 * kick).add(f.hero)
  const toward = c.V(0, 2.62 + 3.3 * travel, 14 + 40 * travel).add(f.hero)
  pos.lerp(chase, down)
  const delta = toward.sub(chase).normalize()
  const angle = view.angleTo(delta)
  if (angle > 1e-6) {
    view
      .multiplyScalar(Math.sin((1 - down) * angle))
      .addScaledVector(delta, Math.sin(down * angle))
      .normalize()
  }
  fov = lerp(fov, 56 + 6 * kick + 2 * travel - 6.7 * (s(5.62, 6.64) - s(6.64, 6.84)), down)
  fov +=
    -3.3 * pulse(3.843, 0.123) +
    4.3 * pulse(4.065, 0.097) -
    3.8 * pulse(4.521, 0.117) +
    3.4 * pulse(hit + 0.042, 0.076) -
    2.8 * pulse(eruption - 0.118, 0.128) +
    3.1 * pulse(eruption + 0.07, 0.091)
  if (t >= 7.25 && f.marks.view) pos.copy(f.marks.view)
  const size = Math.max(1, 2 * g.clone().sub(pos).dot(view) * Math.tan(0.5 * fov * rad))
  return { pos, view, face: basis(view), size, fov }
}

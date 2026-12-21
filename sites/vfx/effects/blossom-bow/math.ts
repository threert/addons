import * as T from 'three/webgpu'

export const form = 0.15,
  nock = 0.82,
  draw = 1,
  full = 3.1,
  release = 3.5,
  land = 5.1,
  gather = 5.9,
  drop = 7.2,
  burst = 8.5,
  fade = 10.35,
  gone = 11.5
export const petalTime = (n: number) => 1.2 + 0.32 * n
export const openCount = (t: number) => Math.max(0, Math.min(6, Math.floor((t - 1.2 + 1e-8) / 0.32) + 1))
export const rad = Math.PI / 180,
  tau = Math.PI * 2
export const { sin, cos, exp, abs, max, min, pow, sqrt } = Math
export const sat = (x: number) => min(1, max(0, x))
export const mix = (a: number, b: number, t: number) => a + (b - a) * t
export const frac = (x: number) => x - Math.floor(x)
export function smooth(a: number, b: number, t: number) {
  const k = sat((t - a) / (b - a))
  return k * k * (3 - 2 * k)
}
export function bump(u: number, c: number, w: number) {
  const x = (u - c) / w
  return exp(-x * x)
}
export const spring = (k: number, bounce = 1) => (k <= 0 ? 0 : 1 - exp(-5.2 * k) * cos(8.5 * k * bounce))

const f = Math.fround
export function hash(i: number, salt: number) {
  const u = f(i * f(12.9898) + salt * f(78.233))
  const x = f(sin(u)) * f(43758.5453)
  return f(x - Math.floor(f(x)))
}

export type V = T.Vector3
export const vec = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z)
export const up = vec(0, 1),
  right = vec(1)
export const scale = (v: V, s: number) => v.clone().multiplyScalar(s)
export const sub = (a: V, b: V) => a.clone().sub(b)
export const add = (a: V, b: V, s = 1) => a.clone().addScaledVector(b, s)
export const linear = (a: V, x: number, b: V, y: number) => scale(a, x).addScaledVector(b, y)
export const lerp = (a: V, b: V, t: number) => a.clone().lerp(b, t)
export const orbit = (a: V, b: V, t: number) => linear(a, cos(t), b, sin(t))
export const cross = (a: V, b: V) => vec().crossVectors(b, a)
export const rotate = (v: V, axis: V, degrees: number) => v.clone().applyAxisAngle(axis, -degrees * rad)
export function facing(p: V, tangent: V, eye: V, w: number) {
  const side = cross(tangent, sub(eye, p))
  const m = side.length()
  return m > 0.00001 ? side.multiplyScalar(w / m) : vec(0, w)
}

export type C = readonly [number, number, number, number]
export const white: C = [1, 0.86, 0.93, 1],
  blush: C = [1, 0.5, 0.76, 1],
  rose: C = [1, 0.22, 0.56, 1],
  magenta: C = [0.86, 0.06, 0.42, 1],
  deep: C = [0.34, 0.015, 0.17, 1],
  warm: C = [1, 0.9, 0.78, 1]
export const light = (c: C, k = 1): C => [c[0] * k, c[1] * k, c[2] * k, 0]
export const solid = (c: C, a: number, k = 1): C => [c[0] * k, c[1] * k, c[2] * k, a]
export const tint = (c: C, d: C, t: number): C => [
  mix(c[0], d[0], t),
  mix(c[1], d[1], t),
  mix(c[2], d[2], t),
  mix(c[3], d[3], t),
]

// Cubic interpolation of four angles from the root along the midrib.
export class Pose {
  a0: number
  a1: number
  a2: number
  a3: number
  helix: number
  twist: number
  cup: number
  length: number
  width: number
  constructor(
    a0: number,
    a1: number,
    a2: number,
    a3: number,
    helix: number,
    twist = 0,
    cup = 0.25,
    length = 1,
    width = 1,
  ) {
    this.a0 = a0
    this.a1 = a1
    this.a2 = a2
    this.a3 = a3
    this.helix = helix
    this.twist = twist
    this.cup = cup
    this.length = length
    this.width = width
  }
  mix(to: Pose, k: number) {
    return new Pose(
      mix(this.a0, to.a0, k),
      mix(this.a1, to.a1, k),
      mix(this.a2, to.a2, k),
      mix(this.a3, to.a3, k),
      mix(this.helix, to.helix, k),
      mix(this.twist, to.twist, k),
      mix(this.cup, to.cup, k),
      mix(this.length, to.length, k),
      mix(this.width, to.width, k),
    )
  }
  unfurl(to: Pose, age: number, duration: number, lag: number) {
    const root = spring(age / duration, 0.82),
      body = spring((age - lag * 0.4) / duration, 0.84),
      end = spring((age - lag) / duration, 0.93)
    const p = this.mix(to, sat(body))
    p.a0 = mix(this.a0, to.a0, root)
    p.a1 = mix(this.a1, to.a1, body)
    p.a2 = mix(this.a2, to.a2, (body + end) * 0.5)
    p.a3 = mix(this.a3, to.a3, end)
    p.length = mix(this.length, to.length, sat(root))
    return p
  }
  angle(v: number) {
    const x = sat(v) * 3,
      s = min(2, Math.floor(x)),
      u = x - s
    const a = s === 0 ? 2 * this.a0 - this.a1 : s === 1 ? this.a0 : this.a1
    const b = s === 0 ? this.a0 : s === 1 ? this.a1 : this.a2
    const c = s === 0 ? this.a1 : s === 1 ? this.a2 : this.a3
    const d = s === 0 ? this.a2 : s === 1 ? this.a3 : 2 * this.a3 - this.a2
    return 0.5 * (2 * b + u * (c - a + u * (2 * a - 5 * b + 4 * c - d + u * (-a + 3 * b - 3 * c + d))))
  }
}

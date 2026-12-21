import * as T from 'three/webgpu'
import { cyan, pure, white, type Kind, type Layers, type RGB } from './layers.ts'
import { V, mix, rad, rand, sat, tau } from './motion.ts'

type Range = number | [number, number]
type Curve = readonly number[]
interface Emitter {
  kind: Kind
  life: Range
  size: Range
  alpha: Curve
  grow?: Curve
  gain?: number
  delay?: number
  rate?: number
  count?: number
  sphere?: number
  circle?: number
  thickness?: number
  speed?: Range
  drag?: number
  gravity?: number
  cone?: number
  height?: number
  depth?: number
  growY?: Curve
  custom?: Curve
  stretch?: [number, number]
  angle?: Range
  spin?: Range
  tumble?: number
  tilt?: RGB
  orbit?: boolean
  noise?: boolean
  color?: RGB | 'ice'
}
interface Particle {
  emitter: Emitter
  born: number
  life: number
  size: number
  a: number
  w: number
  tiltX: number
  tiltY: number
  spinX: number
  spinY: number
  radius: number
  speed: number
  axis: T.Vector3
  tint: RGB
}

const slope = (curve: Curve, i: number) => (curve[i + 3] - curve[i + 1]) / (curve[i + 2] - curve[i])
export function curve(knots: Curve, t: number, smooth = false): number {
  if (t <= knots[0]) return knots[1]
  for (let i = 0; i < knots.length - 2; i += 2) {
    if (t > knots[i + 2]) continue
    const dt = knots[i + 2] - knots[i],
      x = (t - knots[i]) / dt
    const a = knots[i + 1],
      b = knots[i + 3]
    if (!smooth || knots.length === 4) return mix(a, b, x)
    const s = slope(knots, i)
    const sa = i > 0 ? (s + slope(knots, i - 2)) * 0.5 : s
    const sb = i + 4 < knots.length ? (s + slope(knots, i + 2)) * 0.5 : s
    return mix(a, b, x * x * (3 - 2 * x)) + x * (1 - x) * dt * ((1 - x) * sa - x * sb)
  }
  return knots[knots.length - 1]
}

const axisZ = new V(0, 0, 1),
  axisY = new V(0, 1, 0)
const velocity = new V(),
  inverse = new T.Quaternion()
const pos = new V(),
  q = new T.Quaternion(),
  temp = new T.Quaternion(),
  rotation = new T.Euler()

export class System {
  private particles: Particle[] = []
  private end = 0
  constructor(seed: number, emitters: Emitter[], duration = 0) {
    const random = rand(seed)
    const roll = (v: Range | undefined) =>
      v === undefined ? 0 : typeof v === 'number' ? v : mix(v[0], v[1], random())
    for (const e of emitters) {
      const delay = e.delay ?? 0
      const count = e.rate ? Math.floor((duration - delay) * e.rate) : (e.count ?? 1)
      for (let i = 0; i < count; i++) {
        const born = delay + (e.rate ? (i + 1) / e.rate : 0)
        const life = roll(e.life)
        const phase = tau * random()
        const y = random() * 2 - 1,
          r = Math.sqrt(1 - y * y)
        const axis = e.circle
          ? new V(Math.cos(phase), Math.sin(phase), 0)
          : new V(Math.cos(phase) * r, y, Math.sin(phase) * r)
        if (e.cone) {
          const angle = e.cone * rad * Math.sqrt(random())
          axis.set(Math.cos(phase) * Math.sin(angle), Math.cos(angle), Math.sin(phase) * Math.sin(angle))
        }
        const inner = 1 - (e.thickness ?? 1)
        const radius = e.circle
          ? e.circle * Math.sqrt(mix(inner * inner, 1, random()))
          : (e.sphere ?? 0) * Math.cbrt(mix(inner ** 3, 1, random()))
        const c = random()
        const tint: RGB =
          e.kind === 'smoke' || e.kind === 'wreck'
            ? [Math.floor(random() * 2), Math.floor(random() * 2), 0]
            : e.color === 'ice'
              ? [mix(white[0], cyan[0], c), mix(white[1], cyan[1], c), 1]
              : (e.color ?? pure)
        const tumble = e.tumble ?? 0,
          max = tumble * rad
        this.particles.push({
          emitter: e,
          born,
          life,
          size: roll(e.size),
          axis,
          radius,
          speed: roll(e.speed),
          tint,
          a: e.tilt ? e.tilt[2] * rad : tumble ? tau * random() : roll(e.angle) * rad,
          w: tumble ? (2 * random() - 1) * max : roll(e.spin) * rad,
          tiltX: e.tilt ? e.tilt[0] * rad : tau * random(),
          tiltY: e.tilt ? e.tilt[1] * rad : tau * random(),
          spinX: (2 * random() - 1) * max,
          spinY: (2 * random() - 1) * max,
        })
        this.end = Math.max(this.end, born + life)
      }
    }
  }

  draw(
    layers: Layers,
    camera: T.Quaternion,
    time: number,
    point: T.Vector3,
    orientation: T.Quaternion,
    scale = 1,
  ) {
    if (time < 0 || time >= this.end || scale <= 0) return
    for (const part of this.particles) {
      const age = time - part.born
      if (age < 0 || age >= part.life) continue
      const e = part.emitter,
        u = age / part.life
      const alpha = sat(curve(e.alpha, u))
      if (alpha < 0.001) continue
      const growth = e.grow ? curve(e.grow, u, true) : 1
      let size = part.size * scale * growth
      const height = e.height ? e.height * scale * (e.growY ? curve(e.growY, u, true) : growth) : size
      const depth = e.depth ? e.depth * scale * growth : size
      const angle = part.a + part.w * age
      const elapsed = e.drag ? (1 - Math.exp(-e.drag * age)) / e.drag : age
      pos.copy(part.axis).multiplyScalar(part.radius + part.speed * elapsed)
      if (e.orbit) {
        pos.applyAxisAngle(axisY, -1.5 * age)
        pos.y += 0.9 * age
      }
      if (e.noise) {
        const f = age * 4.3
        pos.x += 0.28 * Math.sin(part.a * 6 + f) * age
        pos.y += 0.29 * Math.sin(part.tiltY * 6 - f) * age
        pos.z += 0.22 * Math.sin(part.tiltX * 5 + f) * age
      }
      pos.multiplyScalar(scale).applyQuaternion(orientation).add(point)
      const gravity = (e.gravity ?? 0) * 9.81
      pos.y -= gravity * 0.5 * age * age
      if (e.stretch) {
        velocity
          .copy(part.axis)
          .multiplyScalar(part.speed * scale * Math.exp(-(e.drag ?? 0) * age))
          .applyQuaternion(orientation)
        velocity.y -= gravity * age
        velocity.applyQuaternion(inverse.copy(camera).invert())
        const a = Math.atan2(velocity.y, velocity.x)
        q.copy(camera).multiply(temp.setFromAxisAngle(axisZ, a))
        size = size * e.stretch[0] + Math.hypot(velocity.x, velocity.y) * e.stretch[1]
      } else if (e.tilt || e.tumble) {
        rotation.set(-part.tiltX - age * part.spinX, -part.tiltY - age * part.spinY, angle, 'YXZ')
        q.copy(orientation).multiply(temp.setFromEuler(rotation))
      } else {
        q.copy(camera)
        if (angle) q.multiply(temp.setFromAxisAngle(axisZ, -angle))
      }
      const tint: RGB = e.custom ? [curve(e.custom, u, true), 0, 0] : part.tint
      layers.batch[e.kind].add(pos, q, size, alpha, e.gain, tint, height, depth)
    }
  }
}

const pulse: RGB = [90, 0, 0],
  tilt: RGB = [22, 38, 12]
const blink = [0, 1, 0.5, 0.8, 1, 0]
const ice = [0, 0, 0.2, 1, 0.7, 1, 1, 0]
const steady = [0, 0, 0.2, 0.9, 0.7, 0.9, 1, 0]
const shrink = [0, 1, 1, 0]
const snap = [0, 1, 0.4, 0.9, 1, 0]
const swell = [0, 0.25, 0.35, 1, 1, 1.15]
const stretch = [0, 0.3, 0.35, 0.8, 1, 1]
const debris = [0, 1, 0.6, 0.7, 1, 0]
const dissipate = [0, 1, 0.7, 0.9, 1, 0]
const fracture = [0, 1, 0.5, 0.7, 1, 0]
const royal: RGB = [0.1, 0.25, 1]

export function burst(seed: number, power: number) {
  return new System(seed, [
    {
      kind: 'hand',
      life: 0.22,
      size: power,
      grow: [0, 0.3, 0.25, 1, 1, 0.7],
      alpha: [0, 1, 0.35, 0.7, 1, 0],
    },
    { kind: 'star', life: 0.2, size: 2 * power, grow: [0, 0.3, 0.3, 1, 1, 0.8], alpha: blink },
    {
      kind: 'round',
      life: 0.5,
      size: 2.6 * power,
      tilt: pulse,
      grow: [0, 0.08, 0.4, 0.7, 1, 1],
      alpha: [0, 1, 0.5, 0.6, 1, 0],
    },
    {
      kind: 'frame',
      count: 2,
      life: [0.3, 0.42],
      size: [0.55 * power, 0.85 * power],
      angle: [0, 90],
      spin: [-140, 140],
      grow: [0, 0.15, 0.5, 0.85, 1, 1],
      alpha: blink,
    },
    {
      kind: 'bit',
      count: 22 * power,
      life: [0.3, 0.7],
      size: [0.03, 0.09],
      speed: [power, 3.5 * power],
      sphere: 0.1,
      drag: 3,
      grow: shrink,
      alpha: [0, 1, 0.7, 1, 1, 0],
      color: 'ice',
    },
  ])
}

export function channel(seed: number, duration: number) {
  return new System(
    seed,
    [
      {
        kind: 'hand',
        rate: 7,
        life: [0.35, 0.5],
        size: [0.4, 0.55],
        gain: 0.48,
        alpha: [0, 0, 0.3, 0.55, 1, 0],
      },
      {
        kind: 'face',
        rate: 1.8,
        life: [1.1, 1.4],
        size: [0.2, 0.28],
        tumble: 160,
        grow: [0, 0.2, 0.2, 1, 0.8, 1, 1, 0.2],
        alpha: [0, 0, 0.15, 1, 0.8, 1, 1, 0],
      },
      { kind: 'core', rate: 3, life: [0.4, 0.6], size: [0.08, 0.12], tumble: 260, gain: 0.48, alpha: ice },
      {
        kind: 'round',
        rate: 2,
        life: 0.8,
        size: 2.4,
        tilt: pulse,
        grow: [0, 0.06, 0.5, 0.7, 1, 1],
        alpha: [0, 0, 0.1, 0.85, 1, 0],
      },
      {
        kind: 'star',
        rate: 6,
        life: [0.14, 0.24],
        size: [0.8, 1.4],
        gain: 0.59,
        alpha: [0, 0, 0.3, 0.6, 1, 0],
      },
      {
        kind: 'bit',
        rate: 20,
        life: [0.45, 0.9],
        size: [0.018, 0.045],
        sphere: 0.28,
        orbit: true,
        grow: [0, 1, 1, 0.2],
        alpha: ice,
        color: 'ice',
      },
    ],
    duration,
  )
}

export function reticle(seed: number, duration: number) {
  return new System(
    seed,
    [
      { kind: 'ring', delay: 0.32, life: 0.28, size: 1, grow: [0, 1, 1, 1.9], alpha: [0, 0.9, 1, 0] },
      { kind: 'blink', delay: 0.32, life: 0.16, size: 2.2, grow: [0, 0.4, 0.3, 1, 1, 0.7], alpha: shrink },
      {
        kind: 'blip',
        rate: 9,
        delay: 0.32,
        life: [0.25, 0.5],
        size: [0.02, 0.045],
        circle: 0.47,
        thickness: 0.1,
        alpha: [0, 0, 0.15, 1, 0.7, 1, 1, 0],
      },
    ],
    duration,
  )
}

export function spawn(seed: number) {
  return new System(seed, [
    { kind: 'shade', life: 0.4, size: 4, grow: [0, 0.5, 1, 1], alpha: [0, 0, 0.2, 0.85, 1, 0] },
    {
      kind: 'glaze',
      life: 0.2,
      size: 2.2,
      gain: 0.6,
      grow: [0, 0.4, 0.3, 1, 1, 0.6],
      alpha: [0, 1, 0.4, 0.7, 1, 0],
    },
    { kind: 'star', life: 0.14, size: 3, grow: [0, 0.3, 0.3, 1, 1, 0.7], alpha: [0, 0.6, 1, 0] },
    {
      kind: 'frame',
      count: 2,
      life: [0.2, 0.26],
      size: [1.8, 2.6],
      angle: [0, 90],
      spin: [160, 260],
      grow: [0, 1, 1, 0.12],
      alpha: [0, 0, 0.3, 1, 1, 0.6],
    },
    {
      kind: 'bit',
      count: 12,
      life: [0.16, 0.26],
      size: [0.05, 0.11],
      speed: [-5, -8],
      sphere: 1.5,
      thickness: 0.2,
      alpha: [0, 0, 0.3, 1, 1, 0.5],
      color: 'ice',
    },
  ])
}

export function bullet(seed: number, duration: number) {
  return new System(
    seed,
    [
      { kind: 'shade', rate: 6, life: [0.4, 0.5], size: [2.4, 3], alpha: [0, 0, 0.25, 0.8, 0.7, 0.8, 1, 0] },
      {
        kind: 'body',
        rate: 4,
        life: [0.4, 0.5],
        size: [0.46, 0.56],
        tumble: 200,
        alpha: [0, 0, 0.2, 0.95, 0.75, 0.95, 1, 0],
      },
      {
        kind: 'bullet',
        rate: 5,
        life: [0.35, 0.5],
        size: [0.5, 0.66],
        tumble: 220,
        grow: [0, 0.5, 0.25, 1, 1, 0.8],
        alpha: [0, 0, 0.2, 0.8, 0.7, 0.8, 1, 0],
      },
      { kind: 'core', rate: 5, life: [0.16, 0.24], size: [0.14, 0.2], tumble: 300, alpha: steady },
      {
        kind: 'glaze',
        rate: 4,
        life: [0.25, 0.35],
        size: [1.5, 1.9],
        gain: 0.4,
        alpha: [0, 0, 0.3, 0.6, 1, 0],
      },
      { kind: 'star', rate: 5, life: [0.1, 0.16], size: [1.6, 2.6], alpha: [0, 0, 0.3, 0.5, 1, 0] },
      {
        kind: 'bit',
        rate: 9,
        life: [0.2, 0.4],
        size: [0.04, 0.09],
        sphere: 0.3,
        grow: [0, 1, 1, 0.3],
        alpha: [0, 0, 0.2, 1, 0.6, 1, 1, 0],
        color: 'ice',
      },
    ],
    duration,
  )
}

export function impact(seed: number, big: boolean) {
  if (!big)
    return new System(seed, [
      { kind: 'shade', life: 0.35, size: 4.5, grow: [0, 0.5, 1, 1], alpha: [0, 0.8, 0.4, 0.6, 1, 0] },
      { kind: 'flash', life: 0.18, size: 0.9, tilt, grow: swell, gain: 0.23, alpha: snap },
      {
        kind: 'prism',
        delay: 0.03,
        life: 0.3,
        size: 2.6,
        tilt,
        grow: stretch,
        gain: 0.45,
        alpha: fracture,
        color: royal,
      },
      {
        kind: 'star',
        life: 0.14,
        size: 4.5,
        grow: [0, 0.3, 0.25, 1, 1, 0.7],
        gain: 0.34,
        alpha: [0, 0.9, 0.4, 0.8, 1, 0],
      },
      {
        kind: 'face',
        delay: 0.04,
        count: 7,
        life: [0.35, 0.7],
        size: [0.12, 0.3],
        speed: [4, 11],
        sphere: 0.4,
        drag: 3.2,
        tumble: 300,
        grow: debris,
        alpha: dissipate,
      },
    ])
  const chroma: Emitter[] = []
  const colors: RGB[] = [[1, 0.1, 0.06], [0.06, 1, 0.25], royal]
  for (let i = 0; i < 3; i++) {
    const scale = 1 + 0.12 * i
    chroma.push({
      kind: 'prism',
      delay: 0.03 + (scale - 1) * 0.17,
      life: 0.42,
      size: 3.6 * scale,
      tilt,
      grow: stretch,
      gain: 0.38,
      alpha: fracture,
      color: colors[i],
    })
  }
  return new System(seed, [
    {
      kind: 'smoke',
      delay: 0.04,
      count: 9,
      life: [0.75, 1.2],
      size: [1.6, 2.6],
      speed: [0.6, 2.4],
      sphere: 0.5,
      drag: 1.8,
      angle: [0, 360],
      spin: [-30, 30],
      grow: [0, 0.5, 1, 1.6],
      alpha: [0, 0, 0.12, 0.72, 1, 0],
    },
    {
      kind: 'shell',
      delay: 0.07,
      life: 0.5,
      size: 4.2,
      tilt: [0, 0, 0],
      grow: [0, 0.35, 0.4, 0.85, 1, 1],
      gain: 0.14,
      alpha: [0, 0.9, 0.3, 0.7, 1, 0],
    },
    {
      kind: 'glaze',
      life: 0.6,
      size: 7.5,
      grow: [0, 0.4, 0.15, 1, 1, 0.75],
      gain: 2.4 * 0.17,
      alpha: [0, 1, 0.25, 0.6, 1, 0],
    },
    ...chroma,
    {
      kind: 'round',
      delay: 0.06,
      life: 0.38,
      size: 6.4,
      grow: [0, 0.15, 0.4, 0.75, 1, 1],
      gain: 0.42,
      alpha: [0, 1, 0.5, 0.6, 1, 0],
    },
    {
      kind: 'round',
      delay: 0.1,
      life: 0.45,
      size: 5.2,
      tilt: [75, 0, 0],
      grow: [0, 0.2, 0.4, 0.75, 1, 1],
      gain: 0.42,
      alpha: [0, 0.8, 0.5, 0.5, 1, 0],
    },
    { kind: 'flash', life: 0.24, size: 1.3, tilt, grow: swell, gain: 0.23, alpha: snap },
    {
      kind: 'bit',
      count: 8,
      life: [0.07, 0.15],
      size: [0.3, 0.75],
      sphere: 0.45,
      gain: 0.76,
      alpha: [0, 1, 0.6, 1, 1, 0],
    },
    { kind: 'star', life: 0.17, size: 7, grow: [0, 0.3, 0.25, 1, 1, 0.7], gain: 0.34, alpha: snap },
    {
      kind: 'face',
      delay: 0.06,
      count: 18,
      life: [0.45, 0.95],
      size: [0.14, 0.36],
      speed: [4, 12],
      sphere: 0.4,
      drag: 3.2,
      tumble: 300,
      grow: debris,
      alpha: dissipate,
    },
    {
      kind: 'glint',
      delay: 0.1,
      count: 30,
      life: [0.5, 1],
      size: [0.04, 0.09],
      speed: [0.5, 3],
      sphere: 1.2,
      drag: 2,
      noise: true,
      gain: 0.76,
      alpha: [0, 0, 0.1, 1, 0.3, 0.3, 0.5, 1, 0.75, 0.2, 1, 0],
    },
  ])
}

import { castControls } from '../../stage/cast.ts'
import * as T from 'three/webgpu'
import type { Host, Frame, Skill } from '../../stage/cast.ts'
import { Batch, Swords, loadRime } from './geometry.ts'
import { airMaterial, clock } from './shaders.ts'
import { underpaint } from './atmosphere.ts'
import { seal } from './gesture.ts'
import { arenaBed } from './bed.ts'
import { impacts } from './impacts.ts'
import { quarry } from './quarry.ts'

export const parameters = [
  {
    id: 'guardCount',
    label: 'Orbiting guards',
    min: 4,
    max: 15,
    step: 1,
    value: 9,
    previewAt: 1.47,
  },
  {
    id: 'rainCount',
    label: 'Falling swords',
    min: 120,
    max: 456,
    step: 8,
    value: 456,
    previewAt: 3.8,
  },
  {
    id: 'rankRadius',
    label: 'Sky formation radius',
    min: 0.55,
    max: 1.4,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 3.8,
  },
  {
    id: 'rankSpin',
    label: 'Formation spin',
    min: -1.5,
    max: 1.5,
    step: 0.1,
    value: 1,
    unit: '×',
    previewAt: 3.88,
  },
  {
    id: 'trailLength',
    label: 'Sword trail length',
    min: 0,
    max: 2,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 5.14,
  },
  {
    id: 'rimeScale',
    label: 'Greatsword size',
    min: 0.65,
    max: 1.35,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 7.15,
  },
  {
    id: 'surgeRadius',
    label: 'Ice surge radius',
    min: 0.55,
    max: 1.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 7.1,
  },
  ...castControls,
]

type V = T.Vector3
const { sin, cos, PI, sqrt, pow, min, max, imul } = Math
const tau = PI * 2,
  crash = 6.55
const up = new T.Vector3(0, 1, 0)
const blue = new T.Vector3(0.091, 0.31, 1.33)
const iris = new T.Vector3(0.31, 0.385, 1.18)
const frost = new T.Vector3(0.57, 0.85, 1.67)
const aqua = new T.Vector3(0.065, 0.64, 1.55)
const pearl = new T.Vector3(1.35, 1.79, 2.46)
const white = new T.Vector3(1, 1, 1)
const sat = (v: number) => min(1, max(0, v))
const fract = (v: number) => v - Math.floor(v)
const bell = (v: number) => sat(v * (1 - v) * 4)
function S(lo: number, hi: number, t: number) {
  const q = sat((t - lo) / (hi - lo))
  return q * q * (3 - 2 * q)
}
// Same uint wrap and mantissa as CourtArt.H. This keeps the six ranks, dust
// and individual impacts stable when scrubbing a take in either direction.
function H(n: number) {
  const a = (imul(n, 747796405) + 2891336453) >>> 0
  const b = imul((a >>> ((a >>> 28) + 4)) ^ a, 277803737)
  return (((b >>> 22) ^ b) & 0xffffff) / 16777216
}

export async function create(h: Host): Promise<Skill> {
  const guardCount = min(15, max(4, Math.round(h.params.guardCount ?? 9)))
  const rainCount = min(456, max(120, Math.round(h.params.rainCount ?? 456)))
  const rankRadius = h.params.rankRadius ?? 1
  const rankSpin = h.params.rankSpin ?? 1
  const trailLength = h.params.trailLength ?? 1
  const rimeScale = h.params.rimeScale ?? 1
  const surgeRadius = h.params.surgeRadius ?? 1
  const [rime, handPose] = await Promise.all([loadRime(), seal(h)])
  const cue = clock()
  const air = new Batch('Atmosphere', 115, 30000, airMaterial(cue))
  const stars = new Batch('Stars', 122, 16000, airMaterial(cue))
  const near = new Swords(cue, true, guardCount),
    far = new Swords(cue, false)
  const bounce = new T.PointLight(new T.Color().setRGB(0.34, 0.61, 1, T.SRGBColorSpace), 0, 4.7, 2)
  bounce.name = 'Court | bounce'
  const wash = underpaint(h, cue)
  const bed = arenaBed(h, wash.eyeDepth)
  const [hit, spall] = await Promise.all([
    impacts(h, cue, wash.eyeDepth, bed.height),
    quarry(h, wash.eyeDepth),
  ])
  const queues = [air, stars, near, far]
  h.root.add(air.mesh, far.mesh, near.mesh, rime.mesh, stars.mesh, bounce)

  // Scratch vectors live only until the current geometry has been written.
  const scratch: V[] = []
  let cursor = 0
  function vec(x = 0, y = 0, z = 0) {
    const i = cursor++
    return (scratch[i] ??= new T.Vector3()).set(x, y, z)
  }
  function scale(p: V, w: number) {
    return vec(p.x * w, p.y * w, p.z * w)
  }
  function diff(p: V, q: V) {
    return vec().subVectors(p, q)
  }
  function offset(p: V, axis: V, w: number) {
    return vec().copy(p).addScaledVector(axis, w)
  }
  function mix(p: V, q: V, u: number) {
    return vec().lerpVectors(p, q, u)
  }
  function cross(p: V, q: V) {
    return vec().crossVectors(q, p)
  }

  const front = new T.Vector3(),
    side = new T.Vector3(),
    center = new T.Vector3()
  const eye = new T.Vector3(),
    right = new T.Vector3(),
    vertical = new T.Vector3()
  const basis = new T.Matrix4()
  let t = 0
  function radial(a: number) {
    return scale(front, cos(a)).addScaledVector(side, sin(a))
  }
  function glow(p: V, r: number, c: V, a: number) {
    if (a >= 0.0001) air.quad(p, scale(right, r), scale(vertical, r), 0, c, a)
  }
  function star(p: V, r: number, c: V, a: number, stretch = 1) {
    if (a >= 0.0001) stars.quad(p, scale(right, r * stretch), scale(vertical, r), 1, c, a)
  }
  function beam(p: V, q: V, w: number, c: V, a: number, kind = 2, seed = 0) {
    if (a < 0.0001) return
    const y = diff(q, p).multiplyScalar(0.5)
    const x = cross(y, diff(eye, p)).normalize().multiplyScalar(w)
    air.quad(offset(p, y, 1), x, y, kind, c, a, seed)
  }
  function chip(p: V, size: number, phase: number, c: V, a: number) {
    if (a < 0.0001) return
    const x = scale(right, cos(phase)).addScaledVector(vertical, sin(phase))
    const y = scale(vertical, cos(phase)).addScaledVector(right, -sin(phase))
    stars.quad(p, x.multiplyScalar(size * 0.38), y.multiplyScalar(size), 7, c, a)
  }
  function sweep(
    p: V,
    r: number,
    start: number,
    span: number,
    rise: number,
    width: number,
    c: V,
    a: number,
    seed: number,
    steps = 30,
  ) {
    if (a < 0.0001) return
    const mark = cursor
    for (let j = 0; j <= steps; j++) {
      const u = j / steps,
        angle = start + u * span
      const m = offset(p, radial(angle), r * (1 + 0.035 * sin(seed * 24 + 5 * u)))
      m.y += rise * (u - 0.5)
      const tangent = radial(angle + PI * 0.5).multiplyScalar(span * r)
      tangent.y += rise
      const w = cross(tangent, diff(eye, m)).normalize().multiplyScalar(width)
      const n = air.count
      air.vertex(m.x - w.x, m.y - w.y, m.z - w.z, -1, u, 3, seed, c, a)
      air.vertex(m.x + w.x, m.y + w.y, m.z + w.z, 1, u, 3, seed, c, a)
      if (j > 0) air.face(n - 2, n - 1, n + 1, n)
      cursor = mark
    }
  }

  function sword(
    tip: V,
    axis: V,
    length: number,
    breadth: number,
    seed: number,
    alpha: number,
    power: number,
    decay: number,
    ornate: boolean,
    huge = false,
  ) {
    if (alpha < 0.002 || decay >= 1) return
    const y = vec().copy(axis).normalize()
    const x = cross(y, radial((seed - 0.5) * (huge ? 0.38 : 2.34))).normalize()
    const z = vec().crossVectors(x, y)
    const w = length * breadth
    if (huge) {
      const yaw = -18 + 30 * S(5.69, 6.56, t) - 7 * S(6.55, 8.5, t)
      const obj = rime.mesh
      obj.position.copy(tip)
      obj.quaternion.setFromRotationMatrix(basis.makeBasis(x, y, z))
      obj.rotateY((-yaw * PI) / 180)
      obj.scale.setScalar(length)
      rime.arrival.value.set(t, alpha, power, decay)
      obj.visible = true
    } else {
      const batch = ornate ? near : far
      batch.add(tip, scale(x, w), scale(y, length), scale(z, w), alpha, power, decay, seed)
    }
    const lum = alpha * power * S(0.95, 0.13, decay)
    const band = 0.5 + 0.5 * sin(seed * 103 - t * 4.4)
    beam(
      offset(tip, y, -length * 0.18),
      offset(tip, y, length),
      w * 0.185,
      blue,
      lum * (huge ? 0.28 : 0.2),
      0,
    )
    glow(offset(tip, y, length * 0.055), w * 0.16, iris, lum * 0.26)
    if (ornate || band > 0.89)
      star(offset(tip, y, length * 0.053), w * 0.105, pearl, lum * (0.07 + 0.54 * pow(band, 7)))
    if (ornate)
      star(offset(tip, y, length * 0.713), w * (huge ? 0.071 : 0.126), frost, lum * (0.12 + 0.26 * band))
    if (huge) {
      for (let k = 0; k < 2; k++) {
        const p = S(6.84 + 0.16 * k, 7.55 + 0.16 * k, t)
        const wing = vec((k * 2 - 1) * length * p * 0.178, 0, 0.75).applyQuaternion(rime.mesh.quaternion)
        wing.add(tip).addScaledVector(y, length * (0.719 - 0.026 * p))
        star(wing, 1.68 * rimeScale, pearl, lum * 0.56 * bell(p), 2.1)
      }
    }
  }

  function invocation(body: V, hand: V) {
    const breath = S(0.04, 0.5, t) * S(2.47, 1.78, t)
    const send = S(1.27, 1.78, t),
      release = send * S(2.28, 1.8, t)
    const finger = offset(hand, mix(front, up, S(0.36, 0.93, t)), 0.106)
    glow(finger, 0.19 + 0.86 * send, blue, (0.32 + 0.24 * send) * breath)
    star(finger, 0.072 + 0.49 * release, pearl, breath * 0.65, 2.4)
    for (let i = 0; i < 39; i++) {
      const s = H(923 + i),
        v = fract(s - t * 0.89)
      const p = offset(finger, radial(s * 36 + v * 2.6), 0.62 * v)
      p.y += (s - 0.48) * v * 1.36
      chip(p, 0.024 * (0.47 + s), s * tau + t * 2, frost, bell(v) * breath)
    }
    for (let i = 0; i < guardCount; i++) {
      const u = i / guardCount,
        s = H(i + 386),
        b = 0.47 + u * 0.39
      const climb = sat((t - 1.49 - s * 0.19) / 0.77)
      const appear = S(b + 0.23, b + 0.56, t),
        launch = climb * climb
      const a = appear * S(1, 0.45, climb)
      const angle = tau * u + t * 1.57 + climb * 0.65
      const h = -0.92 + 0.19 * sin(t * 3 + 3 * angle) + 0.29 * send + launch * 33
      const tip = offset(body, radial(angle), 1.34 + 0.19 * appear + launch * 6)
      tip.y += h
      const len = 1.91 + 0.22 * s + 3 * climb
      sword(tip, up, len, 1.16, s, a, 1.01 + launch, 1 - appear, true)
      if (climb > 0) beam(offset(tip, up, len * 0.6), offset(tip, up, -launch * 13), 0.4, iris, a * climb)
      if (i < 5)
        sweep(
          offset(body, up, 0.26 * i - 0.58 + launch * 5),
          1.59 + launch * 2,
          angle + t,
          3.36,
          0.57,
          0.047 + s * 0.101,
          frost,
          a * 0.41,
          s,
        )
    }
    if (release > 0) {
      beam(offset(finger, up, -0.27), offset(finger, up, 37 * release), 0.22, frost, release * 0.97)
      for (let i = 0; i < 36; i++) {
        const s = H(i + 233),
          v = fract(s + t * 1.36)
        const p = offset(finger, radial(s * 34), 0.32 + 2 * v)
        p.y += v * 13
        beam(p, offset(p, up, -s * 3), 0.024 + s * 0.039, pearl, release * bell(v))
      }
    }
  }

  function firmament() {
    const sky = S(1.57, 2.59, t) * S(7.25, 5.5, t)
    if (sky > 0) {
      const crown = offset(center, up, 76)
      air.quad(crown, scale(side, 172 * rankRadius), scale(front, 172 * rankRadius), 6, white, sky)
      glow(crown, 29, iris, sky * 0.35)
      star(offset(crown, up, -2), 12, frost, sky * 0.88, 3.6)
      star(offset(center, up, 33), 4.5, pearl, sky * S(4.94, 4.14, t) * 0.83, 4.9)
      for (let i = 0; i < 28; i++) {
        const s = H(i + 23),
          u = H(i + 927),
          h = 26 + s * 44
        const ang = tau * u + t * (0.51 + s * 0.18) * rankSpin
        sweep(
          offset(center, up, h),
          (52 - s * 38) * rankRadius,
          ang,
          1.6 + u * 2.98,
          4 + 7 * u,
          i % 3 === 0 ? 0.21 : 1.2 + u * 3,
          iris,
          sky * (i % 3 === 0 ? 0.26 : 0.042),
          s,
          40,
        )
      }
      const mark = cursor
      for (let i = 0; i < 430; i++) {
        const s = H(i + 58),
          u = H(i + 3723),
          b = H(i + 1631)
        const a = 0.43 * t * rankSpin + 74 * u
        const p = offset(center, radial(a), (7 + s * 55) * rankRadius)
        p.y += 8 + b * 61 + sin(a * 4) * 3
        const v = 0.5 + 0.5 * sin(7 * t + 622 * s)
        if (i % 6 === 0) star(p, 0.37 + v * 1.08, frost, sky * v * 0.74)
        else chip(p, 0.07 + u * u * 0.27, s * tau + t * 1.89, frost, sky * (0.2 + v))
        cursor = mark
      }
    }
    const mark = cursor
    // Thin all six ranks evenly, keeping original seeds and launch times.
    for (let i = 0; i < rainCount; i++) {
      rain(Math.floor((i * 456) / rainCount))
      cursor = mark
    }
  }

  // Four concentric rotating ranks (106 + 92 + 78 + 64), 90 outer and
  // 26 low blades. Each blade has its own birth, flight and ablation window.
  function rain(i: number) {
    const s = H(i + 527),
      b = H(i + 1783),
      j = H(i + 7627)
    const low = i >= 430,
      outer = i >= 340 && !low
    const u = low ? (i - 430) / 26 : outer ? (i - 340) / 90 : i / 340
    const q = low || outer ? u : 0.72 * u + 0.28 * u * u
    const born = low ? 1.84 + 0.69 * q : outer ? 2.21 + 1.18 * q : 1.63 + q * 1.53 + 0.065 * s
    const fly = 4.48 + (low ? 0.073 : outer ? 0.34 : 0.79 * q) + 0.335 * s
    const duration = 0.415 + 0.116 * j + 0.062 * q
    const age = t - fly - duration
    const linger = low ? 1.77 : 0.34 + b * b * 1.14
    if (t <= born || age > linger + 0.53) return
    const fade = S(born, born + 0.29, t),
      decay = S(linger * 0.57, linger + 0.23, age)
    const travel = sat((t - fly) / duration),
      fall = travel * (0.23 + 0.77 * travel)
    const clock = min(t, fly),
      pulse = S(4.11, 4.42, clock)
    const rank = i < 106 ? 0 : i < 198 ? 1 : i < 276 ? 2 : 3
    const phase = i < 106 ? i / 106 : i < 198 ? (i - 106) / 92 : i < 276 ? (i - 198) / 78 : (i - 276) / 64
    const row = rank / 3,
      spin = (rank % 2 === 0 ? 1 : -1) * (0.26 + 0.16 * row)
    const turn = clock * rankSpin
    const angle = low
      ? tau * u + 0.41 * turn
      : outer
        ? tau * u - 0.21 * turn
        : tau * phase + spin * turn + rank * 0.387
    const r = low
      ? 18.7 + 3.4 * sin(angle * 2)
      : outer
        ? 55.5
        : 46 - 32 * row + 1.7 * sin(2 * angle + row * tau)
    const height = low
      ? 22.8 + 2.5 * sin(3 * angle)
      : outer
        ? 42 + 5 * sin(angle + 0.3)
        : 26 + row * 34 + 4.1 * sin(angle * 2 + row * 4.1)
    let len = low ? 10.8 + 2.55 * b : outer ? 6.8 : 8.3 - 4 * q + 0.43 * b
    const ray = radial(angle)
    const origin = offset(center, ray, r * rankRadius)
    origin.y += height + 0.24 * sin(t * 3 + s * tau) + 1.77 * pulse + 3 * (1 - fade)
    const landing = offset(center, radial(angle + (b - 0.5) * 0.38), 2.25 + 13.96 * sqrt(j))
    const floor = travel > 0 ? bed.height(landing.x, landing.z) : center.y
    landing.y = floor - (0.29 + 0.45 * s)
    const tip = mix(origin, landing, fall)
    const lean = low ? 0.035 : outer ? -0.593 : -0.476 * (1 - q) - 0.086
    const axis = mix(offset(up, ray, lean).normalize(), diff(origin, landing).normalize(), S(0, 0.49, travel))
    axis.lerp(offset(up, ray, 0.018 + 0.32 * b), S(0.58, 1, travel))
    len += ((low ? 4.9 + j * 1.3 : 2.24 + b * 1.65) - len) * fall
    let energy = (low ? 1.03 : outer ? 0.53 : 0.76) * (0.82 + b * 0.24) + 0.52 * pulse + 0.49 * bell(travel)
    const fan = pow(0.5 + 0.5 * cos(3 * angle - 3.6 * t + rank * 1.85), 12)
    energy *= (1 - 0.55 * S(0.04, 0.33, age)) * (0.81 + 0.52 * fan)
    if (!low && !outer && travel < 0.02) star(tip, 0.43 + 0.77 * fan, frost, fade * fan * 0.54)
    const vanish = max(1 - fade, decay)
    sword(tip, axis, len, low ? 1.16 : 1, s, fade * S(1, 0.66, decay), energy, vanish, low)
    if (trailLength > 0 && travel > 0 && age < 0.17) {
      const v = max(0, travel - 0.24 * trailLength * S(0.17, 0, age))
      const tail = mix(origin, landing, v * (0.23 + 0.77 * v)).addScaledVector(axis, len)
      const amp = S(0, 0.37, travel) * S(0.17, 0, age)
      beam(tip, tail, low ? 0.69 : 0.36, iris, amp * 0.58)
      beam(tip, tail, low ? 0.17 : 0.076, pearl, amp * 0.87)
    }
    if (age < 0) return
    const anchor = vec(landing.x, floor + 0.085, landing.z)
    const blast = S(0.32, 0, age)
    if (blast > 0) {
      glow(anchor, 1.58, blue, blast * 0.73)
      star(anchor, 0.62, pearl, blast * 0.96, 2.3)
      air.quad(anchor, scale(side, 1.52), scale(front, 1.52), 0, iris, 0.45 * blast)
      for (let k = 0; k < 3; k++) {
        const f = H(i * 7 + k)
        const speed = radial(f * 32).multiplyScalar(3 + 3 * s)
        speed.y = 2 + 5 * f
        const p = offset(anchor, speed, age)
        p.y -= age * age * 11
        beam(p, offset(p, speed, -0.079), 0.056, frost, blast * 0.95)
      }
    }
    if (decay > 0.001 && decay < 1) {
      for (let k = 0; k < 4; k++) {
        const f = H(i * 19 + k)
        const p = offset(tip, axis, len * sat(1.16 - decay + (f - 0.5) * 0.69)).addScaledVector(
          radial(23 * f + t),
          0.78 * f,
        )
        chip(p, 0.058 + j * 0.061, f * 89 + t * 3, frost, bell(decay) * 0.94)
      }
    }
  }

  function descent() {
    const grow = S(5.65, 6.14, t),
      v = sat((t - 6.1) / 0.45)
    const d = v * (0.155 + 0.845 * v),
      impact = S(6.38, crash, t) * S(7.4, crash, t)
    const decay = S(7.61, 9.15, t),
      a = grow * S(1, 0.68, decay)
    const axis = offset(up, side, 0.072).addScaledVector(front, 0.041).normalize()
    // Keep the sword buried by the same fraction and the release fixed at 6.55 s.
    const tip = offset(center, axis, 56 - (56 + 6.9 * rimeScale) * d)
    sword(tip, axis, 40.6 * rimeScale, 2.12, 0.39, a, 1 + 0.68 * impact, max(1 - grow, decay), true, true)
    const mark = cursor
    if (t < 7.42) {
      const stream = grow * S(7.42, 6.55, t)
      glow(tip, 10 * rimeScale, aqua, 0.71 * stream)
      star(tip, 6.4 * rimeScale, pearl, stream * 2.16, 2.72)
      for (let i = 0; i < 62; i++) {
        const f = H(532 + i),
          g = H(i + 174),
          u = fract(f - t * 0.94)
        const p = offset(tip, axis, 34 * u * rimeScale).addScaledVector(
          radial(g * 32),
          (1.24 + 8 * g * g) * rimeScale,
        )
        beam(
          p,
          offset(p, axis, 12 + f * 22),
          0.06 + 0.21 * g,
          i % 3 === 0 ? pearl : aqua,
          stream * bell(u) * 0.88,
        )
        cursor = mark
      }
    }
    if (t < 7.59) return
    for (let i = 0; i < 820; i++) {
      const s = H(i + 324),
        height = H(i + 6335),
        f = H(i + 2387)
      const u = (t - 7.67 - 0.99 * (1 - height) - 0.17 * s) / (0.58 + 0.3 * f)
      if (u < 0 || u > 1) continue
      const p = offset(center, axis, 35 * height * rimeScale + u * (2 + s * 7))
      p.addScaledVector(radial(s * 62 + u * 2), (0.39 + f * 1.58) * rimeScale + 6 * u * u)
      const l = bell(u) * S(9.49, 9.01, t)
      if (i % 13 === 0) star(p, 0.45 + s * 0.43, frost, l)
      else chip(p, 0.036 + 0.14 * f, s * 82 + u * 4, i % 3 === 0 ? aqua : pearl, l * 0.94)
      cursor = mark
    }
  }

  function surge(dt: number) {
    const flash = S(0.39, 0.029, dt),
      haze = S(1.96, 0.22, dt),
      end = S(2.91, 1.25, dt)
    const foot = offset(center, up, 0.14)
    glow(offset(foot, up, 1.7), 16, aqua, 1.33 * flash + 0.15 * haze)
    star(offset(foot, up, 1.7), 11, pearl, 1.67 * flash, 3.3)
    const pool = (4 + 13 * S(0, 0.74, dt)) * surgeRadius
    air.quad(foot, scale(side, pool), scale(front, pool), 9, aqua, (0.57 * haze + flash) * end)
    wall(foot, dt, 1, 0.54)
    wall(foot, dt - 0.17, 0.72, 0.32)
    const mark = cursor
    for (let i = 0; i < 53; i++) {
      const s = H(i + 138),
        f = H(i + 736),
        v = dt / (0.59 + 0.65 * f)
      if (v >= 1) continue
      const ray = radial((tau * i) / 53 + 0.08 * f)
      const r = (1 - (1 - v) * (1 - v)) * (8 + 22 * s) * surgeRadius
      const p = offset(foot, ray, r * 0.28)
      p.y += v * v * 5 * f
      const q = offset(foot, ray, r)
      q.y += (6 + f * 23) * S(0, 0.66, v)
      const strength = S(0, 0.17, v) * S(1, 0.18, v)
      beam(p, q, 0.59 + 2.16 * f, i % 4 === 0 ? frost : aqua, strength * 0.43, 8, f)
      beam(p, mix(p, q, 0.79), 0.072 + 0.22 * s, frost, strength)
      cursor = mark
    }
    for (let i = 0; i < 84; i++) {
      const s = H(i + 443),
        f = H(i + 1381),
        b = H(3854 + i)
      const u = sat((dt - 0.19 * s) / (1.56 + 1.11 * b))
      if (u <= 0 || u >= 1) continue
      const ray = radial((tau * i) / 84 + 0.09 * f + 0.32 * u)
      const radius = (6 + 23 * s) * (1 - pow(1 - u, 4)) * surgeRadius
      const p = offset(foot, ray, radius)
      p.y += 0.52 + u * (1.1 + 5.8 * f)
      const size = (1.62 + 3.58 * b) * (0.56 + 0.8 * u)
      const l = S(0, 0.19, u) * S(1, 0.4, u) * end
      const c = vec(0.027, 0.082, 0.205)
        .lerp(vec(0.14, 0.306, 0.57), f)
        .addScaledVector(aqua, 0.13 * haze)
      air.quad(p, scale(right, size * 1.31), scale(vertical, size), 4, c, 0.59 * l, s)
      if (i < 16)
        sweep(
          offset(p, ray, -radius),
          radius,
          (tau * i) / 16 + dt * 1.84,
          1.82 + s,
          1.45 + 3 * b,
          0.39 + f,
          aqua,
          0.18 * l,
          b,
        )
      cursor = mark
    }
    for (let i = 0; i < 520; i++) {
      const s = H(i + 187),
        f = H(i + 853),
        b = H(i + 7582),
        u = (dt - s * 0.33) / (0.55 + 1.79 * b)
      if (u < 0 || u >= 1) continue
      const ray = radial(i * 2.399963)
      const r = (4 + 25 * f) * (1 - (1 - u) * (1 - u)) * surgeRadius
      const p = offset(foot, ray, r)
      p.y += (2 + 14 * s * s) * bell(u)
      const l = S(0, 0.065, u) * S(1, 0.43, u) * end
      chip(p, 0.042 + 0.193 * s * s, b * 52 + dt * 6.45, i % 2 === 0 ? frost : aqua, l)
      if (u < 0.56) {
        const speed = scale(ray, (8 + 50 * f) * (1 - u) * surgeRadius)
        speed.y = (2 + 14 * s * s) * (4 - 8 * u)
        beam(p, offset(p, speed, -0.072), 0.036 + 0.059 * f, pearl, l * S(0.56, 0.2, u))
      }
      cursor = mark
    }
  }

  function wall(foot: V, dt: number, size: number, strength: number) {
    const u = dt / 1.38
    if (u <= 0 || u >= 1) return
    const r = (0.83 + 29 * (1 - pow(1 - u, 2.6))) * size * surgeRadius
    const height = size * (2.86 + 3.46 * S(0, 0.31, u)) * S(1.33, 0.45, u)
    const alpha = S(0, 0.076, u) * S(1, 0.43, u) * strength
    const mark = cursor
    const steps = 128
    for (let i = 0; i <= steps; i++) {
      const a = (tau * i) / steps
      const outward = radial(a)
      const edge = r + 0.31 * sin(a * 9 + dt * 4) + 0.19 * cos(a * 22 - dt * 8)
      const high = height * (0.95 + 0.085 * sin(a * 6 + dt * 5) + 0.14 * sin(a * 14 - dt * 7))
      const baseEdge = offset(foot, outward, edge)
      baseEdge.y = bed.height(baseEdge.x, baseEdge.z) + 0.14
      for (let j = 0; j <= 6; j++) {
        const v = j / 6
        const p = offset(baseEdge, outward, height * (0.75 * v - 1.15 * v * v))
        const n = air.count
        air.vertex(p.x, p.y + v * high - 0.29, p.z, a, v, 5, 0, aqua, alpha)
        if (i > 0 && j > 0) air.face(n - 8, n - 7, n, n - 1)
      }
      cursor = mark
    }
    for (let i = 0; i < 7; i++) {
      sweep(
        offset(foot, up, height * (0.13 + i * 0.074)),
        r,
        i * 0.9 + dt * 1.73,
        2.1,
        0.96,
        0.46,
        frost,
        0.76 * alpha,
        H(i),
      )
    }
  }

  function draw(f: Frame) {
    cursor = 0
    t = f.marks.Clock?.x ?? f.t
    cue.value = t
    handPose?.draw(t)
    rime.mesh.visible = false
    eye.copy(f.camera.position)
    right.set(1, 0, 0).applyQuaternion(f.camera.quaternion)
    vertical.set(0, 1, 0).applyQuaternion(f.camera.quaternion)
    front.copy(f.forward).setY(0).normalize()
    if (front.lengthSq() < 0.5) front.set(0, 0, -1)
    const target = f.marks.Target
    if (target) {
      center.copy(target)
      if (center.distanceToSquared(f.hero) > 1) front.subVectors(center, f.hero).setY(0).normalize()
    } else center.copy(f.hero).addScaledVector(front, 24).setY(0)
    side.crossVectors(front, up)
    bed.draw(t, center, front, side)
    bounce.intensity = 0

    if (t > 0 && t < 9.5) {
      const body = offset(f.bones.Head, up, -0.25)
      const hand = vec().copy(f.bones.RightHand)
      const arm = f.marks.RightForeArm ?? f.bones.RightForeArm
      if (f.marks.Palm) hand.copy(f.marks.Palm)
      else if (arm) hand.addScaledVector(diff(hand, arm).normalize(), 0.059)
      if (t < 2.55) invocation(body, hand)
      if (t > 1.56 && t < 8.72) firmament()
      if (t > 5.65) descent()
      if (t > crash) surge(t - crash)
      if (t < 4.78) {
        bounce.distance = 4.7
        bounce.position.copy(hand).addScaledVector(up, 0.27).addScaledVector(front, 0.32)
        bounce.intensity = S(0.06, 0.56, t) * (1.1 + 1.7 * S(1.34, 1.79, t)) * S(4.78, 4.34, t)
      } else {
        const contact = S(4.79, 5.3, t) * S(8.84, 6.85, t)
        const flash = S(6.3, crash, t) * S(7.41, crash, t)
        bounce.distance = 17 + flash * 13
        bounce.position.copy(center).addScaledVector(up, 2.2 + flash * 2.2)
        bounce.intensity = 13 * contact + 146 * flash
      }
    }
    // The arena uses custom NodeMaterials. Feed the same source to the wet
    // surface and character lighting as well as the physical point light.
    if (h.state && bounce.intensity > 0) {
      const { lamps, colors, target, charge, lightColor } = h.state
      target.value.copy(bounce.position)
      const gain = bounce.intensity
      charge.value = t < 4.78 ? 0.026 * gain : 0.008 * gain
      lightColor.value.set(0.56, 0.89, 1.12)
      bounce.position.toArray(lamps.value.elements, 0)
      lamps.value.elements[3] = 1 / (bounce.distance * bounce.distance)
      colors.value.elements[0] = bounce.color.r * gain
      colors.value.elements[1] = bounce.color.g * gain
      colors.value.elements[2] = bounce.color.b * gain
    }
    for (const q of queues) q.upload()
    wash.draw(f, center)
    hit.draw(f, center, front, side)
    spall.draw(f)
  }

  function dispose() {
    for (const q of queues) q.dispose()
    handPose?.dispose()
    rime.dispose()
    bounce.removeFromParent()
    bounce.dispose()
    wash.dispose()
    hit.dispose()
    spall.dispose()
    bed.dispose()
    scratch.length = 0
  }

  return { draw, dispose }
}

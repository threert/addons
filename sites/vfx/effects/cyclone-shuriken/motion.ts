import * as T from 'three/webgpu'
import type { Host, Sample } from '../../stage/cast.ts'
import { clamp, DEG, mix, smooth, TAU } from './data.ts'

const UP = new T.Vector3(0, 1, 0)
const FLIP = new T.Vector3(1, 1, -1)

export interface Pose {
  p: T.Vector3
  q: T.Quaternion
  r: number
}
export interface Rotor extends Pose {
  spin: number
  blur: number
  glow: number
  dissolve: number
  age: number
  time: number
}
export interface Hit extends Pose {
  t: number
}
export type Motion = ReturnType<typeof motion>

export function facing(forward: T.Vector3, up = UP) {
  return new T.Quaternion().setFromRotationMatrix(new T.Matrix4().lookAt(new T.Vector3(), forward, up))
}
function eulerZXY(x: number, y: number, z: number) {
  return new T.Quaternion().setFromEuler(new T.Euler(-x * DEG, -y * DEG, z * DEG, 'YXZ'))
}
export function worldPoint(pose: Pose, v: T.Vector3) {
  return v.multiply(FLIP).multiplyScalar(pose.r).applyQuaternion(pose.q).add(pose.p)
}
function wind(t: number) {
  const g = smooth(0.525, 2.2, t)
  const k = mix(0.12, 1, g) * clamp(smooth(0.35, 0.7, t) * 2)
  return k * Math.max(0.4, 1 - Math.max(0, t - 2.2) * 1.5)
}

export function motion(h: Host) {
  const bladeScale = T.MathUtils.clamp(h.params.bladeScale ?? 1, 0.65, 1.45)
  const spinRate = T.MathUtils.clamp(h.params.spinRate ?? 1, 0.1, 1.5)
  const slashReach = T.MathUtils.clamp(h.params.slashReach ?? 1, 0.4, 1.6)
  const first = h.at(0)
  const samples = h.samples
  const full = samples.find(s => s.marks.bladeClock?.z > 0.5)?.t ?? 2.2
  const launch = samples.find(s => s.marks.bladeState?.y > 0.5)?.t ?? Math.max(full, h.release) + 0.2
  const arrived = samples.find(s => s.marks.bladeState?.z > 0.5)
  const cut = arrived?.t ?? launch + 0.416
  const burst = samples.find(s => s.marks.bladeState?.z > 1.5)?.t ?? cut + 1.8
  const groundStart = samples.find(s => s.marks.bladeGround)?.t ?? 1.307
  const vortexStart = samples.find(s => s.marks.bladeState?.x > 0.9 + 4.3 * 0.12)?.t ?? 0.887
  const convergeStart = samples.find(s => s.marks.bladeState?.x > 0.9 + 4.3 * 0.08)?.t ?? 0.816
  const launchFrame = h.at(launch)
  const forward = (first.marks.fxDirSummon ?? first.forward).clone().setY(0).normalize()
  const source =
    launchFrame.marks.blade?.clone() ??
    launchFrame.hero.clone().addScaledVector(UP, 1.96).addScaledVector(forward, 1)
  const target = arrived?.marks.blade?.clone() ?? source.clone().addScaledVector(forward, 42)
  const direction = target.clone().sub(source).normalize()
  const cutQ = arrived?.marks.bladeCutFwd
    ? facing(arrived.marks.bladeCutFwd, arrived.marks.bladeCutUp)
    : facing(direction.clone().setY(0).normalize()).multiply(eulerZXY(4.8, 0, 0))
  const sourceRadius = arrived?.marks.bladeState?.x ?? 6.76
  const radius = sourceRadius * bladeScale
  const wave: Pose = { p: target, q: cutQ.clone().multiply(eulerZXY(-14, 0, 9)), r: 70 * slashReach }
  const lastAnchor = samples.filter(s => s.marks.blade).at(-1)
  const epoch = first.marks.game?.x ?? first.marks.bladeClock?.x ?? 0
  const dir = (name: string) => samples.find(s => s.marks['fxDir' + name])?.marks['fxDir' + name]?.clone()
  const pos = (name: string) => samples.find(s => s.marks['fxAt' + name])?.marks['fxAt' + name]?.clone()
  const summon: Pose = {
    p: pos('Summon') ?? first.hero.clone().addScaledVector(forward, 1.3).addScaledVector(UP, 0.35),
    q: facing(forward),
    r: 1,
  }
  const throwing: Pose = { p: pos('Throw') ?? source, q: facing(dir('Throw') ?? direction), r: 1 }
  const finish: Pose = { p: target, q: new T.Quaternion(), r: 1.625 }

  // Use the post-IK anchor, measured spin direction and real phase clocks. The
  // analytic path also supports standalone previews without a recorded take.
  function poseFor(frame: Sample): Rotor {
    const t = frame.t
    const m = lastAnchor && t > lastAnchor.t ? lastAnchor.marks : frame.marks
    const raise = smooth(0.35, 0.7, t),
      g = smooth(0.525, 2.2, t)
    const r =
      (m.bladeState?.x ?? mix(mix(0.9, 5.2, g), sourceRadius, smooth(launch, launch + 0.14, t))) * bladeScale
    const p = new T.Vector3()
    const q = new T.Quaternion()
    if (m.blade && m.bladeForward && m.bladeUp) {
      p.copy(m.blade)
      q.copy(facing(m.bladeForward, m.bladeUp))
    } else if (t < launch) {
      const f = frame.forward.clone().setY(0).normalize()
      const right = new T.Vector3().crossVectors(f, UP).normalize()
      p.copy(frame.bones.RightHand ?? frame.hero).addScaledVector(right, 0.15 * (1 - raise))
      p.y += mix(0.2, mix(0.18, 0.55, g), raise)
      p.addScaledVector(direction, 0.6 * clamp((t - launch + 0.2) / 0.2))
      q.copy(facing(UP, f.clone().negate())).slerp(
        facing(f).multiply(eulerZXY(-6 * (1 - g), 0, 4 * (1 - g))),
        raise,
      )
    } else {
      const dt = t - launch
      const k = clamp(dt / 0.25)
      const travel = dt < 0.08 ? 0.6 * dt + 2.5 * dt * dt : dt - 0.016
      p.copy(source).lerp(
        target,
        t >= cut ? 1 : clamp((105 * travel) / Math.max(0.001, target.distanceTo(source))),
      )
      q.copy(facing(direction.clone().setY(0).normalize())).multiply(eulerZXY(16 * (1 - 0.7 * k), 0, 0))
      if (t >= cut) {
        const c = Math.min(t, burst) - cut
        q.copy(cutQ).multiply(eulerZXY(2.5 * Math.sin(c * 9), 0, 2 * Math.cos(c * 7)))
      }
    }
    let spin = 0
    if (m.bladeSpin && m.bladeSpin.lengthSq() > 0.02) {
      const radial = m.bladeSpin.clone().applyQuaternion(q.clone().invert())
      spin = Math.atan2(radial.z, radial.x)
    } else {
      const k = clamp((t - 0.525) / 1.675)
      const integral = 1.675 * (k * k * k - 0.5 * k * k * k * k) + Math.max(0, t - 2.2)
      spin = -(150 * t + 2350 * integral + 625 * Math.max(0, t - launch)) * DEG
    }
    const dissolve = m.bladeFade?.x ?? Math.max(1 - clamp(t / 0.35), clamp((t - burst) / 0.16))
    const blur = m.bladeFade?.y ?? smooth(0.25, 0.8, g)
    const glow = m.bladeFade?.z ?? (t >= burst ? 3 : 1 + 1.2 * g)
    const age = m.bladeAge?.x ?? t
    const time = frame.marks.game?.x ?? frame.marks.bladeClock?.x ?? epoch + t
    return { p, q, r, spin, dissolve, blur, glow, age, time }
  }

  // Interpolate between the 60 Hz aim samples, including the wrapped high-speed
  // blade angle. Fractional scrubs still follow the original key poses exactly.
  const poses = samples.map(poseFor)
  // The measured spoke is an atan2 angle. Scale its continuous travel, keeping
  // the first pose fixed and leaving the original clock and flight path intact.
  if (spinRate !== 1 && poses.length) {
    let previous = poses[0].spin
    for (let i = 1; i < poses.length; i++) {
      const current = poses[i].spin
      const travel = current - previous
      poses[i].spin = poses[i - 1].spin + spinRate * Math.atan2(Math.sin(travel), Math.cos(travel))
      previous = current
    }
  }
  function sample(t: number): Rotor {
    let lo = 0,
      hi = samples.length - 1
    if (!poses.length) {
      const state = poseFor(h.at(t))
      state.spin *= spinRate
      return state
    }
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1
      if (samples[mid].t > t) hi = mid
      else lo = mid
    }
    const a = poses[lo],
      b = poses[hi],
      start = samples[lo].t,
      stop = samples[hi].t
    if (t <= start || start === stop) return { ...a }
    if (t >= stop) return { ...b }
    const u = (t - start) / (stop - start)
    const angle = b.spin - a.spin
    return {
      p: a.p.clone().lerp(b.p, u),
      q: a.q.clone().slerp(b.q, u),
      r: mix(a.r, b.r, u),
      spin: a.spin + Math.atan2(Math.sin(angle), Math.cos(angle)) * u,
      blur: mix(a.blur, b.blur, u),
      glow: mix(a.glow, b.glow, u),
      dissolve: mix(a.dissolve, b.dissolve, u),
      age: mix(a.age, b.age, u),
      time: mix(a.time, b.time, u),
    }
  }
  const held = sample(full - 1 / 60)
  const flash: Pose = { p: pos('FullBurst') ?? held.p, q: held.q, r: 1 }
  const hits: Hit[] = []
  for (const s of samples) {
    if (s.t < launch || s.t > burst + 0.6) continue
    for (let i = 0; i < 4; i++) {
      const p = s.marks['bite' + i],
        dir = s.marks['biteDir' + i],
        a = s.marks['biteAge' + i]
      if (!p || !dir || !a) continue
      const t = s.t - a.x
      if (hits.some(hit => Math.abs(t - hit.t) < 0.04 && hit.p.distanceToSquared(p) < 0.0001)) continue
      hits.push({ p: p.clone(), q: facing(dir), r: a.y * bladeScale, t })
    }
  }
  if (hits.length < 2) {
    hits.length = 0
    const scale = Math.max(1, radius / 3)
    let last = 0
    for (const s of samples) {
      const n = s.marks.bladePhase?.z ?? 0
      if (s.t < launch || s.t >= cut || n <= last) continue
      last = n
      const b = sample(s.t)
      hits.push({
        p: b.p.clone().addScaledVector(direction, 0.6 * b.r),
        q: facing(direction.clone().negate()),
        r: b.r / 3,
        t: s.t,
      })
    }
    hits.push({ p: target, q: cutQ, r: scale * 2, t: cut })
    for (let j = 0; j <= 12; j++) {
      const event = samples.find(s => s.t >= cut && s.marks.bladePhase?.y >= j + 1)
      const t = event?.t ?? cut + Math.max(1 / 60, j * 0.15)
      const q = sample(t).q
      const a = TAU * ((0.61321 * j + 0.08183) % 1)
      const radial = new T.Vector3(Math.cos(a), 0, -Math.sin(a)).applyQuaternion(q)
      const tangent = new T.Vector3().crossVectors(radial, UP.clone().applyQuaternion(q))
      const p = target.clone().addScaledVector(radial, radius * (0.15 + 0.45 * ((j * 0.44722 + 0.21) % 1)))
      hits.push({ p, q: facing(tangent), r: scale, t })
    }
  }
  // Integrate the skill-controlled emission multiplier once. Seeking never advances a simulation.
  const windBirths = (rate: number) => {
    const result: number[] = []
    let acc = 0
    for (let i = 0; i < Math.ceil(launch * 600); i++) {
      acc += (wind((i + 0.5) / 600) * rate) / 600
      if (acc >= 1) {
        result.push(i / 600)
        acc -= 1
      }
    }
    return result
  }
  const spinPose = (state: Rotor): Pose => ({
    p: state.p,
    q: state.q.clone().multiply(new T.Quaternion().setFromAxisAngle(UP, -state.spin)),
    r: state.r,
  })
  // The six long tangential cuts and the spark cone share one seeded orientation.
  const gashes = Array.from({ length: 6 }, (_, j) => {
    const i = (j + 3) % 6
    const random = (axis: number) => {
      const v = Math.sin(56.953 * (175 + i) + 79.281 * axis) * 12345.678
      return v - Math.floor(v)
    }
    const a = TAU * (3 / 8 + i / 6 + (random(1) - 0.5) / 15)
    return {
      dx: Math.sin(a),
      dz: Math.cos(a),
      length: radius * Math.min((0.7 + 0.5 * random(2)) * 2.7, 3.4),
      life: 4 + 0.8 * random(3),
      seed: random(4),
    }
  })
  const groundFrame = h.at(Math.max(0, launch - 1 / 60))
  const ground = groundFrame.marks.bladeGround?.clone() ?? groundFrame.hero.clone().addScaledVector(UP, 0.04)
  return {
    first,
    full,
    launch,
    cut,
    burst,
    wave,
    groundStart,
    vortexStart,
    convergeStart,
    summon,
    throwing,
    finish,
    flash,
    hits,
    gashes,
    source,
    target,
    direction,
    cutQ,
    radius,
    ground,
    sample,
    spinPose,
    windBirths,
  }
}

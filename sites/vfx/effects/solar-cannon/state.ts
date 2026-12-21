import * as T from 'three/webgpu'
import type { Frame, Host, Sample } from '../../stage/cast.ts'

export const life = 1.7
export const V = T.Vector3
export const up = new V(0, 1, 0)
export const saturate = (v: number) => Math.min(1, Math.max(0, v))
export const smooth = (a: number, b: number, v: number) => T.MathUtils.smoothstep(v, a, b)
export const fraction = (v: number) => v - Math.floor(v)
export const distanceAlong = (p: T.Vector3, o: T.Vector3, d: T.Vector3) =>
  (p.x - o.x) * d.x + (p.y - o.y) * d.y + (p.z - o.z) * d.z
const sq = (x: number) => x * x
const continuous = ['clock', 'span', 'cameraForward', 'cameraUp', 'solar', 'axis', 'right', 'anchor'] as const

// Reconstruct the cast in world space. The camera attached to the recorded
// character orients the charge ribbons even when the viewer orbits the scene.
export class SolarState {
  readonly axis = new V()
  readonly right = new V()
  readonly vertical = new V()
  readonly cameraRight = new V()
  readonly cameraUp = new V()
  readonly cameraDir = new V()
  readonly emitter = new V()
  readonly anchor = new V()
  readonly clock = new T.Vector4()
  readonly span = new T.Vector4()
  readonly basis = new T.Matrix3()
  readonly launch: number
  readonly recovery: number
  readonly pushStart: number
  private readonly firstShot: Sample | undefined
  private readonly lastHold: Sample | undefined
  private readonly scratch = new V()
  private readonly between = Object.fromEntries(continuous.map(key => [key, new V()]))
  private readonly host: Host
  fire = false
  active = false
  energy = 0
  pulse = 0
  intake = 0
  constructor(h: Host) {
    this.host = h
    const first = h.samples.find(s => s.marks.clock?.z >= 0)
    this.firstShot = first
    this.pushStart = Math.max(0.9, h.release)
    this.launch = first ? first.t - first.marks.clock.z : this.pushStart + 0.22
    this.recovery =
      h.samples.find(s => s.t > this.launch + 0.75 && s.marks.alive?.x === 0)?.t ?? this.launch + life
    if (first) this.lastHold = h.samples[h.samples.indexOf(first) - 1]
  }

  // Follow the interpolated skeleton even at high refresh or reduced
  // playback speed. Never blend across the single-frame fire event.
  private tracked(f: Frame) {
    const a = this.host.at(f.t),
      dt = f.t - a.t
    if (Math.abs(dt) < 0.000001) return f.marks
    const b = this.host.at(a.t + Math.sign(dt) / 60)
    if (a === b || !a.marks.clock || !b.marks.clock || a.marks.clock.z < 0 !== b.marks.clock.z < 0)
      return f.marks
    const u = saturate(dt / (b.t - a.t))
    for (const name of continuous) {
      const p = a.marks[name],
        q = b.marks[name]
      if (!p || !q) return f.marks
      this.between[name].lerpVectors(p, q, u)
    }
    return this.between
  }

  update(f: Frame) {
    const t = f.t,
      m = this.tracked(f)
    this.active = t >= 0 && t < this.recovery && t < this.launch + life
    this.fire = t >= this.launch - 0.000001
    if (!this.active) {
      this.energy = this.pulse = 0
      return
    }
    // Never interpolate the -1 "charging" sentinel through a shot sample.
    const crossing = this.firstShot && this.lastHold && t >= this.lastHold.t && t < this.firstShot.t
    const pose = crossing ? (this.fire ? this.firstShot! : this.lastHold!).marks : m
    const age = m.clock?.x ?? (m.timing ? m.timing.x + m.timing.y : t)
    const charge = m.clock?.y ?? saturate(Math.min(t, this.pushStart) / 2.4)
    const shot = this.fire ? Math.max(0, t - this.launch) : -1
    const push = m.span?.y ?? smooth(this.pushStart, this.launch, t)
    const tail = this.fire ? 1 - smooth(0.72, 1, shot / life) : 1
    const rise = smooth(0, 0.068, age)
    const length = pose.span?.x ?? 1600
    this.clock.set(age, charge, shot, push)
    this.span.set(length, life, tail, rise)

    this.cameraDir.copy(m.cameraForward ?? f.forward).normalize()
    this.cameraRight.crossVectors(this.cameraDir, m.cameraUp ?? up).normalize()
    this.cameraUp.crossVectors(this.cameraRight, this.cameraDir).normalize()
    if (pose.solar) {
      this.emitter.copy(pose.solar)
      this.axis.copy(pose.axis ?? this.cameraDir).normalize()
    } else {
      const { LeftHand: l, RightHand: r } = f.bones
      if (l && r) this.emitter.addVectors(l, r).multiplyScalar(0.5)
      else this.emitter.copy(f.hero).addScaledVector(up, 0.3)
      this.emitter.addScaledVector(f.forward, this.fire ? 0.45 : 0.12)
      if (this.fire) {
        this.axis.subVectors(f.aim, this.emitter).normalize()
        this.emitter.addScaledVector(this.axis, -0.385)
      } else {
        this.axis.copy(this.cameraDir)
        this.emitter.add(this.cameraBias(push))
      }
    }
    if (pose.right) this.right.copy(pose.right).normalize()
    else this.right.crossVectors(this.axis, up).normalize()
    this.vertical.crossVectors(this.right, this.axis).normalize()
    this.right.crossVectors(this.axis, this.vertical).normalize()
    const x = this.right,
      y = this.vertical,
      z = this.axis
    this.basis.set(x.x, y.x, z.x, x.y, y.y, z.y, x.z, y.z, z.z)
    this.anchor.copy(this.emitter)
    if (pose.anchor) this.anchor.copy(pose.anchor)
    else if (this.fire) this.anchor.addScaledVector(this.axis, 0.385)
    else this.anchor.sub(this.cameraBias(push))

    const ramp = Math.min(age, 2.4)
    const phase =
      fraction(1.46 * age + (1.34 * ramp * (age - 0.5 * ramp)) / 2.4 + 0.18 * push + 0.147 + 0.5) - 0.5
    const intake = (this.intake = Math.exp(-phase * phase * 36))
    const pulse = (this.pulse = this.fire ? Math.exp(-shot * 7.2) : 0)
    let e =
      rise *
      (this.fire
        ? 1.38 + pulse * 1.82
        : 0.46 + charge * 0.76 + push * 0.55 + intake * (0.33 + 0.61 * charge)) *
      tail
    if (!this.fire) {
      const firstLight =
        0.54 * Math.exp(-sq(age - 0.214) * 316) +
        1.21 * Math.exp(-sq(age - 0.299) * 288) +
        0.81 * Math.exp(-sq(age - 0.38) * 391)
      e = e * (0.32 + 0.68 * smooth(0.24, 0.46, age * 1.55)) + firstLight + 0.38 * rise * Math.exp(-age * 7)
      e *= 1 - 0.42 * smooth(0.48, 0.94, push)
    }
    this.energy = m.span?.z ?? e
  }

  private cameraBias(push: number) {
    return this.scratch
      .copy(this.cameraRight)
      .multiplyScalar(-0.088)
      .addScaledVector(this.cameraUp, 0.036)
      .addScaledVector(this.cameraDir, -0.042)
      .multiplyScalar(1 - push)
  }
}

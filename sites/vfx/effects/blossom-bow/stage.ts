import * as T from 'three/webgpu'
import type { Frame, Host, Sample } from '../../stage/cast.ts'
import type { C, V } from './math.ts'
import {
  add,
  blush,
  bump,
  cos,
  cross,
  exp,
  facing,
  frac,
  hash,
  land,
  lerp,
  light,
  linear,
  max,
  min,
  mix,
  nock,
  openCount,
  orbit,
  pow,
  rad,
  release,
  rose,
  rotate,
  sat,
  scale,
  sin,
  smooth,
  solid,
  sub,
  tau,
  tint,
  up,
  vec,
  warm,
} from './math.ts'
import { Crust } from './crust.ts'
import { Batch } from './geometry.ts'
import { Heart, materials } from './materials.ts'

export class Cast {
  readonly host: Host
  readonly base: V
  readonly front: V
  readonly side: V
  readonly target: V
  readonly aim: V
  readonly launch: V
  readonly ctrl: V
  readonly burstAt: V
  readonly height: number

  constructor(h: Host) {
    this.host = h
    const held = h.at(3.3),
      flight = h.at(4.1)
    const marks = flight.marks
    this.aim = (
      marks.m_AimDir ??
      held.marks.m_AimDir ??
      held.forward
        .clone()
        .setY(0)
        .normalize()
        .multiplyScalar(cos(33 * rad))
        .addScaledVector(up, sin(33 * rad))
    )
      .clone()
      .normalize()
    this.front = (marks.Front ?? this.aim).clone().setY(0).normalize()
    this.side = cross(up, this.front).normalize()
    this.target = marks.Target ?? held.marks.Target ?? add(held.hero, this.front, 26)
    this.base = marks.BasePoint ?? held.hero
    this.height = max(0, held.hero.y - this.base.y)
    this.launch = marks.m_Launch ?? this.tip(h.at(release - 0.01))
    const span = sub(this.target, this.launch).setY(0).length()
    this.ctrl = marks.m_Ctrl ?? add(this.launch, this.aim, (0.8 * span) / cos(33 * rad))
    this.burstAt = add(this.launch, this.aim, 2.4)
  }

  grip(s: Sample) {
    return s.marks.m_Grip ?? add(s.bones.LeftHand ?? add(s.hero, up, 1.5), this.aim, 0.059)
  }
  tip(s: Sample) {
    return s.marks.m_Tip ?? add(this.grip(s), this.aim, 0.8)
  }
  path(u: number) {
    const k = sat(u),
      a = 1 - k
    return linear(this.launch, a * a, this.ctrl, 2 * a * k).addScaledVector(this.target, k * k)
  }
  direction(u: number) {
    const k = sat(u)
    return linear(sub(this.ctrl, this.launch), 1 - k, sub(this.target, this.ctrl), k).normalize()
  }
  flight(t: number) {
    return (t - release) / (land - release)
  }
}

export class Stage extends Cast {
  readonly wash: Batch
  readonly scars: Batch
  readonly crust = new Crust(this.target)
  readonly veil: Batch
  readonly back: Batch
  readonly giant: Batch
  readonly petals: Batch
  readonly flow: Batch
  readonly glow: Batch
  readonly batches: Batch[]
  readonly bowHeart = new Heart()
  readonly flowerHeart = new Heart()
  readonly lightA = new T.PointLight(0xffffff, 0, 10, 2)
  readonly lightB = new T.PointLight(0xffffff, 0, 10, 2)
  readonly eye = vec()
  readonly view = vec()
  readonly right = vec()
  readonly sky = vec()
  bowUp = vec()
  bowSide = vec()
  arrow = vec()
  string = vec()
  handle = vec()
  point = vec()
  projectile = vec()
  velocity = vec()
  flex = 0
  t = 0
  frame = 0
  opened = 0
  aspect = 16 / 9
  mantleAspect = 4 / 3
  fov = 66

  constructor(h: Host, tex: Record<string, T.Texture>) {
    super(h)
    const m = materials(tex)
    this.wash = new Batch(h.root, 'Air wash', 4, m.wash, 16)
    this.wash.mesh.layers.set(2)
    this.scars = new Batch(h.root, 'Scars', 5, m.scars, 1850)
    this.scars.mesh.layers.set(2)
    this.veil = new Batch(h.root, 'Veil', 8, m.veil, 8)
    this.back = new Batch(h.root, 'Ground', 10, m.back, 256)
    this.giant = new Batch(h.root, 'Flower', 20, m.petals(this.flowerHeart), 16000, true)
    this.petals = new Batch(h.root, 'Bow', 22, m.petals(this.bowHeart), 7000, true)
    this.flow = new Batch(h.root, 'Flow', 30, m.flow, 6000)
    this.glow = new Batch(h.root, 'Glow', 40, m.glow, 17400)
    this.veil.mesh.layers.set(2)
    this.batches = [
      this.wash,
      this.scars,
      this.veil,
      this.back,
      this.giant,
      this.petals,
      this.flow,
      this.glow,
    ]
    this.lightA.name = 'Bloom Light Tip'
    this.lightB.name = 'Bloom Light Flower'
    h.root.add(this.lightA, this.lightB)
  }
  // The actor rig interpolates between recordings. Keep both hands and the bow
  // in phase with that motion at high refresh rates and when scrubbing slowly.
  poseAt(f: Frame): Frame {
    const list = this.host.samples
    const i = Math.round(f.marks.game?.z ?? -1)
    const near = list[i]
    if (!near || Math.abs(near.t - f.t) < 1e-7) return f
    const a = f.t < near.t ? list[i - 1] : near
    const b = f.t < near.t ? near : list[i + 1]
    if (!a || !b || !(a.t < f.t && f.t < b.t)) return f
    const u = (f.t - a.t) / (b.t - a.t)
    const marks: Record<string, V> = Object.create(f.marks)
    const blend = (...names: string[]) => {
      for (const k of names) {
        if (a.marks[k] && b.marks[k]) marks[k] = lerp(a.marks[k], b.marks[k], u)
      }
    }
    blend(
      'game',
      'Clock',
      'm_Grip',
      'm_BowUp',
      'm_BowSide',
      'm_Nock',
      'm_StringNock',
      'm_Tip',
      'm_ArrowDir',
      'm_CamF',
      'm_Eye',
    )
    if (a.marks.scLens4?.x && b.marks.scLens4?.x) blend('scLens', 'scLens4', 'scWarp', 'scWarp4')
    if (a.marks.scRipple4?.x && b.marks.scRipple4?.x) blend('scRipple', 'scRipple4', 'scWarp')
    if (a.marks.scBlur?.x && b.marks.scBlur?.x) blend('scBlur', 'scBlurCenter')
    return { ...f, marks }
  }
  begin(f: Frame) {
    for (const b of this.batches) b.begin()
    this.lightA.intensity = this.lightB.intensity = 0
    const { marks, camera } = f
    const t = marks.Clock?.x ?? f.t
    this.t = t
    this.frame = marks.game?.z ?? t * 60
    this.opened = openCount(t)
    this.handle = this.grip(f)
    this.point = this.tip(f)
    this.arrow = (marks.m_ArrowDir ?? sub(this.point, this.handle)).clone().normalize()
    if (this.arrow.lengthSq() < 1e-6) this.arrow.copy(this.aim)
    this.bowSide = (marks.m_BowSide ?? rotate(cross(up, this.arrow), this.arrow, -9)).clone().normalize()
    this.bowUp = (marks.m_BowUp ?? cross(this.arrow, this.bowSide)).clone().normalize()
    const ring = t < release ? 0 : exp(-(t - release) * 9) * cos((t - release) * 58)
    const rest = add(this.handle, this.arrow, -0.08 - 0.11 * ring)
    const hand = marks.m_Nock ?? f.bones.RightHand ?? rest
    const reach = max(0.08, sub(this.handle, hand).dot(this.arrow))
    this.string =
      marks.m_StringNock ??
      (t < release ? lerp(rest, add(this.handle, this.arrow, -reach), smooth(nock, 1, t)) : rest)
    this.flex = t >= release ? 0.22 * ring : sat((sub(this.handle, this.string).dot(this.arrow) - 0.08) / 0.2)
    this.projectile = this.path(this.flight(t))
    this.velocity = this.direction(this.flight(t))
    camera.getWorldPosition(this.eye)
    camera.getWorldDirection(this.view)
    this.right.setFromMatrixColumn(camera.matrixWorld, 0).normalize()
    this.sky.setFromMatrixColumn(camera.matrixWorld, 1).normalize()
    if (f.source && marks.m_CamF && marks.m_Eye) {
      // The spell geometry is emitted before the camera's shake and its final transition.
      this.eye.copy(marks.m_Eye)
      this.view.copy(marks.m_CamF).normalize()
      this.right.copy(cross(up, this.view)).normalize()
      this.sky.copy(cross(this.view, this.right)).normalize()
    }
    this.aspect = max(0.4, camera.aspect)
    // The source scene emitted the mantle using its 4:3 Game view, prior to 16:9 capture.
    this.mantleAspect = f.source ? 4 / 3 : this.aspect
    this.fov = camera.fov
  }
  end() {
    for (const b of this.batches) b.end(this.eye)
    const state = this.host.state
    if (!state) return
    for (const [index, lamp] of [this.lightA, this.lightB].entries()) {
      if (!lamp.intensity) continue
      lamp.position.toArray(state.lamps.value.elements, 4 * index)
      state.lamps.value.elements[4 * index + 3] = 1 / (lamp.distance * lamp.distance)
      const { r, g, b } = lamp.color
      state.colors.value.elements[4 * index] = r * lamp.intensity
      state.colors.value.elements[4 * index + 1] = g * lamp.intensity
      state.colors.value.elements[4 * index + 2] = b * lamp.intensity
      if (index === 0) {
        state.target.value.copy(lamp.position)
        state.lightColor.value.set(r, g * 0.5, b * 0.26)
        state.charge.value = 0.036 * lamp.intensity
      }
    }
  }
  dispose() {
    for (const b of this.batches) b.dispose()
    this.lightA.removeFromParent()
    this.lightB.removeFromParent()
    this.lightA.dispose()
    this.lightB.dispose()
  }
  lamp(l: T.PointLight, p: V, color: C, range: number, intensity: number) {
    l.position.copy(p)
    l.distance = range
    l.intensity = intensity
    l.color.setRGB(color[0], color[1], color[2])
  }
  billboard(
    b: Batch,
    p: V,
    halfX: number,
    halfY: number,
    kind: number,
    seed: number,
    prm: C,
    col: C,
    turn = 0,
  ) {
    const r = linear(this.right, cos(turn) * halfX, this.sky, sin(turn) * halfX)
    const u = linear(this.sky, cos(turn) * halfY, this.right, -sin(turn) * halfY)
    b.quad(p, r, u, kind, seed, prm, col)
  }
  halo(p: V, size: number, color: C, tight = 2, core = 0.3, gain = 1) {
    this.billboard(this.glow, p, size, size, 0, 0, [tight, core, gain, 0], color)
  }
  sprite(b: Batch, p: V, size: number, tex: number, c: C, cut = 0, core = 0, gain = 1, turn = 0, hole = 0) {
    // Negative seed carries the soft intersection distance for airborne light cards.
    const softness = tex <= 1 ? -min(1.6, size * 0.1) : 0
    this.billboard(b, p, size, size, 10 + tex, softness, [cut, core, gain, hole], c, turn)
  }
  floor(p: V, radius: number, kind: number, seed: number, prm: C, c: C) {
    this.back.quad(p, scale(this.side, radius), scale(this.front, radius), kind, seed, prm, c)
  }

  filigree(root: V, axis: V, right: V, reach: number, phase: number, gain: number, count: number) {
    if (gain < 0.005) return
    const vertical = cross(axis, right),
      { t, flow, eye } = this
    for (let i = 0; i < count; i++) {
      const seed = hash(i, 813),
        theta = phase + (i * tau) / count + seed * 0.14
      const size = reach * (0.62 + seed * 0.42),
        bead = frac(t * 0.8 + seed)
      let prev = root
      flow.beginStrip()
      for (let j = 0; j <= 16; j++) {
        const u = j / 16,
          a = theta + u * (0.2 + 0.35 * seed) + 0.05 * sin(2.5 * t - 3.5 * u + i)
        const outward = orbit(right, vertical, a),
          h = sin(1.9 * u) * (0.45 + 0.41 * hash(i, 817))
        const p = add(root, outward, u * u * size).addScaledVector(axis, h * size)
        const tangent = !j ? axis : sub(p, prev)
        const width = reach * mix(0.014, 0.007, u),
          power = gain * (0.39 + 0.42 * u + bump(u, bead, 0.08))
        flow.row(
          p,
          facing(p, tangent, eye, width),
          u * 0.8 + 0.1,
          seed,
          1.75 * t,
          [0.06, 2, power, 0.19],
          light(i % 3 ? blush : rose),
        )
        prev = p
      }
      flow.endStrip()
      this.halo(
        prev,
        reach * (0.026 + 0.022 * seed),
        light(warm, gain * (1.3 + 0.46 * sin(5 * t + i))),
        1.8,
        0.26,
      )
    }
  }

  vortex(
    centre: V,
    axis: V,
    refX: V,
    count: number,
    clock: number,
    r0: number,
    back: number,
    turns: number,
    width: number,
    amount: number,
    salt: number,
    speed: number,
    a: C,
    b: C,
    cut = 0.22,
    window = 0.36,
    core = 0.3,
    tex = 5,
  ) {
    if (amount <= 0) return
    turns *= this.host.params.ribbonCurl ?? 1
    const refY = cross(axis, refX),
      { flow, eye } = this
    for (let i = 0; i < count; i++) {
      const h1 = hash(i, salt),
        h2 = hash(i, salt + 1),
        h3 = hash(i, salt + 2),
        h4 = hash(i, salt + 3)
      const head = frac(clock * speed * (0.7 + 0.6 * h2) + h1) * (1 + window)
      const a0 = h3 * tau,
        rr = r0 * (0.55 + 0.45 * h4),
        bb = back * (0.35 + 0.65 * h1)
      const tt = turns * (0.7 + 0.6 * h2) * (i % 2 ? 0.8 : 1)
      const col = tint(a, b, h4),
        w = width * (0.74 + 0.52 * h3)
      const start = max(head - window, 0),
        end = min(head, 1)
      if (end - start < 0.001) continue
      flow.beginStrip()
      let prev = centre
      for (let j = 0; j <= 22; j++) {
        const s = mix(start, end, j / 22),
          e = 1 - s,
          k = 1 - (head - s) / window
        const roll = 10 * s - clock * (2.3 + h2) + a0
        const rho = rr * pow(e, 1.12) * (1 + 0.08 * sin(roll))
        const ang = a0 + tt * tau * s + 0.09 * cos(roll * 0.76),
          z = -bb * pow(e, 0.8)
        const p = add(centre, axis, z).addScaledVector(orbit(refX, refY, ang), rho)
        const along = !j
          ? scale(axis, bb).addScaledVector(linear(refY, cos(ang), refX, -sin(ang)), rho * tt * tau)
          : sub(p, prev)
        let thin = mix(0.38, 1, e) * (0.91 + 0.2 * sin(roll - 0.85))
        const clear = smooth(1.6, 3.6, p.distanceTo(eye)) * smooth(0, 0.11, s) * smooth(0, 0.13, e)
        thin *= (0.3 + 0.7 * clear) * (0.09 + 0.91 * smooth(0, 0.26, k) * smooth(1, 0.76, k))
        flow.row(
          p,
          facing(p, along, eye, w * thin),
          k,
          i + salt * 0.37,
          clock * (1.6 + h4) + h1 * 9,
          [cut, tex, amount * clear * (0.64 + 0.39 * s), core * (0.3 + s)],
          col[3] > 0 ? solid(col, col[3] * amount * clear) : light(col, clear),
        )
        prev = p
      }
      flow.endStrip()
    }
  }

  groundFlow(
    centre: V,
    count: number,
    clock: number,
    outer: number,
    inner: number,
    turns: number,
    width: number,
    amount: number,
    salt: number,
    speed: number,
    a: C,
    b: C,
    core: number,
  ) {
    if (amount <= 0) return
    turns *= this.host.params.ribbonCurl ?? 1
    const { flow, side, front } = this
    for (let i = 0; i < count; i++) {
      const h1 = hash(i, salt),
        h2 = hash(i, salt + 1),
        h3 = hash(i, salt + 2),
        h4 = hash(i, salt + 3)
      const head = 1.5 * frac(clock * speed * (0.7 + 0.6 * h2) + h1)
      const a0 = h3 * tau,
        rr = outer * (0.6 + 0.4 * h4),
        tt = turns * (0.7 + 0.6 * h2),
        lift = 0.07 + 0.012 * (i % 6)
      const col = tint(a, b, h4),
        w = width * (0.55 + 0.9 * h3)
      flow.beginStrip()
      let prev = centre
      for (let j = -1; j <= 16; j++) {
        const k = max(0, j) / 16,
          s = sat(head - 0.5 * (1 - k) - (j < 0 ? 0.02 : 0)),
          e = 1 - s
        const rho = mix(inner, rr, pow(e, 1.2)),
          ang = a0 + tt * tau * s
        const p = add(centre, orbit(side, front, ang), rho).addScaledVector(up, lift)
        if (j >= 0) {
          const d = cross(up, sub(p, prev))
          const across = d.lengthSq() > 1e-8 ? d.normalize() : side
          flow.row(
            p,
            scale(across, w * 1.9 * mix(0.45, 1, e)),
            k,
            i + salt * 0.37,
            clock * 2.2 + h1 * 9,
            [0.2, -11.3, amount * (0.6 + 0.3 * s), max(core, 0.2)],
            solid(col, col[3] * amount),
          )
        }
        prev = p
      }
      flow.endStrip()
    }
  }
}

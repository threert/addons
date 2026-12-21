import type { Stage } from './stage.ts'
import type { V } from './math.ts'
import {
  Pose,
  abs,
  add,
  blush,
  bump,
  cos,
  cross,
  deep,
  draw,
  exp,
  facing,
  form,
  full,
  hash,
  land,
  lerp,
  light,
  linear,
  magenta,
  max,
  min,
  mix,
  nock,
  orbit,
  petalTime,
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
  spring,
  sub,
  tau,
  tint,
  up,
  vec,
  warm,
  white,
} from './math.ts'

const leafPose = new Pose(26, 46, 60, 52, 0.25, 0.3, 0.32)
const closed = new Pose(3, 4, 4, 2, 1, 0, 0.6, 0.5, 0.2)
const open = new Pose(39, 74, 102, 82, 0.27, 0.26, 0.34)
const bud = new Pose(28, 66, 85, 72, 0.3, 0.24, 0.34)
const small = new Pose(24, 52, 66, 54, -0.22, -0.2, 0.36)
const flying = new Pose(120, 148, 160, 166, 0.5, 0.3, 0.45, 0.9, 0.8)
const headPose = new Pose(25, 9, -13, -17, 0.1, 0.13, 0.42)
const tipSize = 2.04

// Solve the sweep so the tips of both inextensible reflex limbs meet the resting string plane.
function limbCurve(s: Stage) {
  const { flex, handle, bowUp, arrow } = s
  const y = new Float32Array(33),
    z = new Float32Array(33)
  function trace(arc: number, save = false) {
    const hook = 112 * rad,
      step = 2.08 / 32,
      lead = 42 * rad * (1 + 0.34 * flex)
    let a = 0,
      b = 0
    for (let j = 0; j < 32; j++) {
      const u = (j + 0.5) / 32,
        k = sat((u - 0.78) / 0.22)
      const phi = mix(-lead, arc, smooth(0, 0.78, u)) - hook * k * k
      a += cos(phi) * step
      b -= sin(phi) * step
      if (save) {
        y[j + 1] = a
        z[j + 1] = b
      }
    }
    return b
  }
  let lo = 5 * rad,
    hi = 150 * rad
  for (let i = 0; i < 16; i++) {
    const mid = 0.5 * (lo + hi)
    if (trace(mid) > -0.08) lo = mid
    else hi = mid
  }
  trace(0.5 * (lo + hi), true)
  return (u: number, sign: number) => {
    const x = u * 32,
      i = min(31, max(0, Math.floor(x)))
    return add(handle, bowUp, sign * mix(y[i], y[i + 1], x - i)).addScaledVector(
      arrow,
      mix(z[i], z[i + 1], x - i),
    )
  }
}

function bow(s: Stage) {
  const { t, handle, point, arrow, string, bowSide, flex, petals, flow, eye } = s
  const forming = smooth(form, nock, t),
    gone = smooth(4.2, 4.95, t)
  if (!forming || gone >= 1) return
  const alive = 1 - gone,
    peak = t >= full ? exp(-(t - full) * 3) : 0
  const heat = 0.14 + 0.3 * (1 - forming) + 0.22 * peak + (t >= release ? 0.5 * exp(-(t - release) * 6) : 0)
  const col = solid(white, alive)
  s.bowHeart.set(add(point, arrow, 0.35), 1.3, 0.9, t)
  const limb = limbCurve(s)
  const tangent = (u: number, sign: number) => sub(limb(u + 0.01, sign), limb(u - 0.01, sign)).normalize()
  const line: V[] = [],
    normals: V[] = [],
    widths: number[] = [],
    centres: V[] = [],
    half: V[] = [],
    faces: V[] = []
  for (let l = 0; l < 2; l++) {
    const sign = l ? -1 : 1
    for (let j = 0; j <= 32; j++) {
      const u = (forming * j) / 32
      line[j] = limb(u, sign)
      normals[j] = cross(bowSide, tangent(u, sign)).normalize()
      widths[j] =
        (0.082 * pow(1 - u, 0.9) + 0.015) *
        mix(0.6, 1, smooth(0, 0.1, u)) *
        (1 + 0.3 * bump(u, 0.17, 0.06) + 0.22 * bump(u, 0.8, 0.05)) *
        smooth(0, 0.06, forming - u) *
        (1 + 0.38 * smooth(0.015, 0.18, u))
    }
    for (let f = 0; f < 4; f++) {
      const sx = f < 2 ? 1 : -1,
        sy = f === 0 || f === 3 ? 1 : -1
      for (let j = 0; j <= 32; j++) {
        const ridge = add(line[j], normals[j], widths[j] * sx),
          flank = add(line[j], bowSide, widths[j] * 0.62 * sy)
        centres[j] = lerp(ridge, flank, 0.5)
        half[j] = sub(flank, ridge).multiplyScalar(0.5)
        faces[j] = linear(normals[j], 0.62 * sx, bowSide, sy).normalize()
      }
      petals.blade(centres, half, faces, forming, 3 + l + f * 2, heat, col)
    }
    for (let k = 0; k < 3; k++) {
      const u = 0.3 + 0.19 * k
      if (forming <= u) continue
      const pop = spring((forming - u) / 0.2)
      const c = limb(u, sign),
        tan = tangent(u, sign)
      const inPlane = cross(bowSide, tan).normalize().multiplyScalar(sign)
      const len = (0.59 - 0.34 * u) * pop * (1 + 0.07 * peak)
      const lean = linear(inPlane, 0.58, bowSide, sign * (k === 1 ? -0.82 : 0.82)).normalize()
      petals.petal(
        c,
        tan,
        lean,
        0.03,
        len,
        len * 0.22,
        leafPose,
        0.1,
        12,
        6,
        11 + k + l * 7,
        heat + 0.1,
        0.82,
        gone,
        0.5,
        0,
        col,
        -28,
        0.09,
        2 * t + k,
        0,
        0.21,
      )
    }
    if (forming > 0.97) {
      const c = limb(1, sign),
        tan = sub(c, limb(0.98, sign)).normalize(),
        x = cross(bowSide, tan).normalize()
      const pose = closed.mix(bud, 0.22 + 0.78 * spring((t - full) / 0.4))
      for (let k = 0; k < 5; k++) {
        const lean = rotate(x, tan, 72 * k + 20)
        petals.petal(
          c,
          tan,
          lean,
          0.01,
          0.3,
          0.086,
          pose,
          0,
          10,
          6,
          51 + k + l * 9,
          heat * 0.5 + 0.3 * peak,
          0.9,
          gone,
          0.7,
          0,
          col,
        )
      }
      s.halo(c, 0.121 + 0.068 * peak, light(rose, alive * (0.46 + 0.29 * peak)), 2.4, 0.12)
    }
    flow.beginStrip()
    let prev = handle
    for (let j = 0; j <= 30; j++) {
      const u = (forming * j) / 30,
        c = limb(u, sign),
        tan = tangent(u, sign)
      const inPlane = cross(bowSide, tan).normalize(),
        a = u * 13 + sign * 0.7 + t * 0.5
      const r = (0.14 * (1 - u) + 0.032 + 0.036 * flex * sin(u * Math.PI)) * smooth(0.06, 0.16, u)
      const p = add(c, orbit(inPlane, bowSide, a), r)
      const along = !j ? tan : sub(p, prev).normalize()
      flow.row(
        p,
        facing(p, along, eye, 0.019),
        mix(0.36, 0.84, j / 30),
        2 + l * 3,
        t * 1.2,
        [0, 6, 1.27 * alive * (1 - 0.37 * u), 0.42],
        light(rose, alive),
      )
      prev = p
    }
    flow.endStrip()
    if (forming < 1) s.halo(limb(forming, sign), 0.11, light(blush, 0.8), 2.4, 0.25)
  }

  s.halo(
    handle,
    0.16 + 0.06 * peak,
    light(tint(rose, warm, 0.4), (0.4 + 0.25 * peak) * alive),
    2.2,
    0.25,
    1.2,
  )
  const strung = smooth(0.9, 1, forming) * alive
  if (strung <= 0) return
  const top = limb(1, 1),
    bottom = limb(1, -1),
    tense = t < release ? flex * strung : 0
  for (let pass = 0; pass < (tense > 0.05 ? 3 : 2); pass++) {
    flow.beginStrip()
    const rows = pass === 2 ? 16 : 8
    for (let j = 0; j <= rows; j++) {
      const k = j / rows,
        u = mix(0.36, 0.84, k)
      const p = k < 0.5 ? lerp(top, string, k * 2) : lerp(string, bottom, k * 2 - 1)
      const along = k < 0.5 ? sub(string, top) : sub(bottom, string)
      if (!pass)
        flow.row(p, facing(p, along, eye, 0.022), u, 9, 0, [0, 1, 0.5 * strung, 0], light(rose, strung))
      else if (pass === 1)
        flow.row(
          p,
          facing(p, along, eye, 0.0085),
          u,
          9,
          0,
          [0, 1, (1.7 + 0.8 * flex) * strung, 1],
          light(white, strung),
        )
      else {
        p.addScaledVector(bowSide, sin(t * 120 + k * 31) * 0.004 * tense * sin(Math.PI * k))
        flow.row(
          p,
          facing(p, along, eye, 0.02),
          u,
          10,
          t * 9 * (k < 0.5 ? 1 : -1),
          [0.62, 22, 2.4 * tense, 1],
          light(white, tense),
        )
      }
    }
    flow.endStrip()
  }
  if (tense > 0.05) {
    const glint = 0.6 + 0.4 * sin(t * 37)
    s.billboard(
      s.glow,
      string,
      0.24 * glint,
      0.24 * glint,
      1,
      0,
      [70, 2, 0.5, 0.9 * tense],
      light(blush, tense),
      0.6,
    )
    s.halo(top, 0.07, light(white, 0.6 * tense * glint), 2.6, 0.4, 1.2)
    s.halo(bottom, 0.07, light(white, 0.6 * tense * glint), 2.6, 0.4, 1.2)
  }
}

function arrow(s: Stage) {
  const { t, string, point, eye, petals, flow } = s
  if (t < nock || t >= land) return
  const formed = smooth(nock, draw, t),
    held = t < release
  const dir = held ? s.arrow : s.velocity
  const head = held ? lerp(string, point, formed) : s.projectile
  const tail = held ? string : add(head, dir, -mix(1.14, 2.32, smooth(release, release + 0.16, t)))
  const glow = held ? 0.35 + (0.65 * s.opened) / 6 + (t >= full ? 0.6 : 0) : 1.5
  if (head.distanceToSquared(tail) < 0.0001) return
  for (let pass = 0; pass < 2; pass++) {
    flow.beginStrip()
    const count = pass ? 2 : 6
    for (let j = 0; j <= count; j++) {
      const u = j / count,
        p = lerp(tail, head, u)
      if (!pass)
        flow.row(
          p,
          facing(p, dir, eye, 0.041 + 0.021 * glow),
          mix(0.2, 0.9, u),
          21,
          t * 5,
          [0.12, 7, 0.67 + 0.19 * glow, 0.13],
          light(rose),
        )
      else
        flow.row(
          p,
          facing(p, dir, eye, 0.013 + 0.005 * glow),
          mix(0.4, 0.8, u),
          22,
          0,
          [0, 1, 1.37 + 0.32 * glow, 1],
          light(white),
        )
    }
    flow.endStrip()
  }
  const x = cross(dir, abs(dir.y) < 0.95 ? up : s.side).normalize(),
    spear = formed * (1 - smooth(land - 0.15, land, t))
  for (let k = 0; k < 3; k++) {
    const lean = rotate(x, dir, 120 * k + t * 90)
    petals.petal(
      add(head, dir, -0.056),
      dir,
      lean,
      0.004,
      0.63 * spear,
      0.082 * spear,
      headPose,
      0,
      12,
      6,
      61 + k,
      0.2 * glow,
      0.9,
      0,
      0.8,
      0,
      white,
    )
    petals.petal(
      add(tail, dir, 0.08),
      scale(dir, -1),
      lean,
      0.006,
      0.35 * formed,
      0.072 * formed,
      leafPose,
      0,
      10,
      4,
      65 + k,
      0.2,
      0.85,
      0,
      0.5,
      0,
      white,
    )
    const binormal = cross(dir, lean)
    flow.beginStrip()
    for (let j = 0; j <= 18; j++) {
      const u = j / 18,
        a = 6.4 * u - 3.9 * t
      const p = lerp(tail, head, u).addScaledVector(
        orbit(lean, binormal, a),
        0.086 * sin(Math.PI * u) * formed,
      )
      flow.row(
        p,
        facing(p, dir, eye, 0.012),
        u,
        53 + k,
        2.5 * t,
        [0.16, 5, (0.42 + 0.26 * glow) * formed, 0.22],
        light(k ? rose : warm),
      )
    }
    flow.endStrip()
  }
}

function tipFlower(s: Stage) {
  const { t, opened, petals, glow, view } = s
  if (t < draw || t > land + 0.45) return
  const origin = t < release ? s.point : t < land ? s.projectile : add(s.target, up, 0.3)
  const axis = t < release ? s.arrow : t < land ? s.velocity : vec(0, -1)
  const x = cross(axis, abs(axis.y) < 0.95 ? up : s.side).normalize()
  const fly = smooth(release, release + 0.14, t),
    shatter = smooth(land, land + 0.4, t)
  const peak = t >= full ? exp(-(t - full) * 2.6) : 0
  const spin = 16 * t + 64 * exp(-(t - draw) * 1.8) + (t > release ? (t - release) * 480 * fly : 0)
  const size = mix(tipSize, 1.46, fly) * (s.host.params.budSize ?? 1)
  s.bowHeart.set(add(origin, axis, 0.35), size, 0.8 + 0.1 * opened, t)
  const col = solid(white, 1 - smooth(land + 0.2, land + 0.45, t))
  let pulse = 0
  for (let i = 0; i < opened; i++) {
    const age = t - petalTime(i),
      h = hash(i, 5),
      phase = age * (3.5 + h) + 2.4 * i
    const heat = 0.44 * exp(-age * 4.5) + 0.14 * peak
    let pose = closed.unfurl(open, age, 0.58 + h * 0.11, 0.1 + 0.045 * h)
    const free = smooth(0.07, 0.28, age)
    pose.a2 += 4 * sin(phase) * free
    pose.a3 += (12 * (h - 0.5) + 9 * sin(phase - 0.95)) * free
    pose.helix += 0.1 * (hash(i, 6) - 0.5)
    if (fly > 0) pose = pose.mix(flying, fly)
    const len = size * (0.9 + 0.2 * hash(i, 3)),
      lean = rotate(x, axis, 60 * i + spin)
    petals.petal(
      origin,
      axis,
      lean,
      0.04,
      len,
      len * 0.298,
      pose,
      0.12,
      28,
      12,
      i + 1,
      heat,
      0.98,
      shatter,
      0.3,
      -1,
      col,
      -24 * free * (1 - fly),
      0.075 * free,
      phase,
      0,
      0.24 * free,
    )
    pulse = max(pulse, exp(-age * 5))
  }
  if (t >= full) {
    for (let i = 0; i < 6; i++) {
      const age = t - full - hash(i, 73) * 0.085
      if (age <= 0) continue
      let pose = closed.unfurl(small, age, 0.46, 0.08)
      if (fly > 0) pose = pose.mix(flying, fly)
      const lean = rotate(x, axis, 60 * i + 30 + spin)
      petals.petal(
        origin,
        axis,
        lean,
        0.025,
        size * 0.5,
        size * 0.118,
        pose,
        0,
        18,
        8,
        i + 71,
        0.1 + 0.22 * peak,
        0.96,
        shatter,
        0.85,
        -1,
        col,
        -14,
        0.08,
        age * 4 + i * 1.9,
        0,
        0.2,
      )
    }
  }
  if (!opened || shatter >= 1) return

  const amount = opened / 6,
    vis = 1 - shatter
  s.filigree(
    origin,
    axis,
    x,
    size * 0.44,
    spin * rad,
    smooth(1.2, 2.28, t) * vis * (1 - fly) * (0.57 + 0.21 * peak),
    12,
  )
  s.halo(
    origin,
    size * (0.53 + 0.38 * amount) * (1 + 0.15 * pulse + 0.12 * peak),
    light(tint(magenta, rose, 0.26), (0.41 + 0.18 * pulse + 0.11 * peak) * vis),
    2.2,
    0,
  )
  if (t < release)
    s.sprite(
      s.back,
      origin,
      size * 1.6,
      1,
      light(rose, (0.25 + 0.24 * peak) * amount),
      0,
      0,
      1,
      -spin * rad,
      0.17,
    )
  s.halo(
    origin,
    (0.088 + 0.045 * amount) * (1 + 0.3 * pulse + 0.4 * peak),
    light(white, 0.9 * vis),
    2.6,
    0.5,
    1.1,
  )
  const star = (0.26 + 0.2 * amount) * (1 + pulse * 0.25 + 0.4 * peak)
  s.billboard(
    glow,
    origin,
    star,
    star,
    1,
    0,
    [60, 3, 0.3, 0.32 + 0.2 * peak],
    light(blush, vis),
    0.35 + t * 0.2,
  )
  if (t < release) {
    for (let k = 0; k < 3; k++) {
      const show = smooth(0, 0.35, t - (draw + 0.15 + 0.5 * k))
      if (show <= 0) continue
      const tilt = (58 + 9 * k) * rad,
        turn = 40 * k + t * (14 + 6 * k)
      const e1 = rotate(x, axis, turn + 25)
      const e2 = linear(cross(axis, e1), cos(tilt), axis, sin(tilt))
      const r = size * (0.99 + 0.103 * k) * (1 + 0.04 * pulse + 0.05 * peak)
      glow.quad(
        origin,
        scale(e1, r),
        scale(e2, r),
        2,
        k * 0.31 + t * (0.19 + 0.04 * k),
        [0.93, 0.0042, 0, 0],
        light(k === 1 ? rose : magenta, show * (0.29 + 0.14 * peak + 0.12 * pulse)),
      )
    }
    if (t >= full) {
      const f = smooth(full, full + 0.12, t),
        on = add(s.arrow, view, -s.arrow.dot(view)).normalize()
      glow.quad(
        add(origin, on, -0.6),
        scale(on, 6.5 * f),
        scale(cross(view, on), 0.22),
        1,
        0,
        [40, 2, 0.06, 0.78],
        light(blush, f),
      )
    }
  }
  s.lamp(
    s.lightA,
    add(origin, axis, 0.15).addScaledVector(view, -0.2),
    tint(magenta, rose, 0.75),
    9 + 8 * amount,
    (3.25 + 8.35 * amount + 3.2 * peak + 2.52 * pulse) * vis,
  )
}

// Six curved ribbons sit in front of the lens. The clear central opening follows their geometry.
function mantle(s: Stage, amount: number, off: number) {
  const { t, mantleAspect: aspect, fov, right, sky, eye, view, flow } = s
  const gain = smooth(draw - 0.025, draw + 0.36, t) * off * (0.71 + 0.39 * amount)
  if (gain < 0.002) return
  const height = Math.tan(fov * rad * 0.5)
  const pace = 0.57 * (t - draw) + 0.41 * smooth(full - 0.7, release + 0.15, t)
  for (let i = 0; i < 6; i++) {
    const seed = hash(i, 620),
      phase = seed * tau
    const begin = (i * tau) / 6 + pace + 0.19 * sin(t + phase)
    const span = 1.94 + 0.42 * seed
    const color = tint([0.55, 0.024, 0.36, 1], [1, 0.13, 0.36, 1], seed)
    flow.beginStrip()
    for (let j = 0; j <= 50; j++) {
      const u = j / 50,
        a = begin + span * u
      const x = cos(a),
        y = sin(a)
      const ripple = sin(3.4 * a + phase - 3 * t + 0.48 * cos(7 * u + t)),
        taper = sat(sin(Math.PI * u))
      const radius =
        1.19 -
        0.445 * u +
        0.104 * ripple +
        0.026 * sin(12 * u + phase - 3.7 * t) +
        0.16 * (1 - off) +
        0.055 * cos(phase + t * 1.56)
      const depth = 0.68 + 0.47 * seed + 0.19 * ripple
      const outline = pow(pow(abs(x), 2.6) + pow(abs(y), 2.6), -1 / 2.6)
      const radial = linear(right, aspect * x, sky, y).multiplyScalar(depth * height * outline)
      const p = add(eye, view, depth).addScaledVector(radial, radius)
      const width = (0.108 + 0.056 * seed + 0.037 * ripple) * (0.19 + 0.81 * taper)
      flow.row(
        p,
        scale(radial, width),
        u,
        i + seed,
        t * (1.22 + 0.32 * seed),
        [0, -50, gain * taper, amount],
        color,
      )
    }
    flow.endStrip()
  }
}

function charge(s: Stage) {
  const { t, opened, point, arrow, bowUp, bowSide, string, flow, eye, base, front } = s
  if (t < draw - 0.05 || t > release + 0.75) return
  const charging = smooth(draw - 0.035, draw + 0.34, t) * (0.65 + (0.35 * opened) / 6)
  const off = 1 - smooth(release, release + 0.18, t),
    amount = charging * off
  mantle(s, charging, off)
  s.vortex(
    add(point, arrow, -0.45),
    arrow,
    bowUp,
    9,
    t,
    4.4,
    3.8,
    0.6,
    0.24,
    amount * 1.08,
    7,
    0.8,
    light(magenta, 1.17),
    light(rose, 1.15),
    -0.06,
    0.4,
    0.31,
    -21.5,
  )
  s.vortex(
    add(point, arrow, -0.45),
    arrow,
    bowUp,
    6,
    t + 3.1,
    3.3,
    2.4,
    0.9,
    0.023,
    amount,
    17,
    1.2,
    solid(blush, 0.6),
    solid(rose, 0.6),
    0.2,
    0.3,
    0.25,
  )
  s.vortex(
    add(point, arrow, -0.3),
    arrow,
    bowUp,
    7,
    t * 0.9 + 1.3,
    4.4,
    3.75,
    0.51,
    0.43,
    amount * 1.07,
    27,
    0.56,
    solid(tint(deep, rose, 0.27), 0.61, 1.83),
    solid(magenta, 0.64, 1.46),
    -0.117,
    0.56,
    0.56,
    -11.2,
  )

  const wake = smooth(draw + 0.9, full, t) * off
  if (wake > 0) {
    for (let i = 0; i < 12; i++) {
      const h1 = hash(i, 41),
        h2 = hash(i, 42),
        h3 = hash(i, 43)
      const a = h1 * tau,
        length = (2.6 + 3.2 * h2) * wake,
        spread = 0.3 + 0.95 * h3
      const fan = linear(bowUp, sin(a), bowSide, cos(a) * 0.45)
      flow.beginStrip()
      let prev = point
      for (let j = 0; j <= 12; j++) {
        const k = j / 12,
          u = 1 - k
        const wave = sin(u * 7 - t * (4 + 2 * h3) + h1 * 20) * 0.18 * u
        const p = add(string, arrow, -(0.1 + u * length)).addScaledVector(fan, spread * pow(u, 1.35) + wave)
        const along = !j ? arrow : sub(p, prev)
        const visible = wake * smooth(1.1, 2.8, eye.distanceTo(p))
        flow.row(
          p,
          facing(p, along, eye, (0.1 + 0.16 * h2) * (0.5 + 0.5 * u)),
          k,
          40 + i,
          -t * 3.5 + h1 * 7,
          [0.15, -40, visible * 0.75, 0.32],
          solid(i % 3 ? magenta : rose, 0.7 * visible),
        )
        prev = p
      }
      flow.endStrip()
    }
  }
  const near = 1 - sat((s.height - 1) / 2.5)
  if (near > 0 && amount > 0) {
    const lit = amount * near,
      anchor = add(base, front, 0.9)
    s.floor(
      add(base, up, 0.04),
      8.5,
      5,
      0.37,
      [t * 1.8, 0, 0, 0.4 * smooth(full - 0.3, full, t)],
      light(tint(magenta, rose, 0.4), 0.7 * lit),
    )
    s.floor(add(anchor, up, 0.05), 9, 10, 0, [0, 0.15, 1, 0], light(rose, (0.32 + 0.07 * opened) * lit))
    s.groundFlow(
      anchor,
      14,
      t,
      9,
      0.7,
      0.45,
      0.2,
      lit,
      81,
      0.75,
      solid(magenta, 0.7, 1.1),
      solid(deep, 0.6, 1.8),
      0.25,
    )
  }
  if (t < release) return
  const { burstAt, launch, aim, glow } = s
  const a = t - release,
    k = a / 0.25
  if (a < 0.7) {
    const q = a / 0.7,
      grow = 1 - exp(-a * 8)
    s.halo(burstAt, 0.45 + 1.2 * grow, light(tint(rose, warm, 0.35), (1 - q) ** 2 * 0.8), 2.4, 0.16, 1.4)
    s.billboard(
      glow,
      burstAt,
      0.4 + 1.4 * grow,
      0.4 + 1.4 * grow,
      2,
      0.7,
      [0.9, 0.02, 0, 0.08],
      light(rose, (1 - q) * 0.6),
    )
    s.billboard(
      glow,
      burstAt,
      0.9 + 1.7 * grow,
      0.9 + 1.7 * grow,
      6,
      0.19,
      [a * 2, 0.58, 1, 0],
      light(rose, (1 - q) ** 2 * 0.55),
      a,
    )
    if (near > 0) {
      const foot = add(base, front, 0.5).addScaledVector(up, 0.06)
      s.floor(
        foot,
        11,
        9,
        0.4,
        [0.5, 0.12 + 0.85 * grow, 1.4 * (1 - q) ** 2, 0],
        light(tint(rose, warm, 0.3), near),
      )
      s.floor(add(foot, front, 3.5), 6, 0, 0, [2.2, 0.2, 1, 0], light(rose, 0.55 * (1 - q) * near))
    }
  }
  if (k < 1) {
    const r = 0.4 + 3.2 * (1 - (1 - k) ** 2)
    glow.quad(
      add(launch, aim, 0.3 + 1.5 * k),
      scale(bowUp, r),
      scale(bowSide, r),
      2,
      0.2,
      [0.9, 0.04 * (1 - k), 0, 0.1],
      light(rose, 1 - k),
    )
    s.halo(launch, 0.6 + 1.3 * k, light(rose, (1 - k) * 0.8), 2, 0.18)
  }
}

function flight(s: Stage) {
  const { t, flow, eye, side, projectile } = s
  if (t < release || t > land + 0.75) return
  const k = s.flight(t),
    after = max(0, t - land) / 0.75,
    head = min(1, k)
  const tail = mix(min(max(0, k - 0.38), head * 0.25 * smooth(0.5, 1, k)), 1, after * after)
  if (tail >= head) return
  const gain = 1 - smooth(0.36, 1, after)
  const trail = s.host.params.arrowTrail ?? 1
  for (let pass = 0; pass < 5; pass++) {
    flow.beginStrip()
    let prev = s.path(tail)
    for (let j = 0; j <= 64; j++) {
      const u = j / 64,
        v = mix(tail, head, u)
      const c = s.path(v),
        dir = s.direction(v)
      if (pass === 0) {
        const width = 1.15 * mix(0.45, 1, min(1, (head - tail) * 5)) * (1 - 0.7 * after) * trail
        flow.row(
          c,
          facing(c, dir, eye, width),
          u,
          80,
          t * 4,
          [0.12, -30, 0.92 * gain, 0.43],
          solid(rose, 0.8 * gain),
        )
      } else if (pass === 1) {
        const width = (0.07 * u + 0.03) * (1 - 0.7 * after) * trail
        flow.row(
          c,
          facing(c, dir, eye, width),
          mix(0.3, 0.84, u),
          81,
          t * 4,
          [0, 1, 0.96 * gain * smooth(0, 0.18, u), 0.62],
          light(blush),
        )
      } else if (pass === 2) {
        const width = (0.5 + 0.55 * (1 - u)) * (1 - 0.6 * after) * trail
        flow.row(
          c,
          facing(c, dir, eye, width),
          u,
          83,
          t * 6,
          [0.05, -22.5, 0.65 * gain, 0.15],
          light(magenta, 0.85),
        )
      } else {
        const strand = pass - 3,
          n1 = cross(dir, side).normalize(),
          n2 = cross(dir, n1)
        const a = v * 40 + strand * Math.PI,
          r = (0.12 + 0.9 * (1 - u) * min(1, (head - v) * 6)) * (1 - 0.5 * after) * trail
        const p = add(c, orbit(n1, n2, a), r)
        const along = !j ? dir : sub(p, prev)
        flow.row(
          p,
          facing(p, along, eye, 0.055 * (0.4 + u) * trail),
          mix(0.15, 1, u),
          84 + strand,
          t * 3,
          [0.15, 6, 0.75 * gain, 0.3],
          light(strand ? magenta : blush),
        )
        prev = p
      }
    }
    flow.endStrip()
  }
  if (t < land) {
    s.halo(projectile, 1.4, light(magenta, 0.4), 1.8, 0)
    s.halo(projectile, 0.32, light(white), 2.4, 0.4, 1.1)
    s.lamp(s.lightA, projectile, rose, 16, 7)
  }
}

export function drawBow(s: Stage) {
  if (s.t >= land + 0.75) return
  bow(s)
  arrow(s)
  tipFlower(s)
  charge(s)
  flight(s)
}

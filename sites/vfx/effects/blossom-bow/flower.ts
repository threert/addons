import { drawStrike } from './strike.ts'
import type { Stage } from './stage.ts'
import type { V } from './math.ts'
import {
  Pose,
  add,
  blush,
  burst,
  cos,
  cross,
  deep,
  drop,
  exp,
  fade,
  facing,
  gather,
  gone,
  hash,
  land,
  lerp,
  light,
  magenta,
  max,
  min,
  mix,
  orbit,
  pow,
  rad,
  rose,
  rotate,
  scale,
  sin,
  smooth,
  solid,
  sqrt,
  sub,
  tau,
  tint,
  up,
  warm,
} from './math.ts'

const counts = [19, 16, 13, 9, 12]
const lengths = [8.5, 7.2, 5.8, 3.8, 12],
  widths = [0.7, 0.62, 0.54, 0.44, 0.2]
const heat = [0, 0.3, 0.6, 1, 0.15],
  turns = [0, 0.5, 0.25, 0.75, 0.4]
const sprout = new Pose(8, 6, 4, 2, 0.5, 0, 0.4, 0.15, 0.5)
const spread = [
  new Pose(34, 70, 89, 92, 0.16, 0, 0.38, 1.62, 2.2),
  new Pose(27, 52, 74, 78, -0.16, 0, 0.4, 1.7, 2.23),
  new Pose(18, 38, 56, 49, 0.18, 0, 0.43, 1.78, 2.3),
  new Pose(11, 24, 32, 15, -0.15, 0, 0.45, 1.96, 2.08),
  new Pose(52, 78, 91, 78, 0.25, 0, 0.22, 1.16, 1.28),
]
const bud = [
  new Pose(88, 25, -38, -96, 0.55, 0, 0.22, 1, 0.36),
  new Pose(88, 25, -38, -96, -0.6, 0, 0.22, 1, 0.36),
  new Pose(86, 24, -38, -94, 0.5, 0, 0.22, 1, 0.5),
  new Pose(80, 22, -36, -90, -0.4, 0, 0.25, 1, 0.7),
  new Pose(88, 25, -38, -100, 1.1, 0, 0.2, 1, 1),
]
const droplet = [
  new Pose(72, 4, -24, -10, 0.55, 0, 0.2, 0.95, 0.44),
  new Pose(71, 4, -24, -10, 0.6, 0, 0.2, 0.95, 0.44),
  new Pose(70, 4, -23, -10, 0.5, 0, 0.2, 0.95, 0.54),
  new Pose(64, 4, -21, -9, 0.45, 0, 0.22, 0.95, 0.7),
  new Pose(72, 4, -24, -10, 0.8, 0, 0.2, 0.95, 0.9),
]
const crown = [
  new Pose(29, 60, 88, 105, 0.1, 0, 0.55, 2.28, 3.4),
  new Pose(22, 46, 68, 86, -0.12, 0, 0.55, 2.58, 3.3),
  new Pose(14, 28, 42, 52, 0.12, 0, 0.6, 2.86, 3.32),
  new Pose(10, 20, 26, 10, -0.12, 0, 0.65, 2.98, 3.14),
  new Pose(52, 74, 86, 92, 0.22, 0, 0.15, 1.68, 2.0),
]

// Stagger the opening, interlace opposite rings during closure, then unfurl from the heart outward.
function drawPetals(
  s: Stage,
  age: number,
  b: number,
  charging: number,
  gathering: number,
  late: number,
  erode: number,
) {
  const { t, target, side, giant } = s
  const origin = add(target, up, 0.25),
    open = b >= 0
  const { params } = s.host
  const spin =
    (8 * age + 50 * gathering + 230 * charging ** 2 + (open ? 12 * b : 0)) * (params.flowerSpin ?? 1)
  // Keep the authored maximum (15,471 vertices) and pair the outer streamers.
  const density = min(1, max(0.4, (params.petalDensity ?? 100) / 100))
  const tremble = open ? 0 : charging
  const heatAll = 0.3 * exp(-age * 5) + (open ? 0.5 * exp(-b * 5) : charging ** 2 * 0.12)
  const color = tint([1, 1, 1, 1], [0.66, 0.22, 0.3, 1], smooth(fade - 0.5, fade + 0.45, t))
  const shrink = 1 - 0.07 * tremble
  for (let l = 0; l < 5; l++) {
    const n = l === 4 ? 2 * Math.round((counts[l] * density) / 2) : Math.round(counts[l] * density)
    for (let p = 0; p < n; p++) {
      if (l === 4 && open && (p & 1) === 1) continue
      const id = l * 31 + p,
        h = hash(id, 1),
        h2 = hash(id, 2),
        h3 = hash(id, 3)
      const time = age - 0.065 * h - 0.027 * l
      const kOpen = smooth(0, 0.21, time)
      const kBud = smooth(0.75 + 0.05 * l + 0.15 * h, 1.7 + 0.1 * h, age)
      const kDrop = smooth(1.75, 2.4, age)
      const wait = (l < 4 ? (3 - l) * 0.054 : 0.21) + 0.074 * h
      const kb = smooth(0, 0.23, b - wait)
      const first = kOpen * (1 - kBud),
        free = max(first, kb)
      let pose = sprout.unfurl(spread[l], time, 0.64 + 0.08 * h2, 0.08 + 0.04 * h3)
      if (kBud > 0) pose = pose.mix(bud[l], kBud)
      if (kDrop > 0) pose = pose.mix(droplet[l], kDrop)
      if (tremble > 0) {
        pose.helix += 0.18 * tremble * Math.sign(pose.helix)
        pose.a1 += sin(t * 43 + h * 9) * 1.3 * tremble
      }
      if (kb > 0) {
        const folded = pose.length
        pose = pose.unfurl(crown[l], b - wait, 0.72 + h2 * 0.09, 0.105 + h3 * 0.06)
        pose.length = mix(folded, crown[l].length, smooth(0, 0.34, b - wait))
        pose.twist += (h - 0.5) * 0.62 * kb
        pose.a3 += (h2 - 0.5) * 26 * kb
        pose.a1 += (h - 0.5) * 12 * kb
        pose.a2 += (h2 - 0.5) * 14 * kb
        pose.length *= 1 + ((h3 - 0.5) * 0.21 + 0.018 * late) * kb
        pose.helix += (h - 0.5) * 0.26 * kb
        pose.cup += (h3 - 0.5) * 0.2 * kb
        pose.a2 += (l < 2 ? 5 : 2) * late
        pose.a3 += (l < 2 ? 8 + 10 * h : l === 3 ? -10 : 4) * late
      } else {
        pose.a2 += (h - 0.5) * 16 * first
        pose.a3 += (h2 - 0.5) * 30 * first
        pose.twist += (h3 - 0.5) * 1.1 * first
        pose.length *= 1 + (h2 - 0.5) * 0.4 * first
        pose.helix += (h3 - 0.5) * 0.3 * first
      }
      const angle = ((p + turns[l] + (h2 - 0.5) * free * 0.27) / n) * 360 + spin * (l % 2 ? 0.8 : 1)
      const lean = rotate(side, up, angle)
      const budK = kBud * (1 - kb)
      const temperature = heatAll * (0.7 + 0.6 * h) + 0.05 * budK
      if (budK > 0) {
        pose.width *= 1 + (h3 - 0.35) * 0.9 * budK
        pose.helix += (h - 0.5) * 0.5 * budK
        pose.a1 += (h2 - 0.5) * 12 * budK
      }
      const stray = h > 0.72 && l !== 3 ? budK * (1 - 0.75 * kDrop) : 0
      if (stray > 0) {
        pose.a3 += 150 * stray
        pose.a2 += 36 * stray
        pose.length *= 1 + 0.2 * stray
      }
      if (l < 4) {
        pose.width *= 1 + free * ((l < 2 ? 0.19 : 0.34) + (h2 - 0.5) * 0.26)
        pose.cup += (0.016 + 0.071 * h) * free
        pose.twist += (p & 1 ? -0.28 : 0.38) * free
        pose.a2 += (l === 0 ? 5.8 : l === 1 ? -2.5 : 0) * kb
        pose.a3 += (h3 - 0.5) * 19 * free
      }
      const strap = l === 4 ? 0.3 : mix(1, mix(0.27 + 0.19 * h3, 0.31 + 0.19 * h3, kb), free)
      const hookOpen = l < 2 ? 30 + 50 * h2 : l === 2 ? 20 + 40 * h2 : -(25 + 35 * h2)
      const hook = l === 4 ? 30 * free : mix(-(25 + 50 * h2) * first, hookOpen, kb)
      const sway = l === 4 ? 0.3 + 0.3 * free : (h - 0.5) * mix(0.7, 0.3, kb) * free + 0.45 * stray
      const phase = h * 9 + age * (l === 4 ? 3.4 : 1.8 + 0.8 * h3)
      pose.a2 += 3.8 * free * sin(phase)
      pose.a3 += 9.5 * free * sin(phase - 1.05)
      // Keep the clasped bud fitted to the pillar while the petals are closed.
      pose.length *= mix(1, params.petalLength ?? 1, free)
      giant.petal(
        origin,
        up,
        lean,
        (0.32 + 0.7 * kb) * shrink,
        lengths[l] * shrink,
        widths[l] * shrink,
        pose,
        strap,
        26,
        l === 4 ? 4 : 8,
        id + 0.5,
        temperature,
        1,
        erode,
        heat[l],
        1 + budK,
        color,
        hook,
        sway,
        phase,
        0.7 * budK,
        0.22 * free + 0.045 * budK,
        0.36,
      )
    }
  }
}

export function drawFlower(s: Stage) {
  const { t, target, side, front, eye, view, right, sky, back, glow, veil, flow } = s
  if (t < land || t >= gone) return
  const age = t - land,
    b = t - burst,
    open = b >= 0
  const charge = smooth(drop, burst, t),
    close = smooth(gather, drop, t)
  const erode = smooth(fade, gone, t),
    alive = 1 - erode
  const late = open ? smooth(0.3, fade - burst, b) : 0
  const appear = smooth(0, 0.2, age),
    early = smooth(0, 0.32, age) * (1 - close),
    opened = smooth(0, 0.42, b)
  const heart = add(target, up, mix(1.5, 2.3, close) + 1.75 * early + 2.35 * opened)
  const power =
    alive *
    (open
      ? 1.25 * (1 - 0.45 * late) + 3.2 * exp(-b * 2.2)
      : mix(
          0.94 + 1.1 * exp(-age * 3),
          0.95 + 1.7 * charge ** 2 * (1 + 0.09 * sin(age * 14 + 12 * charge ** 2)),
          close,
        ))
  s.flowerHeart.set(heart, open ? mix(2.8, 8.7, opened) : mix(6.8, 2.8, close), power, t)
  const dim =
    smooth(0, 0.5, age) * alive * mix(0.035, 0.083, close) * (open ? mix(0.55, 1, smooth(0, 0.6, b)) : 1)
  s.billboard(veil, add(eye, view, 2), 9, 6, 0, 0, [0.25, 0, 1, 0], [0, 0, 0, dim])

  drawStrike(s, b)

  // Twelve banks of smoke, lit from the heart. Three of these sit just above the floor.
  const flat = view.clone().setY(0)
  const away = flat.lengthSq() > 1e-4 ? flat.normalize() : front
  const flank = cross(up, away)
  const smoke = appear * alive * (0.5 + 0.2 * close + 0.3 * charge + (open ? 0.3 * exp(-b * 0.8) : 0))
  const swell = open ? 1 + 0.5 * (1 - exp(-b * 2.5)) : 0.7 + 0.3 * close,
    lamp = min(power, 3.4)
  for (let i = 0; i < 12; i++) {
    const h1 = hash(i, 91),
      h2 = hash(i, 92),
      h3 = hash(i, 93),
      h4 = hash(i, 94)
    const low = i >= 9,
      size = (low ? 4.5 + 2 * h1 : 7.5 + 4.5 * h1) * swell
    const p = low
      ? (i === 11
          ? add(target, away, 5)
          : add(target, flank, (i === 9 ? -1 : 1) * (11 + 5 * h2)).addScaledVector(away, -(1 + 2 * h3))
        ).addScaledVector(up, size * 0.45)
      : add(target, away, 5 + 7 * h3)
          .addScaledVector(flank, (h2 - 0.5) * 36)
          .addScaledVector(up, 2.5 + 8.5 * h4)
    p.addScaledVector(flank, sin(t * 0.23 + h1 * 9) * 0.8)
    p.y += sin(t * 0.31 + h2 * 7) * 0.4 + (open ? 1.2 * (1 - exp(-b)) : 0)
    const rel = sub(heart, p)
    s.billboard(
      back,
      p,
      size * 1.25,
      size,
      20,
      h2,
      [
        rel.dot(right) / (size * 1.25),
        rel.dot(sky) / size,
        lamp * (low ? 0.058 : 0.082) * smoke,
        0.52 * age + 4.2 * h4,
      ],
      [0.119, 0.016, 0.036, min(0.137, 0.113 * smoke)],
    )
  }
  const glowR = open ? 11 + 2 * exp(-b * 3) : mix(7.4, 4.6 + 1.6 * charge, close)
  s.sprite(
    back,
    heart,
    glowR * 1.7,
    0,
    light(tint(magenta, rose, 0.3), min(0.26 * alive + 0.31 * power, 0.82) * appear),
  )
  s.sprite(
    back,
    heart,
    glowR * 0.79,
    0,
    light(tint(rose, warm, 0.45), min(0.4 * power, 0.95) * appear),
    0,
    0.3,
    1 + 0.3 * min(power, 2.5),
  )
  const rays =
    (open ? 0.55 * exp(-b * 1.3) + 0.31 * (1 - late) : 0.5 * charge ** 2 + 0.12 * close + 0.38 * early) *
    alive
  if (rays > 0.01) {
    const rr = open ? 30 * (1 - 0.6 * exp(-b * 6)) : 8 + 6 * charge + 10 * early
    s.sprite(back, heart, rr, 1, light(tint(rose, warm, 0.25), rays), 0, 0.25, 1.2, t * 0.05)
    s.sprite(back, heart, rr * 1.35, 1, light(magenta, rays * 0.6), 0, 0, 1, 1.1 - t * 0.035)
    s.sprite(glow, heart, rr * 0.75, 1, light(tint(rose, warm, 0.5), rays * 0.36), 0, 0.2, 1, -t * 0.08)
  }
  drawPetals(s, age, b, charge, close, late, erode)
  const gleam = (early + opened) * alive
  s.filigree(heart, up, side, 5.6 + 4.2 * opened, 0.31 * age, 0.59 * gleam, 19)

  const glare = open
    ? 0.37 + 0.28 * exp(-b * 2) - 0.17 * late
    : 0.28 * early + 0.15 * exp(-age * 3) + close * (0.1 + 0.3 * charge ** 2)
  const glareR = open ? 3.7 + 1.2 * exp(-b * 4) : mix(3.5, 1.5 + 1.2 * charge, close)
  s.sprite(
    glow,
    heart,
    open ? 21 : 6.5 + 4 * charge,
    0,
    light(tint(magenta, rose, 0.6), min(0.05 * power, 0.15) * appear),
  )
  s.sprite(
    glow,
    heart,
    glareR * 1.48,
    0,
    light(tint(magenta, rose, 0.7), glare * alive),
    0,
    0.1,
    1 + 0.25 * min(power, 3),
  )
  if (gleam > 0)
    s.billboard(glow, heart, 6.8 + opened * 2.2, 1.05, 1, 0, [20, 4, 0.14, 0.64 * gleam], light(rose), 0.08)
  s.sprite(
    glow,
    heart,
    glareR * 0.36,
    0,
    light(warm, min(1, glare * 1.6) * alive),
    0,
    0.5,
    1.5 + 0.45 * min(power, 3),
  )

  const pool = open ? 34 : mix(18, 15 + 7 * charge, close)
  s.floor(
    add(target, up, 0.07),
    pool,
    10,
    0,
    [0, 0, 1, 0],
    light(tint(magenta, rose, 0.6), min(0.13 * power, 0.42) * appear),
  )
  s.floor(
    add(target, up, 0.08),
    pool * 0.36,
    10,
    0,
    [0, 0.2, 1, 0],
    light(tint(rose, warm, 0.35), min(0.12 * power, 0.36) * appear),
  )
  if (age < 0.6) {
    const q = age / 0.6,
      cr = 3 + 11 * (1 - (1 - q) ** 2)
    s.floor(add(target, up, 0.09), cr, 14, 0, [0.2, 0.4, 1.1 * (1 - q), 0], light(rose, 1 - q))
  }
  if (open && b < 1) {
    const cr = 36 * (1 - exp(-b * 3.4)),
      cf = pow(1 - b, 1.3)
    s.floor(add(target, up, 0.09), cr, 14, 0, [0.2, 0.45, 1.2 * cf, 0], light(tint(rose, warm, 0.2), cf))
  }
  const inward = 0.5 * age + 1.3 * max(0, t - gather) - (open ? 9 * (1 - exp(-b * 2.5)) + 1.4 * b : 0)
  const ring = age < 0.6 ? 0.05 + (0.5 * age) / 0.6 : open && b < 0.9 ? 1 - exp(-b * 4) : 0
  const ringGain = age < 0.6 ? 1 - age / 0.6 : open && b < 0.9 ? (1 - b / 0.9) * 0.3 : 0
  const emblem =
    smooth(0, 0.25, age) * (1 - smooth(gather, gather + 0.7, t)) +
    0.7 * smooth(drop - 0.2, drop + 0.3, t) * (open ? exp(-b * 1.2) * 1.4 : 1)
  const floor =
    (0.2 + 0.1 * close + 0.16 * charge + (open ? 0.15 * exp(-b * 2.5) - 0.12 * smooth(0.5, 1.2, b) : 0)) *
    alive *
    appear
  s.floor(
    add(target, up, 0.05),
    24,
    5,
    0.61,
    [inward, ring, ringGain * 0.7, emblem * 0.8],
    light(tint(magenta, rose, 0.5), floor),
  )

  const suck = smooth(gather - 0.15, gather + 0.5, t) * (1 - smooth(burst - 0.12, burst, t))
  if (suck > 0) {
    s.vortex(
      add(target, up, 4.7 + 1.2 * charge),
      up,
      side,
      8,
      t,
      11.8,
      4.5 + 1.2 * charge,
      0.74,
      0.54,
      suck * 0.85,
      126,
      0.43,
      solid(deep, 0.72, 1.7),
      solid(magenta, 0.7),
      0.13,
      0.46,
      0.4,
      -11.6,
    )
    s.groundFlow(
      target,
      30,
      t,
      21,
      3.4,
      0.55,
      0.42,
      suck,
      61,
      0.5,
      solid(magenta, 0.55, 0.95),
      solid(deep, 0.5, 1.8),
      0,
    )
    s.groundFlow(
      target,
      14,
      t + 1.7,
      13,
      2.6,
      0.9,
      0.16,
      suck,
      71,
      0.85,
      solid(rose, 0.6),
      solid(magenta, 0.55),
      0.15,
    )
  }

  const pillar = smooth(drop - 0.15, drop + 0.25, t) * (1 - smooth(burst, burst + 0.25, t))
  if (pillar > 0) {
    const foot = add(target, up, 5.2),
      top = add(foot, up, 46 * pillar)
    const w =
      (0.13 + 0.09 * charge + 0.02 * sin(t * 31)) * pillar + 0.7 * smooth(burst - 0.08, burst + 0.05, t)
    for (let pass = 0; pass < 2; pass++) {
      flow.beginStrip()
      for (let j = 0; j <= 8; j++) {
        const u = j / 8,
          p = lerp(foot, top, u)
        flow.row(
          p,
          facing(p, up, eye, pass ? w * 0.3 : w),
          mix(0.34, 0.84, u),
          95 + pass,
          t * 5,
          pass ? [0, 1, 1.5, 1] : [0.1, 4, 0.7, 0.2],
          light(pass ? blush : rose),
        )
      }
      flow.endStrip()
    }
  }
  if (open) shock(s, heart, b)
  s.lamp(
    s.lightB,
    add(heart, up, 0.5),
    tint(magenta, rose, 0.58 + 0.12 * min(power, 3)),
    44 + 24 * (open ? 1 : charge),
    2.2 * alive + 5 * min(power, 2.6),
  )
}

// The flash is a world-space surface behind the player. Foreground silhouettes still write depth.
function shock(s: Stage, heart: V, b: number) {
  const { eye, view, flow, glow, target, side, front } = s
  if (b < 0.6) {
    const to = sub(heart, eye),
      dist = to.length()
    if (to.dot(view) > 0.5) {
      const depth = max(2, dist * 0.8),
        half = depth * Math.tan(s.fov * 0.5 * rad) * 1.78 * 1.7
      const horizon = (-depth * (to.y / max(0.1, sqrt(max(0.01, dist * dist - to.y * to.y))))) / half
      const a = exp(-max(0, b - 0.09) * 5.5) * smooth(0.03, 0.05, b)
      const clear = mix(-0.6, 1.25, smooth(0.07, 0.52, b))
      const at = add(eye, to, depth / dist)
      s.billboard(
        glow,
        at,
        half,
        half,
        8,
        horizon,
        [clear, 0.6, 1, 0.35],
        solid([1, 0.16, 0.41, 1], 0.45 * a, 0.49 * a),
      )
      if (b > 0.03 && b < 0.5) {
        const lf = pow(1 - b / 0.5, 1.2)
        s.billboard(
          glow,
          add(at, to, -0.3 / dist),
          half * 1.1,
          half * 0.6,
          15,
          0,
          [0.22, 0.45, lf, 0.1 + 0.5 * b],
          light(tint(rose, warm, 0.35), 0.7 * lf),
        )
      }
    }
  }
  if (b < 0.34) {
    const q = b / 0.34,
      size = 5 + 27 * (1 - pow(1 - q, 3)),
      f = pow(1 - q, 1.5)
    s.sprite(glow, heart, size, 3, solid(tint(magenta, rose, 0.75), 0.5 * f), 0.12, 0.17, 0.96 * f, 0.4)
  }
  if (b < 0.55) {
    const q = b / 0.55,
      size = 8 + 36 * (1 - (1 - q) ** 2),
      f = pow(1 - q, 1.4)
    s.sprite(glow, heart, size, 7, light(tint(rose, warm, 0.15), f), 0.1, 0.3, 1.1 * f, -0.7)
    const fade = 1 - q
    for (let i = 0; i < 34; i++) {
      const h1 = hash(i, 51),
        h2 = hash(i, 52),
        h3 = hash(i, 53),
        h4 = hash(i, 54)
      const az = h1 * tau,
        el = mix(4, 64, h2 * h2) * rad
      const d = orbit(side, front, az).multiplyScalar(cos(el)).addScaledVector(up, sin(el))
      const reach = (10 + 24 * h3) * (1 - exp(-b * 7)),
        from = max(1.5, reach - (5 + 9 * h4))
      flow.beginStrip()
      for (let j = 0; j <= 6; j++) {
        const u = j / 6,
          p = add(heart, d, mix(from, reach, u))
        flow.row(
          p,
          facing(p, d, eye, (0.4 + 0.9 * h4) * fade),
          u,
          100 + i,
          b * 6,
          [0.14, -30, 0.9 * fade, 0.5],
          light(i % 3 ? magenta : tint(rose, warm, 0.5), 1.3),
        )
      }
      flow.endStrip()
    }
  }
  if (b < 1.05) {
    const fade = pow(1 - b / 1.05, 1.2),
      radius = 30 * (1 - exp(-b * 2.6)),
      high = mix(3.4, 0.9, b / 1.05)
    for (let pass = 0; pass < 2; pass++) {
      const rr = pass ? radius : radius * 0.93,
        hh = pass ? high : high * 1.5
      flow.beginStrip()
      for (let j = 0; j <= 64; j++) {
        const d = orbit(side, front, (j / 64) * tau)
        const p = add(target, d, rr).addScaledVector(up, hh * 0.5)
        flow.row(
          p,
          scale(up, hh * 0.5).addScaledVector(d, hh * 0.12),
          mix(0.36, 0.84, j / 64),
          140 + pass,
          b * 2,
          pass ? [0.12, -29, 0.8 * fade, 0.25] : [0.3, 46, fade, 0],
          pass ? light(rose) : solid(deep, 0.55 * fade, 0.45),
        )
      }
      flow.endStrip()
    }
  }
}

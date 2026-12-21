import type { Host, Frame } from '../../stage/player.ts'
import * as T from 'three/webgpu'

export const playback = 'frame'
export const tint = [1, 0.35, 0.081]
export const parameters = [
  {
    id: 'height',
    label: 'Hit height',
    value: 2.35,
    min: 0.35,
    max: 8.35,
    step: 0.1,
  },
]

/** SOLSTICE  ·  a captive star in a turning orrery */
type V = T.Vector3
type RGB = [number, number, number]
const v = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z)
const up = v(0, 1),
  east = v(1),
  north = v(0, 0, 1)
const { sin, cos, sqrt, exp, pow, abs, max, min, PI } = Math,
  TAU = 2 * PI
const saturate = (x: number) => max(0, min(1, x))
const smooth = (a: number, b: number, x: number) => {
  const q = saturate((x - a) / (b - a))
  return q * q * (3 - 2 * q)
}
const fract = (x: number) => x - Math.floor(x)
function seed(i: number) {
  return fract(sin(787.542 + i * 884.83) * 11356.941)
}
const white: RGB = [7, 4.6, 1.9],
  gold: RGB = [4.5, 1.58, 0.16],
  ember: RGB = [2.4, 0.19, 0.035]
const flame: RGB = [2.26, 0.24, 0.031],
  orchid: RGB = [0.94, 0.12, 2.75]
const red: RGB = [1.48, 0.03, 0.022],
  amethyst: RGB = [0.6, 0.1, 2.7],
  lilac: RGB = [1.52, 0.75, 3.4]
const adjust = (p: V, x: V, a: number, y: V, b: number) =>
  p.clone().addScaledVector(x, a).addScaledVector(y, b)
const radial = (p: V, x: V, y: V, r: number, a: number) => adjust(p, x, r * cos(a), y, r * sin(a))
const offset = (p: V, x: V, a: number) => p.clone().addScaledVector(x, a)

// Separate buffers for the luminous filaments and the soft optical falloff.
// No per-particle scene objects or materials.
function painter(root: T.Group, cap: number, map: T.Texture | null = null) {
  const geo = new T.BufferGeometry()
  const xyz = new T.BufferAttribute(new Float32Array(cap * 3), 3).setUsage(T.DynamicDrawUsage)
  const rgb = new T.BufferAttribute(new Float32Array(cap * 3), 3).setUsage(T.DynamicDrawUsage)
  const tex = new T.BufferAttribute(new Float32Array(cap * 2), 2).setUsage(T.DynamicDrawUsage)
  const idx = new T.BufferAttribute(new Uint16Array(cap * 6), 1).setUsage(T.DynamicDrawUsage)
  geo.setAttribute('position', xyz)
  geo.setAttribute('color', rgb)
  if (map) geo.setAttribute('uv', tex)
  geo.setIndex(idx)
  const mat = new T.MeshBasicMaterial({
    map,
    vertexColors: true,
    fog: false,
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
    side: T.DoubleSide,
  })
  mat.forceSinglePass = true
  const mesh = new T.Mesh(geo, mat)
  mesh.frustumCulled = false
  mesh.renderOrder = 12
  root.add(mesh)
  let n = 0,
    k = 0
  return {
    begin() {
      n = 0
      k = 0
    },
    vert(p: V, c: RGB, s: number, u = 0, w = 0) {
      xyz.setXYZ(n, p.x, p.y, p.z)
      rgb.setXYZ(n, c[0] * s, c[1] * s, c[2] * s)
      if (map) tex.setXY(n, u, w)
      return n++
    },
    tri(a: number, b: number, c: number) {
      idx.setX(k++, a)
      idx.setX(k++, b)
      idx.setX(k++, c)
    },
    quad(a: number, b: number, c: number, d: number) {
      this.tri(a, b, c)
      this.tri(c, b, d)
    },
    end() {
      if (n > cap || k > 6 * cap) throw new Error('Solstice batch capacity ' + n + ' ' + k)
      geo.setDrawRange(0, k)
      mesh.visible = k > 0
      if (!k) return
      for (const a of [xyz, rgb, idx, ...(map ? [tex] : [])]) {
        a.clearUpdateRanges()
        a.addUpdateRange(0, a === idx ? k : n * a.itemSize)
        a.needsUpdate = true
      }
    },
    dispose() {
      geo.dispose()
      mat.dispose()
    },
  }
}
function softness() {
  const N = 128,
    data = new Uint8Array(N * N * 4)
  for (let i = 0; i < N * N; i++) {
    const x = (((i % N) + 0.5) * 2) / N - 1,
      y = ((Math.floor(i / N) + 0.5) * 2) / N - 1
    const d = x * x + y * y
    const b = 255 * (0.74 * exp(-d * 16) + 0.26 * exp(-d * 4)) * smooth(1, 0.68, d)
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = b
    data[i * 4 + 3] = 255
  }
  const tex = new T.DataTexture(data, N, N)
  tex.minFilter = tex.magFilter = T.LinearFilter
  tex.needsUpdate = true
  return tex
}

export function create(h: Host) {
  const object = new T.Group()
  object.name = 'Solstice'
  const falloff = softness()
  const ink = painter(object, 62000),
    bloom = painter(object, 3200, falloff)
  const eye = v(),
    cx = v(),
    cy = v(),
    back = v(),
    dashMid = v(),
    dashAxis = v(),
    dashView = v(),
    dashEdge = v()
  function glow(o: V, rx: number, ry: number, c: RGB, power: number, x = cx, y = cy) {
    if (power < 0.00005) return
    const a = bloom.vert(adjust(o, x, -rx, y, -ry), c, power, 0, 0)
    bloom.vert(adjust(o, x, rx, y, -ry), c, power, 1, 0)
    bloom.vert(adjust(o, x, -rx, y, ry), c, power, 0, 1)
    bloom.vert(adjust(o, x, rx, y, ry), c, power, 1, 1)
    bloom.quad(a, a + 1, a + 2, a + 3)
  }
  // Paired needle triangles and diamond glints
  function dash(a: V, b: V, width: number, c: RGB, power: number, mid = 0.58) {
    if (power <= 0) return
    const m = dashMid.copy(a).lerp(b, mid)
    const dir = dashAxis.subVectors(b, a).cross(dashView.subVectors(eye, m)).setLength(width)
    const i = ink.vert(a, c, 0.015 * power)
    ink.vert(dashEdge.copy(m).add(dir), c, power)
    ink.vert(dashEdge.copy(m).sub(dir), c, power)
    ink.vert(b, c, 0.12 * power)
    ink.quad(i, i + 1, i + 2, i + 3)
  }
  function shine(o: V, r: number, p: number, c: RGB = white) {
    dash(offset(o, cx, -r), offset(o, cx, r), r * 0.047, c, p, 0.5)
    dash(offset(o, cy, -r * 0.66), offset(o, cy, r * 0.66), r * 0.045, c, p, 0.5)
    glow(o, r * 1.25, r * 1.25, gold, p * 0.33)
  }
  // Three samples across a strip allow hot, ragged centers and feathered edges.
  function trace(
    n: number,
    point: (u: number) => V,
    width: (u: number) => number,
    col: RGB,
    intensity: number,
    edge = 0.12,
    orient?: V,
  ) {
    if (intensity <= 0) return
    let prev = point(0),
      at = prev,
      axis = v(),
      toward = v(),
      edgePoint = v()
    for (let i = 0; i <= n; i++) {
      const u = i / n,
        next = i < n ? point((i + 1) / n) : at
      axis
        .subVectors(next, prev)
        .cross(orient || toward.subVectors(eye, at))
        .setLength(width(u))
      const j = ink.vert(edgePoint.copy(at).add(axis), col, edge * intensity)
      ink.vert(at, col, intensity)
      ink.vert(edgePoint.copy(at).sub(axis), col, edge * intensity)
      if (i) {
        ink.quad(j - 3, j - 2, j, j + 1)
        ink.quad(j - 2, j - 1, j + 1, j + 2)
      }
      prev = at
      at = next
    }
  }
  function arc(
    o: V,
    x: V,
    y: V,
    r: number,
    start: number,
    len: number,
    w: number,
    col: RGB,
    power: number,
    solid = false,
  ) {
    if (r <= 0 || power <= 0) return
    trace(
      max(6, Math.ceil((82 * abs(len)) / TAU)),
      u => radial(o, x, y, r, start + len * u),
      u => w * (solid ? 1 : pow(max(0, sin(PI * u)), 0.58)),
      col,
      power,
      0.24,
    )
  }
  function ring(o: V, x: V, y: V, r: number, w: number, c: RGB, p: number) {
    arc(o, x, y, r, 0, TAU, w, c, p, true)
  }
  // The brass structure of each focus. Three broken leaves with fine
  // etchings, and flying keystones turning in the opposite direction.
  function seal(o: V, x: V, y: V, r: number, rot: number, p: number) {
    if (p <= 0) return
    ring(o, x, y, r * 0.87, r * 0.009, gold, 0.88 * p)
    ring(o, x, y, r * 1.04, r * 0.005, ember, 0.8 * p)
    for (let i = 0; i < 3; i++) {
      const a = rot + (i * TAU) / 3
      arc(o, x, y, r, a, 1.81, r * 0.029, gold, p)
      arc(o, x, y, r * 1.1, a + 0.13, 1.17, r * 0.011, white, p * 0.61)
      arc(o, x, y, r * 0.73, -a, 1.73, r * 0.034, ember, p)
      const b = a - 0.14
      const j = ink.vert(radial(o, x, y, r * 0.72, b), white, p)
      ink.vert(radial(o, x, y, r, b - 0.077), gold, p)
      ink.vert(radial(o, x, y, r, b + 0.077), gold, p)
      ink.vert(radial(o, x, y, r * 1.32, b), ember, p * 0.24)
      ink.quad(j, j + 1, j + 2, j + 3)
      shine(radial(o, x, y, r, b), r * 0.17, p)
      for (let k = 0; k < 8; k++) {
        const d = a + k * 0.084 + 0.075
        dash(
          radial(o, x, y, r * 0.89, d),
          radial(o, x, y, r * (k % 4 === 0 ? 1.08 : 0.96), d),
          0.012 * r,
          gold,
          p,
        )
      }
    }
  }
  function water(o: V, r: number, phase: number, p: number) {
    const center = v(o.x, 0.045, o.z)
    glow(center, r * 1.62, r * 1.62, gold, 0.073 * p, east, north)
    for (let i = 0; i < 4; i++) {
      const a = fract(phase + i / 4),
        rad = r * (0.26 + 0.99 * a)
      for (let j = 0; j < 5; j++) {
        const rot = j * 1.257 + i * 4 + phase * 0.3
        arc(
          center,
          east,
          north,
          rad,
          rot,
          0.6 + 0.63 * seed(i + j),
          r * 0.007,
          i % 2 ? gold : ember,
          p * sin(PI * a) * 0.47,
        )
      }
    }
  }

  // A small, opaque heart. The corona and swirling surface are genuine
  // three-dimensional shells, so the hands can interrupt their silhouette.
  const heartGeo = new T.SphereGeometry(1, 32, 24)
  const heartMat = new T.MeshBasicMaterial({ color: new T.Color(6, 4, 1.45), fog: false })
  const heart = new T.Mesh(heartGeo, heartMat)
  object.add(heart)
  function corona(o: V, x: V, y: V, z: V, r: number, t: number, p: number) {
    if (p <= 0) return
    glow(o, r * 5.9, r * 5.9, red, p * 0.56)
    glow(o, r * 3.8, r * 3.8, gold, p * 0.78)
    const s = offset(o, back, r * 0.9)
    glow(s, r * 8, r * 0.33, gold, p * 0.65)
    glow(s, r * 1.55, r * 1.55, white, p * 0.74)
    for (let j = 0; j < 8; j++) {
      const a = (TAU * j) / 8 + t * 5.3
      const h = radial(v(), x, y, 1, a)
      const w = radial(v(), x, y, 1, a + PI * 0.5)
        .multiplyScalar(0.7)
        .addScaledVector(z, 0.714 * (j % 2 ? 1 : -1))
      trace(
        25,
        u => {
          const d = u * 2.3 + t * 6 + j
          return radial(o, h, w, r * (1.18 + 0.14 * sin(5 * d + j) + 0.08 * cos(9 * d)), d)
        },
        u => 0.12 * r * sin(PI * u),
        j % 2 ? white : gold,
        p * 0.84,
        0.08,
      )
    }
    for (let i = 0; i < 13; i++) {
      const a = (TAU * i) / 13 + t
      dash(
        radial(o, x, y, r * 0.9, a),
        radial(o, x, y, r * (1.36 + 0.77 * seed(i) + 0.33 * cos(t * 16 + i)), a + 0.1),
        0.085 * r,
        gold,
        p * 0.97,
        0.14,
      )
    }
  }
  function gather(o: V, x: V, y: V, z: V, t: number) {
    const inTime = smooth(0.055, 0.52, t),
      energy = smooth(0.25, 2.3, t)
    const lock = smooth(2.14, 2.49, t),
      launch = smooth(2.51, 2.77, t)
    const p = inTime * (1 - launch)
    if (p <= 0) return
    const breath = 0.035 * sin(10 * t) + 0.024 * cos(t * 25)
    const r = (0.105 + 0.135 * energy - 0.066 * lock + breath * 0.52) * inTime
    const rotor = 0.7 + t * 0.92 + t * t * 0.36 + lock * 1.34
    const radius = (0.335 + 0.38 * energy - 0.28 * lock) * (1 + breath) * inTime
    corona(o, x, y, z, r, t, p * (0.94 + 0.24 * lock))
    seal(o, x, y, radius, rotor, p)
    // Inclined ecliptics pass in front of and behind the star.
    for (let i = 0; i < 2; i++) {
      const a = i * PI * 0.5 + rotor * 0.35
      const h = radial(v(), x, y, 1, a)
      const d = radial(v(), x, y, 1, a + PI * 0.5)
        .multiplyScalar(0.42)
        .addScaledVector(z, 0.907)
      arc(o, h, d, radius * 0.92, -rotor + i, 4.7, 0.013, i ? lilac : gold, p)
      arc(o, h, d, radius * 0.84, PI - rotor + i, 2.8, 0.006, white, p)
      shine(radial(o, h, d, radius * 0.92, -rotor + i + 0.36), 0.123, p)
    }
    // Streams of falling light feed the core. Their pitch steepens as
    // the star compresses, and they accelerate inward in the final beat.
    for (let i = 0; i < 7; i++) {
      const a = (TAU * i) / 7 + rotor * 0.7
      const dist = (1.26 + 0.76 * seed(i + 2)) * (1 - 0.72 * lock) * (0.6 + 0.4 * energy)
      const path = (u: number) => {
        const b = a + u * 2.73 + 0.18 * sin(u * 5 + t * 2)
        const m = radial(o, x, y, r * 0.8 + dist * pow(u, 1.29), b)
        return m.addScaledVector(z, dist * u * 0.55 * sin(i * 4.15 + u * 2.7 + t * 1.6))
      }
      const weight = 0.7 + 0.3 * cos(4 * t + 4 * i)
      trace(
        34,
        path,
        u => 0.017 * sin(PI * u) * (1 - u * 0.84),
        i % 3 === 1 ? amethyst : ember,
        p * weight * 0.9,
      )
      const k = 1 - fract(0.72 * t + i * 0.477 + lock)
      trace(
        13,
        u => path(k * 0.77 + 0.22 * u),
        u => 0.011 * sin(PI * u),
        i % 3 === 1 ? lilac : gold,
        p,
      )
      shine(path(k * 0.77 + 0.09), 0.054, p * 0.61)
    }
    const h = offset(o, back, r * 0.37)
    glow(h, 1.6 + 0.6 * lock, 0.054, gold, p * (0.24 + 0.45 * lock))
    for (let i = 1; i <= 104; i++) {
      const q = fract(seed(i) * 9 + t * (0.39 + 0.44 * seed(i + 17)) + lock * 0.4)
      const a = i * 2.4 + rotor * 0.57
      const path = (u: number) => {
        const d = (0.11 + (1 - u * u) * (0.78 + 2.04 * seed(i + 91))) * (1 - 0.73 * lock)
        return radial(o, x, y, d, a - 1.35 * u * u).addScaledVector(z, d * (seed(i + 80) - 0.5) * 1.24)
      }
      const here = path(q)
      const alpha = sin(q * PI) * p
      const c = i % 6 === 0 ? lilac : i % 3 === 1 ? ember : gold
      const size = 0.006 + seed(i + 56) * 0.009
      dash(path(q - 0.025), here, size, c, alpha, 0.8)
      if (i % 8 === 0) shine(here, 0.074 * seed(i) + 0.032, alpha * 0.78, c)
      else if (i % 3 === 0) glow(here, 0.096, 0.096, c, alpha * 0.21)
    }
    const swell = smooth(0.43, 1.56, t) * p
    if (swell > 0) water(o, 2.5, t * 0.32, swell * 0.68)
  }
  // Winged solar vanes spring open on the first pulse.
  function vanes(o: V, x: V, y: V, z: V, t: number, p: number) {
    const u = smooth(2.58, 2.93, t)
    const close = smooth(4.58, 4.32, t)
    if (!u || !close) return
    const power = p * u * close
    const d = (0.64 + 0.42 * u) * (0.96 + 0.055 * sin(8 * t))
    for (const side of [-1, 1]) {
      const start = side > 0 ? -0.85 : PI - 0.85
      arc(o, x, y, d * 1.68, start - 0.12, 2.87, 0.014, ember, power * 0.85)
      arc(o, x, y, d * 1.78, start + 0.34, 2.62, 0.022, gold, power * 0.74)
      arc(o, x, y, d * 1.88, start + 0.88, 1.08, 0.011, gold, power * 0.79)
      for (let i = 0; i < 3; i++) {
        const a = 1.08 - i * 0.55 + 0.053 * cos(4 * t + i * 0.68)
        const R = (2.04 + 0.41 * (i === 1 ? 1 : 0)) * d
        const path = (q: number) => {
          const angle = a - 0.45 * (1 - q)
          const r = R * (0.49 + 0.51 * q)
          return adjust(o, x, side * r * cos(angle), y, r * sin(angle)).addScaledVector(
            z,
            -q * (0.26 + 0.11 * i),
          )
        }
        trace(22, path, q => 0.131 * pow(sin(PI * q), 1.43), i === 1 ? amethyst : ember, power * 0.72)
        trace(22, path, q => 0.032 * pow(sin(PI * q), 0.68), i === 1 ? lilac : gold, power * 0.97)
        const tip = path(0.82)
        shine(tip, 0.166, power * 0.84, i === 1 ? lilac : gold)
        const center = path(0.47)
        glow(center, 0.51, 0.47, i === 1 ? amethyst : ember, power * 0.12)
      }
    }
  }
  // Helical envelope with inward-facing points at each period.
  function beam(a: V, b: V, x: V, y: V, z: V, t: number, p: number, scale: number) {
    const L = a.distanceTo(b)
    if (L < 0.03 || p <= 0) return
    const age = t - 2.55,
      strike = exp(-age * 5)
    const at = (u: number) => a.clone().lerp(b, u)
    const r = (0.46 + 0.04 * cos(t * 29) + strike * 0.091) * scale
    const radius = (u: number) => {
      const d = u * L
      return (
        r *
        (0.48 +
          smooth(0, 2.6, d) * 0.58 +
          0.45 * exp(-(L - d) * 0.85) +
          0.065 * sin(d * 1.93 - 28 * t) +
          0.075 * cos(d * 4.5 - 38 * t))
      )
    }
    // HDR plasma surface. Phase-coherent streaks rotate axially and flow
    // downstream. Two low-frequency waves modulate the filament radius.
    const slices = 124,
      sides = 16,
      pt = v()
    let first = 0
    for (let j = 0; j <= slices; j++) {
      const u = j / slices,
        d = u * L,
        c = at(u),
        rr = radius(u)
      for (let k = 0; k < sides; k++) {
        const th = (k * TAU) / sides
        const h = 0.5 + 0.3 * cos(4 * th + d * 0.81 - 13 * t) + 0.2 * sin(7 * th - d * 1.7 + 21 * t)
        const size = rr * (0.54 + h * 0.28)
        const point = pt
          .copy(c)
          .addScaledVector(x, size * cos(th))
          .addScaledVector(y, size * sin(th))
        const q = ink.vert(point, h > 0.62 ? white : gold, (0.74 - 0.54 * h + 0.11 * sin(d * 2 - 44 * t)) * p)
        if (!j && !k) first = q
        if (j > 0) {
          const adj = ((k + 1) % sides) + first + j * sides
          ink.quad(q - sides, q, adj - sides, adj)
        }
      }
    }
    trace(95, at, u => radius(u) * 1.26, gold, p * 0.59, 0.075)
    trace(95, at, u => radius(u) * 2.1, ember, p * 0.41, 0)
    trace(95, at, u => radius(u) * 4.5, red, p * 0.126, 0)
    // Sparse, brushed double helix. Long interruptions let the surrounding
    // air show through instead of drawing a stack of parallel cylinders.
    for (let i = 0; i < 7; i++) {
      const phase = (i * TAU) / 7
      const outer = i >= 3
      const path = (u: number) => {
        const d = u * L,
          angle = phase + d * (outer ? -0.47 : 0.74) + t * (outer ? 5 : -9)
        const r =
          radius(u) *
          (outer ? 3.56 : 1.68) *
          (0.75 + 0.15 * sin(d * 0.75 - t * 11) + 0.16 * cos(d * 0.6 - t * 4 + i * 3))
        return radial(at(u), x, y, r, angle)
      }
      const w = (u: number) =>
        radius(u) * (0.21 + 0.182 * cos(u * L * 0.86 - t * 15 + 5 * i)) * smooth(0, 0.09, u)
      trace(
        144,
        path,
        u => w(u) * (outer ? 1.16 : 0.85),
        outer ? (i % 2 ? orchid : flame) : flame,
        p * 0.93,
        0.08,
      )
      trace(144, path, u => w(u) * 0.29, outer ? (i % 2 ? lilac : gold) : white, p * 0.94, 0.31)
    }
    // A fringe of branching, serrated electrical discharges.
    for (let i = 0; i < 6; i++) {
      const q = fract(t * 0.93 + seed(i + 13))
      const len = min(0.44, 7 / L)
      const phi = (TAU / 6) * i - t * 3
      const path = (u: number) => {
        const s = q * (1 - len) + u * len
        const angle = phi + (i % 2 ? 1 : -1) * 2.6 * u
        const noise = sin(31 * u + 20 * t + i) * 0.23 + sin(75 * u + 38 * t + i) * 0.15
        const r = radius(s) * (0.79 + (2.47 + noise * 1.86) * sin(PI * u))
        return radial(at(s), x, y, r, angle + noise * 0.21)
      }
      trace(28, path, u => r * 0.089 * sin(PI * u), i % 2 ? lilac : white, p * sin(q * PI), 0.22)
    }
    // Accelerating wakes and isolated high-velocity streaks.
    for (let i = 0; i < 122; i++) {
      const q = fract(seed(i + 150) + t * (1.05 + seed(i) * 1.8))
      const phi = i * 2.4 + q * 0.46
      const d = r * (2.1 + 3.5 * seed(i + 1)) * (0.49 + 0.51 * smooth(0, 0.24, q))
      const center = radial(at(q), x, y, d, phi)
      const tail = offset(center, z, -min(q * L, 0.18 + pow(seed(i + 4), 2) * 3.8))
      const k = sin(PI * q) * p
      const c = i % 5 ? gold : lilac
      dash(tail, center, (0.007 + 0.035 * seed(i + 46)) * scale, c, k, 0.83)
      if (i % 9 === 0) shine(center, 0.13, k, c)
    }
    for (let i = 0; i < 3; i++) {
      const q = fract(age * 1.59 + i / 3)
      const center = at(q)
      const d = radius(q) * (2.41 + q * 2.1)
      const w = r * 0.055,
        power = p * sin(q * PI)
      for (let j = 0; j < 3; j++) {
        const start = (TAU * j) / 3 - t * 6 + 2 * i
        arc(center, x, y, d, start, 1.82, w * 1.4, white, power * 0.86)
        arc(offset(center, z, -0.23), x, y, d * 1.17, start - 0.23, 1.21, w, gold, power * 0.7)
      }
    }
    // The muzzle lens is co-axial with the beam and anchored to the hands.
    const n = min(L * 0.6, 1.48)
    const opening = smooth(0, 0.13, age)
    const focus = offset(a, z, n)
    seal(focus, x, y, (1.14 + 0.08 * cos(t * 13) + 0.24 * strike) * scale, t * 2.75, p * opening * 0.75)
    vanes(focus, x, y, z, t, p)
    corona(a, x, y, z, r * 0.58, t, p)
    glow(focus, 2.8, 2.8, ember, 0.22 * p)
  }

  // Compression under the beam raises opposing spray fronts. They move
  // laterally as the burst crosses the water, then sink into the reflection.
  function wake(origin: V, end: V, x: V, t: number) {
    const age = t - 2.55
    if (age <= 0 || t >= 5.35) return
    const tangent = end.clone().sub(origin).setY(0).normalize()
    const length = min(28, end.distanceTo(origin))
    const shore = origin.clone().setY(0.055)
    const projected = (d: number, s: number) => adjust(shore, tangent, d, x, s)
    const calm = smooth(5.35, 4.34, t),
      front = saturate(age / 0.27)
    const spray: RGB = [0.47, 0.83, 1.32]
    const steam: RGB = [0.48, 0.4, 0.65]
    for (const side of [-1, 1]) {
      for (let j = 0; j < 5; j++) {
        const q = fract(j / 5 + age * 0.84)
        const path = (u: number) => {
          const d = u * front * length
          const r =
            0.54 +
            q * (1.64 + d * 0.088) +
            0.095 * sin(2.35 * d + 2 * j - 7 * age) +
            0.074 * cos(1.46 * d - 4.7 * age)
          return projected(d, r * side)
        }
        const loud = calm * sin(q * PI) * front
        trace(
          65,
          path,
          u => 0.048 * sin(PI * u) * (0.72 + 0.55 * cos(34 * u - 3 * t + j)),
          j % 2 ? gold : spray,
          loud * 0.34,
          0.035,
          up,
        )
      }
      for (let i = 0; i < 70; i++) {
        const d = 2 + seed(i + 42) * 26
        const onset = age - d / 117
        if (onset < 0) continue
        const q = fract(onset * (1.76 + seed(i + 60)) + 0.43 * seed(i))
        const distance = 1.84 * seed(i + 24) + 0.42
        const p = sin(q * PI) * calm
        const path = (u: number) => {
          const m = projected(d + u * 1.12, side * (0.68 + distance * u))
          m.y +=
            4 *
            u *
            (1 - u) *
            (0.11 + 0.58 * seed(i + 214)) *
            (0.62 + 0.58 * sin(age * 2.63 + d) * sin(age * 2.63 + d))
          return m
        }
        const tip = path(q)
        dash(path(max(0, q - 0.16)), tip, 0.014 + 0.016 * seed(i), i % 4 ? spray : gold, p * 0.79, 0.84)
        if (i % 4 === 0) glow(tip, 1.64, 0.59, steam, p * 0.11)
      }
    }
  }
  // Small flares on both hands and short afterimages of their last poses.
  // The surviving energy disperses into a few bright points as the hero lands.
  function handLight(t: number) {
    const launch = smooth(2.48, 2.62, t) * smooth(2.95, 2.74, t)
    const after = smooth(4.42, 4.66, t) * smooth(6.28, 5.17, t)
    const build = smooth(0.025, 0.31, t) * smooth(1.23, 0.5, t)
    const p = after + build + launch
    if (p <= 0) return
    for (const hand of ['LeftHand', 'RightHand']) {
      const point = (time: number) => h.at(max(0, time)).bones[hand]
      const pos = point(t)
      const col = hand === 'LeftHand' ? lilac : gold
      const energy = p * (0.64 + 0.26 * sin(22 * t))
      glow(pos, 0.51, 0.51, col, energy * 0.29)
      glow(offset(pos, back, 0.053), 0.19, 0.19, gold, energy * 0.64)
      for (let i = 0; i < 2; i++) {
        const path = (u: number) => {
          const a = 11 * t + u * 4 + i * PI
          return radial(point(t - 0.22 * u), cx, cy, 0.047 + 0.01 * cos(t * 7), a)
        }
        trace(13, path, u => (1 - u) * 0.014, i ? gold : col, p * 0.67)
      }
      if (after > 0) {
        const steps = 19
        for (let i = 0; i < steps; i++) {
          const a = i * 2.4
          const q = fract(seed(i) * 2 + (t - 4.42) * 1.28)
          const b = point(t - q * 0.61)
          const m = radial(b, cx, back, q * (0.08 + 0.47 * seed(i + 12)), a)
          m.y += q * (0.26 + seed(i + 8))
          const brightness = after * sin(q * PI)
          dash(offset(m, up, -0.066), m, 0.0085, i % 3 ? gold : col, brightness)
          if (i % 5 === 1) shine(m, 0.071, brightness)
        }
      }
    }
  }
  // Pressure wave with a bright, splintered leading edge. The ejected
  // flecks are ballistic in world coordinates, independent of later aim.
  function shock(o: V, x: V, y: V, z: V, t: number, life: number, size: number, strength: number) {
    if (t <= 0 || t >= life) return
    const q = t / life,
      p = strength * (1 - q) * (1 - q)
    const r = size * (0.12 + 0.9 * (1 - pow(1 - q, 3)))
    const center = offset(o, z, -q * size * 0.24)
    glow(center, r * 2.1, r * 2.1, ember, 0.34 * p)
    ring(center, x, y, r, 0.012 * r, gold, p * 0.83)
    ring(center, x, y, r * 0.963, 0.032 * r, ember, p * 0.64)
    for (let i = 0; i < 9; i++) {
      const w = (i * TAU) / 9 + 0.57 * q
      const a = radial(center, x, y, r, w)
      arc(center, x, y, r * 1.048, w, 0.54, 0.011 * r, gold, p)
      arc(center, x, y, r * 1.095, w + 0.3, 0.42, 0.007 * r, lilac, p)
      dash(
        radial(center, x, y, r * 0.68, w - 0.082),
        radial(center, x, y, r * (1.12 + seed(i + 1) * 0.38), w + 0.01),
        size * 0.018,
        ember,
        p,
        0.6,
      )
      shine(a, size * 0.084, p)
    }
  }
  function shatter(
    o: V,
    x: V,
    y: V,
    z: V,
    t: number,
    duration: number,
    size: number,
    spin: number,
    amount: number,
  ) {
    if (t < 0 || t >= duration) return
    const q = t / duration
    const p = 1 - smooth(0.025, 0.72, q)
    const intensity = size > 3 ? 1 : 0.24
    glow(o, size * 1.86, size * 1.86, red, p * 0.37 * intensity)
    if (q < 0.32) {
      const power = smooth(0.28, 0, q) * intensity
      const a = offset(o, back, min(0.125 * size, 0.72))
      glow(a, size * 2, size * 0.15, gold, power)
      glow(a, size * 0.62, size * 0.62, white, power)
      for (let j = 0; j < 19; j++) {
        const ang = (TAU * j) / 19 + j
        const dist = (0.22 + q * 3) * size * (0.57 + 0.66 * seed(j + spin))
        const dir = radial(v(), x, y, 1, ang).addScaledVector(z, seed(j + 76) - 0.73)
        dash(
          offset(o, dir, -dist * 0.03),
          offset(o, dir, dist),
          size * 0.032,
          j % 4 ? gold : amethyst,
          power,
          0.18,
        )
      }
    }
    for (let i = 0; i < amount; i++) {
      const k = i + spin
      const u = q * (1 + 0.84 * seed(k + 23))
      if (u >= 1) continue
      const a = k * 2.4
      const vel = radial(v(), x, y, 0.4 + 0.7 * seed(k + 73), a)
      vel.y += 0.61
      vel.addScaledVector(z, (seed(k + 121) - 0.48) * 1.27)
      const path = (s: number) => {
        const m = offset(o, vel, size * (1 - exp(-s * 3.3)))
        m.y -= size * 2.8 * s * s
        return m
      }
      const pos = path(u)
      if (pos.y < 0.025) continue
      const c = i % 6 === 0 ? lilac : i % 3 === 1 ? ember : gold
      const width = size * (0.002 + 0.006 * seed(k))
      const alpha = (1 - smooth(0.35, 1, u)) * 1.18
      dash(path(max(0, u - 0.025 - 0.064 * seed(k + 50))), pos, width, c, alpha, 0.87)
      if (i % 3 === 0) glow(pos, width * 13, width * 13, c, alpha * 0.26)
      if (i % 11 === 0) shine(pos, width * 9, alpha * 0.9, c)
      if (i % 14 === 0) {
        trace(
          12,
          f => path(max(0, u - 0.32 * (1 - f))),
          f => width * 0.57 * f,
          c,
          alpha * 0.9,
        )
      }
    }
  }
  function collision(o: V, x: V, y: V, z: V, t: number, p: number) {
    const r = 1.16 + 0.16 * cos(18 * t) + 0.114 * sin(42 * t)
    const lip = offset(o, z, -1.53)
    corona(lip, x, y, z, r, t, p * 0.78)
    glow(lip, r * 8, r * 8, red, p * 0.39)
    glow(lip, r * 6, r * 6, ember, p * 0.22)
    for (let i = 0; i < 5; i++) {
      const q = fract(t * 1.77 + i * 0.2),
        a = 2.4 * i - t * 1.4
      const center = offset(lip, z, -q * 1.75)
      const d = r * (0.83 + 3.3 * q)
      arc(center, x, y, d, a, 3.4, 0.11, gold, p * (1 - q))
      arc(center, x, y, d * 1.18, a, 2.4, 0.046, lilac, p * (1 - q))
    }
    for (let i = 0; i < 62; i++) {
      const q = fract(t * (1 + seed(i + 8) * 2) + seed(i))
      const b = TAU * seed(i + 40) + 0.4 * t
      const vel = radial(v(), x, y, 1, b)
      vel.addScaledVector(z, seed(i + 23) * 1.6 - 1.2)
      vel.y += 0.26
      const path = (s: number) => offset(lip, vel, (0.68 + 0.54 * seed(i + 44)) * (1.07 + 6.2 * s))
      const a = path(q)
      const power = p * (1 - q) * 1.26
      dash(path(q - 0.46), a, 0.033 + 0.064 * seed(i + 30), i % 4 ? gold : lilac, power, 0.81)
      if (i % 9 === 0) shine(a, 0.42, power)
    }
  }
  function decay(a: V, b: V, x: V, y: V, z: V, t: number) {
    const q = t / 1.72
    if (q < 0 || q >= 1) return
    const ray = (u: number) => a.clone().lerp(b, u)
    const len = a.distanceTo(b)
    for (let i = 0; i < 9; i++) {
      const k = seed(i + 3)
      const path = (u: number) => {
        const m = radial(
          ray(u),
          x,
          y,
          0.52 + q * 3.54 + sin(u * 16 + q * 3 + i) * (0.24 + q),
          u * len * 0.54 - 5 * q + i * 2.4,
        )
        m.y += 2.1 * q * u
        return m
      }
      trace(
        120,
        path,
        u => 0.048 * pow(sin(PI * u), 0.6) * (0.5 + 0.5 * cos(26 * u + 32 * k)),
        i % 4 ? ember : amethyst,
        pow(1 - q, 5),
      )
    }
    for (let i = 0; i < 255; i++) {
      const u = pow(seed(i + 79), 1.62)
      const k = seed(i + 17)
      const age = q * (1 + k * 1.34)
      if (age > 1) continue
      const power = pow(1 - age, 1.11) * (0.64 + 0.34 * sin(i + 24 * t))
      const b = radial(ray(u), x, y, 1.24 * k + age * 2.81 * seed(i + 2), i * 2.4 + age * 1.51)
      b.addScaledVector(z, 1.1 * (1 - exp(-12 * q)))
      b.y += age * 2.5
      const c = i % 6 === 0 ? lilac : i % 2 ? gold : ember
      dash(offset(b, up, -0.052 - 0.068 * seed(i)), offset(b, up, 0.06), 0.022, c, power)
      if (i % 9 === 0) shine(b, 0.23, power * 0.79)
      if (i % 4 === 0) glow(b, 0.31, 0.31, c, power * 0.24)
    }
  }
  const deposit = h.at(2.79).marks.contact?.clone() || v(21.5, 2.2, -18.3)
  const broken = h.at(4.035).marks.contact?.clone() || deposit.clone()
  const breach = h.at(4.25).marks.contact?.clone() || broken.clone()
  const lastContact = deposit.clone(),
    lastOrigin = v(),
    lastAxis = v()
  function update({ time: t }: Frame) {
    ink.begin()
    bloom.begin()
    const s = h.at(t),
      m = s.marks
    eye.copy(h.camera.position)
    cx.set(1, 0, 0).applyQuaternion(h.camera.quaternion)
    cy.set(0, 1, 0).applyQuaternion(h.camera.quaternion)
    back.set(0, 0, 1).applyQuaternion(h.camera.quaternion)
    const sun = m.solar?.clone() || m.anchor?.clone() || s.bones.RightHand.clone()
    const age = t - h.release
    if (m.contact) lastContact.copy(m.contact)
    if (m.axis) lastAxis.copy(m.axis).normalize()
    if (m.anchor) lastOrigin.copy(sun).lerp(m.anchor, smooth(0, 0.2, age))
    const origin = lastOrigin.clone()
    const z = lastAxis.clone(),
      x = z.clone().cross(up).normalize(),
      y = x.clone().cross(z).normalize()
    heart.visible = t > 0.055 && t < 2.73
    if (heart.visible) {
      heart.position.copy(sun)
      heart.scale.setScalar(
        (0.09 + 0.107 * smooth(0.25, 2.3, t) - 0.056 * smooth(2.14, 2.49, t)) *
          smooth(0.055, 0.52, t) *
          (1 - smooth(2.56, 2.73, t)),
      )
    }
    handLight(t)
    if (t < 2.77) gather(sun, x, y, z, t)
    if (age >= 0 && t < 6.4) {
      const target =
        t < 2.78 ? offset(origin, z, origin.distanceTo(deposit) * saturate(age / 0.23)) : lastContact
      const strength = smooth(0, 0.055, age) * smooth(4.64, 4.43, t)
      if (strength > 0) {
        beam(origin, target, x, y, z, t, strength, sqrt(strength))
        if (t < 2.78) corona(target, x, y, z, 0.72, t, strength)
        if (t >= 2.78) collision(target, x, y, z, t, strength)
      }
      shock(offset(origin, z, 0.73), x, y, z, age, 0.65, 2.42, 0.98)
      shock(offset(origin, z, 1.24), x, y, z, age - 0.1, 0.72, 1.91, 0.85)
      shatter(offset(origin, z, 0.53), x, y, z, age, 0.76, 2.1, 71, 72)
      wake(origin, deposit, x, t)
      water(origin, 3.6, age * 0.64, smooth(5.26, 4.43, t) * smooth(0, 0.19, age))
      if (t >= 2.78) {
        shock(deposit, x, y, z, t - 2.78, 0.95, 7.1, 1.32)
        shatter(deposit, x, y, z, t - 2.78, 1.57, 6.85, 61, 171)
        water(deposit, 9, t * 0.55, smooth(5.78, 4.1, t) * smooth(2.78, 2.95, t))
        shock(broken, x, y, z, t - 4.04, 0.94, 8.7, 1.16)
        shatter(broken, x, y, z, t - 4.04, 1.91, 7.55, 13, 178)
        shatter(breach, x, y, z, t - 4.26, 1.99, 6.46, 412, 134)
        shock(lastContact, x, y, z, t - 4.45, 0.81, 6.35, 0.85)
        shatter(lastContact, x, y, z, t - 4.45, 1.58, 7.64, 604, 96)
        decay(origin, lastContact, x, y, z, t - 4.43)
      }
    }
    ink.end()
    bloom.end()
  }
  return {
    object,
    update,
    dispose() {
      heartGeo.dispose()
      heartMat.dispose()
      ink.dispose()
      bloom.dispose()
      falloff.dispose()
      object.clear()
    },
  }
}

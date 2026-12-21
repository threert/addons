import type { Host, Frame } from '../../stage/player.ts'
import * as T from 'three/webgpu'
import { uniform, vec3, positionLocal, normalView, positionViewDirection, mx_noise_float } from 'three/tsl'

export const playback = 'frame'
export const tint = [0.23, 0.55, 1]
export const parameters = [
  {
    id: 'spread',
    label: 'Impact spread',
    min: 0.35,
    max: 1.35,
    step: 0.05,
    value: 1,
    unit: '×',
    live: true,
  },
  {
    id: 'size',
    label: 'Meteor size',
    min: 0.5,
    max: 1.6,
    step: 0.05,
    value: 1,
    unit: '×',
    live: true,
  },
]

type V = T.Vector3
type C = [number, number, number]
const v = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z)
const { sin, cos, PI, pow, sqrt, abs, min, max } = Math
const tau = 2 * PI
const sat = (x: number) => max(0, min(1, x))
const sm = (x: number) => sat(x) ** 2 * (3 - 2 * sat(x))
const gate = (x: number, a: number, b: number, c: number, d: number) =>
  sm((x - a) / (b - a)) * sm((d - x) / (d - c))
const mix = (a: number, b: number, u: number) => a + (b - a) * u
const polar = (p: V, a: number, r: number, y = 0) => v(p.x + r * cos(a), p.y + y, p.z + r * sin(a))
const dial = (p: V, a: number, r: number, z = 0) => v(p.x + r * cos(a), p.y + r * sin(a), p.z + z)
const mul = (c: C, l: number): C => [c[0] * l, c[1] * l, c[2] * l]
const gold: C = [2.8, 1.19, 0.28],
  ivory: C = [4.5, 3.4, 1.6],
  amber: C = [2, 0.35, 0.045],
  scarlet: C = [1.8, 0.135, 0.048]
const blue: C = [0.075, 0.46, 2.1],
  ice: C = [0.23, 1.66, 2.85],
  white: C = [2.75, 3.35, 4],
  purple: C = [0.55, 0.13, 1.6]
const Z = v(0, 0, 1),
  Y = v(0, 1, 0)
type Path = (u: number) => V
type Width = number | ((u: number) => number)

export function create(h: Host, settings: { spread?: number; size?: number } = {}) {
  const object = new T.Group()
  const center = (h.at(4.1).marks.center || v(24.4, 0, -20.7)).clone()
  center.y = 0
  object.position.copy(center)
  const rot = -0.54
  object.rotation.y = rot
  const local = (p: V) => p.clone().sub(center).applyAxisAngle(Y, -rot)
  const origin = v(0, 0.12, 0)
  let seed = 168557
  const rand = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296
  const seeds = Array.from({ length: 768 }, () => Array.from({ length: 8 }, () => rand()))
  // Radial light falloff shared by all glints, coronas and illuminated mist.
  const size = 128
  const pixels = new Uint8Array(size * size * 4)
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const r = Math.hypot((2 * (i + 0.5)) / size - 1, (2 * (j + 0.5)) / size - 1)
      const k = (size * j + i) * 4
      pixels[k] = pixels[k + 1] = pixels[k + 2] = 255
      pixels[k + 3] = Math.round(255 * pow(sat(1 - r * r), 3) * (0.27 + 0.73 * Math.exp(-13 * r * r)))
    }
  const mistMap = new T.DataTexture(pixels, size, size)
  mistMap.magFilter = mistMap.minFilter = T.LinearFilter
  mistMap.needsUpdate = true
  // All transient geometry is streamed through two reusable batches.
  function batch(count: number, fuzzy = false) {
    const geom = new T.BufferGeometry()
    const p = new Float32Array(count * 12),
      c = new Float32Array(count * 12)
    const verts = new T.BufferAttribute(p, 3).setUsage(T.DynamicDrawUsage)
    const tint = new T.BufferAttribute(c, 3).setUsage(T.DynamicDrawUsage)
    geom.setAttribute('position', verts)
    geom.setAttribute('color', tint)
    const ind = new Uint32Array(6 * count),
      uv = new Float32Array(count * 8)
    for (let i = 0; i < count; i++) {
      const k = i * 4
      ind.set([k, k + 1, k + 2, k + 2, k + 3, k], i * 6)
      uv.set([0, 0, 1, 0, 1, 1, 0, 1], i * 8)
    }
    geom.setIndex(new T.BufferAttribute(ind, 1))
    if (fuzzy) geom.setAttribute('uv', new T.BufferAttribute(uv, 2))
    const mat = new T.MeshBasicMaterial({
      map: fuzzy ? mistMap : null,
      vertexColors: true,
      side: T.DoubleSide,
      transparent: true,
      blending: T.AdditiveBlending,
      depthWrite: false,
      fog: false,
    })
    mat.forceSinglePass = true
    const mesh = new T.Mesh(geom, mat)
    mesh.frustumCulled = false
    mesh.renderOrder = fuzzy ? 25 : 26
    object.add(mesh)
    let k = 0
    function add(pos: V, color: C) {
      p[k] = pos.x
      c[k++] = color[0]
      p[k] = pos.y
      c[k++] = color[1]
      p[k] = pos.z
      c[k++] = color[2]
    }
    return {
      q(a: V, b: V, e: V, d: V, l: C, r = l) {
        add(a, l)
        add(b, l)
        add(e, r)
        add(d, r)
      },
      end() {
        mesh.visible = k > 0
        if (!mesh.visible) return
        geom.setDrawRange(0, min(count, k / 12) * 6)
        for (const a of [verts, tint]) {
          a.clearUpdateRanges()
          if (k) a.addUpdateRange(0, min(k, a.array.length))
          a.needsUpdate = true
        }
        k = 0
      },
      dispose() {
        geom.dispose()
        mat.dispose()
      },
    }
  }
  const sharp = batch(16500),
    fog = batch(2100, true)
  const face = v()
  function glow(p: V, r: number, c: C, l: number, ry = r, floor = false) {
    if (l < 0.0005 || r <= 0) return
    const x = p.x,
      y = p.y,
      z = p.z,
      b = floor ? 0 : ry,
      d = floor ? ry : 0
    fog.q(
      v(x - r, y - b, z - d),
      v(x + r, y - b, z - d),
      v(x + r, y + b, z + d),
      v(x - r, y + b, z + d),
      mul(c, l),
    )
  }
  function stroke(
    n: number,
    path: Path,
    width: Width,
    c: C,
    l: number,
    fade?: (u: number) => number,
    normal = face,
  ) {
    if (l <= 0.0001) return
    let p = path(0),
      next = path(1 / n),
      a = p,
      b = p,
      col = c,
      old = p
    const normal2 = v(),
      left = [v(), v()],
      right = [v(), v()],
      light = mul(c, l)
    for (let i = 0; i <= n; i++) {
      const u = i / n,
        w = typeof width === 'number' ? width : width(u)
      normal2.subVectors(next, old).cross(normal).setLength(w)
      const d = left[i % 2].subVectors(p, normal2),
        e = right[i % 2].addVectors(p, normal2),
        t = fade ? mul(light, fade(u)) : light
      if (i) sharp.q(a, b, e, d, col, t)
      a = d
      b = e
      col = t
      old = p
      p = next
      if (i < n - 1) next = path((i + 2) / n)
    }
  }
  function kite(p: V, a: number, r: number, w: number, c: C, l: number) {
    sharp.q(dial(p, a, r), dial(p, a + PI * 0.5, w), dial(p, a, -r), dial(p, a + PI * 0.5, -w), mul(c, l))
  }
  function star(p: V, r: number, c: C, l: number, a = 0) {
    glow(p, r * 1.4, c, 0.48 * l)
    kite(p, a, r, 0.075 * r, c, l)
    kite(p, a + PI / 2, r * 1.32, 0.078 * r, c, l)
    kite(p, a + PI / 4, r * 0.18, r * 0.18, white, l)
  }
  function ring(p: V, r: number, w: number, c: C, l: number, flat = false, a = 0, len = tau) {
    stroke(
      max(5, Math.ceil(abs(len) * min(22, 6 + r))),
      u => (flat ? polar(p, a + u * len, r) : dial(p, a + u * len, r)),
      w,
      c,
      l,
      undefined,
      flat ? Y : face,
    )
  }
  function pool(p: V, r: number, l: number, c = ice) {
    glow(p, r, c, l, r, true)
    glow(p, r * 0.9, c, l * 0.43, r * 0.12)
    glow(p, r * 0.4, white, l * 0.8, r * 0.038)
  }
  const tNode = uniform(0),
    heat = uniform(0)
  const coreMat = new T.MeshBasicNodeMaterial({ fog: false })
  const coords = positionLocal.normalize()
  const plasma = mx_noise_float(coords.mul(3.7).add(vec3(tNode.mul(0.82), tNode.negate(), tNode.mul(0.5))))
  const grain = mx_noise_float(coords.mul(12).sub(tNode.mul(0.78)))
  const limb = normalView.dot(positionViewDirection).abs().oneMinus()
  const flame = limb.add(plasma.mul(0.29)).add(grain.mul(0.105)).max(0)
  coreMat.colorNode = vec3(0.004, 0.003, 0.024)
    .add(vec3(0.12, 0.027, 0.25).mul(flame.pow(1.6)))
    .add(vec3(4.5, 0.55, 0.051).mul(flame.pow(5)))
    .add(vec3(3, 2.8, 1.4).mul(limb.pow(7)))
    .add(vec3(3, 1.28, 0.25).mul(heat).mul(plasma.add(0.68)))
  const core = new T.Mesh(new T.SphereGeometry(1, 72, 48), coreMat)
  object.add(core)

  function sunPos(t: number) {
    const u = sm((t - 0.45) / 1.05)
    const fall = pow(sat((t - 3.39) / 0.71), 3)
    return v(
      (-9.2 + 1.8 * u) * (1 - fall),
      mix(17 + 1.86 * u + 0.6 * sin(t * 2), 0.35, fall),
      mix(10.5, 0, fall),
    )
  }
  function sunSize(t: number) {
    return (
      (0.02 +
        5.05 * sm((t - 0.44) / 0.73) +
        0.68 * sm((t - 1) / 1.95) +
        0.54 * sin(5 * t) * sm((t - 0.6) / 0.75) -
        1.65 * sm((t - 3.12) / 0.5)) *
      (1 - sm((t - 4.035) / 0.09))
    )
  }
  function eclipse(t: number) {
    const life = gate(t, 0.43, 0.79, 4.01, 4.14)
    core.visible = life > 0
    if (!core.visible) return
    const p = sunPos(t),
      r = sunSize(t)
    tNode.value = t
    const ignition = sm((t - 3.22) / 0.73)
    heat.value = ignition * 1.7
    core.position.copy(p)
    core.scale.setScalar(r)
    core.rotation.y = t * 0.28
    core.rotation.z = -0.35 * t
    const z = r * 0.06
    glow(p, r * 3.85, amber, 0.26 * life)
    glow(p, r * 5.1, purple, 0.12 * life)
    // A ragged luminous photosphere, with separate prominences above it.
    for (let i = 0; i < 96; i++) {
      const [a, b, d, e] = seeds[i]
      const f = (tau * i) / 96,
        arc = f - t * 0.78
      const w = 0.4 + 0.16 * sin(f * 7 + t * 4) + 0.22 * cos(f * 3 + t)
      const spot = dial(p, arc, r + z, z)
      glow(spot, r * w, amber, life * (0.24 + 0.14 * b))
      const long = pow(e, 3) * (0.14 + 0.2 * sin(t * 4 + f * 5) ** 2)
      kite(dial(p, arc, r * (1 + long * 0.5)), arc + 0.1, r * (0.04 + long * 0.5), r * 0.018, amber, life * b)
      if (i % 4 === 0) {
        const s = (a + t * 0.32) % 1
        const curve = (u: number) =>
          dial(
            p,
            arc + u * (0.12 + 0.36 * b),
            r * (0.98 + sin(u * PI) * (0.1 + 0.24 * s) * (0.5 + b) + 0.04 * sin(u * 5 * PI + t * 7)),
          )
        stroke(
          14,
          curve,
          u => r * 0.011 * (0.2 + sin(PI * u)),
          d < 0.46 ? gold : scarlet,
          life * sin(PI * s) ** 2,
        )
      }
    }
    ring(p, r * 1.025, r * 0.031, amber, life)
    ring(p, r * 1.012, r * 0.016, ivory, life)
    // Rimlight and a travelling stellar diffraction flare.
    const sunspot = dial(p, 2.85 + t * 0.67, r, r * 0.3)
    glow(sunspot, r * 1.21, gold, life * 0.64)
    glow(sunspot, r * 2.62, amber, life * 0.62, r * 0.042)
    star(sunspot, r * 0.66, ivory, life * 1.7, 0.14)
    const open = gate(t, 0.5, 1.32, 3.23, 3.96)
    const rad = r * (1.27 + 0.52 * open)
    if (open > 0.001) {
      // Broken brass astrolabe. The cardinal needles rotate independently of the disc.
      const a0 = t * 0.21
      for (let j = 0; j < 4; j++) {
        const a = a0 + j * PI * 0.5
        ring(p, rad, 0.039, gold, 0.83 * open, false, a + 0.084, PI * 0.5 - 0.168)
        ring(p, rad * 0.938, 0.026, amber, 0.85 * open, false, a + 0.32, PI * 0.5 - 0.64)
        ring(p, rad * 1.1, 0.052, gold, 0.62 * open, false, a + 0.32, 0.24)
        for (let k = 1; k < 16; k++) {
          const f = a + (PI * k) / 32
          const big = k % 4 === 0
          kite(
            dial(p, f, rad * 1.04),
            f,
            rad * (big ? 0.063 : 0.021),
            big ? 0.073 : 0.051,
            big ? gold : ivory,
            open * (big ? 0.88 : 0.49),
          )
        }
        const needle = dial(p, a, rad)
        const corners = [
          dial(needle, a, rad * 0.31),
          dial(needle, a + PI * 0.5, rad * 0.071),
          dial(needle, a, -rad * 0.19),
          dial(needle, a + PI * 0.5, -rad * 0.071),
        ]
        for (let i = 0; i < 4; i++)
          stroke(1, u => corners[i].clone().lerp(corners[(i + 1) % 4], u), 0.048, gold, open)
        kite(needle, a, rad * 0.16, 0.24, ivory, open)
        glow(needle, rad * 0.29, gold, open * 0.68)
      }
    }
    // Streams of material orbit in a tilted plane. Far arcs disappear behind the sphere.
    function orbit(a: number, R: number, lift: number) {
      const tilt = 0.29 + 0.091 * sin(2 * t)
      const x = R * cos(a),
        y = R * (-0.112 + 0.068 * sin(t * 3)) * sin(a) + lift
      return v(
        p.x + x * cos(tilt) - y * sin(tilt),
        p.y + y * cos(tilt) + x * sin(tilt),
        p.z + R * 0.99 * sin(a),
      )
    }
    const disk = gate(t, 0.48, 1.14, 3.54, 4.075)
    for (let j = 0; j < 26; j++) {
      const [a, b, d, e, k, g] = seeds[j + 70],
        alpha = a * 6.28 + t * (1.48 + b * 1.6 + ignition * 2.7)
      const size = 1.12 + pow(d, 1.5) * 1.88
      const path = (u: number) =>
        orbit(alpha + u * (1.6 + 2.2 * g), r * size * (1.1 - 0.2 * u), r * (e - 0.5) * 0.29)
      const c = size < 1.6 ? (k < 0.5 ? gold : ivory) : k < 0.3 ? ice : blue
      stroke(44, path, u => r * (0.014 + 0.023 * b * b) * sin(PI * u), c, (0.48 + 0.48 * k) * disk)
      if (j % 2 === 0) star(path(0.95), 0.22 + b * 0.53, c, disk, alpha)
    }
    for (let i = 0; i < 192; i++) {
      const [a, b, d, e, k, g, f] = seeds[i + 125]
      const alpha = a * tau + t * (1.24 - 0.88 * b)
      const size = r * (1.15 + 2 * b)
      const pos = orbit(alpha, size, r * (e - 0.5) * (0.22 + 1.23 * k * k))
      const c = b < 0.46 ? gold : ice
      const l = disk * (0.24 + 0.75 * d)
      if (i % 3 === 0) glow(pos, r * 0.53, c, l * 0.15)
      kite(pos, g * PI + t, 0.046 + f * 0.18, 0.038 + f * 0.069, c, l)
    }
    if (ignition > 0) {
      const flare = p.clone().addScaledVector(Z, r * 1.01)
      star(flare, 11 * ignition, ivory, life * ignition, -0.13)
      glow(flare, 20, gold, life * ignition * 0.84, 0.33)
      glow(p, 14, scarlet, life * ignition * 0.48)
    }
  }

  const castPoint = h.at(h.release)
  const hands = ['RightHand', 'LeftHand']
  function cast(t: number) {
    const s = h.at(t),
      power = gate(t, 0, 0.13, 4.14, 5.98)
    const hero = local(s.hero)
    hero.y = 0.085
    const burst = gate(t, 0.11, 0.25, 0.55, 1.1)
    const home = sunPos(0.75)
    for (let j = 0; j < 2; j++) {
      const sign = j ? 1 : -1
      const hand = local(s.bones[hands[j]] ?? s.hero)
      const start = local(castPoint.bones[hands[j]] ?? castPoint.hero)
      const c = j ? gold : ice
      recall(t, hand, -sign, c)
      const palm = power * (0.17 + 0.75 * burst + 0.36 * gate(t, 3.25, 3.92, 4.3, 5.69))
      glow(hand, 0.89, c, palm)
      star(hand, 0.43 * (0.4 + palm), ivory, palm * 1.5, t * 0.72)
      for (let k = 0; k < 16; k++) {
        const [a, b, d, e] = seeds[k + 30 * j]
        const age = (b + 1.9 * t) % 1
        const pos = polar(hand, t * 2 + a * tau, 0.18 * (0.75 + age), age * 0.6)
        kite(pos, t + d, 0.019 + e * 0.04, 0.015, c, palm * (1 - age))
      }
      if (t < 1.18 && t > 0.13) {
        const front = sat((t - 0.13) / 0.63)
        const back = sat((t - 0.56) / 0.62)
        const path = (u: number, n = 0) => {
          const f = mix(back, front, u),
            q = start.clone().lerp(home, f)
          const arc = sin(f * PI)
          q.x += arc * (sign * (4.2 + n * 0.88) + 1.5 * sin(8 * f + 2 * t))
          q.y += arc * (-1 + sign * 1.3 + n * 0.8)
          q.z -= arc * 1.75
          return q
        }
        const l = sm((1.18 - t) / 0.37)
        stroke(64, path, u => (0.019 + 0.125 * u) * sm(8 * u), c, l * 1.3)
        stroke(64, path, u => 0.01 + 0.04 * u, white, l)
        for (let k = 0; k < 2; k++) {
          stroke(
            48,
            u => path(u, k ? 1 : -1),
            u => 0.046 * sin(PI * u),
            c,
            l,
          )
        }
        for (let k = 0; k < 88; k++) {
          const [u, d, b, a] = seeds[k + 88 * j]
          const pos = path(u)
          glow(pos, 1.1, c, l * 0.09 * u)
          pos.x += (d - 0.5) * (1 - u) * 3
          pos.y += (a - 0.5) * (1 - u) * 3
          kite(pos, 0, 0.04 + 0.08 * b, 0.04, c, l)
        }
        star(path(1), 1.55, c, l, sign * t * 2)
      }
    }
    pool(hero, 2.2, power * (0.18 + 0.42 * burst), blue)
    if (burst > 0) {
      for (let i = 0; i < 4; i++) {
        const r = (t - 0.06 * i) * 5
        if (r > 0.1) ring(hero, r, 0.043, ice, burst * 0.28, true)
      }
    }
    if (t < 1.1) {
      const l = gate(t, 0.35, 0.56, 0.62, 1.03)
      const p = sunPos(t).addScaledVector(Z, sunSize(t) + 0.25)
      star(p, 7 * l, ivory, 1.4 * l, 0.19)
      glow(p, 14, amber, l)
      glow(p, 26, gold, l * 1.25, 0.39)
    }
  }

  // Each entry sets the impact beat, point in the arena and relative mass.
  const showerHits = [
    [1.24, 16, 11, 1.16],
    [1.42, 27, 3, 0.55],
    [1.67, 8, 11, 0.62],
    [1.88, -20, 5, 0.85],
    [1.97, 23, 12, 1.32],
    [2.16, 12, 7, 0.69],
    [2.37, -34, 9, 0.72],
    [2.42, -14, -1, 0.68],
    [2.56, 34, 6, 0.81],
    [2.78, 10, 12, 1.28],
    [2.94, 19, 6, 0.78],
    [3.08, -24, 13, 1.1],
    [3.21, 34, 8, 0.79],
    [3.32, 22, 15, 1.23],
    [3.53, -34, 8, 0.65],
    [3.66, 7, 8, 0.72],
    [3.73, 29, 3, 0.66],
    [3.81, -18, 1, 1.08],
    [3.91, 18, 7, 1.07],
    [3.96, -8, 8, 0.64],
  ]
  function shower(t: number) {
    for (let j = 0; j < showerHits.length; j++) {
      const [end, dx, dz, weight] = showerHits[j]
      const spread = settings.spread ?? 1
      const x = dx * spread,
        z = dz * spread,
        mass = weight * (settings.size ?? 1)
      const age = t - end
      const [a, b, d, _e] = seeds[j * 8]
      const duration = 0.59 + mass * 0.17 + 0.1 * d
      if (age < -duration || age > 1.03) continue
      const p = v(x, 0.16, z)
      const warm = j % 4 === 2
      const edge = warm ? amber : blue,
        mid = warm ? gold : ice
      const trajectory = (s: number, f = 0) => {
        const u = -min(0, s) / duration
        return v(
          x + u * (16 + 7 * a + 3 * u + f * 3),
          0.4 + (1.34 * u - 0.34 * u * u) * 39,
          z - 8 * u * b + f * u * 4,
        )
      }
      const l = gate(age, -duration, -duration * 0.72, 0, 0.36)
      if (l > 0) {
        const path = (u: number, f = 0) =>
          trajectory(min(age, 0) - u * (0.29 + 0.19 * d) - max(0, age) * 0.18, f)
        const width = (u: number) => mass * (0.073 + pow(1 - u, 1.4) * (0.4 + 0.48 * sin(PI * 2 * u)))
        const fade = (u: number) => pow(1 - u, 0.85)
        stroke(23, path, width, edge, l * 0.79, fade)
        stroke(23, path, u => mass * (0.26 - 0.24 * u), mid, l * 1.4, fade)
        stroke(20, path, u => mass * pow(1 - u, 1.6) * 0.132, ivory, l * 1.4, fade)
        for (let k = 0; k < 3; k++) {
          const off = k === 0 ? -1 : k === 1 ? 0.62 : 1.5
          stroke(
            14,
            u => path(u, off),
            u => mass * (0.046 + 0.029 * k) * sin(u * PI),
            k === 0 ? gold : edge,
            l * 0.9,
            fade,
          )
        }
        for (let k = 0; k < 27; k++) {
          const u = k / 27
          glow(path(u), mass * (1.96 - 0.74 * u), edge, 0.23 * l * (1 - u))
        }
        for (let k = 0; k < 41; k++) {
          const [s, n, b1, a1] = seeds[280 + k + 17 * j]
          const u = (s + age * 1.4 + 3) % 1
          const pos = path(u, 2 * (n - 0.5))
          pos.x += (a1 - 0.5) * (1 + 4 * u) * mass
          pos.z += (n - 0.5) * (1 + 4 * u) * mass
          kite(pos, 1.11, mass * (0.07 + 0.52 * b1 * b1), 0.046 * mass, k % 2 ? mid : gold, l * (1 - u))
        }
        const head = path(0)
        glow(head, 5 * mass, edge, l * 0.41)
        star(head, mass * 1.35, ivory, l, age)
        kite(head, 1.14, mass * 2.22, mass * 0.32, white, l)
      }
      const throb = gate(age, -0.38, -0.02, 0.05, 0.6)
      pool(p, 5.9 * mass, throb * 0.67, edge)
      if (age < 0) continue
      const shock = 1 - sm(age / 0.48)
      const radius = mass * (1 + sqrt(age) * 6.1)
      ring(p, radius, 0.092, mid, 1 - sm(age / 0.91), true)
      ring(p, radius * 1.15, 0.055, mid, 1 - sm(age / 0.7), true)
      star(p, mass * (1.3 + 3.2 * shock), white, shock)
      glow(p, mass * 5.6, mid, shock * 0.68, mass * 2.8)
      for (let k = 0; k < 22; k++) {
        const [a1, b1, c1, d1, e1] = seeds[90 + 21 * j + k]
        const u = age / (0.26 + c1 * 0.6)
        if (u > 1.06) continue
        const a = a1 * tau
        const path = (s: number) =>
          polar(p, a, mass * (1 + 5 * b1) * s, mass * (0.8 + 2.9 * e1) * 4 * s * (1 - s))
        const tip = path(u)
        const l = 1 - sm(u)
        if (k % 2 === 0)
          stroke(
            8,
            s => path(u * mix(0.2, 1, s)),
            s => mass * (0.025 + 0.12 * (1 - s)),
            mid,
            l * 0.83,
          )
        kite(tip, a, mass * (0.1 + 0.17 * d1), mass * 0.062, k % 4 ? white : gold, l)
        glow(tip, mass, edge, l * 0.26)
      }
    }
  }

  function plunge(t: number) {
    const pressure = gate(t, 3.02, 3.91, 4.075, 4.25)
    if (pressure <= 0) return
    pool(origin, 12, pressure * 0.83, amber)
    for (let j = 0; j < 5; j++) {
      const r = 1.4 + ((j * 0.2 - t * 1.31 + 6) % 1) * 12
      ring(origin, r, 0.1, gold, pressure * sin(((r - 1.4) / 12) * PI), true)
    }
    const tail = gate(t, 3.58, 4.01, 4.105, 4.51)
    if (tail <= 0) return
    for (let i = 0; i < 22; i++) {
      const [a, b, d, e, k] = seeds[i + 280]
      const path = (u: number) => {
        const q = sunPos(min(t, 4.1) - 0.24 * u)
        const age = sat((t - 3.6) / 0.5)
        q.x -= u * u * (2 + 7 * k) * age
        q.y += u * u * (7 + 21 * d) * age
        return polar(q, t * 5 + a * tau - u * 0.71, 1 + 3 * e + u * u * (4 + 7 * b))
      }
      const c = i < 6 ? gold : i < 12 ? amber : i < 17 ? purple : blue
      stroke(
        32,
        path,
        u => (1 - u) * (0.11 + 0.49 * b),
        c,
        tail,
        u => pow(1 - u, 0.53),
      )
      if (i < 8) for (let k = 0; k < 18; k++) glow(path(k / 18), 3.5, amber, tail * 0.075 * (1 - k / 18))
    }
  }
  function tide(t: number) {
    if (t < 0 || t > 2.2) return
    const flash = 1 - sm(t / 0.36)
    const out = 1 - sm(t / 0.95)

    const remnant = 1 - sm((t - 1) / 1.2)
    front(t)
    const impact = v(0, 0.53, 1)
    glow(impact, 35, amber, flash * 1.35)
    glow(impact, 14, gold, out * 2.1)
    glow(impact, 55, ivory, flash * 2, 0.53)
    glow(impact, 34, gold, out, 0.28)
    star(impact, 13 * flash + 5 * out, ivory, out * 2, 0.22)
    pool(impact, 24, 0.88 * out, ice)
    pool(origin, 33, 0.49 * remnant, blue)
    // Rising flash at contact.
    if (t < 0.7) {
      const l = 1 - sm(t / 0.7)
      const path = (u: number) => v(0, u * 42, 0.25)
      stroke(
        20,
        path,
        u => l * (3.52 * pow(1 - u, 8) + 0.62),
        gold,
        l * 1.8,
        u => 1 - u,
      )
      glow(v(0, 4, 0.3), 1.7, ivory, l * 1.48, 40)
      glow(v(0, 4, 0.3), 8, amber, l * 0.56, 39)
      for (let k = 0; k < 17; k++) {
        const [a, b, d, e] = seeds[k]
        stroke(
          26,
          u => polar(origin, a * tau + u * 2 + 0.56 * t, (0.2 + u * u * 4 + u * 6) * d, u * (13 + 23 * b)),
          u => (0.12 + e * 0.52) * (1 - u),
          k % 2 ? gold : ivory,
          l,
        )
      }
    }
    // Spreading wakes, rimmed with irregular streaks of foam.
    for (let j = 0; j < 4; j++) {
      const age = t - j * 0.123
      if (age < 0) continue
      const r = 0.3 + (j === 0 ? 31 : 21 - 2 * j) * (1 - Math.exp(-age * 2.35))
      const l = 1 - sm(age / (j === 0 ? 1.05 : 1.84))
      const c = j === 0 ? gold : ice
      if (l <= 0) continue
      const path = (u: number) => {
        const a = u * tau
        return polar(
          origin,
          a,
          r + 0.22 * sin(13 * a + age * 9) + 0.18 * sin(7 * a - age * 8),
          0.14 + 0.16 * sin(6 * a + t * 9),
        )
      }
      stroke(220, path, 0.21, c, l * 0.85, undefined, Y)
      ring(origin, r + 0.61, 0.094, c, l, true)
      for (let k = 0; k < 36; k++) {
        const [a, b, d, e] = seeds[k + j * 36]
        const pos = path(k / 36)
        glow(pos, 4, c, 0.24 * l, 1.67)
        const x = age * 1.5 + a * tau
        stroke(
          11,
          u => polar(origin, x + 0.22 * u, r - b * 1.1 + e * 0.21 * sin(u * PI), 0.22 + 0.36 * d),
          u => 0.15 * sin(PI * u),
          c,
          l,
        )
      }
    }
    // Petals of water and hot material sweep radially outward in two layers.
    for (let i = 0; i < 45; i++) {
      const [a, b, d, e, f, g, k] = seeds[i + 76]
      const hot = i < 16
      const age = t - 0.075 * b
      const life = hot ? 0.59 + 0.44 * a : 1.13 + 0.74 * a
      const u = age / life
      if (u < 0 || u > 1) continue
      const reach = sm(u * (hot ? 3.3 : 2.85))
      const radius = (hot ? 7 + 13 * d : 13 + 14 * d) * (1 - (1 - u) ** 2.7)
      const high = hot ? 8 + 15 * e : 5 + 11 * g
      const az = i * 2.4 + t * 0.28
      const l = sin(pow(u, 0.59) * PI)
      const h = high * pow(l, 0.8)
      const path = (s: number) => {
        const r = radius * s * (0.82 + 0.18 * s)
        const y = h * (1.48 * s - (0.4 + 0.49 * b) * s * s)
        return polar(origin, az + (0.25 + f * 0.32) * (s - 1), r, y)
      }
      const outer = hot ? amber : blue
      const mid = hot ? gold : ice
      const taper = (s: number) => pow(sin(PI * s), 0.85)
      const power = l * (0.6 + 0.46 * a)
      const w = (0.37 + 1.47 * k) * (0.35 + 0.65 * l)
      stroke(
        20,
        path,
        s => taper(s) * w,
        outer,
        power * 0.32,
        s => 1 - s * 0.52,
      )
      stroke(20, path, s => taper(s) * w * 0.34, mid, power * 0.82)
      stroke(17, path, s => taper(s) * w * 0.091, white, power)
      for (let j = 0; j < 8; j++) {
        const s = (j + 0.5) / 8
        glow(path(s), 1.8 + 1.52 * k, outer, power * 0.13)
      }
      const tip = path(1)
      if (i % 4 === 0) star(tip, 0.63, mid, power, t + e)
      for (let n = 0; n < 6; n++) {
        const [A, B, D] = seeds[8 * i + n]
        const pos = polar(tip, az + A - 0.5, D * 1.8 * reach, B * 2 * reach)
        kite(pos, az, reach * (0.08 + A * 0.25), 0.06, mid, l)
      }
    }
    // Ballistic spray and lingering star fragments.
    for (let i = 0; i < 460; i++) {
      const [a, b, d, e, f, g, k, n] = seeds[300 + i]
      const age = t - a * 0.19
      const life = 0.83 + 1.18 * b
      const u = age / life
      if (u < 0 || u > 1) continue
      const pos = (s: number) =>
        polar(origin, d * tau + s * 0.34, (2 + 28 * f) * pow(s, 0.78), (3 + 23 * e * e) * 4 * s * (1 - s))
      const p = pos(u)
      const l = remnant * (0.48 + 0.52 * sin(u * 12 + n * 7) ** 2)
      const c = k > 0.54 ? gold : k > 0.16 ? ice : ivory
      if (i % 5 === 0) {
        const path = (s: number) => pos(u * (1 - (1 - s) * (1 - u) * 0.72))
        stroke(
          11,
          path,
          s => s * (0.027 + 0.108 * g),
          c,
          l * 0.76,
          s => s,
        )
        glow(p, 1.8, c, l * 0.26)
      }
      if (i % 7 === 0) star(p, 0.32 + 0.55 * n, c, l, t * 1.12)
      else kite(p, t * 4 + g * 6, 0.079 + 0.19 * n, 0.048 + 0.06 * k, c, l)
    }
    // Receding light and broken arcs settle back onto the surface.
    const coast = gate(t, 0.28, 0.87, 1.48, 2.2)
    if (coast > 0) {
      for (let i = 0; i < 50; i++) {
        const [a, b, d, e, f, g] = seeds[i + 200]
        const age = (t + a) % 1
        const r = (1 + 20 * f) * (0.67 + 0.3 * t)
        const angle = d * tau + t * 0.2
        const p = polar(origin, angle, r)
        const l = coast * sin(age * PI) ** 2
        glow(p, 2.3, blue, l * 0.45, 0.84)
        const tip = p.clone()
        tip.y += age * (1 + 4 * g)
        star(tip, 0.22 + 0.61 * e, i % 2 ? gold : ice, l, age)
        stroke(
          14,
          u => polar(origin, angle + u * (0.12 + 0.47 * b), r),
          u => 0.092 * sin(u * PI),
          ice,
          l,
          undefined,
          Y,
        )
      }
    }
  }

  // The first supersonic front travels ahead of the heavy spray.
  function front(t: number) {
    if (t < 0 || t > 0.72) return
    const l = 1 - sm((t - 0.11) / 0.61)
    const growth = 1 - Math.exp(-t * 7.2)
    const R = 31 * growth
    const p = v(0, 0.14, 1.7)
    for (let i = 0; i < 54; i++) {
      const [a, b, d, e, g, k] = seeds[i + 25]
      const angle = 0.06 + a * (PI - 0.12)
      const size = R * (0.35 + b * 0.85)
      const bright = i % 5 === 0
      const c = bright ? ice : i % 2 ? gold : amber
      const curve = (s: number) => {
        const r = size * s
        const q = dial(p, angle + 0.26 * (s - 0.5) * (d - 0.5), r, 3.7 * s * (e - 0.35))
        q.y = q.y * (0.62 + 0.35 * g) - t * 3.4 * s
        return q
      }
      const opacity = l * (0.47 + 0.48 * e)
      const span = (u: number) => curve(mix(max(0, (t - 0.11) * 1.92), 1, u))
      stroke(15, span, u => l * (0.057 + 0.24 * k) * sin(u * PI), c, opacity * 1.46)
      if (i % 3 === 0) {
        const head = span(0.97)
        glow(head, 2, c, l * 0.49)
        star(head, 0.54 + 0.62 * d, ivory, l)
        stroke(15, span, u => l * (0.4 + 0.56 * k) * sin(u * PI), c, opacity * 0.24)
      }
      for (let m = 0; m < 6; m++) {
        const [A, B, D] = seeds[200 + i * 6 + m]
        const u = 0.7 + A * 0.49
        const q = curve(u)
        q.x += (B - 0.5) * 3.5
        q.y += (D - 0.5) * 2.5
        kite(q, angle, 0.15 + B * 0.55, 0.075, m % 2 ? gold : ivory, l * 0.83)
      }
    }
    const rad = R * 0.89
    for (let i = 0; i < 2; i++) {
      const path = (s: number) => dial(p, s * PI, rad * (1 - i * 0.076), 0)
      stroke(115, path, i === 0 ? 0.18 : 0.074, i ? ice : gold, l * 0.83)
      for (let j = 0; j < 48; j++) glow(path(j / 47), 2.8, i ? blue : amber, 0.22 * l)
    }
    for (let i = 0; i < 3; i++) {
      const path = (s: number) => {
        const a = s * tau
        return polar(p, a, rad * (1.12 - 0.24 * i), 0.36 + (0.66 + sin(a * 3 + t * 6)) * (1 + t * 2))
      }
      stroke(
        160,
        path,
        0.09 + 0.16 * (1 - growth),
        i === 0 ? ivory : ice,
        l,
        u => 1 - sm((sin(tau * u) * rad - 13) / 12),
      )
    }
  }

  // Wisps of residual light return to the caster as the surface cools.
  function recall(t: number, hand: V, sign: number, c: C) {
    const l = gate(t, 4.72, 5.28, 5.7, 6.2)
    if (!l) return
    const path = (s: number) => {
      const a = s * 4 + t * 5
      return v(
        hand.x + sign * s * (1.55 + 0.81 * sin(a)),
        hand.y + s * (0.43 + 0.54 * cos(a)),
        hand.z - 4 * s * s,
      )
    }
    stroke(
      22,
      path,
      s => 0.018 * (1 - s),
      c,
      l * 0.78,
      s => 1 - s,
    )
    glow(hand, 0.37, c, 0.51 * l)
    const first = sign > 0 ? 125 : 0
    for (let i = 0; i < 26; i++) {
      const [a, b, d, e] = seeds[i + first]
      const u = (a + 10 - t * 1.41) % 1
      const p = path(u)
      p.y += (b - 0.5) * 0.32 * u
      p.x += (d - 0.5) * 0.32 * u
      kite(p, t + e, 0.024 + e * 0.025, 0.012, c, l * (1 - u))
      if (i % 3 === 0) glow(p, 0.2, c, l * 0.27 * (1 - u))
    }
  }

  return {
    object,
    update({ time: t }: Frame) {
      if (t <= 0 || t >= 6.3) {
        core.visible = false
        sharp.end()
        fog.end()
        return
      }
      face.copy(local(h.camera.position)).normalize()
      cast(t)
      eclipse(t)
      shower(t)
      plunge(t)
      tide(t - 4.1)
      sharp.end()
      fog.end()
    },
    dispose() {
      sharp.dispose()
      fog.dispose()
      mistMap.dispose()
      core.geometry.dispose()
      coreMat.dispose()
    },
  }
}

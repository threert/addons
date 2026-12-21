import * as T from 'three/webgpu'
import type { Host, Frame } from '../../stage/player.ts'

export const playback = 'frame'
export const tint = [0.16, 0.49, 1]

type V = T.Vector3
type RGB = [number, number, number]
const vec = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z)
const up = vec(0, 1, 0),
  X = vec(1, 0, 0),
  Z = vec(0, 0, 1)
const { PI, sin, cos, exp, floor, max, min, abs, sqrt } = Math,
  tau = 2 * PI
const unit = (x: number) => min(1, max(0, x))
const smooth = (x: number) => unit(x) ** 2 * (3 - 2 * unit(x))
const ramp = (x: number, a: number, b: number) => smooth((x - a) / (b - a))
const pulse = (x: number, a: number, b: number, c: number, d: number) => ramp(x, a, b) * ramp(x, d, c)
const fract = (a: number) => a - floor(a)
const rand = (a: number) => fract(sin(a * 52.454 + 462.72) * 42546.7)
const signRand = (a: number) => 2 * rand(a) - 1
const easeOut = (x: number) => 1 - (1 - unit(x)) ** 3
function offset(p: V, x: V, a: number, y = up, b = 0, z = X, c = 0) {
  return vec().copy(p).addScaledVector(x, a).addScaledVector(y, b).addScaledVector(z, c)
}
function between(a: V, b: V, k: number) {
  return vec().lerpVectors(a, b, k)
}
function rot(a: number, r = 1, y = 0) {
  return vec(r * cos(a), y, r * sin(a))
}
function radial(p: V, a: number, r: number, y = 0) {
  return vec(p.x + cos(a) * r, p.y + y, p.z + sin(a) * r)
}
const gold: RGB = [1.75, 0.58, 0.079],
  pearl: RGB = [1.8, 1.25, 0.46],
  ice: RGB = [0.14, 1.12, 1.85],
  sky: RGB = [0.055, 0.36, 1.64],
  blue: RGB = [0.044, 0.103, 1.24],
  purple: RGB = [0.43, 0.078, 1.3],
  white: RGB = [1.42, 1.9, 2.35],
  _black: RGB = [0, 0, 0]

// Stream world space triangles in a constant number of draws, including the reflection.
function stream(cap: number, order: number, map?: T.Texture, solid = false) {
  const pos = new Float32Array(cap * 3),
    col = new Float32Array(cap * 3),
    uv = map ? new Float32Array(cap * 2) : null
  const idx = new Uint32Array(cap * 5)
  const g = new T.BufferGeometry()
  const attr = (values: Float32Array | Uint32Array, size: number) =>
    new T.BufferAttribute(values, size).setUsage(T.DynamicDrawUsage)
  const ap = attr(pos, 3),
    ac = attr(col, 3),
    ai = attr(idx, 1),
    at = uv ? attr(uv, 2) : null
  g.setAttribute('position', ap)
  g.setAttribute('color', ac)
  g.setIndex(ai)
  if (at) g.setAttribute('uv', at)
  const m = new T.MeshBasicMaterial({
    transparent: true,
    opacity: solid ? 0.94 : 1,
    blending: solid ? T.NormalBlending : T.AdditiveBlending,
    depthWrite: solid,
    depthTest: true,
    side: T.DoubleSide,
    vertexColors: true,
    fog: false,
    toneMapped: false,
    map: map ?? null,
  })
  m.forceSinglePass = true
  const mesh = new T.Mesh(g, m)
  mesh.frustumCulled = false
  mesh.renderOrder = order
  let n = 0,
    l = 0
  function vert(p: V, c: RGB, v = 1, u = 0, w = 0) {
    const i = n++ * 3
    pos[i] = p.x
    pos[i + 1] = p.y
    pos[i + 2] = p.z
    col[i] = c[0] * v
    col[i + 1] = c[1] * v
    col[i + 2] = c[2] * v
    if (uv) {
      uv[(n - 1) * 2] = u
      uv[(n - 1) * 2 + 1] = w
    }
    return n - 1
  }
  function tri(a: number, b: number, c: number) {
    idx[l++] = a
    idx[l++] = b
    idx[l++] = c
  }
  function quad(a: number, b: number, c: number, d: number) {
    tri(a, b, c)
    tri(c, d, a)
  }
  return {
    mesh,
    vert,
    tri,
    quad,
    reset() {
      n = l = 0
    },
    flush() {
      mesh.visible = l > 0
      g.setDrawRange(0, l)
      if (!l) return
      for (const a of [ap, ac, ai, at])
        if (a) {
          a.clearUpdateRanges()
          a.addUpdateRange(0, a === ai ? l : n * a.itemSize)
          a.needsUpdate = true
        }
    },
    dispose() {
      g.dispose()
      m.dispose()
    },
  }
}

export function create(h: Host) {
  const object = new T.Group()
  const data = new Uint8Array(128 * 128 * 4)
  for (let j = 0; j < 128 * 128; j++) {
    const q = (((j % 128) - 63.5) ** 2 + (floor(j / 128) - 63.5) ** 2) / 4096
    data.set([255, 255, 255, Math.round(255 * exp(-5 * q) * max(0, 1 - q) ** 2)], 4 * j)
  }
  const map = new T.DataTexture(data, 128, 128)
  map.magFilter = T.LinearFilter
  map.minFilter = T.LinearFilter
  map.needsUpdate = true
  const ink = stream(6000, 10, undefined, true),
    mesh = stream(104000, 11),
    aura = stream(12000, 12, map)
  const layers = [ink, mesh, aura]
  for (const b of layers) object.add(b.mesh)
  const mark = (h.at(h.release).marks.point ?? h.at(h.release).aim).clone()
  mark.y = 0.085
  const fwd = mark.clone().setY(0).normalize(),
    right = vec().crossVectors(fwd, up).normalize()
  const eye = offset(mark, up, 10.12)
  const hand0 = offset(h.at(h.release).bones.RightHand, up, 0.577, right, 0.132)
  const cam = vec(),
    cx = vec(),
    cy = vec()
  let t = 0

  function glow(p: V, x: number, c: RGB, k: number, y = x, Xaxis = cx, Yaxis = cy) {
    if (k < 0.001 || x < 0.0001) return
    const i = aura.vert(offset(p, Xaxis, -x, Yaxis, -y), c, k, 0, 0)
    aura.vert(offset(p, Xaxis, x, Yaxis, -y), c, k, 1, 0)
    aura.vert(offset(p, Xaxis, x, Yaxis, y), c, k, 1, 1)
    aura.vert(offset(p, Xaxis, -x, Yaxis, y), c, k, 0, 1)
    aura.quad(i, i + 1, i + 2, i + 3)
  }
  function flare(p: V, s: number, k: number, primary: RGB = sky, secondary: RGB = ice) {
    glow(p, 3.3 * s, primary, k * 0.45)
    glow(p, s, secondary, 1.5 * k)
    glow(p, 0.44 * s, white, k * 3)
    glow(p, s * 4, secondary, 0.72 * k, s * 0.053)
    glow(p, s * 0.067, primary, 0.8 * k, s * 2.1)
  }

  // Ribbons have a tapered profile and can be oriented on the water or in free space.
  function ribbon(
    points: V[],
    w: number,
    c: RGB,
    k: number,
    weights?: (u: number) => number,
    normal?: V,
    fade?: (u: number) => number,
  ) {
    if (k < 0.001 || w <= 0 || points.length < 2) return
    const dir = vec(),
      side = vec(),
      nv = vec()
    let prev = -1
    for (let j = 0; j < points.length; j++) {
      const u = j / (points.length - 1),
        p = points[j]
      dir.subVectors(points[min(j + 1, points.length - 1)], points[max(j - 1, 0)])
      side.crossVectors(dir, normal ?? nv.subVectors(cam, p)).normalize()
      const width = w * (weights ? weights(u) : 1) * 0.5,
        v = k * (fade ? fade(u) : 1)
      const a = mesh.vert(offset(p, side, -width), c, v)
      mesh.vert(offset(p, side, width), c, v)
      if (prev >= 0) mesh.quad(prev, prev + 1, a + 1, a)
      prev = a
    }
  }
  function slice(p: V, q: V, w: number, c: RGB, k: number, n?: V) {
    ribbon([p, q], w, c, k, undefined, n)
  }
  function dart(p: V, q: V, w: number, c: RGB, k: number, mid = 0.55, normal?: V) {
    if (k < 0.001 || w < 0.0001) return
    const a = between(p, q, mid),
      s = vec()
        .crossVectors(vec().subVectors(q, p), normal ?? vec().subVectors(cam, a))
        .normalize()
    const i = mesh.vert(p, c, 0.1 * k)
    mesh.vert(offset(a, s, w * 0.5), c, k)
    mesh.vert(q, c, k * 0.6)
    mesh.vert(offset(a, s, -w * 0.5), c, k)
    mesh.quad(i, i + 1, i + 2, i + 3)
  }
  function star(p: V, r: number, c: RGB, k: number) {
    dart(offset(p, cy, -r), offset(p, cy, r), r * 0.21, c, k)
    dart(offset(p, cx, -r * 0.67), offset(p, cx, r * 0.67), r * 0.14, c, k)
    glow(p, r * 1.6, c, 0.45 * k)
  }
  function arc(
    p: V,
    r: number,
    w: number,
    c: RGB,
    k: number,
    a = 0,
    b = tau,
    plane1 = X,
    plane2 = Z,
    tip = false,
    dy = 0,
    n = 0,
  ) {
    if (k < 0.001 || r < 0.001) return
    const seg = n || max(4, Math.ceil(abs(b) * 11))
    let last = -1
    for (let j = 0; j <= seg; j++) {
      const u = j / seg,
        angle = a + u * b
      const v = tip ? sin(PI * u) : 1
      const dir = vec().addScaledVector(plane1, cos(angle)).addScaledVector(plane2, sin(angle))
      const i = mesh.vert(offset(p, dir, r - w * 0.5 * v, up, dy * u), c, k * v)
      mesh.vert(offset(p, dir, r + w * 0.5 * v, up, dy * u), c, k * v)
      if (j) mesh.quad(last, last + 1, i + 1, i)
      last = i
    }
  }
  function stamp(p: V, a: V, b: V, rx: number, ry: number, w: number, k: number, c: RGB) {
    const pts = [offset(p, a, rx), offset(p, b, ry), offset(p, a, -rx), offset(p, b, -ry)]
    pts.push(pts[0])
    ribbon(pts, w, c, k, undefined, vec().crossVectors(a, b))
  }

  // Build a multiscale rough leader with independently re-striking branches.
  function wire(
    a: V,
    b: V,
    seed: number,
    w: number,
    k: number,
    rough = 0.13,
    branches = 0,
    c: RGB = sky,
    steps = 18,
    fall = 0,
  ) {
    if (k < 0.006 || w < 0.0001) return
    const length = a.distanceTo(b)
    if (length < 0.01) return
    const d = vec().subVectors(b, a).normalize()
    const ax = vec()
        .crossVectors(abs(d.y) > 0.85 ? fwd : up, d)
        .normalize(),
      ay = vec().crossVectors(d, ax)
    const pts: V[] = []
    function noise(u: number, n: number, s: number) {
      const q = floor(u * n),
        v = fract(u * n)
      return (1 - v) * signRand(s + q) + v * signRand(s + q + 1)
    }
    for (let j = 0; j <= steps; j++) {
      const u = j / steps
      const disp = (s: number) =>
        rough *
        length *
        min(1, 7 * u, 7 * (1 - u)) *
        (noise(u, 5, s) * 0.85 + noise(u, 13, s + 23) * 0.34 + noise(u, steps, s + 75) * 0.17)
      const point = between(a, b, u)
      point.addScaledVector(ax, disp(seed)).addScaledVector(ay, disp(seed + 147))
      point.y += fall * sin(u * PI)
      pts.push(point)
    }
    const profile = (x: number) => (1 - x * 0.42) * (0.85 + 0.42 * rand(seed + floor(x * steps)))
    ribbon(pts, w * 5.6, c, k * 0.106, profile)
    ribbon(pts, w * 2.1, c, k * 0.79, profile)
    ribbon(pts, w, white, k * 2.15, profile)
    for (let j = 0; j < branches; j++) {
      const s = seed + 1005 + j * 31.45
      const u = 0.07 + (0.65 * (j + rand(s))) / branches
      const p = pts[floor(steps * u)]
      const r = length * (0.11 + 0.26 * rand(s - 9)),
        theta = rand(s + 8) * tau
      const q = offset(p, d, r * 0.84, ax, r * cos(theta), ay, r * sin(theta))
      q.y = max(0.09, q.y)
      wire(
        p,
        q,
        s,
        w * (0.15 + 0.21 * rand(s + 2)),
        k * (0.46 + 0.3 * rand(s + 42)),
        0.16,
        branches >= 6 && j % 3 === 0 ? 2 : 0,
        c,
        13,
      )
    }
    if (w > 0.035) for (let j = 1; j < steps; j += 3) glow(pts[j], w * 10, c, k * 0.22)
  }

  function gem(p: V, dir: V, r: number, length: number, k: number, a: number, hot: RGB = gold) {
    if (r < 0.001 || k < 0.003) return
    const n = vec()
      .crossVectors(dir, abs(dir.y) > 0.96 ? fwd : up)
      .normalize()
    const m = vec().crossVectors(n, dir)
    const x = offset(p, dir, -length * 0.71),
      y = offset(p, dir, length * 0.29)
    const verts: V[] = []
    for (let i = 0; i < 4; i++)
      verts.push(offset(p, n, r * cos(a + i * PI * 0.5), m, r * sin(a + i * PI * 0.5)))
    for (let i = 0; i < 4; i++) {
      const a = verts[i],
        b = verts[(i + 1) % 4]
      ink.tri(
        ink.vert(a, blue, k * (i % 2 ? 0.55 : 0.12)),
        ink.vert(b, purple, 0.11 * k),
        ink.vert(x, ice, k * 0.09),
      )
      ink.tri(ink.vert(a, ice, 0.55 * k), ink.vert(b, blue, k * 0.34), ink.vert(y, white, k * 0.82))
      slice(a, b, r * 0.09, pearl, k)
      dart(a, x, r * 0.13, hot, k * 1.8, 0.15)
      dart(a, y, r * 0.093, pearl, k * 1.3, 0.4)
    }
    glow(p, r * 4, sky, k * 0.6)
    glow(x, r * 2.1, ice, 0.76 * k)
  }

  const path = (u: number) => {
    const q = between(hand0, eye, u)
    q.y += 1.34 * sin(PI * u)
    q.addScaledVector(right, -1.05 * sin(PI * u))
    return q
  }
  function charge() {
    if (t <= 0 || t > 1.96) return
    const s = h.at(t),
      body = s.hero.clone()
    const rh = offset(s.bones.RightHand, up, 0.16),
      lh = s.bones.LeftHand
    const build = pulse(t, 0, 0.64, 0.83, 1.18)
    const lift = pulse(t, 0.02, 0.45, 0.81, 0.96),
      out = pulse(t, 0.79, 0.846, 0.87, 1.16)
    const tick = floor(17 * t)
    // Converging trails wrapping the caster, then unwinding after the throw.
    const halo = offset(body, up, -0.48)
    const breathe = pulse(t, 0.01, 0.45, 0.9, 1.56)
    if (breathe > 0) {
      const radius = 0.32 + 0.48 * easeOut(t * 1.8) + 0.57 * easeOut((t - 0.822) * 2.4)
      glow(halo, 1.66 * radius, blue, 0.14 * breathe, 1.66 * radius, X, Z)
      arc(halo, radius, 0.022, sky, breathe)
      for (let i = 0; i < 6; i++) {
        const a = (tau * i) / 6 + t * 2
        const p = radial(halo, a, radius)
        const ax = rot(a),
          az = rot(a + PI / 2)
        arc(halo, radius * 0.91, 0.071, ice, breathe * 0.69, a + 0.06, 0.64, X, Z, true)
        arc(halo, radius * 1.05, 0.031, gold, breathe * 0.86, a + 0.18, 0.8, X, Z, true)
        stamp(p, ax, az, 0.087, 0.035, 0.009, breathe * 1.28, pearl)
        for (let j = 0; j < 4; j++) {
          const r1 = radial(halo, a + 0.1 + j * 0.067, radius)
          dart(r1, radial(halo, a + 0.1 + j * 0.067, radius + 0.076), 0.014, gold, breathe, 0.23, up)
        }
      }
      for (let j = 0; j < 4; j++) {
        const pts: V[] = []
        for (let i = 0; i <= 28; i++) {
          const u = i / 28
          const a = (j * PI) / 2 + 4.7 * t + u * 2.05
          const p = radial(
            halo,
            a,
            radius * (0.92 + 0.1 * sin(8 * u + j)) * (1 - u * u),
            u * (1.08 + 0.82 * out),
          )
          pts.push(p.lerp(rh, u ** 2))
        }
        ribbon(
          pts,
          j % 2 ? 0.011 : 0.021,
          j % 2 ? gold : sky,
          breathe * 0.91,
          u => sin(PI * u) ** 0.7,
          undefined,
          u => sin(PI * u),
        )
        if (j % 2 === 0) ribbon(pts, 0.1, blue, breathe * 0.24, u => sin(PI * u))
      }
    }
    for (let i = 0; i < 75; i++) {
      const phase = rand(i + 96),
        u = fract(phase + t * (0.61 + 0.74 * rand(i + 45)))
      function gather(progress: number) {
        const a = 7 * rand(i * 15) + progress * 2.6 + t * 2.1
        const r = (0.55 + rand(i + 23) * 1.1) * (1 - progress ** 2)
        return radial(between(offset(halo, up, -0.32 + rand(i) * 1.87), rh, progress), a, r)
      }
      const p = gather(u),
        q = gather(u - 0.065 - rand(i) * 0.072)
      const v = breathe * sin(PI * u)
      const c = i % 4 === 0 ? pearl : i % 3 === 1 ? purple : ice
      dart(q, p, 0.006 + 0.016 * rand(i + 5), c, v * 1.6, 0.8)
      if (i % 6 === 0) star(p, 0.034 + 0.042 * rand(i + 86), c, v)
    }
    if (lift > 0) {
      const focus = offset(rh, up, 0.417 * lift, right, 0.132 * lift)
      wire(s.bones.RightHand, focus, 974 + tick, 0.021, build, 0.17, 3, purple, 16)
      glow(rh, 0.26, blue, 0.36 * build)
      const r = (0.213 + 0.072 * cos(9 * t) + 0.19 * lift) * lift
      const n = vec().crossVectors(right, up).normalize()
      const tilted = offset(up, n, 0.71 + 0.63 * sin(4.6 * t)).normalize()
      arc(focus, r, 0.019, gold, lift, t * 5, tau, right, tilted)
      arc(focus, r * 0.85, 0.014, ice, lift, t * 5, tau, right, tilted)
      for (let i = 0; i < 4; i++) {
        const a = (PI * i) / 2 + 2.3 * t
        arc(focus, r * 1.15, 0.026, pearl, 1.15 * lift, a + 0.11, 1.24, right, tilted, true)
        const u = offset(vec(), right, cos(a), tilted, sin(a)),
          v = offset(vec(), right, -sin(a), tilted, cos(a))
        stamp(offset(focus, u, r * 1.14), u, v, r * 0.36, r * 0.12, 0.018, lift * 1.65, gold)
      }
      gem(focus, up, lift * 0.088, lift * 0.32, lift, 5 * t)
      for (let i = 0; i < 7; i++) {
        const a = (i * tau) / 7 + t * 11.2
        const q = radial(focus, a, r * (1 + 0.43 * rand(i + tick)), 0.22 * signRand(3 * i + tick))
        wire(focus, q, 34.5 * i + tick, 0.016, build * 0.96, 0.25, 1, i % 2 ? sky : purple, 11)
      }
      const energy = lift * (0.91 + 0.16 * sin(40 * t))
      glow(focus, 0.99, blue, 0.48 * energy)
      flare(focus, 0.205, energy * 0.86)
      glow(lh, 0.44, sky, 0.68 * lift)
      star(lh, 0.104, pearl, lift)
      const pts = [
        lh,
        offset(body, right, -0.43, up, 0.36),
        offset(s.bones.Hips, fwd, -0.25),
        offset(body, right, 0.35, up, 0.33),
        rh,
      ]
      for (let i = 0; i < pts.length - 1; i++) {
        if (rand(tick + i) < 0.35) continue
        wire(pts[i], pts[i + 1], tick + i * 237, 0.008, lift * 0.7, 0.18, 0, sky, 13)
      }
    }
    const recoil = pulse(t, 0.81, 0.845, 0.898, 1.62)
    if (recoil) {
      flare(rh, 0.174, recoil * 0.66, blue, ice)
      glow(lh, 0.41, sky, recoil * 0.34)
      for (let j = 0; j < 33; j++) {
        const a = j * 35.6
        const v = ((t - 0.81) * 2.7) / (0.46 + 0.57 * rand(j + 46))
        const r = easeOut(v) * (0.25 + 0.87 * rand(105 + j))
        const p = offset(hand0, right, r * cos(a), up, r * sin(a), fwd, r * rand(j + 345))
        dart(
          between(hand0, p, 0.57 + 0.36 * unit(v)),
          p,
          0.008 + 0.015 * rand(j),
          j % 3 ? ice : pearl,
          recoil * (1 - unit(v)) * 2.3,
        )
      }
    }
    if (t > 0.787 && t < 1.53) {
      // Comet trail leaves the casting hand and lights the far end first.
      const u = unit((t - 0.82) / 0.423)
      const head = path(u)
      const v = pulse(t, 0.79, 0.83, 1.23, 1.4)
      const tail = unit((t - 0.98) / 0.417) ** 2
      flare(head, 0.18 + u * 0.68, v, sky, pearl)
      glow(head, 0.68 + u * 2, blue, 0.33 * v)
      for (let i = 0; i < 6; i++) {
        const pts: V[] = []
        for (let j = 0; j <= 32; j++) {
          const r = tail + ((u - tail) * j) / 32
          const a = i * PI * 0.4 + 21 * r - 16 * t
          const w = (i === 5 ? 0 : 1) * (0.12 + 0.91 * r) * sin((PI * j) / 32)
          pts.push(offset(path(r), right, w * cos(a), up, w * sin(a)))
        }
        const c = i === 5 ? white : i % 2 === 0 ? sky : gold
        ribbon(
          pts,
          i === 5 ? 0.12 : 0.039,
          c,
          v * (i === 5 ? 1.55 : 0.88),
          q => sin(PI * q * 0.78) * (0.3 + q),
        )
        if (i === 5) ribbon(pts, 0.42, sky, v * 0.45, q => sin(PI * q * 0.87))
      }
      if (u > tail && u > 0) {
        for (let j = 0; j < 3; j++) {
          const i1 = path(tail + ((u - tail) * j) / 3),
            i2 = path(tail + ((u - tail) * (j + 1)) / 3)
          wire(i1, i2, tick * 2 + j * 0.74, 0.052, v, 0.139, 2, j % 2 ? purple : sky, 24)
        }
      }
    }
  }

  const deep = fwd.clone().addScaledVector(up, -0.161).normalize()
  const pole = vec().crossVectors(right, deep).normalize()
  function zenith() {
    if (t < 0.91 || t > 3.86) return
    const v = pulse(t, 0.93, 1.26, 2.39, 2.82)
    const birth = easeOut((t - 0.97) / 0.45)
    const collapse = ramp(t, 2.375, 2.79)
    const pulseV =
      exp(-6 * max(0, t - 1.54)) * ramp(t, 1.49, 1.54) + exp(-6 * max(0, t - 2.13)) * ramp(t, 2.05, 2.13)
    const r = (0.74 + 5.59 * birth + 0.42 * sin(t * 8) + 0.46 * pulseV) * (1 - 0.61 * collapse)
    const angle = t * 1.08 - 1.21 * birth + collapse * 0.96
    function disk(a: number, r: number, y = 0) {
      return offset(eye, right, r * cos(a), deep, r * sin(a), up, y)
    }
    if (v > 0.001) {
      // Recessed pupil and a luminous iris inside the sky gate.
      const m = ink.vert(offset(eye, up, 0.03), purple, 0.045 * v)
      for (let i = 0; i <= 64; i++) {
        const a = (i * tau) / 64
        const p = disk(a, r * 0.708, 0.017)
        const j = ink.vert(p, blue, 0.135 * v)
        if (i) ink.tri(m, j - 1, j)
      }
      glow(eye, r * 1.64, blue, 0.28 * v, r * 1.64, right, deep)
      glow(eye, r * 0.96, purple, 0.53 * v, r * 0.4)
      for (let i = 0; i < 16; i++) {
        const a = (i * tau) / 16 - angle * 3.6
        const q = disk(a, r * 0.63, -0.05)
        const w = disk(a + 0.56, r * 0.21, -0.47)
        dart(q, w, r * 0.15, i % 4 === 0 ? ice : blue, v * 0.94, 0.37, pole)
        dart(disk(a, r * 0.77, -0.05), w, r * 0.025, sky, v * 1.9, 0.44, pole)
      }
      arc(eye, r * 0.8, 0.116, ice, v * 0.78, 0, tau, right, deep)
      arc(eye, r * 0.875, 0.04, sky, v, 0, tau, right, deep)
      arc(eye, r, 0.091, gold, v, 0, tau, right, deep)
      arc(eye, r * 1.032, 0.056, pearl, v * 0.86, 0, tau, right, deep)
      arc(offset(eye, up, -0.074), r * 0.684, 0.11, purple, v * 1.24, 0, tau, right, deep)
      arc(offset(eye, up, -0.075), r * 0.66, 0.052, pearl, v, 0, tau, right, deep)
      for (let i = 0; i < 8; i++) {
        const a = (i * PI) / 4 + angle
        const u = vec().addScaledVector(right, cos(a)).addScaledVector(deep, sin(a))
        const w = vec().addScaledVector(right, -sin(a)).addScaledVector(deep, cos(a))
        const center = disk(a, r * 1.031)
        arc(eye, r * 1.134, 0.131, gold, v * 0.98, a + 0.055, 0.67, right, deep, true)
        arc(eye, r * 1.204, 0.042, ice, v * 0.85, a + 0.064, 0.62, right, deep, true)
        arc(eye, r * 0.764, 0.18, blue, v * 0.93, a, 0.77, right, deep, true)
        stamp(center, u, w, r * 0.26, r * 0.077, 0.117, v * 1.35, gold)
        dart(disk(a, r * 0.91), disk(a, r * 1.34), 0.19, pearl, v * 1.54, 0.29, pole)
        glow(center, 1.56, gold, 0.28 * v)
        for (let j = 1; j <= 7; j++) {
          const z = a + (j * PI) / 32
          slice(disk(z, r * 0.91), disk(z, r * (j % 4 === 0 ? 0.994 : 0.945)), 0.051, pearl, v * 0.86, pole)
        }
      }
      const spike = 1 - collapse
      for (let i = 0; i < 6; i++) {
        const a = (i * PI) / 3 - angle * 0.73
        const q = disk(a, r * 0.955, -0.46 + 0.18 * sin(6 * t + i * 3))
        const dir = offset(up, rot(a + 1.03), 0.22).normalize()
        const u = vec().addScaledVector(right, cos(a)).addScaledVector(deep, sin(a))
        const end = offset(q, dir, -1.45 * spike)
        gem(q, dir, v * 0.255, v * 1.84, v, t * 2 + i, gold)
        stamp(
          offset(q, dir, -0.06),
          dir,
          vec().crossVectors(dir, u).normalize(),
          1.39 * v,
          0.39 * v,
          0.046,
          v * 1.4,
          gold,
        )
        dart(offset(q, dir, 0.92 * v), offset(q, dir, 1.96 * v), 0.096, ice, v)
        glow(end, 1.01, sky, 0.51 * v)
        if (t > 1.245 && t < 2.48) {
          const k = floor(t * 12)
          const p = disk(a, r * (0.46 + 0.28 * rand(i + k)), -1.6 - rand(k + i * 7) * 1.56)
          wire(end, p, i + 58 * k, 0.031, v * 0.75, 0.19, 1, blue, 14)
        }
      }
      if (t > 1.14) {
        flare(offset(eye, up, -0.24), 1.12 + 0.55 * pulseV, v * 0.95, blue, ice)
        for (let i = 0; i < 4; i++) {
          const tick = floor(t * 13)
          const start = disk(tick + (i * PI) / 2, r * 0.538, -0.19)
          wire(start, offset(eye, up, -1), tick + 4.43 * i, 0.047, v * 0.69, 0.15, 2, purple, 15)
        }
      }
    }
    // Spiral cloud strands pulling in before the gate ruptures.
    const air = pulse(t, 1, 1.48, 2.44, 3.62)
    for (let i = 0; i < 21; i++) {
      const a = rand(i) * tau + angle * 2
      const u = fract(rand(i + 29) + t * (0.57 + rand(i + 2) * 0.54))
      const s = (0.85 + 0.55 * rand(i + 437)) * (1 - u * 0.41) * birth
      const dist = (6.5 + 10 * collapse) * s
      const p = offset(eye, up, signRand(i + 37) * 2.05 + collapse * signRand(i + 55) * 2.86)
      const k = sin(PI * u) * air
      const c = i % 4 === 0 ? purple : i % 7 === 0 ? gold : sky
      arc(p, dist, 0.137, c, k * 0.39, a, 0.73 + u * 0.91, right, deep, true, -1.36)
      if (i % 3 === 1) arc(p, dist + 0.023, 0.78, c, k * 0.119, a, 0.65 + u * 0.91, right, deep, true, -1.35)
      if (i % 5 === 0) star(offset(p, right, dist * cos(a), deep, dist * sin(a)), 0.18, c, k)
    }
  }

  function ground() {
    const gather = pulse(t, 0.93, 1.29, 1.52, 2.3)
    const hit = pulse(t, 1.42, 1.51, 2.47, 3.77)
    const v = gather + 0.71 * hit
    if (v <= 0) return
    const r = 4.21 * easeOut((t - 0.93) / 0.42) * (1 - 0.24 * ramp(t, 1.25, 1.51)) + 0.63 * hit
    const a = 0.7 * t
    glow(mark, r * 1.68, sky, 0.73 * v, r * 1.68, X, Z)
    glow(mark, r * 3.1, blue, 0.34 * v, r * 3.1, X, Z)
    glow(mark, 2.5, purple, 0.47 * v)
    arc(mark, r, 0.082, gold, v * 0.91)
    arc(mark, r * 0.92, 0.08, ice, v)
    arc(mark, r * 0.58, 0.028, sky, v * 0.78)
    for (let j = 0; j < 8; j++) {
      const z = a + (tau * j) / 8
      const u = rot(z),
        w = rot(z + PI / 2)
      const p = radial(mark, z, r)
      arc(mark, r * 1.31, 0.107, sky, 0.87 * v, z + 0.04, 0.661, X, Z, true)
      dart(radial(mark, z, r * 0.65), radial(mark, z, r * 1.47), 0.15, pearl, v, 0.41, up)
      stamp(p, u, w, 0.94, 0.24, 0.066, pearl[j % 3] * v * 0.9, gold)
      if (gather > 0 && t > 1.06) {
        const end = offset(p, up, (0.6 + rand(j + 897) * 1.49) * gather)
        dart(p, end, 0.11, ice, gather * 0.85, 0.19)
        glow(p, 1.26, blue, 0.41 * gather)
      }
    }
    if (t > 1.21 && t < 1.502) {
      const v = ramp(t, 1.21, 1.5)
      flare(mark, 0.79 + v, 1.12 * v)
      for (let i = 0; i < 5; i++) {
        const a = (i * tau) / 5 + 3 * t
        const begin = radial(mark, a, r * (1 - v * 0.69))
        const end = radial(mark, a + 0.56, 0.61 * rand(i), v * (1.56 + 2.93 * rand(i + 764)))
        wire(begin, end, floor(t * 21) + 421 * i, 0.025 + 0.035 * v, v, 0.2, 3, sky, 20)
      }
    }
  }

  const strikes = [1.477, 1.842, 2.063, 2.417]
  const power = [1.03, 0.71, 0.91, 1.27]
  const arcs = [50, 31, 48]
  const record = arcs.map(i => h.at(1.57).marks['drone' + i]!.clone())
  function lightning() {
    if (t < 1.32 || t > 3.4) return
    const tick = floor(t * 24)
    if (t < 1.477) {
      const f = unit((t - 1.33) / 0.147)
      const tip = offset(eye, up, -10.65 * f ** 1.5, right, sin(f * PI) * 1.42)
      wire(eye, tip, 717 + tick, 0.116, f, 0.117, 6, purple, 35)
      star(tip, 0.84 * f, ice, f)
    }
    for (let j = 0; j < strikes.length; j++) {
      const dt = t - strikes[j],
        q = power[j]
      const c = j === 1 || j === 3 ? purple : sky
      if (dt < 0 || dt > 0.59) continue
      const base = 24.5 * j
      const seed = base + floor(dt * 9.7) * 0.36
      const k = exp(-dt * 4.12) * q * (0.92 + 0.22 * rand(tick * 3))
      const intensity = k * ramp(dt, 0.54, 0.21)
      // Main return stroke, corona, and branching leaders.
      const source = offset(eye, up, -0.29)
      const low = offset(mark, up, 0.045)
      const mid = offset(
        mark,
        up,
        4.62 + signRand(seed) * 1.28,
        right,
        (j % 2 ? 1 : -1) * (0.97 + 0.97 * rand(seed + 21)),
        fwd,
        signRand(seed + 71) * 1.67,
      )
      const w = (0.11 + 0.224 * intensity) * q
      wire(source, mid, seed, w, intensity, 0.129, 3, c, 22)
      wire(mid, low, seed + 7.5, w * 1.04, intensity * 1.14, 0.124, 4, c, 22)
      glow(mid, w * 13, c, 0.29 * intensity, w * 15)
      glow(between(source, low, 0.51), 3.67, blue, 0.43 * intensity, 11)
      glow(between(source, low, 0.51), 1.74, sky, 0.24 * intensity, 10.55)
      if (dt < 0.34) {
        for (let i = 0; i < 4; i++) {
          const a = (i * PI) / 2 + 1.84 * j
          const begin = between(source, mid, rand(seed + i) * 0.9)
          const from = offset(begin, right, cos(a) * 0.2)
          const dist = 4.1 + 4.46 * rand(i + j * 4)
          const end = radial(mark, a, dist, i % 2 === 0 ? 0.03 : 3 * rand(i + tick))
          wire(
            from,
            end,
            seed + 123.67 * i,
            0.052 + 0.037 * q,
            intensity * 0.84,
            0.107,
            3,
            i % 2 ? sky : blue,
            30,
          )
        }
        const top = offset(eye, up, 12, right, signRand(base) * 5.64)
        wire(top, eye, seed + 35, w * 0.88, intensity * 0.91, 0.135, 5, c, 38)
        for (let i = 0; i < 3; i++) {
          const a = 3.76 * i + dt * 2.1 + j
          const p = radial(eye, a, 8.9, 5 + rand(i) * 4)
          wire(eye, p, seed + i + 86, 0.082, intensity, 0.161, 4, i % 2 ? purple : sky, 32)
        }
        const v = intensity * ramp(dt, 0.29, 0.093)
        // Charged shear trails spiral tightly around the column.
        for (let i = 0; i < 5; i++) {
          const pts: V[] = []
          for (let n = 0; n <= 42; n++) {
            const u = n / 42
            const a = dt * 6.1 + (i * tau) / 5 + u * 6.18 + j
            const p = u < 0.5 ? between(source, mid, u * 2) : between(mid, low, u * 2 - 1)
            const rad = (0.64 + sin(PI * u) * 1.21) * (0.88 + 0.34 * rand(i + 88))
            pts.push(radial(p, a, rad))
          }
          ribbon(pts, 0.106, i % 2 ? gold : ice, v * 1.32, u => sin(PI * u))
          if (i % 2 === 0) ribbon(pts, 0.321, c, v * 0.29, u => sin(PI * u))
        }
      }
      const light = 0.93 * intensity
      const pos = offset(mark, up, 0.41)
      flare(pos, 2.18 * q, light * 1.42, c, ice)
      glow(pos, 9.49 * q, sky, light * 0.31, 3.46 * q)
      glow(pos, 1.12 * q, white, light * 0.79, 6.75 * q)
      glow(offset(mark, up, 0.2), 9.8 * q, ice, 0.71 * light, 9.8 * q, X, Z)
      glow(offset(mark, up, 0.18), 16 * q, c, 0.51 * light, 16 * q, X, Z)
      flare(source, 1.38, light * 0.83, c, ice)
      for (let i = 0; i < 12; i++) {
        const a = (i * tau) / 12 + base
        const long = 1.53 + rand(i + base * 2) * 4.23
        const target = offset(pos, cx, long * 1.1 * cos(a), cy, long * sin(a))
        dart(pos, target, 0.47 * q, i % 3 ? ice : pearl, light * 1.56, 0.128)
      }
    }
    // Follow the three closest survivors through the secondary discharge.
    for (let i = 0; i < arcs.length; i++) {
      const target = h.at(t).marks['drone' + arcs[i]]
      if (!target || target.distanceTo(record[i]) > 5) continue
      const start = 1.566 + 0.048 * i
      const v = pulse(t, start, start + 0.086, 2.454, 2.86)
      if (v <= 0) continue
      const c = i === 2 ? purple : sky
      const t1 = t - start
      const conduit = offset(mark, up, 1.28 + 1.36 * (1 + sin(t * 7 + i)))
      const pulse1 = fract(t1 * 3.8)
      const f = 2.1 ** (-pulse1 * 3.2) * v
      const near = between(conduit, target, 0.81)
      const s = floor(t1 * 11) * 2.43 + i * 4
      wire(conduit, near, s, 0.061 + f * 0.096, v * (0.68 + 0.47 * f), 0.148, 5, c, 29, 1.16 * signRand(s))
      const ground = target.clone().setY(0.092)
      wire(near, ground, s + 0.521, 0.085, v * 0.87, 0.175, 3, blue, 22)
      flare(ground, 0.83, v * 0.89, c)
      glow(target, 5.56, c, v * 0.32)
      for (let j = 0; j < 2; j++) {
        const a = j * PI + t * 3.4 + i
        const source = radial(target, a, 2.49, 1.89)
        const point = radial(target, a + 0.96, 2.12, -2.03)
        wire(source, point, s + 64.4 * j, 0.068, v * 0.93, 0.25, 2, c)
        for (let n = 0; n < 8; n++) {
          const v1 = fract(t1 * 1.9 + rand(n + 78 * j))
          const z = j * 22 + n * 6.96
          const dir = rot(z, cos(z * 42.41), sin(z * 42.41))
          const p = offset(target, dir, 2.87 + 2.1 * v1)
          dart(offset(p, dir, -0.95 * (1 - v1)), p, 0.056, n % 2 ? gold : ice, v * (1 - v1) * 2.6)
        }
      }
    }
  }

  // Emit a hollow sheet of water, a breaking crest and a dispersive pair of ripples.
  function wash() {
    for (let j = 0; j < strikes.length; j++) {
      const age = t - strikes[j]
      if (age < 0 || age > 2.86) continue
      const q = power[j]
      const u = unit(age / 2.86)
      const k = (1 - u) ** 2 * q
      const radius = 1.08 + (13.1 + q * 3) * easeOut(u)
      const r = radius * (j % 2 === 0 ? 1 : 0.895)
      const c = j % 2 === 0 ? ice : sky
      // Soft edges, small breaks, interference and a reflected wake.
      const w = 0.137 + k * 0.135
      const energy = k * (j % 2 === 0 ? 0.63 : 0.86)
      const z0 = rand(j) * tau
      const deformed = (a: number) => {
        const surf = sin(a * 14 + z0 - age * 3.6) * 0.119 + cos(a * 36 + age * 6) * 0.064
        return r + sin(4 * a + z0 + age) * 0.031 * r + surf * min(1.1, age * 2.4)
      }
      let last = -1
      for (let i = 0; i <= 216; i++) {
        const a = (tau * i) / 216
        const rad = deformed(a)
        const e =
          energy * (0.07 + 1.47 * ramp(sin(a * 11.0 + age * 4 + j * 2) + cos(a * 3 + z0) * 0.7, -0.85, 1.43))
        const p = mesh.vert(radial(mark, a, rad - w * 5.3), blue, 0)
        mesh.vert(radial(mark, a, rad - w * 0.55), sky, 0.62 * e)
        mesh.vert(radial(mark, a, rad + w * 0.1), c, e)
        mesh.vert(radial(mark, a, rad + w * 0.68), sky, 0.47 * e)
        mesh.vert(radial(mark, a, rad + w * 3.7), blue, 0)
        if (last >= 0) for (let m = 0; m < 4; m++) mesh.quad(last + m, last + m + 1, p + m + 1, p + m)
        last = p
      }
      for (let i = 0; i < 18; i++) {
        const a = (i * tau) / 18 + j * 42.1
        const b = 0.09 + 0.218 * rand(i + j * 7)
        const k1 = k * (0.61 + 0.41 * sin(i + age * 6))
        const size = deformed(a)
        arc(mark, size + 0.14, 0.23, c, k1 * 0.55, a, b, X, Z, true)
        arc(mark, size - 0.35, 0.123, i % 2 ? gold : ice, k1 * 0.47, a + 0.06, b * 0.86, X, Z, true)
        const p = radial(mark, a, size, 0.016)
        glow(p, r * 0.35, sky, k * 0.14, r * 0.19, X, Z)
        if (i % 2 === j % 2 && age > 0.15 && age < 1.81) {
          const l = rand(j * 58 + 28 * i) + 0.35
          const p = radial(mark, a, size - 0.36)
          const q = radial(mark, a + 0.219 * l, size + 0.66, 0.066)
          const v1 = (1 - abs(sin(age * 6.1 + i * 31)) ** 0.68) * k
          wire(p, q, i * 84.1 + floor(age * 12), 0.058, v1, 0.18, 0, sky, 11, 0.37 * l)
          star(p, 0.32 * l, ice, v1 * 0.9)
        }
      }
      if (age > 0.87) continue
      const shock = ramp(age, 0.87, 0.105) * q
      const fr = unit(age / 0.87)
      const size = r * (1 - 0.27 * fr)
      if (j !== 1)
        for (let i = 0; i < 71; i++) {
          const a = (i * tau) / 71
          const height =
            (0.24 + 0.95 * rand(i + j * 0.77) ** 2 + 0.26 * sin(a * 8)) * q * sin(PI * sqrt(fr)) ** 2
          const start = radial(mark, a, size * 0.93)
          const end = radial(mark, a + 0.039, size * 1.08, height)
          const l = radial(mark, a + 0.083, size * 0.94)
          const p = mesh.vert(start, sky, shock * 0.53)
          mesh.vert(end, ice, shock * 0.85)
          mesh.vert(l, blue, 0.06)
          mesh.tri(p, p + 1, p + 2)
          dart(start, end, 0.14, ice, shock * 0.77)
          const spray = radial(mark, a + 0.054, size * 1.14, height * 1.36)
          dart(spray, offset(spray, up, 0.22 * rand(44 + i)), 0.082, white, shock)
        }
      const rays = 32
      for (let i = 0; i < rays; i++) {
        const a = (i * tau) / rays + j
        const travel = fr * (1.01 + 0.82 * rand(i + j))
        const d = 0.89 + q * (2 + rand(i + 345) * 6.9) * easeOut(travel)
        const y = (3.7 + rand(i + 458) * 11) * q * travel * (1 - travel)
        if (y < 0) continue
        const p = radial(mark, a, d, y)
        const start = radial(mark, a, d * (0.53 + 0.39 * travel), y * (0.47 + 0.59 * travel))
        const k = shock * (1 - travel)
        const c = i % 6 === 0 ? pearl : i % 3 ? ice : blue
        dart(start, p, 0.1 + rand(i) * 0.21, c, k * 1.61, 0.66)
        glow(p, 0.68, c, k * 0.57)
      }
    }
  }

  function lance() {
    if (t < 1.49 || t > 3.8) return
    // Clouds release two wide forks. The first arms sweep the flanks.
    const tick = floor(t * 13)
    for (let j = 0; j < 2; j++) {
      const side = j * 2 - 1
      const age = t - 1.503 - 0.061 * j
      if (age < 0) continue
      const v = pulse(age, 0, 0.129, 0.27, 0.48) + pulse(age, 0.492, 0.578, 0.677, 0.91)
      const seed = tick + 31.25 * j
      const from = offset(eye, right, side * 3.67, up, -0.41)
      const joint = offset(
        mark,
        right,
        side * (9.2 + rand(seed) * 2.13),
        up,
        7.48 + rand(seed + 3) * 1.96,
        fwd,
        -1.55,
      )
      const end = offset(mark, right, side * (11.4 + 1.16 * sin(age * 8)), up, 0.052, fwd, -1.89)
      const c = j ? sky : purple
      if (v > 0.01) {
        wire(from, joint, seed, 0.161, v * 0.81, 0.124, 3, c, 24, 0.27)
        wire(joint, end, seed + 2.02, 0.127, v * 0.89, 0.175, 3, c, 24)
        wire(
          end,
          offset(mark, right, side * 5, up, 0.04, fwd, -1.6),
          seed + 71,
          0.081,
          v * 0.78,
          0.126,
          1,
          sky,
          17,
          0.74,
        )
        flare(end, 1.27, v, c, ice)
        glow(end, 5.68, c, v * 0.71, 5.68, X, Z)
        star(joint, 0.47, ice, v)
      }
      if (age < 1.36) {
        for (let i = 0; i < 27; i++) {
          const k = rand(i + 55.2 * j)
          const u = fract(age / (0.35 + 0.59 * k) + k)
          const theta = tau * rand(i + 986)
          const y = u * (1 - u) * (4.1 + 8.93 * rand(i + 21))
          const p = radial(end, theta, u * (1 + 3.1 * k), y)
          const p0 = radial(end, theta, u * (0.84 + 2.9 * k), y - 0.84 * (0.45 - u))
          dart(p0, p, 0.084, i % 2 ? ice : gold, (1 - u) * 1.47 * ramp(age, 1.35, 0.7))
        }
      }
    }
  }

  function shatter() {
    if (t < 2.336) return
    const age = t - 2.336
    // The six fulgurites break free of the ring and strike the flooded arena.
    for (let j = 0; j < 6; j++) {
      const a = (j * PI) / 3 - 1.01
      const source = offset(eye, right, 5.7 * cos(a), deep, 5.7 * sin(a), up, -0.63)
      const hit = 0.68 + 0.413 * rand(j + 3.6)
      const end = offset(mark, right, 10.16 * cos(a + 0.39), fwd, 9.36 * sin(a + 0.39) - 0.41, up, 0.046)
      const tt = age / hit
      const dt = age - hit
      const c = j % 2 ? gold : ice
      const traj = (s: number) => {
        const p = between(source, end, s * s)
        const u = sin(PI * s)
        p.addScaledVector(right, u * 3.97 * cos(a + 0.73))
        p.addScaledVector(fwd, u * 3.97 * sin(a + 0.73))
        p.y += u * 1.73
        return p
      }
      const p = traj(min(1, tt))
      if (tt < 1) {
        const dir = traj(tt - 0.056)
          .sub(traj(tt))
          .normalize()
        gem(p, dir, 0.168, 1.25, 1, 3 * t)
        const pts: V[] = []
        const trail = min(0.248, tt)
        for (let i = 0; i <= 14; i++) pts.push(traj(tt - (1 - i / 14) * trail))
        ribbon(pts, 0.15, c, 1.71, u => u * u)
        ribbon(pts, 0.53, blue, 0.63, u => u)
        glow(p, 2.63, sky, 0.64)
        glow(p, 0.93, pearl, 0.96)
        if (tt > 0.41) wire(pts[0], p, j + floor(t * 17), 0.055, 0.87, 0.135, 1, sky)
        for (let i = 0; i < 7; i++) {
          const q = radial(pts[i * 2], rand(i + 13 * j) * tau, 0.57 * rand(j + i * 87))
          star(q, 0.073 + 0.138 * rand(6 + i), i % 2 ? pearl : ice, 0.77)
        }
      }
      if (dt > 0 && dt < 1.89) {
        const k = exp(-dt * 4.23)
        const r = 5.81 * easeOut(dt / 1.89)
        flare(end, 1.42, k, sky, pearl)
        glow(end, 5.57, blue, 1.13 * k, 5.57, X, Z)
        arc(end, r, 0.138, sky, 0.54 * (1 - dt / 1.89) ** 2)
        for (let i = 0; i < 6; i++) {
          const a = (i * PI) / 3 + j
          const q = radial(end, a, r)
          const w = radial(end, a + 0.34, r * 1.31)
          const f = exp(-dt * 2.67) * (0.5 + 0.54 * sin(dt * 11 + i))
          wire(q, w, i + j + floor(t * 9), 0.061, f, 0.14, 1, sky, 13, 0.31)
          arc(end, r + 0.23, 0.149, ice, f, a, 0.61, X, Z, true)
          glow(q, 2.53, sky, 0.32 * f)
        }
        for (let i = 0; i < 22; i++) {
          const l = rand(i * 21 + j)
          const s = dt / (0.32 + l * 0.96)
          if (s >= 1) continue
          const a = i * 14.2 + 3 * j
          const p = radial(end, a, s * (1.86 + 2.63 * rand(i + j)), s * (1 - s) * (4 + 8 * l))
          const q = radial(
            end,
            a,
            (s - 0.087) * (1.86 + 2.63 * rand(i + j)),
            (s - 0.087) * (1.087 - s) * (4 + 8 * l),
          )
          dart(q, p, 0.063 + 0.071 * l, i % 3 ? ice : gold, (1 - s) ** 1.4 * 2.13)
          if (i % 4 === 0) star(p, 0.22, pearl, 1 - s)
        }
      }
    }
    // Peeling slivers of the sky ring cool from gold to blue ion trails.
    for (let i = 0; i < 122; i++) {
      const g = rand(i + 457.57),
        d = rand(i + 141.44)
      const start = 0.063 + rand(i + 958) * 0.329
      const u = (age - start) / (0.94 + d * 2.78)
      if (u <= 0 || u >= 1) continue
      const theta = i * 1.716 + u * 0.82
      const r = 2.67 + g * 4 + (2.4 + rand(i + 63) * 7.39) * easeOut(u)
      const h0 = 8.97 + signRand(i) * 2.31
      const y = h0 * (1 - u ** 1.39) + sin(PI * u) * signRand(i + 99) * 2.92
      const p = radial(mark, theta, r, y)
      const q = radial(mark, theta - 0.027, r - 0.21, y + 0.32 + g * 0.46)
      const k = pulse(u, 0, 0.086, 0.54, 1) * (0.71 + 0.28 * sin(11 * t + i))
      if (i % 6 === 0) {
        const dir = vec().subVectors(q, p).normalize()
        gem(p, dir, 0.091 * k, 0.86 * k, k, i + t * 3, i % 4 ? gold : sky)
      }
      dart(q, p, 0.042 + 0.11 * g, i % 3 === 0 ? gold : ice, k)
      if (i % 3 !== 0) star(p, 0.086 + 0.12 * g, i % 2 ? pearl : ice, k * 1.54)
      glow(p, 0.73, i % 4 === 0 ? gold : sky, k * 0.19)
    }
  }

  function embers() {
    if (t < 1.47) return
    for (let i = 0; i < 128; i++) {
      const seed = i * 361.138
      const start = 1.47 + 1.26 * rand(seed + 940)
      const u = (t - start) / (0.87 + rand(seed) * 2.71)
      if (u <= 0 || u > 1) continue
      const a = seed + u * 1.08
      const s = rand(seed + 32)
      const r = 0.49 + (2 + 13.1 * rand(seed + 44)) * sqrt(u)
      const y = (0.42 + 6.87 * rand(i + 854)) * u ** 0.69 + 0.19 * sin(8 * u + i)
      const p = radial(mark, a, r, y)
      const k = pulse(u, 0, 0.09, 0.34, 1) * (0.65 + 0.34 * cos(11 * t + seed))
      const c = i % 3 === 1 ? pearl : i % 2 ? sky : ice
      const l = (0.096 + s * 0.229) * (0.67 + 0.57 * sin(seed + t * 2))
      star(p, l, c, k * 1.52)
      if (i % 6 === 0) {
        const q = offset(p, up, 0.84 + rand(seed) * 1.36)
        dart(p, q, 0.046, ice, k * 0.83, 0.09)
      }
    }
    // A late current chases the surface in branching segments.
    const v = pulse(t, 2.58, 2.88, 3.71, 5.53)
    if (v > 0.001) {
      for (let i = 0; i < 14; i++) {
        const a = (i * tau) / 14 + 0.16 * t
        const shift = rand(i + 38)
        const rad = 3.28 + 5.5 * shift + 1.9 * (t - 2.6)
        const k = v * max(0, sin(7.73 * t + shift * 54)) ** 1.3
        const q = radial(mark, a, rad, 0.07)
        const p = radial(mark, a + 0.37, rad * 0.83, 0.12)
        const mid = radial(mark, a + 0.21, rad * 1.05, rand(i + 3) * 0.46)
        const tick = floor(t * 9)
        wire(q, mid, tick + i + 342, 0.076, k * 0.86, 0.167, 1, blue, 18, 0.18)
        wire(mid, p, tick + i * 8, 0.052, k * 0.75, 0.21, 2, sky, 14)
        star(q, 0.27, ice, k)
        glow(q, 3.27, blue, 0.36 * k, 3.27, X, Z)
        glow(p, 1.67, sky, 0.59 * k)
      }
    }
  }

  function induction() {
    const k = pulse(t, 0.14, 0.55, 0.83, 1.16)
    const low = pulse(t, 1.46, 1.67, 2.64, 3.56)
    if (!(k || low)) return
    const s = h.at(t),
      tick = floor(t * 14)
    const hip = s.bones.Hips
    if (k) {
      const rh = offset(s.bones.RightHand, up, 0.57, right, 0.133)
      const jerk = easeOut((t - 0.821) / 0.32)
      for (let j = 0; j < 2; j++) {
        const d = j === 0 ? -1 : 1
        const center = offset(
          hip,
          right,
          d * (1.16 + 0.24 * sin(7 * t + j) + jerk * 0.65),
          up,
          0.71 + 0.2 * cos(t * 9 + j),
          fwd,
          0.48,
        )
        const tip = offset(center, right, d * 0.66, up, 0.39)
        const root = offset(hip, right, 0.69 * d, up, -0.088, fwd, 0.45)
        const _sign = rot(d)
        const th = floor(t * 11) + 137 * j
        // Blue leaders fan out through the two satellite crystals.
        const build = k * (0.86 + 0.121 * sin(19 * t + 5 * j))
        const p = between(root, tip, 0.6 + sin(t * 5.1) * 0.17)
        gem(p, offset(up, right, d * 0.61).normalize(), 0.072 * k, 0.42 * k, k, 5 * t + j * 1.36, gold)
        star(p, 0.143, pearl, k * 1.46)
        const start = j === 0 ? s.bones.LeftHand : rh
        wire(start, p, th, 0.012 + 0.003 * k, 0.82 * build, 0.148, 3, sky, 23, 0.155)
        wire(root, p, th + 38, 0.014, build, 0.122, 1, purple, 14)
        const pts: V[] = []
        for (let i = 0; i <= 22; i++) {
          const u = i / 22
          const at = between(p, rh, u)
          at.y += 0.33 * sin(PI * u)
          at.addScaledVector(fwd, 0.31 * sin(PI * u))
          pts.push(at)
        }
        ribbon(pts, 0.012, pearl, k * 0.93, q => sin(PI * q))
        ribbon(pts, 0.051, gold, k * 0.37, q => sin(PI * q))
        glow(p, 0.36, sky, 0.74 * build)
        for (let i = 0; i < 8; i++) {
          const u = fract(t * 1.43 + rand(51 * i + 18 * j))
          const p = pts[floor(21 * u)].clone()
          p.y += (0.04 + 0.14 * rand(i + 36)) * sin(PI * u)
          dart(offset(p, right, d * 0.17), p, 0.018, i % 2 ? gold : ice, k * sin(PI * u) * 1.47)
        }
      }
    }
    if (low > 0) {
      const stagger = fract((t - 1.477) * 3.2)
      const v = low * (0.27 + 0.79 * (1 - stagger) ** 3)
      for (const p of [s.bones.LeftHand, s.bones.RightHand]) {
        glow(p, 0.41, sky, 0.52 * v)
        glow(p, 0.12, ice, 0.84 * v)
        for (let i = 0; i < 3; i++) {
          const q = radial(p, (i * tau) / 3 + t * 7, 0.18 + 0.08 * rand(i + tick), 0.32 * signRand(i + tick))
          wire(p, q, tick * 5 + i, 0.008, v, 0.21, 0, sky, 13)
        }
      }
      glow(offset(hip, up, 0.43, fwd, 0.29), 1.04, blue, 0.12 * v)
    }
  }

  return {
    object,
    update({ time }: Frame) {
      t = time
      cam.copy(h.camera.position)
      cx.setFromMatrixColumn(h.camera.matrixWorld, 0)
      cy.setFromMatrixColumn(h.camera.matrixWorld, 1)
      for (const layer of layers) layer.reset()
      charge()
      induction()
      zenith()
      ground()
      lightning()
      wash()
      lance()
      shatter()
      embers()
      for (const layer of layers) layer.flush()
    },
    dispose() {
      for (const layer of layers) layer.dispose()
      map.dispose()
    },
  }
}

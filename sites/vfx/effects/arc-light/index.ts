import type { Host, Frame } from '../../stage/player.ts'
import * as T from 'three/webgpu'
import { defineEffect } from '@threert/vfx/webgpu'

export const playback = 'player'
export const tint = [0.22, 0.63, 1]

type Vec = T.Vector3
type Tint = [number, number, number]
const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z)
const { sin, cos, PI, exp, pow, sqrt, floor, max, min, abs } = Math
const tau = 2 * PI
const clamp = (t: number) => max(0, min(1, t))
const ramp = (a: number, b: number, t: number) => clamp((t - a) / (b - a))
const smooth = (x: number) => x * x * (3 - 2 * x)
const S = (a: number, b: number, t: number) => smooth(ramp(a, b, t))
const gate = (t: number, a: number, b: number, c: number, d: number) => S(a, b, t) * S(d, c, t)
const rand = (n: number) => {
  const v = sin(n * 45.5467 + 137.278) * 43758.545
  return v - floor(v)
}
const add = (a: Vec, b: Vec, k = 1) => a.clone().addScaledVector(b, k)
const mix = (a: Vec, b: Vec, t: number) => a.clone().lerp(b, t)
const up = V(0, 1, 0)
const xAxis = V(1),
  zAxis = V(0, 0, 1)
const polar = (p: Vec, a: number, r: number, y = 0) => V(p.x + r * cos(a), p.y + y, p.z + r * sin(a))
const ring = (p: Vec, i: Vec, j: Vec, a: number, r: number) =>
  add(p, i, r * cos(a)).addScaledVector(j, r * sin(a))
const hot: Tint = [1.3, 2.25, 3],
  blue: Tint = [0.04, 0.28, 1.65],
  ice: Tint = [0.06, 1.38, 2.35]
const violet: Tint = [0.46, 0.06, 1.45],
  iris: Tint = [0.94, 0.58, 2.6]
const amber: Tint = [2.35, 0.65, 0.095],
  gold: Tint = [2.65, 1.65, 0.46]

// One indexed mesh holds the curved ribbons, luminous blades and billows.
// A central slice through the same falloff serves as the stroke profile.
function makeInk(camera: T.Camera) {
  const N = 54000,
    size = 128
  // Packed with the soft stroke is a turbulence tile for the mist lifted
  // from the water. Domain warping keeps the billows from looking gridded.
  const pixels = new Uint8Array(size * size * 8)
  const field = Float32Array.from({ length: 16384 }, (_, i) => rand(78 + i))
  const fetch = (x: number, y: number) => field[(x & 127) + 128 * (y & 127)]
  function noise(x: number, y: number) {
    const i = floor(x),
      j = floor(y)
    const u = smooth(x - i),
      v = smooth(y - j)
    return (
      (1 - v) * (fetch(i, j) * (1 - u) + fetch(i + 1, j) * u) +
      v * (fetch(i, j + 1) * (1 - u) + fetch(i + 1, j + 1) * u)
    )
  }
  function billow(x: number, y: number) {
    let amp = 0.55,
      total = 0
    for (let i = 0; i < 5; i++) {
      total += amp * noise(x, y)
      const xx = x
      x = y * 1.23 + x * 1.77 + 19.24
      y = y * 1.77 - xx * 1.23 + 23.51
      amp *= 0.54
    }
    return total
  }
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = x / size,
        v = y / size
      const r = Math.hypot(x - 63.5, y - 63.5) / 63.5
      const f = pow(clamp(1 - r * r), 3.6)
      const warp = billow(4 * u, 4 * v)
      const n = billow(u * 6 + 2 * warp, v * 6 + 1.1 * warp)
      const mist = pow(clamp(1 - r * r), 1.37) * S(0.32, 0.81, n)
      pixels.set([255, 255, 255, Math.round(255 * f)], 4 * (x + 2 * size * y))
      pixels.set([255, 255, 255, Math.round(255 * mist)], 4 * (x + size + 2 * size * y))
    }
  const tex = new T.DataTexture(pixels, 2 * size, size)
  tex.magFilter = tex.minFilter = T.LinearFilter
  tex.needsUpdate = true
  const mat = new T.MeshBasicMaterial({
    map: tex,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    blending: T.AdditiveBlending,
    fog: false,
    toneMapped: false,
  })
  mat.forceSinglePass = true
  const geo = new T.BufferGeometry()
  const attr = (name: string, n: number) => {
    const a = new T.BufferAttribute(new Float32Array(N * n), n).setUsage(T.DynamicDrawUsage)
    geo.setAttribute(name, a)
    return a
  }
  const pos = attr('position', 3),
    rgb = attr('color', 3),
    uv = attr('uv', 2)
  const ix = new T.BufferAttribute(new Uint32Array(N * 3), 1).setUsage(T.DynamicDrawUsage)
  geo.setIndex(ix)
  const object = new T.Mesh(geo, mat)
  object.frustumCulled = false
  object.renderOrder = 25
  let nv = 0,
    ni = 0
  const right = V(),
    vertical = V(),
    tangent = V(),
    side = V(),
    sight = V(),
    old = V()
  function vertex(p: Vec, d: Vec, w: number, c: Tint, k: number, u: number, v: number) {
    pos.setXYZ(nv, p.x + d.x * w, p.y + d.y * w, p.z + d.z * w)
    rgb.setXYZ(nv, c[0] * k, c[1] * k, c[2] * k)
    uv.setXY(nv++, u * 0.5, v)
  }
  function join() {
    const a = nv - 4
    ix.array[ni++] = a
    ix.array[ni++] = a + 1
    ix.array[ni++] = a + 2
    ix.array[ni++] = a + 2
    ix.array[ni++] = a + 1
    ix.array[ni++] = a + 3
  }
  function glow(p: Vec, r: number, c: Tint, k: number, h = r, theta = 0, tile = 0) {
    if (k < 0.0001 || nv + 4 > N || r <= 0) return
    side
      .copy(right)
      .multiplyScalar(cos(theta) * r)
      .addScaledVector(vertical, sin(theta) * r)
    tangent
      .copy(vertical)
      .multiplyScalar(h * cos(theta))
      .addScaledVector(right, -h * sin(theta))
    sight.copy(p).sub(tangent)
    vertex(sight, side, -1, c, k, tile, 0)
    vertex(sight, side, 1, c, k, tile + 1, 0)
    sight.copy(p).add(tangent)
    vertex(sight, side, -1, c, k, tile, 1)
    vertex(sight, side, 1, c, k, tile + 1, 1)
    join()
  }
  function stroke(path: Vec[], w: number, c: Tint, k: number, end = 1, start = 1, bulge = 0) {
    const n = path.length - 1
    if (n < 1 || k < 0.0001 || w <= 0 || nv + 2 * path.length > N) return
    for (let i = 0; i <= n; i++) {
      const p = path[i],
        u = i / n
      tangent.subVectors(path[min(i + 1, n)], path[max(0, i - 1)])
      sight.subVectors(camera.position, p)
      side.crossVectors(tangent, sight).normalize()
      if (i && side.dot(old) < 0) side.negate()
      old.copy(side)
      const width = w * (start + (end - start) * u + sin(PI * u) * bulge)
      // Preserve radiant energy under minification. Tiny threads can be
      // narrower than a pixel in the arena view.
      const radius = max(width, 0.0061 * sight.length())
      const gain = (k * width) / radius
      vertex(p, side, -radius, c, gain, 0.5, 0)
      vertex(p, side, radius, c, gain, 0.5, 1)
      if (i) join()
    }
  }
  function arc(
    p: Vec,
    i: Vec,
    j: Vec,
    r: number,
    a: number,
    b: number,
    w: number,
    c: Tint,
    k: number,
    taper = false,
  ) {
    const points: Vec[] = []
    const n = max(7, Math.ceil(abs(b - a) * 12))
    for (let l = 0; l <= n; l++) points.push(ring(p, i, j, a + ((b - a) * l) / n, r))
    if (taper) stroke(points, w, c, k, 0, 0.06, 1)
    else stroke(points, w, c, k)
  }
  function spark(p: Vec, r: number, k: number, c: Tint = ice) {
    glow(p, r * 2.7, c, k * 0.25)
    glow(p, r * 0.83, c, k * 1.75)
    glow(p, r * 0.35, hot, k * 3)
    glow(p, 2.7 * r, hot, k * 0.9, r * 0.067)
    glow(p, r * 1.55, c, k * 1.8, r * 0.07, PI * 0.5)
  }
  function mist(p: Vec, w: number, h: number, c: Tint, k: number, theta = 0) {
    glow(p, w, c, k, h, theta, 1)
  }
  return {
    object,
    glow,
    stroke,
    arc,
    spark,
    mist,
    begin() {
      nv = ni = 0
      right.setFromMatrixColumn(camera.matrixWorld, 0)
      vertical.setFromMatrixColumn(camera.matrixWorld, 1)
    },
    end() {
      object.visible = ni > 0
      geo.setDrawRange(0, ni)
      for (const a of [pos, rgb, uv, ix]) {
        a.clearUpdateRanges()
        if (ni) a.addUpdateRange(0, a === ix ? ni : nv * a.itemSize)
        a.needsUpdate = true
      }
    },
    dispose() {
      geo.dispose()
      mat.dispose()
      tex.dispose()
    },
  }
}

export function create(h: Host) {
  return defineEffect({
    duration: h.duration,
    create() {
      const ink = makeInk(h.camera)
      const { glow, stroke, arc, spark, mist } = ink
      const release = h.release
      const sample = h.at(release)
      const mark = sample.marks.point?.clone() ?? V(15.4, 0, -12.5)
      const az = mark.clone().sub(sample.hero).setY(0).normalize()
      const across = az.clone().cross(up)
      const hand = (t: number) => add(h.at(t).bones.RightHand, up, 0.145)
      const origin = hand(release)
      const zenith = add(mark, up, 8.85)
      const surface = add(mark, up, 0.085)
      // Latch the nearest targets while their world tracks are still present.
      const targets = h.at(1.8).marks
      const sources: Vec[] = []
      for (const name of Object.keys(targets)) {
        const q = targets[name]
        if (q && name.startsWith('drone') && q.distanceTo(mark) < 14) sources.push(q.clone())
      }
      const L = 1.47
      let t = 0
      // Recursive, world-space midpoint displacement. A static backbone under
      // moving high-frequency detail keeps a return stroke from boiling away.
      function fracture(a: Vec, b: Vec, seed: number, amount: number, depth: number, phase: number) {
        const points: Vec[] = [a]
        const split = (p: Vec, q: Vec, l: number, r: number, s: number) => {
          if (!l) {
            points.push(q)
            return
          }
          const m = mix(p, q, 0.5)
          const wiggle = sin(phase + s) * 0.18
          m.x += r * (rand(s) - 0.5 + wiggle)
          m.y += r * (rand(s + 11) - 0.5 - wiggle) * 0.44
          m.z += r * (rand(s + 31) - 0.5 + wiggle)
          split(p, m, l - 1, r * 0.54, s * 2 + 9)
          split(m, q, l - 1, r * 0.54, s * 2 + 10)
        }
        split(a, b, depth, amount, seed)
        return points
      }
      function bolt(
        a: Vec,
        b: Vec,
        w: number,
        k: number,
        seed: number,
        d: number = 4,
        rough = 0.32,
        c: Tint = blue,
        end = 0.14,
      ) {
        if (k <= 0.002) return
        const path = fracture(a, b, seed, a.distanceTo(b) * rough, d, 39 * t)
        stroke(path, w * 4.4, c, 0.25 * k, end)
        stroke(path, w * 1.55, c, k, end)
        stroke(path, w, hot, k * 1.6, end)
        return path
      }
      function discharge(a: Vec, b: Vec, w: number, k: number, seed: number) {
        const path = bolt(a, b, w, k, seed, 6, 0.37, blue, 0.75)
        if (!path) return
        for (let i = 0; i < 6; i++) {
          const u = 4 + floor(rand(seed + i) * 50)
          const g = i * 3.88 + seed
          const dst = polar(path[u], g, 2.5 + rand(seed + 7 * i) * 7.1, -1.8 - rand(i + 9) * 5)
          dst.y = max(0.08, dst.y)
          const branch = bolt(
            path[u],
            dst,
            w * 0.36,
            k * (0.54 + rand(i) * 0.7),
            seed + 100 + i,
            5,
            0.45,
            i % 2 ? violet : blue,
            0.01,
          )
          if (!branch) continue
          for (let j = 0; j < 2; j++) {
            const knot = branch[8 + j * 9]
            bolt(
              knot,
              polar(knot, g + (j - 0.5) * 1.8, 1.3 + rand(i) * 1.2, -rand(i * 7) * 2.1),
              w * 0.17,
              k * 0.58,
              seed + i + j,
              3,
              0.55,
              iris,
              0,
            )
          }
        }
        const echo = [path[0]]
        for (let j = 1; j < path.length; j++) {
          const u = j / path.length
          echo.push(polar(path[j], u * 18 + seed, sin(PI * u) * (0.45 + rand(j) * 0.5)))
        }
        stroke(echo, w * 0.28, ice, k * 0.91)
        return path
      }
      function lotus(p: Vec, i: Vec, j: Vec, r: number, turn: number, k: number, petals: number) {
        if (k < 0.001 || r < 0.001) return
        const at = (a: number, b: number) => ring(p, i, j, a, r * b)
        const slice = tau / petals
        arc(p, i, j, r * 0.68, 0, tau, r * 0.105, violet, k * 0.23)
        arc(p, i, j, r * 0.68, 0, tau, r * 0.022, ice, k * 0.96)
        arc(p, i, j, r * 0.38, 0, tau, r * 0.014, gold, k * 0.95)
        for (let l = 0; l < petals; l++) {
          const a = turn + l * slice,
            b = slice * 0.5
          arc(p, i, j, r * 0.84, a - 0.77 * b, a + 0.77 * b, r * 0.028, amber, k * 1.34, true)
          const petal = [
            at(a - b, 0.41),
            at(a - 0.57 * b, 0.65),
            at(a, 0.94),
            at(a + 0.57 * b, 0.65),
            at(a + b, 0.41),
          ]
          stroke(petal, r * 0.018, iris, k * 1.24, 0.15, 0.15, 1)
          stroke([at(a, 0.58), at(a, 0.79), at(a, 1.11)], r * 0.039, gold, k * 1.8, 0, 0, 1)
          const s = at(a, 0.94)
          glow(s, r * 0.16, amber, k * 0.54)
          glow(s, r * 0.048, hot, k * 1.5)
          const offset = (l + 1) * slice - turn * 0.66
          arc(p, i, j, r * 0.51, offset - 0.77 * b, offset + 0.77 * b, r * 0.026, ice, k, true)
          for (let m = 0; m < 3; m++) {
            const phi = offset + (m - 1) * 0.16 * b
            stroke([at(phi, 0.9), at(phi, m === 1 ? 1.02 : 0.96)], r * 0.014, gold, k)
          }
        }
      }
      const palm = V()
      function comet(u: number) {
        const start = mix(origin, palm, S(release, release + 0.065, t) * S(0.41, 0, u))
        const p = mix(start, zenith, u)
        return p.addScaledVector(up, 2.5 * sin(u * PI)).addScaledVector(across, 0.9 * sin(u * PI))
      }
      function invoke() {
        if (t > 1.72) return
        const hero = h.at(t),
          handNow = palm.copy(hero.bones.RightHand).addScaledVector(up, 0.145)
        const f = S(0, 0.46, t),
          charge = gate(t, 0, 0.38, 0.82, 1.055)
        if (charge > 0) {
          const pulse = charge * (0.88 + 0.15 * cos(t * 43))
          const core = add(handNow, up, 0.163 * f).addScaledVector(across, 0.079 * f)
          const r = 0.66 * (0.19 + 0.81 * f) * (1 + 0.74 * S(0.79, 1.17, t))
          const tilt = up.clone().applyAxisAngle(across, 0.42 + 0.28 * sin(t * 6))
          lotus(core, across, tilt, r, t * 3.1, charge, 6)
          spark(core, 0.117 + 0.125 * f, pulse, blue)
          glow(core, 0.31, ice, 0.2 * charge)
          glow(core, 0.91, iris, 0.075 * charge)
          mist(core, 0.99, 1.04, blue, 0.21 * charge, t * 3)
          bolt(hero.bones.RightHand, core, 0.022, charge * 1.3, floor(t * 16), 4, 0.44, ice, 0.29)
          const lock = S(0.04, 0.82, t)
          // Two loose arcs spiral inward into the ordered seal.
          for (let i = 0; i < 2; i++) {
            const winding = []
            const angle = t * 5 + PI * i
            for (let j = 0; j <= 42; j++) {
              const v = j / 42
              winding.push(ring(core, across, tilt, angle - v * PI * 0.94, r * (1.19 + v * (1.1 - lock))))
            }
            stroke(winding, 0.021, i ? ice : gold, charge * 1.11, 0)
            stroke(winding, 0.084, i ? blue : amber, charge * 0.28, 0)
            spark(winding[0], 0.059, charge, i ? ice : gold)
          }
          for (let i = 0; i < 3; i++) {
            const a = 2.094 * i + t * 6
            bolt(core, ring(core, across, tilt, a, r * 0.81), 0.012, pulse, 17 * i + floor(t * 10), 3, 0.5)
          }
          const off = hero.bones.LeftHand
          glow(off, 0.24, blue, 0.64 * charge)
          glow(off, 0.078, hot, pulse * 1.1)
          // A current threads from the lower palm up the player's back.
          const via = add(hero.bones.Hips, az, -0.21).addScaledVector(up, 0.12)
          bolt(off, via, 0.011, charge * 0.75, floor(t * 14), 4, 0.38, ice, 0.4)
          bolt(via, handNow, 0.012, charge * 0.76, 80 + floor(t * 14), 4, 0.38, blue, 0.6)
          for (let i = 0; i < 55; i++) {
            const u = (t * (0.73 + rand(i) * 1.2) + rand(i * 3)) % 1
            const a = i * 2.4 + t * 3,
              r = (1 - u) * (0.48 + rand(i * 5) * 1.1)
            const p = polar(core, a, r, -r * (rand(i * 7 + 3) - 0.55) * 1.67)
            const q = polar(core, a + 0.07, r + 0.065, p.y - core.y)
            const amp = charge * sin(u * PI)
            stroke([p, q], 0.006 + 0.008 * rand(i), i % 3 === 0 ? amber : ice, amp * 2, 0)
            if (i % 6 === 0) glow(p, 0.067, blue, amp)
          }
          // A narrow coil at the feet echoes the blossom in the air.
          for (let i = 0; i < 3; i++) {
            const path = []
            for (let l = 0; l <= 24; l++) {
              const u = l / 24
              path.push(
                polar(hero.hero, (i * tau) / 3 + u * 3 - t * 6, (0.56 + 0.41 * u) * f, -0.76 + u * 0.91),
              )
            }
            stroke(path, 0.022, i === 2 ? gold : ice, charge * 0.92, 0, 0.1, 1)
            stroke(path, 0.075, i === 2 ? amber : blue, charge * 0.25, 0, 0.1, 1)
          }
        }
        // Send the seed high above the point of impact.
        if (t >= release) {
          const u = (t - release) / 0.53
          const c = comet(clamp(u)),
            intensity = S(1.58, 1.29, t)
          const a = gate(t, 0.8, 0.84, 0.87, 1.16)
          spark(handNow, 0.43, a, iris)
          spark(handNow, 0.166, gate(t, 0.91, 1, 1.15, 1.37), blue)
          const lead = clamp(u)
          const tail = clamp(u - 0.69)
          for (let i = 0; i < 4; i++) {
            const path = []
            for (let j = 0; j <= 52; j++) {
              const v = tail + ((lead - tail) * j) / 52
              const theta = (i * tau) / 3 + v * 12 - t * 17
              const r = sin((PI * j) / 52) * (0.18 + 1.37 * v)
              const p = comet(v)
              path.push(i === 3 ? p : ring(p, up, across, theta, r))
            }
            if (i === 3) {
              stroke(path, 0.4, blue, intensity * 0.42, 1, 0)
              stroke(path, 0.098, ice, intensity * 1.65, 1, 0)
              stroke(path, 0.05, hot, intensity * 2, 1, 0)
            } else {
              stroke(path, 0.079, i === 0 ? gold : iris, intensity * 1.4, 0.24, 0, 0.6)
              stroke(path, 0.24, i === 0 ? amber : blue, intensity * 0.29, 0.24, 0, 0.6)
            }
          }
          if (lead > tail + 0.05) {
            const mid = comet((lead + tail) * 0.5)
            bolt(comet(tail), mid, 0.05, intensity, 13 + floor(t * 12), 4, 0.16, blue, 0.43)
            bolt(mid, c, 0.06, intensity, 5 + floor(t * 12), 5, 0.19, blue, 0.63)
          }
          const cr = 0.25 + 0.74 * lead
          spark(c, cr, intensity, blue)
          glow(c, 0.26 + lead * 0.11, gold, intensity * 2.25)
          for (let i = 0; i < 59; i++) {
            const p = rand(i)
            const age = u - p
            if (age < 0 || age > 0.59) continue
            const q = polar(comet(p), i * 7.8, (0.15 + rand(i * 2) * 2) * age, -age * age * 2)
            stroke(
              [q, add(q, az, -0.28 * rand(i + 33))],
              0.03,
              i % 3 === 0 ? gold : ice,
              S(0.59, 0, age) * 2,
              0,
            )
          }
        }
      }
      function dance() {
        const k = gate(t, 0.87, 1.34, 2.03, 2.91)
        if (!k) return
        const open = 1 - pow(1 - S(0.87, 1.55, t), 2)
        const close = S(2.13, 2.94, t)
        const radius = (5.9 + close * 3.45) * open
        const angle = (t - 1.13) * 1.4 + close * 1.3
        const pivot = add(zenith, up, 0.23 * sin(t * 9) - close * 2)
        lotus(pivot, xAxis, zAxis, radius, angle, k, 8)
        const f = gate(t, 0.8, 1.12, 1.51, 1.89)
        const spin = gate(t, 1.14, 1.31, 2.06, 2.68)
        glow(pivot, radius * 1.5, blue, 0.41 * k, radius * 0.55)
        glow(pivot, radius * 0.61, violet, 0.56 * k)
        spark(pivot, 1.17, k * 0.97, ice)
        if (f > 0) lotus(surface, xAxis, zAxis, S(0.8, 1.13, t) * 5, -angle, f * 0.88, 8)
        for (let i = 0; i < 8; i++) {
          const a = i * PI * 0.25 + angle
          const p = polar(pivot, a, radius * 0.94)
          const ship = polar(pivot, a + 0.08, radius * 1.1, 1.28 * open)
          const end = polar(pivot, a - 0.14, radius * 0.73, -1.29 * open)
          stroke([end, p, ship], 0.12, gold, k * 1.28, 0.02, 0.03, 1)
          stroke([p, polar(pivot, a - 0.44, radius, 0.33)], 0.059, amber, spin, 0)
          if (i % 2 === 1) {
            bolt(
              p,
              polar(pivot, a + 0.64, radius * 0.6, -1.33 - rand(i) * 2),
              0.066,
              spin * 0.94,
              113 + i + floor(t * 10),
              4,
              0.48,
              violet,
              0.01,
            )
          }
        }
        // A leader pulls upward out of the water just before contact.
        if (t > 1.21 && t < L) {
          const u = S(1.21, L, t)
          bolt(surface, mix(surface, pivot, 0.55 * u), 0.11, u * 1.5, floor(t * 23), 4, 0.38, ice, 0.04)
          bolt(
            add(mark, up, 19),
            mix(add(mark, up, 19), pivot, u * 1.41),
            0.145,
            u,
            313 + floor(t * 18),
            5,
            0.25,
            violet,
            0.03,
          )
          spark(surface, 0.91, u * 0.76)
        }
      }
      function thunder() {
        if (t < L || t > 3.11) return
        // Discrete return strokes, leaving a fading plasma trail between peaks.
        const times = [L, 1.595, 1.84, 2.075, 2.385, 2.61]
        const powers = [1.38, 1.22, 0.88, 1.28, 0.88, 0.53]
        let idx = 0,
          flash = 0
        for (let i = 0; i < times.length; i++)
          if (t >= times[i]) {
            idx = i
            flash += powers[i] * exp(-10 * (t - times[i]))
          }
        const fade = S(3.03, 2.61, t)
        flash *= fade
        const k = flash + 0.36 * fade
        const seed = 412 + idx * 243
        const apex = polar(mark, idx * 2.4, 2.2, 22)
        const knee = polar(mark, idx * 2.37 + 1, 1.32, 8.85)
        const w = 0.224 + 0.133 * flash
        const crown = discharge(apex, knee, w * 0.82, k, seed)
        const trunk = discharge(knee, surface, w, k * 1.27, seed + 113)
        // A pair of cloud-to-cloud forks escapes from the point of invocation.
        for (let l = 0; l < 2; l++) {
          const side = l === 0 ? 1 : -1
          const end = add(knee, across, side * (10 + rand(seed + 3 * l) * 5))
            .addScaledVector(up, rand(seed + 10 * l) * 7.3)
            .addScaledVector(az, rand(seed + 3 * l) * 4 - 1.7)
          const root = crown?.[35 + floor(rand(seed + l) * 26)] ?? knee
          const arcSeed = l * 59 + seed + 773
          const points = bolt(
            root,
            end,
            w * (0.27 + 0.23 * rand(seed + 13 * l)),
            k * 0.87,
            arcSeed,
            6,
            0.44,
            violet,
            0.005,
          )
          if (!points) continue
          for (let m = 0; m < 6; m++) {
            const knot = points[9 + 7 * m]
            const dir = m % 3 === 0 ? 1 : -1
            const energy = 1.05 - m * 0.137
            const dest = add(knot, across, side * energy * (3.3 + rand(m + seed) * 4)).addScaledVector(
              up,
              dir * (rand(m + arcSeed) * 4.1 + 0.92),
            )
            const thread = bolt(knot, dest, w * 0.227 * energy, k, arcSeed + m, 4, 0.54, blue, 0)
            if (thread && m < 4) {
              bolt(
                thread[7],
                add(dest, up, dir * 2.48),
                w * 0.105,
                k * 0.69,
                arcSeed + 91 * m,
                3,
                0.47,
                iris,
                0,
              )
            }
          }
        }
        // A soft funnel of radiance joins the storm to the patch of water.
        stroke([apex, knee, surface], 3.15, blue, k * 0.17, 1, 0.58)
        glow(knee, 7.34, violet, k * 0.2)
        for (let i = 0; i < 9; i++) {
          const a = i * 2.4 + t
          const p = polar(zenith, a, 4.6, 3.5 + 1.63 * sin(a * 3))
          mist(p, 5.7, 3.52, i % 3 ? blue : iris, 0.23 * k, a * 0.45)
        }
        glow(surface, 7.52, blue, k * 0.47)
        glow(surface, 7.2, ice, k * 0.51, 1.8)
        spark(add(surface, up, 0.26), 1.37 + 0.94 * flash, flash * 1.08, ice)
        glow(add(surface, up, 0.26), 10.8, iris, flash * 1.65, 0.17)
        // Connect the actual victims of the chain. Secondary streamers peel
        // from the main vein and run down their hulls to the water.
        for (let i = 0; i < sources.length; i++) {
          const local = t - L - 0.054 * i - 0.063
          if (local < 0) continue
          const source = sources[i]
          const to = source.clone().setY(0.11)
          const age = local % (0.235 + i * 0.014)
          const power = (0.34 + 1.51 * exp(-15 * age)) * gate(local, 0, 0.06, 0.94, 1.24)
          const seed = i * 418 + floor((local + i * 0.072) * 6)
          const knot = trunk?.[31 + i * 6] ?? surface
          const path = bolt(knot, source, 0.163, power, seed, 5, 0.42, violet, 0.71)
          if (path) {
            for (let j = 0; j < 3; j++) {
              const p = path[7 + 7 * j]
              bolt(
                p,
                polar(p, j * 5 + i, 2.4, 0.11 - rand(j) * 2.3),
                0.075,
                power * 0.73,
                62 + seed + j,
                4,
                0.43,
                blue,
                0,
              )
            }
          }
          bolt(source, to, 0.11, power * 0.82, seed + 85, 4, 0.46, blue, 0.31)
          spark(source, 1.38, power, iris)
          spark(to, 0.72, power)
        }
      }
      function wave(p: Vec, u: number, rmax: number, k: number, seed: number, col: Tint = ice) {
        if (u <= 0 || u >= 1) return
        const r = rmax * (1 - pow(1 - u, 2.28))
        const e = k * gate(u, 0, 0.055, 0.28, 1)
        const at = (a: number, scale: number, y: number) =>
          polar(
            p,
            a,
            r *
              scale *
              (1 +
                0.018 * sin(a * 7 + seed + u * 12) +
                0.012 * sin(a * 13 - seed) +
                0.005 * sin(a * 39 - seed - u * 15)),
            y,
          )
        const crest: Vec[] = [],
          wall: Vec[] = []
        for (let i = 0; i <= 160; i++) {
          const a = (tau * i) / 160
          crest.push(at(a, 1, 0.026 * sin(a * 29)))
          wall.push(at(a, 0.976, 0.25 * (0.61 + 0.36 * sin(a * 37 + u * 14) + rand(i + seed)) * (1 - u)))
        }
        stroke(crest, rmax * 0.07, blue, e * 0.26)
        stroke(crest, rmax * 0.008, col, e * 0.73)
        stroke(wall, rmax * 0.009, hot, e * 0.26)
        for (let i = 0; i < 34; i++) {
          const a = (tau * i) / 34 + seed + u * 0.16
          const q = at(a, 0.98, 0.18 + 0.4 * rand(i + seed))
          const m = (0.54 + 0.41 * rand(i + seed)) * rmax * 0.16
          mist(q, m, m * (0.92 - 0.54 * u), i % 3 ? ice : iris, e * 0.151, a * 0.047 + u)
        }
        for (let i = 0; i < 18; i++) {
          const a = (tau * i) / 18 + u * 0.19
          const arc = []
          const delta = 0.09 + rand(seed + i) * 0.24
          const scale = 0.74 + rand(seed + 3 * i) * 0.3
          for (let l = 0; l <= 9; l++) arc.push(at(a + (delta * l) / 9, scale, 0.04))
          stroke(arc, rmax * 0.012, i % 3 === 0 ? iris : ice, e * rand(i + seed), 0, 0.1, 1)
        }
      }
      // Ballistic spray with a short tapered vapour wake, followed by impacts.
      function spray(p: Vec, u: number, n: number, k: number, seed: number, scale: number) {
        if (u < 0 || u > 2.48) return
        for (let i = 0; i < n; i++) {
          const s = seed + 17 * i
          const a = i * 2.4 + seed
          const age = u - rand(s) * 0.31
          if (age < 0) continue
          const life = 0.45 + rand(s + 1) * 1.29
          const x = age / life
          const dist = (1.5 + rand(s + 2) * 10.4) * scale
          const height = life * life * (1.0 + rand(s + 4) * 1.24) * scale
          const particle = (v: number) => polar(p, a, dist * (0.062 + v), max(0, 4 * v * (1 - v)) * height)
          const tint = i % 5 === 0 ? gold : i % 3 === 0 ? iris : ice
          if (x >= 1) {
            if (age - life < 0.34 && i % 9 === 0) {
              const q = particle(1)
              const m = (age - life) / 0.34
              arc(q, xAxis, zAxis, scale * m * 0.72, 0, tau, 0.05 * scale, ice, k * (1 - m))
              glow(q, 0.54 * scale, ice, (1 - m) * k)
            }
            continue
          }
          const size = scale * (0.023 + 0.067 * rand(s + 5))
          const fade = k * (0.68 + rand(s + 6) * 0.94) * S(0, 0.13, x)
          const q = particle(x)
          const len = 0.039 + 0.135 * rand(s + 11) * S(0.77, 0.1, x)
          const trail = [
            q,
            particle(max(0, x - 0.26 * len)),
            particle(max(0, x - 0.55 * len)),
            particle(max(0, x - len)),
          ]
          stroke(trail, size, tint, fade, 0)
          glow(q, size * 1.35, hot, fade * 1.4)
          if (i % 5 === 0) {
            stroke(trail, 3 * size, blue, fade * 0.46, 0.01)
            glow(q, size * 5, tint, fade * 0.41)
          }
        }
      }
      // Each impact shears water up into tapered fans. The tips separate,
      // fall and rejoin the expanding wake under gravity.
      function burst(age: number, seed: number, scale: number) {
        if (age < 0 || age > 1.12) return
        const kick = exp(-age * 10)
        glow(surface, 12 * scale, blue, kick * 1.36, 5 * scale)
        glow(surface, 19 * scale, ice, kick * 1.72, 0.216)
        for (let i = 0; i < 33; i++) {
          const a = i * 2.41 + seed
          const rng = i * 19 + seed
          const duration = 0.36 + 0.66 * rand(rng + 4)
          const u = (age - rand(rng + 9) * 0.043) / duration
          if (u <= 0 || u >= 1) continue
          const radius = scale * (2.25 + 5.76 * rand(rng))
          const height = scale * (duration * duration * 4.3 + rand(rng + 1) * 1.29)
          const jet = []
          const velocity = 0.27 + rand(rng + 3) * 0.29
          for (let j = 0; j <= 9; j++) {
            const p = max(0, u - (j * velocity) / 9)
            jet.push(polar(surface, a + 0.11 * p, radius * (0.065 + p), height * 4 * p * (1 - p)))
          }
          const f = gate(u, 0, 0.08, 0.18, 1)
          const weight = scale * (0.09 + rand(rng + 7) * 0.21) * (1 - 0.79 * u)
          stroke(jet, weight * 2.3, blue, f * 0.36, 0.07, 0.22, 0.64)
          stroke(jet, weight, i % 3 ? ice : iris, f * 0.92, 0.06, 0.23, 0.66)
          stroke(jet, weight * 0.35, hot, f * 1.04, 0.03, 0.04, 0.89)
          mist(jet[2], 0.58 * scale, 0.46 * scale, ice, f * 0.27, a)
          glow(jet[0], weight, hot, f * 1.24)
        }
      }
      function aftermath() {
        if (t < L) return
        burst(t - L, 15, 1.14)
        burst(t - 2.086, 451, 0.72)
        burst(t - 2.607, 251, 1.36)
        wave(surface, (t - L) / 1.63, 14.5, 1.75, 11)
        wave(surface, (t - 2.08) / 1.37, 10.5, 1.28, 192, iris)
        wave(surface, (t - 2.65) / 2.82, 17, 0.93, 161)
        wave(surface, (t - 2.77) / 2.22, 13.6, 0.51, 138, iris)
        for (let i = 0; i < 31; i++) {
          const onset = i % 3 === 0 ? 2.57 : i % 3 === 1 ? 2.08 : L
          const age = (t - onset - 0.19 * rand(i * 21)) / (1.07 + rand(i + 31) * 0.64)
          if (age < 0 || age > 1) continue
          const a = 2.41 * i + age * 0.24
          const m = (0.92 + rand(51 + i * 7) * 3.76) * sqrt(age)
          const p = polar(surface, a, 0.57 + age * 9.37, 1.48 * sin(PI * age) + 0.5)
          mist(
            p,
            m * 1.22,
            m * 0.86,
            i % 3 === 0 ? iris : ice,
            0.214 * gate(age, 0, 0.21, 0.37, 1),
            a + age * 1.3,
          )
        }
        spray(surface, t - L, 140, 1.33, 38, 1)
        spray(surface, t - 2.09, 92, 1.45, 525, 0.87)
        spray(surface, t - 2.61, 98, 1.16, 900, 1.1)
        for (let i = 0; i < sources.length; i++) {
          const q = sources[i].clone().setY(0.081)
          const delay = t - 2.47 - i * 0.067
          wave(q, delay / 1.61, 5.44, 0.88, 131 * i)
          spray(q, delay, 42, 1.16, 70 * i, 0.59)
        }
        // Discharge spreads on the water, then contracts into a residual ember.
        const amp = gate(t, 2.54, 2.82, 3.58, 4.31)
        if (amp > 0) {
          const u = S(2.5, 3.27, t),
            v = S(3.43, 4.25, t)
          const r = (1.52 + u * 7) * (1 - 0.96 * v)
          const hub = add(surface, up, 0.57 + 1.27 * v + 1.46 * sin(PI * clamp((t - 2.57) / 1.48)))
          glow(hub, 5.5, blue, amp * 0.37, 2.3)
          spark(hub, 1.12, amp)
          for (let i = 0; i < 8; i++) {
            const theta = (i * tau) / 8 + t * 1.52
            const pts = []
            for (let j = 0; j <= 28; j++) {
              const f = j / 28
              pts.push(
                polar(
                  hub,
                  theta - f * 1.36,
                  r * (1 - 0.91 * f),
                  (0.29 * sin(f * PI * 2 + t * 4 + i) - hub.y) * (1 - f) + sin(PI * f) * 2.3 * (1 - v) * u,
                ),
              )
            }
            stroke(pts, 0.117, i % 2 === 0 ? ice : iris, amp, 0.04, 0.04, 1)
            stroke(pts, 0.41, blue, amp * 0.24, 0.04, 0.04, 1)
            const step = 11 * i + floor(t * 9)
            if (i % 2) bolt(pts[4], pts[23], 0.103, amp * 0.94, step, 5, 0.46, i % 2 ? blue : violet, 0.01)
            mist(pts[11], 1.78, 1.35, i % 2 ? blue : iris, amp * 0.086, t + i)
            glow(pts[0], 0.41, gold, amp)
          }
        }
        if (t > 2.37 && t < 5.14) {
          for (let i = 0; i < 115; i++) {
            const v = (t - 2.37 - rand(12 + i * 15) * 0.65) / (1.13 + rand(74 + i * 21) * 1.15)
            if (v < 0 || v > 1) continue
            const a = i * 2.4 + v * 0.56
            const r = 2.5 + rand(16 + i) * 6
            const p = polar(surface, a, r, 9.47 * (1 - v) + rand(i * 51) * 1.19)
            const q = polar(surface, a - 0.043, r, p.y + 0.37 + rand(i) * 0.34)
            const tint = i % 6 === 0 ? gold : i % 3 === 0 ? ice : iris
            const f = sin(PI * v)
            glow(p, 0.19, tint, f * 0.51)
            stroke([p, q], 0.04, tint, f * 1.33, 0.02)
            if (i % 3 === 0) {
              const wake = [p]
              const spread = 0.13 + rand(41 * i + 24) * 0.52
              for (let j = 1; j <= 5; j++)
                wake.push(polar(surface, a - j * 0.028, r + spread * j * 0.62, p.y + j * spread))
              stroke(wake, 0.11, i % 9 ? blue : amber, f * 0.62, 0.01)
            }
          }
        }
      }
      // Current converges again above the strike and runs home to the caster.
      function echo() {
        if (t < 3.52) return
        const end = hand(4.87)
        const start = add(surface, up, 1.79)
        const trace = (u: number, phi: number) => {
          const p = mix(start, end, u)
          const q = u * 8 + phi
          return ring(p, up, across, q, 1.94 * sin(PI * u)).addScaledVector(up, 1.22 * sin(PI * u))
        }
        const glowK = gate(t, 3.65, 4.13, 4.17, 4.61)
        spark(start, 1.33, glowK, iris)
        const a = (t - 4.13) / 0.74
        if (a > 0 && a < 1.44) {
          for (let i = 0; i < 3; i++) {
            const phase = (i * tau) / 3
            const trail = []
            const head = clamp(a)
            const tail = clamp(a - 0.44)
            const k = gate(a, 0, 0.11, 0.91, 1.32)
            for (let l = 0; l <= 40; l++) trail.push(trace(tail + ((head - tail) * l) / 40, phase))
            const c = trail[40]
            const tint = i === 2 ? gold : i === 1 ? ice : iris
            const w = 0.079 - 0.045 * head
            stroke(trail, w * 4, blue, k * 0.33, 1, 0.02)
            stroke(trail, w, tint, k * 1.27, 1, 0)
            spark(c, 0.41 - head * 0.28, k, tint)
            if (head > 0.07 && tail < 0.92) {
              bolt(trail[16], c, w * 0.82, k * 0.91, 12 * i + floor(t * 11), 4, 0.19, blue, 0.7)
            }
            for (let j = 0; j < 31; j++) {
              const p = rand(j + i * 4)
              if (p > a || a - p > 0.38) continue
              const drop = polar(trace(p, phase), j * 2.4, (a - p) * 1.18, -((a - p) ** 2))
              glow(drop, 0.063, tint, S(0.38, 0, a - p))
            }
          }
        }
        const residual = gate(t, 4.6, 4.88, 5.08, 6.22)
        if (!residual) return
        const hero = h.at(t)
        const p = hand(t)
        spark(p, 0.185, residual, blue)
        const finalPulse = gate(t, 4.75, 4.864, 4.91, 5.33)
        const turn = S(4.71, 5.34, t)
        if (finalPulse > 0) {
          const plane = up.clone().applyAxisAngle(across, 0.4)
          lotus(p, across, plane, 0.08 + 0.29 * turn, turn * 2.1, finalPulse * 0.74, 6)
          spark(p, 0.23, finalPulse, iris)
          bolt(p, hero.bones.Hips, 0.016, finalPulse, 523 + floor(t * 16), 5, 0.47, blue, 0.21)
        }
        const f = S(4.7, 5.25, t)
        const radius = 0.21 + 0.73 * f
        for (let i = 0; i < 3; i++) {
          const pts = []
          for (let j = 0; j <= 38; j++) {
            const u = j / 38
            pts.push(
              polar(
                hero.hero,
                t * 3.1 + i * 2.094 + 4.1 * u,
                radius * (0.92 + 0.18 * u),
                -0.86 + u * 1.11 + (t - 4.6) * 0.53,
              ),
            )
          }
          stroke(pts, 0.018, i === 2 ? gold : ice, residual, 0.02, 0.02, 1)
        }
        for (let i = 0; i < 60; i++) {
          const u = (t - 4.69 - rand(i) * 0.44) / (1 + rand(12 + i) * 0.67)
          if (u < 0 || u > 1) continue
          const q = polar(
            hero.hero,
            i * 2.4 + u * 2.47,
            0.52 + u * 0.67,
            1.76 * u + rand(i + 22) * 0.7 - 0.61,
          )
          const c = i % 3 === 0 ? amber : ice
          const k = sin(PI * u) * residual
          const r = 0.017 + rand(i + 44) * 0.016
          glow(q, r, c, k * 1.83)
          glow(q, 0.097, c, k * 0.225)
          if (i % 5 === 0) {
            const flash = k * (1 + cos(15 * t + i))
            glow(q, 0.12, hot, flash * 0.65, 0.009)
            glow(q, 0.12, c, flash * 0.72, 0.011, PI * 0.5)
          } else {
            const prev = polar(
              hero.hero,
              i * 2.4 + u * 2.47 - 0.084,
              0.495 + u * 0.67,
              q.y - hero.hero.y - 0.092,
            )
            stroke([q, prev], r * 0.57, c, k * 0.84, 0.01)
          }
        }
      }
      return {
        object: ink.object,
        update(frame: Frame) {
          t = frame.time
          ink.begin()
          invoke()
          dance()
          thunder()
          aftermath()
          echo()
          ink.end()
        },
        dispose: ink.dispose,
      }
    },
  })
}

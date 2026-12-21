import type { Host, Frame } from '../../stage/player.ts'
import * as T from 'three/webgpu'
import {
  abs,
  atan,
  dot,
  exp,
  length,
  max,
  mix,
  normalize,
  positionLocal,
  normalWorld,
  positionWorld,
  cameraPosition,
  pow,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  cross,
  attribute,
} from 'three/tsl'

export const playback = 'frame'
export const tint = [1, 0.28, 0.067]
export const parameters = [
  {
    id: 'height',
    label: 'Center height',
    value: 7.3,
    min: 3,
    max: 11,
    step: 0.1,
  },
]

const V = T.Vector3,
  pi = Math.PI,
  tau = 2 * pi
const sat = (x: number) => Math.min(1, Math.max(0, x))
function sm(a: number, b: number, x: number) {
  const v = sat((x - a) / (b - a))
  return v * v * (3 - 2 * v)
}
const ease = (v: number) => 1 - (1 - sat(v)) ** 3
const pulse = (x: number, a: number, w: number) => Math.exp(-(((x - a) / w) ** 2))
const up = new V(0, 1, 0)

export function create(h: Host) {
  const object = new T.Group()
  const owned = new Set<{ dispose(): void }>()
  function keep<A extends { dispose(): void }>(a: A) {
    owned.add(a)
    return a
  }
  function mesh<G extends T.BufferGeometry, M extends T.Material>(g: G, m: M, order: number) {
    const o = new T.Mesh(keep(g), keep(m))
    o.frustumCulled = false
    o.renderOrder = order
    object.add(o)
    return o
  }
  let seed = 27721
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 0) / 4294967296
  const shift = uniform(0),
    clock = uniform(0),
    heat = uniform(1),
    opacity = uniform(1),
    axis = uniform(new V(0, 1, 0))
  const near = h.at(0.68),
    target = h.at(3).marks.center!.clone()
  const back = near.hero.clone().sub(target).setY(0).normalize(),
    right = up.clone().cross(back).normalize()
  // Periodic fields. Stretched tangentially by the accretion flow.
  const size = 256,
    data = new Uint8Array(size * size * 4)
  for (let layer = 0; layer < 3; ++layer) {
    const field = new Float32Array(size * size)
    for (let f = 4; f <= 256; f *= 2) {
      const grid = Float32Array.from({ length: f * f }, () => rnd() - 0.5)
      const g = (x: number, y: number) => grid[(x % f) + (y % f) * f]
      for (let y = 0, i = 0; y < size; y++)
        for (let x = 0; x < size; x++, i++) {
          const a = (x * f) / size,
            b = (y * f) / size,
            l = Math.floor(a),
            k = Math.floor(b),
            u = sm(0, 1, a - l),
            v = sm(0, 1, b - k)
          field[i] +=
            ((1 - v) * ((1 - u) * g(l, k) + u * g(l + 1, k)) +
              v * ((1 - u) * g(l, k + 1) + u * g(l + 1, k + 1))) *
            (4 / f) ** 0.36
        }
    }
    for (let i = 0; i < size * size; i++) {
      data[4 * i + layer] = 255 * sat(0.5 + field[i] * 0.69)
      data[4 * i + 3] = 255
    }
  }
  const cloud = keep(new T.DataTexture(data, size, size))
  cloud.wrapT = cloud.wrapS = T.RepeatWrapping
  cloud.magFilter = T.LinearFilter
  cloud.minFilter = T.LinearMipmapLinearFilter
  cloud.generateMipmaps = true
  cloud.needsUpdate = true
  const transparent = { transparent: true, depthWrite: false, fog: false }
  const luminous = { ...transparent, blending: T.AdditiveBlending }
  // Local ray impact and intersection with the precessing disk in units of the event horizon.
  const coreMat = new T.MeshBasicNodeMaterial({ ...transparent, side: T.BackSide, depthTest: false })
  const D = normalize(positionWorld.sub(cameraPosition))
  const B = positionLocal.sub(D.mul(dot(positionLocal, D)))
  const r = length(B),
    n = normalize(B)

  const halo = (x: T.Node<'float'>, w: number) => exp(abs(x).mul(-1 / w))
  const hot = vec3(7.8, 4.68, 1.79),
    ember = vec3(1.72, 0.297, 0.039),
    violet = vec3(0.29, 0.088, 1.29)
  const incline = max(0.195, abs(dot(D, axis)))
  const d = dot(B, axis)
    .div(incline)
    .mul(smoothstep(1.3, 0.19, r).mul(-0.335).add(1))
  const P = B.add(D.mul(d)),
    q = length(P)
  const xAxis = normalize(cross(axis, vec3(0, 0, 1)))
  const yAxis = cross(axis, xAxis)
  const a = atan(dot(P, yAxis), dot(P, xAxis)).mul(1 / tau)
  const phi = atan(n.y, n.x.mul(back.z).sub(n.z.mul(back.x))).mul(1 / tau)
  const sheet = texture(
    cloud,
    vec2(a.add(q.mul(0.26)).sub(clock.mul(0.23)), q.mul(0.85).add(clock.mul(0.11))),
  )
  const wisps = texture(
    cloud,
    vec2(a.mul(2).add(q).sub(clock.mul(0.33)), q.mul(2.6).add(sheet.r.mul(0.17)).add(clock.mul(0.34))),
  )
  const spiral = texture(
    cloud,
    vec2(a.mul(3).add(q.mul(0.79)).sub(clock.mul(0.44)), q.mul(0.46).add(clock.mul(0.13))),
  )
  const density = sheet.r.mul(0.5).add(wisps.g.mul(0.33)).add(spiral.b.mul(0.42))
  const inner = halo(q.sub(1.4), 0.55)
  const front = smoothstep(-0.15, 0.2, d.negate()).max(smoothstep(0.98, 1.22, r))
  const ring = smoothstep(1.01, 1.34, q)
    .mul(smoothstep(3.94, 1.42, q.add(spiral.r.sub(0.5).mul(0.79))))
    .mul(front)
  const strand = sin(q.mul(39).add(wisps.r.mul(4)).add(clock.mul(7)))
    .mul(0.1)
    .add(0.9)
  const fire = density.mul(strand).mul(inner.mul(1.88).add(0.46))
  const spectral = mix(ember, vec3(0.28, 0.28, 2.15), shift)
  const thermal = mix(hot, vec3(3.41, 5.88, 9.82), shift)
  const diskColor = violet
    .mul(density.mul(0.062))
    .add(spectral.mul(fire.pow(2).mul(1.6)))
    .add(thermal.mul(fire.pow(5).mul(0.39)))
  const diskOpacity = ring.mul(density.mul(1.8).add(0.2)).min(1)
  // Bent secondary image above and below the shadow.
  const breeze = texture(cloud, vec2(phi.mul(2).sub(clock.mul(0.31)), r.mul(1.3).add(clock.mul(0.21))))
  const grain = texture(cloud, vec2(phi.add(r.mul(0.6)).add(clock.mul(0.16)), r.mul(4).add(clock.mul(0.29))))
  const lat = dot(n, axis)
  const arc = r.sub(1.054).sub(lat.mul(lat).mul(lat.mul(0.17).add(0.31)))
  const iridescence = grain.b.mul(1.05).add(breeze.g.mul(0.92)).add(0.025)
  const caustic = halo(arc.add(grain.r.sub(0.5).mul(0.1)), 0.13).mul(iridescence.pow(2))
  const edgeR = r.sub(1.02)
  const plasma = halo(edgeR, 0.164).mul(iridescence)
  const lens = spectral
    .mul(caustic.mul(1.45))
    .add(thermal.mul(caustic.pow(3).mul(0.42)))
    .add(violet.mul(halo(edgeR, 0.44).mul(breeze.r.pow(2)).mul(2)))
    .add(spectral.mul(plasma.mul(0.71)))
    .add(thermal.mul(halo(edgeR, 0.028).mul(iridescence.add(0.31))))
    .add(vec3(0.95, 0.48, 2).mul(halo(r.sub(0.91), 0.021)))
    .mul(smoothstep(0.885, 0.951, r))
    .add(
      vec3(0.004, 0.0004, 0.012)
        .mul(r.pow(2))
        .mul(smoothstep(1.2, 0.92, r)),
    )
  const lensOpacity = smoothstep(1.92, 1.03, r).max(smoothstep(0.48, 0.0, abs(arc)).mul(0.79))
  // Faint streaks of the infalling, cool outer gas.
  const vapour = texture(
    cloud,
    vec2(phi.mul(3).add(r.mul(0.38)).add(clock.mul(0.27)), r.mul(0.32).add(clock.mul(0.2))),
  )
  const wind = halo(r.sub(1.55), 0.75)
    .mul(vapour.b.pow(3))
    .mul(grain.r)
    .mul(smoothstep(1.17, 1.86, r))
    .mul(smoothstep(3.63, 2.6, r))
  const alpha = lensOpacity.add(diskOpacity.mul(lensOpacity.oneMinus())).max(wind.mul(1.69).min(1))
  coreMat.colorNode = lens
    .mul(diskOpacity.mul(0.72).oneMinus())
    .add(diskColor.mul(diskOpacity))
    .add(violet.mul(wind.mul(2)))
    .mul(heat)
    .div(alpha.max(0.015))
  coreMat.opacityNode = alpha.mul(opacity)
  const core = mesh(new T.SphereGeometry(4.45, 48, 32), coreMat, 17)

  // A strip batch with a hot, narrow spine. All centerlines live in world space.
  function streamBatch(cap: number, depthTest: boolean, order: number) {
    const geometry = new T.BufferGeometry()
    const pos = new T.BufferAttribute(new Float32Array(cap * 6), 3).setUsage(T.DynamicDrawUsage)
    const flux = new T.BufferAttribute(new Float32Array(cap * 6), 3).setUsage(T.DynamicDrawUsage)
    const tex = new T.BufferAttribute(new Float32Array(cap * 4), 2),
      ix: number[] = []
    geometry.setAttribute('position', pos).setAttribute('uv', tex).setAttribute('flux', flux)
    for (let i = 0; i < cap; i++) {
      tex.setXY(2 * i, 0, 0).setXY(2 * i + 1, 0, 1)
      const j = 2 * i
      if (i > 0) ix.push(j - 2, j - 1, j, j - 1, j + 1, j)
    }
    geometry.setIndex(ix)
    const mat = new T.MeshBasicNodeMaterial({ ...luminous, side: T.DoubleSide, depthTest })
    mat.forceSinglePass = true
    const v = uv().y.sub(0.5).abs().mul(2).oneMinus()
    mat.colorNode = attribute('flux', 'vec3').mul(v.pow(2).mul(0.36).add(v.pow(5).mul(0.79)))
    const ribbons = mesh(geometry, mat, order)
    const seg = new V(),
      crossed = new V(),
      eye = new V(),
      start = new V(),
      prev = new V()
    let count = 0
    function strip(steps: number, col: V3, power: number, path: (p: V3, u: number) => number) {
      if (power < 0.0003 || count + steps + 3 > cap) return
      let w = path(prev, 0)
      start.copy(prev)
      const at = (v: V3, b: number, energy: number) => {
        const j = count++ * 2
        pos.setXYZ(j, v.x + b * crossed.x, v.y + b * crossed.y, v.z + b * crossed.z)
        pos.setXYZ(j + 1, v.x - b * crossed.x, v.y - b * crossed.y, v.z - b * crossed.z)
        flux.setXYZ(j, col.x * energy, col.y * energy, col.z * energy)
        flux.setXYZ(j + 1, col.x * energy, col.y * energy, col.z * energy)
      }
      at(prev, 0, 0)
      for (let j = 1; j <= steps; j++) {
        const w2 = path(start, j / steps)
        seg.subVectors(start, prev)
        eye.subVectors(h.camera.position, prev)
        crossed.crossVectors(seg, eye).normalize()
        at(prev, w, power)
        prev.copy(start)
        w = w2
      }
      at(prev, w, power)
      at(prev, 0, 0)
    }
    function flush() {
      ribbons.visible = count > 0
      if (count) {
        geometry.setDrawRange(0, (count - 1) * 6)
        for (const attr of [pos, flux]) {
          attr.clearUpdateRanges()
          attr.addUpdateRange(0, count * 6)
          attr.needsUpdate = true
        }
      }
      count = 0
    }
    return { strip, flush }
  }
  type V3 = T.Vector3
  const trails = streamBatch(8000, false, 14),
    surface = streamBatch(6400, true, 12)
  const white = new V(6.2, 3.84, 1.98),
    persimmon = new V(4, 0.69, 0.137),
    lilac = new V(1.14, 0.64, 4.21)
  const blue = new V(0.38, 0.46, 2.54)
  const dirs = Array.from({ length: 420 }, (_, i) => {
    const theta = rnd() * tau,
      height = rnd() * 2 - 1,
      hor = Math.sqrt(1 - height * height)
    return {
      angle: theta,
      h: height,
      direction: new V(Math.cos(theta) * hor, height, Math.sin(theta) * hor),
      a: rnd(),
      b: rnd(),
      c: rnd(),
      d: rnd(),
      e: rnd(),
      color: i % 7 === 0 ? white : i % 3 === 0 ? lilac : persimmon,
    }
  })
  const basisX = new V(),
    basisZ = new V()
  const frac = (x: number) => x - Math.floor(x)
  function orbit(p: V3, o: V3, r: number, a: number, w: number) {
    p.copy(o)
      .addScaledVector(basisX, r * Math.cos(a))
      .addScaledVector(basisZ, r * Math.sin(a))
      .addScaledVector(normal, w)
  }
  // Capture a few points along the throw for a continuous wake between host samples.
  const trace = Array.from({ length: 43 }, (_, i) => {
    const shot = h.at(0.7 + i / 60)
    return (shot.marks.center ?? shot.marks.holdPoint ?? shot.bones.RightHand).clone()
  })
  const throwAxis = target.clone().sub(trace[0]).normalize()
  const vx = up.clone().cross(throwAxis).normalize(),
    vy = throwAxis.clone().cross(vx).normalize()
  const tracking = new V()
  function gate(t: number) {
    if (t < 0.69 || t > 1.52) return
    for (let k = 0; k < 3; k++) {
      const age = sat((t - 0.7 - k * 0.135) / 0.49)
      const pos = trace[2 + 8 * k]
      const charge = Math.sin(pi * age) ** 1.3
      for (let i = 0; i < 4; i++) {
        surface.strip(
          58,
          i === 0 ? white : i === 2 ? lilac : persimmon,
          charge * (i === 0 ? 0.62 : 0.92),
          (p, u) => {
            const theta = u * 3.64 + pi * i * 0.5 + t * 5
            const width =
              (0.31 + age * (0.78 + 0.57 * k)) * (1 + i * 0.053 + 0.071 * Math.sin(theta * 2 + t * 8))
            p.copy(pos)
              .addScaledVector(vx, Math.cos(theta) * width)
              .addScaledVector(vy, Math.sin(theta) * width)
              .addScaledVector(throwAxis, 0.13 * i + 0.08 * Math.sin(4 * theta))
            return Math.sin(pi * u) * (0.042 + 0.022 * k)
          },
        )
      }
    }
    const strength = sm(0.72, 0.82, t) * sm(1.47, 1.1, t)
    for (let i = 0; i < 62; i++) {
      const { angle, a, b, c, d, color } = dirs[i]
      const phase = frac(t * 1.91 + a)
      surface.strip(5, color, strength * Math.sin(pi * phase) * (0.5 + c), (p, s) => {
        const x = phase + 0.045 * s
        const f = x * (1 + b) * 0.73,
          theta = angle + 2 * x + t * 3
        p.lerpVectors(trace[0], center, x)
          .addScaledVector(vx, f * Math.cos(theta))
          .addScaledVector(vy, f * Math.sin(theta))
        return (0.032 + 0.057 * d) * Math.sin(pi * s)
      })
    }
  }

  // The drawn-in sparks converge from several inclinations, accelerated at periapsis.
  function vortex(t: number, radius: number) {
    basisX.copy(right).addScaledVector(normal, -normal.dot(right)).normalize()
    basisZ.crossVectors(normal, basisX)
    gate(t)
    if (t < 1.62) {
      const charge = sm(0, 0.4, t) * sm(0.91, 0.67, t)
      for (let i = 0; i < 64; i++) {
        const { a, b, c, h, angle, color } = dirs[i]
        const u = frac(t * (0.92 + 0.6 * b) + a)
        trails.strip(6, color, charge * (0.28 + c) * Math.sin(pi * u), (p, s) => {
          const f = 1 - u + 0.115 * (1 - s)
          const r = radius + 0.04 + f * (0.76 + c * 0.82)
          orbit(p, center, r, angle + t * 5 - f * 1.9, h * f * 1.46)
          return (0.014 + 0.032 * c) * Math.sin(s * pi)
        })
      }
      for (let i = 0; i < 5; i++) {
        const { h, angle } = dirs[i]
        trails.strip(44, i % 2 ? persimmon : lilac, 0.59 * charge, (p, s) => {
          const f = 1 - s
          orbit(
            p,
            center,
            radius * (1.5 + f * 3.5) + 0.15 * f,
            t * 5 + angle - f * (3 + i * 0.4),
            h * f * 0.84,
          )
          return 0.035 * Math.sin(pi * s)
        })
      }
      const away = sm(0.68, 0.8, t) * sm(1.47, 1.12, t)
      for (let i = 0; i < 8; i++) {
        const { c, angle } = dirs[i]
        surface.strip(
          42,
          i === 0 ? white : i % 2 ? persimmon : lilac,
          away * (i === 0 ? 1.65 : 0.82),
          (p, s) => {
            const delayed = Math.max(0.7, t - (0.26 + c * 0.12) * (1 - s))
            const sample = Math.min(41.99, (delayed - 0.7) * 60),
              index = Math.floor(sample)
            tracking.lerpVectors(trace[index], trace[index + 1], sample - index)
            const cord = (i === 0 ? 0.05 : 0.36 + c * 0.45) * Math.sin(pi * s)
            orbit(p, tracking, cord, angle + t * 6 - 8 * (1 - s), cord * Math.sin(s * 9 + angle))
            return (i === 0 ? 0.145 : 0.055) * Math.sin(pi * s)
          },
        )
      }
    }
    const draw = sm(1.13, 1.77, t) * sm(end, 5.63, t)
    if (draw > 0) {
      for (let i = 0; i < 320; i++) {
        const { a, b, c, d, e, angle, h, color } = dirs[i]
        const life = frac(t * (0.35 + 0.29 * b) + a + sm(4.9, end, t) * 0.65),
          f = 1 - life
        const isArc = i < 21,
          incline = i % 4 === 0 ? 0.97 : 0.4
        trails.strip(
          isArc ? 42 : 5,
          color,
          draw * (0.3 + e) * (isArc ? 0.62 : 1.28) * sm(0, 0.24, life) * sm(1, 0.78, life),
          (p, s) => {
            const x = f + (isArc ? 0.18 + 0.11 * c : 0.012 + 0.036 * c) * (1 - s)
            const L = (radius * 1.14 + (9 + 9 * e) * x) * (1 - 0.79 * sm(5.38, 5.94, t))
            const theta = angle + t * 0.45 + (1 - x) * (1 - x) * (2.7 + 1.85 * d)
            const y = h * incline * L * x * (isArc ? 0.78 : 1.39) + 0.09 * L * Math.sin(theta * 3 + angle)
            orbit(p, center, L, theta, y)
            return Math.sin(pi * s) * (isArc ? 0.082 + 0.165 * c : 0.076 + 0.15 * d)
          },
        )
      }
      // Longer shear filaments skim the disk, then dip into its inner edge.
      for (let i = 0; i < 14; i++) {
        const { angle, a, c, h } = dirs[110 + i]
        trails.strip(
          88,
          i % 4 === 0 ? lilac : i % 3 ? persimmon : white,
          (0.43 + c * 0.47) * draw,
          (p, s) => {
            const theta = angle + 1.61 * t + 5.2 * s + sm(4.8, end, t) * 1.9
            const r = radius * (1 + (1 - s) * (1.8 + a + Math.sin(t * 3 + a) * 0.21))
            orbit(p, center, r, theta, r * (0.135 * h + 0.048 * Math.cos(theta * 1.84 + t)))
            return (0.052 + 0.126 * a) * Math.sin(pi * s) ** 1.7
          },
        )
      }
    }
  }
  // Three-dimensional water disturbances. Circular crests sweep out at cast, arrival and rupture.
  const floor = new V(),
    caster = new V()
  function ripples(t: number) {
    floor.copy(target).setY(0.085)
    caster.copy(near.hero).setY(0.074)
    function shock(o: V3, radius: number, w: number, energy: number, seed: number) {
      for (let i = 0; i < 4; i++) {
        const r = radius * (1 - i * 0.031)
        surface.strip(148, i % 2 === 0 ? persimmon : lilac, energy * (i === 0 ? 1 : 0.4), (p, s) => {
          const a = tau * s + i * 2 + t
          const q = r * (1 + 0.015 * Math.sin(11 * a + i + t) + 0.008 * Math.sin(17 * a - t * 4))
          p.copy(o)
          p.x += q * Math.cos(a)
          p.z += q * Math.sin(a)
          p.y += w * 0.36 * Math.sin(15 * a + i + seed)
          return (
            w *
            (i === 0 ? 1 : 0.64) *
            (0.63 + 0.33 * Math.sin(8 * a + seed + t * 3) + 0.17 * Math.cos(13 * a))
          )
        })
      }
    }
    if (t < 1.7) {
      shock(caster, 0.43 + ease(t / 0.76) * 1.03, 0.055, sm(0.03, 0.4, t) * sm(1.02, 0.66, t), 7)
      shock(
        caster,
        0.57 + ease((t - 0.68) / 0.92) * 5.22,
        0.093,
        0.69 * sm(0.63, 0.76, t) * sm(1.49, 0.74, t),
        6,
      )
    }
    if (t > 1.2 && t < 2.56)
      shock(floor, 0.6 + ease((t - 1.2) / 1.62) * 24, 0.34, sm(1.2, 1.43, t) * sm(2.54, 1.64, t), 1)
    if (t > 5.87)
      shock(floor, 1 + ease((t - 5.87) / 1.31) * 30, 0.57, 2 * sm(5.87, 6.08, t) * sm(6.87, 6.24, t), 3)
    const energy = sm(1.28, 2.03, t) * sm(5.97, 5.57, t)
    if (energy > 0) {
      for (let i = 0; i < 22; i++) {
        const { angle, a, b, c, color } = dirs[i + 8]
        surface.strip(78, color, energy * (0.24 + c * 0.49), (p, s) => {
          const theta = angle + t * 1.08 + (2.5 + b * 2.7) * s
          const r = (4.4 + (1 - s) * (6 + 9 * a)) * (1 - 0.75 * sm(5.17, 5.94, t))
          p.copy(floor)
          p.x += r * Math.cos(theta)
          p.z -= r * Math.sin(theta)
          p.y += s ** 4 * (2.7 + b * 2.83) + 0.14 * Math.sin(theta * 7 + t * 6)
          return (0.074 + 0.13 * a) * Math.sin(pi * s)
        })
      }
      for (let i = 0; i < 180; i++) {
        const { a, b, c, d, angle } = dirs[i]
        const f = frac(b + t * (0.49 + 0.37 * c))
        surface.strip(4, i % 2 ? blue : white, energy * (0.3 + d * 0.84) * Math.sin(pi * f), (p, s) => {
          const x = f + 0.043 * s,
            r = (11 + a * 10) * (1 - x * 0.61)
          const theta = angle + x * x * 1.91 + t * 0.54
          p.copy(floor)
          p.x += r * Math.cos(theta)
          p.z -= r * Math.sin(theta)
          p.y += x * x * (4.71 + c * 3) + 0.13
          return (0.052 + 0.12 * d) * Math.sin(pi * s)
        })
      }
    }
  }

  // Local star glare and two lobe flares for the throw and final flash.
  function glare(order: number, depthTest: boolean) {
    const intensity = uniform(0)
    const m = new T.MeshBasicNodeMaterial({ ...luminous, depthTest, side: T.BackSide })
    const u = abs(dot(B, vec3(right))),
      v = abs(B.y)
    const beam = halo(v, 0.013)
      .mul(halo(u, 0.43))
      .mul(1.2)
      .add(halo(u, 0.023).mul(halo(v, 0.31)))
    m.colorNode = hot
      .mul(halo(r, 0.083).add(beam.mul(0.47)))
      .add(violet.mul(halo(r, 0.294)))
      .add(ember.mul(halo(r, 0.18)))
      .mul(smoothstep(1, 0.65, r))
      .mul(intensity)
    const star = mesh(new T.SphereGeometry(1, 24, 16), m, order)
    return (p: V3, size: number, strength: number) => {
      star.visible = size > 0 && strength > 0.001
      star.position.copy(p)
      star.scale.setScalar(size)
      intensity.value = strength
    }
  }
  const flash = glare(29, false),
    chargeGlow = glare(13, true)
  const waveMat = new T.MeshBasicNodeMaterial({ ...luminous, side: T.DoubleSide, depthTest: false })
  waveMat.forceSinglePass = true
  const shockPower = uniform(0)
  const rr = length(positionLocal.xy)
  const theta = atan(positionLocal.y, positionLocal.x).mul(1 / tau)
  const veins = texture(cloud, vec2(theta.mul(4).add(clock.mul(0.31)), rr.mul(1.7).sub(clock.mul(1.17))))
  const frontDist = rr.sub(0.83).add(veins.g.sub(0.5).mul(0.088))
  const peak = halo(frontDist, 0.012)
  const spray = halo(frontDist, 0.14).mul(veins.r.pow(2)).mul(4)
  waveMat.colorNode = hot
    .mul(peak)
    .add(violet.mul(spray.mul(1.55)))
    .add(ember.mul(halo(rr.sub(0.91), 0.017)))
    .mul(shockPower)
    .mul(smoothstep(1, 0.85, rr))
  const shockwave = mesh(new T.CircleGeometry(1, 144), waveMat, 19)
  const flame = streamBatch(7600, false, 15)
  const strike = new V()
  function discharge(t: number, radius: number) {
    const dt = t - end
    const blast = sm(-0.07, 0.008, dt) * sm(0.54, 0.02, dt)
    const jet =
      sm(1.47, 2.05, t) *
      sm(5.78, 5.41, t) *
      (0.24 + 0.58 * pulse(t, 2.13, 0.26) + 0.52 * pulse(t, 3.17, 0.28) + 0.82 * sm(3.74, 5.37, t))
    const blaze = jet + blast * 1.3
    if (blaze > 0.001) {
      for (const sign of [-1, 1]) {
        const distance = sign === 1 ? radius * 1.3 + 4 + blaze * 10 : center.y / normal.y
        // Narrow bipolar jets inside a precessing fan of filaments.
        for (let i = 0; i < 12; i++) {
          const { a, b, c, angle } = dirs[79 + i]
          const col = i === 0 ? white : i === 1 ? blue : i % 3 ? lilac : persimmon
          flame.strip(38, col, blaze * (i === 0 ? 1.31 : i === 1 ? 0.41 : 0.19 + c * 0.34), (p, s) => {
            const ra = i < 2 ? 0 : (0.3 + a) * (0.22 + 1.78 * s) * Math.sin(pi * s * 0.83) * (blaze + 0.11)
            orbit(
              p,
              center,
              ra,
              angle + s * (7 + 4 * a) - t * 8,
              sign *
                (radius * 0.76 +
                  s * (distance - 0.76 * radius) * (sign === 1 && i > 1 ? 0.57 + b * 0.54 : 1)),
            )
            return (
              (i === 0 ? 0.4 : i === 1 ? 3.14 : 0.22 + 0.28 * b) *
              Math.sin(pi * s) ** 0.69 *
              (0.96 + 0.14 * Math.cos(t * 15 - s * 12))
            )
          })
        }
      }
      strike.copy(center).addScaledVector(normal, -center.y / normal.y)
      chargeGlow(strike, 7.4, blaze * 0.38)
    } else {
      const s = h.at(t)
      const power = sm(0.04, 0.43, t) * sm(1.21, 0.75, t)
      chargeGlow(
        s.bones.RightHand,
        0.79 + 1.76 * pulse(t, 0.71, 0.14),
        power * (0.48 + 1.24 * pulse(t, 0.72, 0.1)),
      )
    }
    const crush = pulse(t, 5.835, 0.05),
      impact = pulse(dt, 0.025, 0.079)
    flash(center, 4 + impact * 8 + blast * 3, crush * 0.75 + impact * 2.46 + blast * 0.41)
    shockwave.visible = dt > 0 && dt < 0.8
    if (shockwave.visible) {
      shockwave.position.copy(center)
      shockwave.quaternion.setFromUnitVectors(new V(0, 0, 1), normal)
      shockwave.scale.setScalar(0.3 + ease(dt / 1.18) * 34)
      shockPower.value = 1.84 * sm(0.76, 0.07, dt)
    }
    // Collapse into a pin before the ejecta catch up with the expanding shock.
    const onset = sm(5.27, 5.63, t) * sm(5.94, 5.87, t)
    if (onset > 0.001) {
      for (let i = 0; i < 84; i++) {
        const { a, c, b, d, direction, color } = dirs[i]
        const distance = (7 + 16 * a) * sm(5.95, 5.51, t)
        flame.strip(7, color, onset * (0.4 + d) * (0.59 + 0.23 * Math.cos(9 * t + a * 12)), (p, s) => {
          const width = radius * 0.74 + distance * (0.18 + 0.75 * b)
          p.copy(center).addScaledVector(direction, width * (1 - s * (0.48 + 0.52 * c)))
          return Math.sin(s * pi) * (0.06 + c * 0.15)
        })
      }
    }
    if (dt > 0 && dt < 0.965) {
      for (let i = 0; i < 320; i++) {
        const { direction, a, b, c, d, color } = dirs[i]
        const age = sat((dt - a * 0.068) / (0.49 + 0.458 * c))
        if (age <= 0 || age >= 1) continue
        const r = (7 + 19 * b) * ease(age)
        const fade = sm(1, 0.28, age)
        const streak = (0.03 + 0.53 * d * d) * fade
        flame.strip(8, i % 5 === 0 ? white : color, (0.54 + d * 1.85) * fade, (p, s) => {
          const dist = r * (1 - streak * (1 - s))
          p.copy(center).addScaledVector(direction, dist)
          p.y -= 4.3 * dt * dt
          return Math.sin(s * pi) * (0.09 + b * 0.18) * fade
        })
      }
      for (let i = 0; i < 20; i++) {
        const { angle, a, b, d, color } = dirs[i]
        const age = sat(dt / (0.52 + 0.32 * d))
        flame.strip(54, color, 1.4 * sm(1, 0.17, age), (p, s) => {
          const r = ease(age) * (12 + a * 13)
          orbit(
            p,
            center,
            r * (1 - s * (1 - age) * 0.31),
            angle + (1 - s) * (0.96 + b) + age * 1.41,
            (b - 0.5) * r * 0.27,
          )
          return Math.sin(pi * s) * (0.24 + a * 0.22) * (1 - age)
        })
      }
    }
    flame.flush()
  }
  // Radial caustics on the water, with a distinct crest locked to the impact front.
  const poolMat = new T.MeshBasicNodeMaterial({ ...luminous, side: T.DoubleSide })
  poolMat.forceSinglePass = true
  const poolPower = uniform(0),
    poolRing = uniform(0.5)
  const eddies = texture(
    cloud,
    vec2(theta.mul(5).add(rr).add(clock.mul(0.22)), rr.mul(4).add(clock.mul(0.74))),
  )
  const rip = pow(
    sin(rr.mul(76).add(clock.mul(14)).add(eddies.r.mul(5)))
      .mul(0.5)
      .add(0.5),
    3,
  )
  poolMat.colorNode = violet
    .mul(rip.mul(0.33).add(0.089))
    .add(ember.mul(rr.oneMinus().mul(0.71)))
    .mul(eddies.g.mul(1.47))
    .mul(smoothstep(1, 0.23, rr))
    .add(hot.mul(halo(rr.sub(poolRing), 0.023).mul(eddies.r.mul(0.52))))
    .mul(poolPower)
  const pool = mesh(new T.CircleGeometry(1, 128), poolMat, 10)
  pool.rotation.x = -pi / 2
  function flood(t: number) {
    pool.visible = t > 0.08 && t < 6.84
    if (t < 1.22) {
      pool.position.copy(caster)
      pool.scale.setScalar(2.9 + sm(0.68, 1.32, t) * 5)
      poolPower.value = sm(0.04, 0.64, t) * sm(1.16, 0.73, t) * 0.46
      poolRing.value = 0.37 + sm(0.67, 1.16, t) * 0.46
    } else {
      pool.position.copy(floor)
      pool.scale.setScalar(17.4)
      poolPower.value =
        sm(1.25, 1.59, t) * sm(5.91, 5.7, t) * (0.7 + 0.34 * Math.sin(5 * t)) +
        sm(5.86, 6.02, t) * sm(6.84, 6.12, t) * 1.61
      poolRing.value = t > end ? 0.1 + ease((t - end) / 1.11) * 1.27 : 0.56 + 0.08 * Math.sin(t * 3)
    }
  }

  // Faceted fragments are kinematic. Erode their size as they are pulled through the disk.
  const source = uniform(new V())
  const obsidian = keep(new T.MeshBasicNodeMaterial({ fog: false }))
  const toLight = normalize(source.sub(positionWorld))
  const glint = max(0, dot(normalWorld, toLight))
  const border = abs(dot(normalWorld, D)).oneMinus().max(0.0).pow(3)
  const molten = pow(glint, 6).mul(1.24).add(glint.mul(border).mul(2.4))
  obsidian.colorNode = vec3(0.005, 0.004, 0.01)
    .add(violet.mul(border.mul(0.21)))
    .add(vec3(0.035, 0.032, 0.075).mul(normalWorld.y.max(0)))
    .add(ember.mul(molten))
  const rock = keep(new T.IcosahedronGeometry(1, 0))
  const pos = rock.getAttribute('position')
  for (let j = 0; j < pos.count; j++) {
    const x = pos.getX(j),
      y = pos.getY(j),
      z = pos.getZ(j)
    const n = 1 + 0.23 * Math.sin(x * 34.4 + y * 8.2 + z * 11)
    pos.setXYZ(j, (x + 0.29 * y) * n, y * n, z * n)
  }
  rock.computeVertexNormals()
  const debris = keep(new T.InstancedMesh(rock, obsidian, 132))
  debris.instanceMatrix.setUsage(T.DynamicDrawUsage)
  debris.frustumCulled = false
  object.add(debris)
  const shard = new T.Object3D(),
    previous = new V()
  function stones(t: number, radius: number) {
    source.value.copy(center)
    const charged = sm(0.03, 0.38, t) * sm(0.86, 0.65, t)
    const strength = sm(1.19, 2.1, t) * sm(5.89, 5.49, t)
    let count = 0
    for (let i = 0; i < 132; i++) {
      const { angle, a, b, c, d, e, h } = dirs[i + 14]
      let scale = 0
      if (t < 1.12 && i < 14) {
        scale = (0.019 + 0.038 * a) * charged
        orbit(shard.position, center, 0.54 + c * 0.71, angle + t * 4, h * 0.58)
      } else if (strength > 0) {
        const f = frac(t * (0.235 + c * 0.19) + a + sm(4.91, end, t) * 0.44)
        const size = 0.082 + b ** 3 * 0.57
        scale = size * sm(0, 0.22, f) * sm(1, 0.82, f) * strength
        const polar = i % 3 === 0
        function step(p: V3, u: number) {
          const distance = (radius * 1.02 + (10 + 8 * e) * (1 - u)) * (1 - 0.74 * sm(5.36, end, t))
          orbit(
            p,
            center,
            distance,
            angle + u * u * (3.1 + d) + t * 0.42,
            h * (polar ? 0.65 : 0.26) * distance,
          )
          if (i % 2 === 0) p.y *= sm(0.02, 0.42, u)
        }
        step(shard.position, f)
        if (i % 3 === 0) {
          step(previous, f - 0.042)
          surface.strip(5, i % 6 === 0 ? lilac : persimmon, scale * 1.46, (p, s) => {
            p.lerpVectors(previous, shard.position, s)
            return s * scale * 0.86
          })
        }
      } else if (t > end && i < 77) {
        const life = sat((t - end) / (0.5 + 0.47 * c))
        scale = (0.013 + 0.23 * b) * sm(1, 0.32, life)
        shard.position.copy(center).addScaledVector(dirs[i].direction, ease(life) * (8 + 16 * d))
        shard.position.y -= 8 * life * life
      }
      if (scale > 0.004) {
        shard.rotation.set(angle + 5 * t, c + t * (1.3 + a * 3), t * (3.4 - d))
        shard.scale.set(scale * (0.47 + 0.38 * c), scale * (1.02 + 1.32 * d), scale * 0.66)
        shard.updateMatrix()
        debris.setMatrixAt(count++, shard.matrix)
      }
    }
    debris.visible = count > 0
    debris.count = count
    debris.instanceMatrix.needsUpdate = true
  }

  const center = new V(),
    normal = new V()
  const end = 5.92
  function update({ time: t }: Frame) {
    const s = h.at(t)
    center.copy((t < 0.7 ? s.marks.holdPoint : s.marks.center) ?? (t < 0.7 ? s.bones.RightHand : target))
    const flight = sm(0.7, 1.35, t),
      growth = ease((t - 1.24) / 0.68)
    const collapse = sm(5.46, end, t)
    const radius =
      (0.158 * ease(t / 0.47) +
        0.174 * sm(0.59, 0.71, t) +
        0.634 * flight +
        growth * (2.55 + 0.91 * sm(1.85, 4.8, t)) +
        0.61 * pulse(t, 1.74, 0.19) +
        0.29 * pulse(t, 3, 0.2) +
        0.48 * pulse(t, 5.35, 0.24)) *
      (1 - 0.994 * collapse)
    const spin = 1.2 * t + sm(4.8, 5.95, t) * 1.7
    normal
      .copy(up)
      .addScaledVector(right, 0.26 + 0.31 * Math.sin(spin))
      .addScaledVector(back, 0.355 + 0.088 * Math.sin(spin))
      .normalize()
    axis.value.copy(normal)
    clock.value = t + collapse * 0.6
    shift.value = 0.79 * sm(3.47, 5.34, t) + 0.23 * pulse(t, 0.62, 0.11) + 0.11 * pulse(t, 2.6, 0.24)
    opacity.value = sm(0, 0.16, t) * sm(end, end - 0.05, t)
    heat.value =
      0.94 +
      0.34 * pulse(t, 0.66, 0.14) +
      0.61 * pulse(t, 1.67, 0.19) +
      0.12 * Math.cos(t * 7) +
      1.14 * collapse
    core.visible = t < end && radius > 0.002
    core.position.copy(center)
    core.scale.setScalar(radius)
    vortex(t, radius)
    ripples(t)
    stones(t, radius)
    discharge(t, radius)
    flood(t)
    trails.flush()
    surface.flush()
  }
  return {
    object,
    update,
    dispose() {
      for (const resource of owned) resource.dispose()
    },
  }
}

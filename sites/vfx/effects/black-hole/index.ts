import * as T from 'three/webgpu'
import { abs, dot, normalView, positionViewDirection, vec3 } from 'three/tsl'
import { defineEffect } from '@threert/vfx/webgpu'
import type { Host, Frame } from '../../stage/player.ts'

export const playback = 'player'
export const tint = [1, 0.49, 0.105]
export const parameters = [
  {
    id: 'height',
    label: 'Center height',
    value: 7.3,
    min: 3,
    max: 11,
    step: 0.1,
  },
  {
    id: 'seed',
    label: 'Random seed',
    min: 1,
    max: 255,
    step: 1,
    value: 73,
  },
]

type V = T.Vector3
const v = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z)
const rgb = (x: number, y: number, z: number) => new T.Color(x, y, z)
const { sin, cos, pow, sqrt, PI, exp, max, min, floor } = Math
const tau = PI * 2
const clamp = (x: number) => max(0, min(1, x))
const phase = (a: number, b: number, t: number) => clamp((t - a) / (b - a))
function s(a: number, b: number, t: number) {
  const k = phase(a, b, t)
  return k * k * (3 - 2 * k)
}
const fract = (x: number) => x - floor(x)
const bell = (t: number, c: number, w: number) => exp(-((t - c) * (t - c)) / (w * w))
const mix = (a: number, b: number, x: number) => a + (b - a) * x

// Periodic value noise in orbital coordinates. The same turbulence field wraps the inner and outer images.
function field(seed: number) {
  const a = new Float32Array(65536)
  for (let i = 0; i < a.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    a[i] = seed / 4294967296
  }
  return (x: number, y: number, n: number) => {
    x *= n
    const i = floor(x),
      j = floor(y)
    let u = x - i,
      w = y - j
    u = u * u * (3 - 2 * u)
    w = w * w * (3 - 2 * w)
    const i0 = i & (n - 1),
      i1 = (i + 1) & (n - 1),
      j0 = (j & 255) * 256,
      j1 = ((j + 1) & 255) * 256
    return mix(mix(a[j0 + i0], a[j0 + i1], u), mix(a[j1 + i0], a[j1 + i1], u), w)
  }
}

function gasMap() {
  const W = 768,
    H = 256,
    buf = new Uint8Array(W * H * 4)
  const noise = field(1127)
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const t = (j + 0.5) / H,
        u = i / W + t * 0.48
      const curl = noise(u, t * 4, 4) - 0.5
      const x = u + 0.04 * curl + 0.008 * noise(u, t * 8, 16)
      const y = t + 0.16 * t * curl + 0.04 * t * (noise(x, t * 10, 16) - 0.5)
      const turbulence =
        noise(x, 27 * y, 16) * 0.48 + noise(x, 65 * y, 32) * 0.33 + noise(x, 123 * y, 64) * 0.19
      const heat = pow(0.3 + noise(x, y * 5, 8) * 0.9, 2)
      const ring =
        0.09 +
        pow(0.5 + 0.5 * sin(188 * y + 3 * turbulence), 4) * 0.8 +
        pow(0.5 + 0.5 * sin(y * 92 + turbulence), 8) * 0.44
      const brightness = (ring + 0.43) * (0.025 + pow(turbulence, 3) * 6) * heat
      const m =
        (brightness * (0.9 - t * 0.55) +
          bell(t, 0.055, 0.023) * (0.28 + turbulence * 0.42) +
          bell(t, 0.19, 0.005) * 0.42) *
        s(0, 0.025, t) *
        s(1, 0.28, t)
      const o = 4 * (j * W + i)
      buf[o] = 255 * clamp(m)
      buf[o + 1] = 255 * clamp(m * (0.14 + 0.7 * pow(clamp(m), 0.73) + 0.22 * (1 - t)))
      buf[o + 2] = 255 * clamp(m * (0.055 + 0.39 * clamp(m) * clamp(m) + 0.08 * (1 - t)))
      buf[o + 3] = 255
    }
  const tex = new T.DataTexture(buf, W, H)
  tex.magFilter = T.LinearFilter
  tex.minFilter = T.LinearMipMapLinearFilter
  tex.generateMipmaps = true
  tex.wrapS = T.RepeatWrapping
  tex.needsUpdate = true
  return tex
}

export function create(h: Host) {
  return defineEffect({
    duration: h.duration,
    create() {
      const object = new T.Group()
      let seed = h.seed >>> 0
      const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
      const between = (a: number, b: number) => mix(a, b, rnd())
      const disposable = new Set<{ dispose(): void }>()
      function own<A extends { dispose(): void }>(a: A) {
        disposable.add(a)
        return a
      }
      function group(parent: T.Object3D = object) {
        const g = new T.Group()
        parent.add(g)
        return g
      }

      function basic(extra: T.MeshBasicMaterialParameters = {}) {
        return own(
          new T.MeshBasicMaterial({
            transparent: true,
            depthWrite: false,
            side: T.DoubleSide,
            blending: T.AdditiveBlending,
            fog: false,
            toneMapped: false,
            ...extra,
          }),
        )
      }
      function mesh<M extends T.Material>(g: T.BufferGeometry, m: M, p: T.Object3D = object, order = 0) {
        const e = new T.Mesh(own(g), m)
        p.add(e)
        e.renderOrder = order
        e.frustumCulled = false
        return e
      }
      // Polar grids are laid out on XY with local Z as the normal.
      function annulus(
        inner: number,
        outer: number,
        rows: number,
        N: number,
        fn?: (angle: number, t: number) => number[],
      ) {
        const pos = [],
          uv = [],
          colors = [],
          ix = []
        for (let j = 0; j <= rows; j++)
          for (let i = 0; i <= N; i++) {
            const t = j / rows,
              a = (i * tau) / N,
              r = mix(inner, outer, t)
            pos.push(r * cos(a), r * sin(a), 0)
            uv.push(i / N, t)
            if (fn) colors.push(...fn(a, t))
            const k = i + j * (N + 1)
            if (i < N && j < rows) ix.push(k, k + N + 1, k + 1, k + 1, k + N + 1, k + N + 2)
          }
        const g = new T.BufferGeometry()
        g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
        if (fn)
          g.setAttribute('color', new T.Float32BufferAttribute(colors, colors.length / (pos.length / 3)))
        g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
        g.setIndex(ix)
        return g
      }

      const gas = own(gasMap())
      const hole = group(),
        lens = group(hole),
        plane = group(lens)
      const horizon = own(new T.MeshBasicNodeMaterial({ fog: false, toneMapped: false }))
      const mu = abs(dot(normalView, positionViewDirection))
      horizon.colorNode = vec3(0.0003, 0.0001, 0.0005).add(vec3(7, 2.65, 0.85).mul(mu.mul(-9).exp()))
      mesh(new T.SphereGeometry(1, 96, 64), horizon, hole)

      // The faint absorbing band behind the photon ring separates it from bright terrain.
      const _shadow = mesh(
        annulus(0.85, 2.9, 14, 80, (_, t) => [0.018, 0.002, 0.028, 0.89 * pow(1 - t, 3)]),
        basic({ vertexColors: true, blending: T.NormalBlending }),
        lens,
        -6,
      )
      const haze = mesh(
        annulus(0.99, 4.1, 36, 96, (a, t) => {
          const b = 1 * exp(-t * 21) + 0.183 * pow(1 - t, 5) * (0.45 + pow(sin(a + 0.3), 2))
          return [b, b * 0.137, b * 0.035]
        }),
        basic({ vertexColors: true }),
        lens,
        -5,
      )
      const rim = mesh(
        annulus(0.994, 1.16, 24, 144, (a, t) => {
          const b =
            (5 * bell(t, 0.129, 0.13) + 1.78 * bell(t, 0.54, 0.066) + 0.3 * (1 - t)) *
            (0.72 + 0.27 * cos(a - 0.4))
          return [b, b * 0.61, b * 0.29]
        }),
        basic({ vertexColors: true }),
        lens,
      )
      const arc = mesh(
        annulus(1.047, 1.74, 12, 160, (a, _t) => {
          const a1 = 1.14 + 0.72 * sin(a) + 0.34 * cos(a)
          const k = a1 * (0.58 + 0.5 * pow(cos(a * 2 + 0.55), 2))
          return [k, k * (0.68 + 0.21 * sin(a)), k * 0.49]
        }),
        basic({ map: gas, vertexColors: true }),
        lens,
      )
      arc.scale.y = 1.038
      const disc = mesh(annulus(1.27, 4.65, 6, 160), basic({ map: gas }), plane, 1)
      const cloud = mesh(annulus(1.12, 3.5, 6, 160), basic({ map: gas }), plane, 2)
      cloud.position.z = 0.08
      cloud.rotation.x = 0.065
      const streak = mesh(
        annulus(1.04, 4.3, 8, 128, (a, t) => {
          const k = (0.038 + 0.24 * pow(0.5 + 0.5 * cos(4 * a + 4 * t), 3)) * pow(1 - t, 2)
          return [k, k * 0.15, 0.031 * (1 - t)]
        }),
        basic({ vertexColors: true }),
        plane,
        2,
      )

      // Gravity bends light around foreground cover. A reduced version of the photon arcs
      // is drawn only where the actual geometry fails the depth test.
      const bent = group(lens)
      const lensDisc = mesh(
        annulus(1.27, 4.6, 16, 144, (a, t) => {
          const x = cos(a) * (1.27 + t * 3.33)
          const k = sin(a) <= 0 ? 1 : s(0.94, 1.1, Math.abs(x))
          return [k, k, k]
        }),
        basic({ vertexColors: true, map: gas, depthFunc: T.GreaterDepth }),
        bent,
        3,
      )
      const lensRim = mesh(rim.geometry, basic({ vertexColors: true, depthFunc: T.GreaterDepth }), bent, 2)
      const lensArc = mesh(
        arc.geometry,
        basic({ vertexColors: true, map: gas, depthFunc: T.GreaterDepth }),
        bent,
        2,
      )
      lensArc.scale.copy(arc.scale)
      const lensGlow = mesh(haze.geometry, basic({ vertexColors: true, depthFunc: T.GreaterDepth }), bent, 1)
      const lensShade = mesh(
        new T.CircleGeometry(0.994, 96),
        basic({ color: 0x030005, blending: T.NormalBlending, depthTest: false }),
        bent,
        -2,
      )
      // All animated filaments, including the hand trails, share one streamed buffer.
      const row = new Uint8Array(128 * 4)
      for (let k = 0; k < 128; k++) {
        const q = Math.abs(k / 63.5 - 1)
        const a = bell(q, 0, 0.232),
          b = 0.46 * pow(1 - q, 2)
        row.set([255 * clamp(a + b), 255 * clamp(a + b * 0.47), 255 * clamp(a + b * 0.29), 255], 4 * k)
      }
      const thread = own(new T.DataTexture(row, 128, 1))
      thread.magFilter = T.LinearFilter
      thread.minFilter = T.LinearFilter
      thread.needsUpdate = true
      const hot = rgb(5.8, 3.2, 1.1),
        flame = rgb(3.7, 0.69, 0.145),
        lilac = rgb(1.34, 0.61, 2.9),
        ice = rgb(0.73, 2.6, 4.8),
        white = rgb(9, 6, 3.52)
      function strands(capacity: number, echo: number) {
        const g = new T.BufferGeometry()
        const pos = new T.BufferAttribute(new Float32Array(capacity * 6), 3).setUsage(T.DynamicDrawUsage)
        const col = new T.BufferAttribute(new Float32Array(capacity * 6), 3).setUsage(T.DynamicDrawUsage)
        const uv = new T.BufferAttribute(new Float32Array(capacity * 4), 2)
        const index = new T.BufferAttribute(new Uint16Array(capacity * 6), 1)
        for (let j = 0; j < capacity; j++) {
          uv.setXY(2 * j, 0, 0.5)
          uv.setXY(2 * j + 1, 1, 0.5)
          const i = j * 2
          index.setXYZ(j * 6, i, i + 1, i + 2)
          index.setXYZ(j * 6 + 3, i + 1, i + 3, i + 2)
        }
        g.setAttribute('position', pos)
        g.setAttribute('color', col)
        g.setAttribute('uv', uv)
        g.setIndex(index)
        const regular = mesh(g, basic({ vertexColors: true, map: thread }), object, 4)
        const dim = echo
          ? mesh(
              g,
              basic({ vertexColors: true, map: thread, depthFunc: T.GreaterDepth, opacity: echo }),
              object,
              -4,
            )
          : null
        let pts = 0,
          n = 0
        const view = v(),
          side = v()
        const path = Array.from({ length: 146 }, () => v())
        const width = new Float32Array(146),
          power = new Float32Array(146)
        function begin() {
          pts = 0
          n = 0
        }
        function run(count: number, color: T.Color, fn: (p: V, t: number, i: number) => void) {
          if (pts + count + 1 >= capacity) return
          for (let j = 0; j <= count; j++) fn(path[j], j / count, j)
          for (let j = 0; j <= count; j++) {
            const p = path[j]
            view.copy(h.camera.position).sub(p)
            side
              .subVectors(path[min(j + 1, count)], path[max(0, j - 1)])
              .cross(view)
              .normalize()
              .multiplyScalar(width[j])
            const b = power[j],
              i = pts * 2
            pos.setXYZ(i, p.x - side.x, p.y - side.y, p.z - side.z)
            pos.setXYZ(i + 1, p.x + side.x, p.y + side.y, p.z + side.z)
            col.setXYZ(i, color.r * b, color.g * b, color.b * b)
            col.setXYZ(i + 1, color.r * b, color.g * b, color.b * b)
            if (j < count) {
              const k = n * 6
              index.setXYZ(k, i, i + 1, i + 2)
              index.setXYZ(k + 3, i + 1, i + 3, i + 2)
              n++
            }
            pts++
          }
        }
        function set(i: number, r: number, w: number) {
          width[i] = r
          power[i] = w
        }
        function finish() {
          g.setDrawRange(0, n * 6)
          regular.visible = n > 0
          if (dim) dim.visible = n > 0
          if (n) {
            pos.clearUpdateRanges()
            pos.addUpdateRange(0, pts * 6)
            col.clearUpdateRanges()
            col.addUpdateRange(0, pts * 6)
            index.clearUpdateRanges()
            index.addUpdateRange(0, n * 6)
            pos.needsUpdate = col.needsUpdate = index.needsUpdate = true
          }
        }
        return { begin, finish, set, run }
      }
      const trail = strands(7900, 0.32)
      const sparks = Array.from({ length: 600 }, (_, i) => ({
        a: tau * rnd(),
        b: between(-1, 1),
        c: rnd(),
        p: rnd(),
        r: rnd(),
        f: rnd(),
        k: rnd(),
        color: i % 11 === 0 ? ice : i % 7 === 0 ? lilac : i % 5 === 0 ? white : i % 2 === 0 ? flame : hot,
      }))
      const handPath = (u: number) => {
        const f = h.at(u)
        return u < h.release
          ? (f.marks.holdPoint ?? f.bones.RightHand)
          : (f.marks.center ?? f.bones.RightHand)
      }
      const socket = handPath(0.695).clone()
      // Contact highlights spread on the water, followed by little capillary echoes.
      const pool = group(),
        pool2 = group()
      pool.rotation.x = pool2.rotation.x = -PI * 0.5
      const washShape = annulus(0, 1, 32, 96, (a, t) => {
        const k = pow(1 - t, 2) * (0.64 + 0.44 * cos(12 * a + t * 4) ** 4)
        return [k, k * 0.55, k * 0.44]
      })
      const ringShape = annulus(0.69, 1, 24, 100, (a, t) => {
        const k =
          (bell(t, 0.91, 0.035) +
            0.48 * bell(t, 0.82, 0.022) +
            0.24 * bell(t, 0.67, 0.045) +
            0.18 * t * s(1, 0.56, t)) *
          (0.49 + 0.23 * sin(3 * a + 2 * t) + 0.28 * cos(9 * a))
        return [k, k, k]
      })
      const sundial = mesh(washShape, basic({ vertexColors: true }), pool)
      const rings = Array.from({ length: 4 }, () => mesh(ringShape, basic({ vertexColors: true }), pool))
      const handWash = mesh(washShape, basic({ vertexColors: true }), pool2)
      const handRipple = mesh(ringShape, basic({ vertexColors: true }), pool2)
      const splash = mesh(annulus(0.35, 1, 3, 128), basic({ map: gas }), pool)
      // Faceted pieces of terrain lift from the surface. Obsidian faces and hot cracks are
      // shaded against the world-space position of the singularity.
      const rockGeo = own(new T.DodecahedronGeometry(1, 0))
      const verts = rockGeo.getAttribute('position')
      for (let j = 0; j < verts.count; j++) {
        const x = verts.getX(j),
          y = verts.getY(j),
          z = verts.getZ(j)
        const f = 1 + 0.23 * cos(x * 9 + y * 11 + z * 15)
        verts.setXYZ(j, f * x, f * y, f * z)
      }
      rockGeo.computeVertexNormals()
      const rockColors = []
      for (let j = 0; j < verts.count; j += 3) {
        const q = rnd()
        for (let k = 0; k < 3; k++)
          rockColors.push(
            q < 0.1 ? 0.36 : 0.07 * q,
            q < 0.1 ? 0.082 : 0.042 * q,
            q < 0.1 ? 0.03 : 0.044 * q + 0.02,
          )
      }
      rockGeo.setAttribute('color', new T.Float32BufferAttribute(rockColors, 3))
      const basalt = own(new T.MeshBasicMaterial({ vertexColors: true, fog: false }))
      const chunks = new T.InstancedMesh(rockGeo, basalt, 75)
      own(chunks)
      chunks.frustumCulled = false
      chunks.instanceMatrix.setUsage(T.DynamicDrawUsage)
      object.add(chunks)
      const rock = new T.Object3D()
      const xBasis = v(),
        yBasis = v(),
        zBasis = v(),
        diskQ = new T.Quaternion()
      // Shells of plasma form as the collapsing horizon closes. Separate propagation
      // speeds keep the shock front, heat wave and splash readable.
      const nova = group(),
        core = group(nova),
        explosion = group(nova)
      const flareGeo = annulus(0.001, 1, 32, 72, (_a, t) => {
        const k = pow(1 - t, 2) * (0.06 + 0.84 * exp(-4 * t) + 1.62 * exp(-22 * t))
        return [k, k * (0.63 + 0.33 * exp(-5 * t)), k * (0.47 + 0.53 * exp(-5 * t))]
      })
      const glow = mesh(flareGeo, basic({ vertexColors: true, depthTest: false }), core, 3)
      const hotDot = mesh(flareGeo, basic({ vertexColors: true, depthTest: false }), core, 3)
      const starGeo = annulus(0.001, 1, 24, 48, (a, t) => {
        const k = (0.2 + 3 * exp(-7 * t)) * pow(1 - t, 1.8) * pow(Math.abs(cos(a)), 1.48)
        return [k, k, k]
      })
      const beams = Array.from({ length: 5 }, () =>
        mesh(starGeo, basic({ vertexColors: true, depthTest: false }), core, 3),
      )
      const waveGeo = annulus(0.39, 1, 32, 132, (a, t) => {
        const rough = 0.36 + 0.27 * cos(5 * a + 2 * t) + 0.21 * sin(11 * a - t) + 0.08 * cos(27 * a)
        const k =
          (2.61 * bell(t, 0.916, 0.023) + 0.54 * bell(t, 0.805, 0.022) + 0.85 * pow(t, 3) * s(1, 0.87, t)) *
          max(0.03, rough)
        return [k, k * (0.46 + 0.39 * t), k * (0.48 + 0.44 * t)]
      })
      const shock = mesh(waveGeo, basic({ vertexColors: true, depthTest: false }), explosion, 4)
      const shock2 = mesh(annulus(0.55, 1, 8, 160), basic({ map: gas, depthTest: false }), explosion, 3)
      shock2.rotation.x = -0.82
      const wave = mesh(waveGeo, basic({ vertexColors: true }), pool, 2)
      const wake2 = mesh(ringShape, basic({ vertexColors: true }), pool, 2)
      const ignition = group()
      const castWave = mesh(waveGeo, basic({ vertexColors: true }), ignition)
      const vapor = mesh(flareGeo, basic({ vertexColors: true }), ignition)
      const sourcePulse = [samplePoint(0.7), samplePoint(0.83), samplePoint(1.06)]
      function samplePoint(time: number) {
        return handPath(time).clone()
      }
      const ripples = sourcePulse.map((point, _i) => {
        const g = mesh(ringShape, basic({ vertexColors: true }), object, 1)
        g.position.copy(point)
        g.lookAt(h.at(3.25).marks.center!)
        return g
      })
      const impact = mesh(waveGeo, basic({ vertexColors: true, depthTest: false }), lens, -2)
      const lower = mesh(flareGeo, basic({ vertexColors: true, depthTest: false }), lens, 2)
      lower.position.set(0.94, -0.13, 0.51)
      lower.scale.set(2.56, 0.18, 0.21)
      const node = mesh(flareGeo, basic({ vertexColors: true, depthTest: false }), lens, 2)
      node.position.set(-1.07, 0.16, 0)
      node.scale.set(1.04, 0.97, 0.51)
      const final = 5.32
      const target = h.at(3.25).marks.center!.clone()

      const focus = v(),
        eye = v()
      function update({ time: t }: Frame) {
        const sample = h.at(t)
        const hold = sample.marks.holdPoint ?? sample.bones.RightHand
        focus.copy(t < h.release ? hold : t >= final ? target : (sample.marks.center ?? target))
        eye.copy(h.camera.position).sub(focus)
        const charge = s(0.015, 0.59, t)
        const travel = s(0.69, 1.42, t)
        const grow = s(1.19, 2.06, t)
        const draw = s(1.9, 4.82, t)
        const crush = s(4.77, 5.305, t)
        const recoil = bell(t, 1.92, 0.19)
        const pulse = 1 + 0.028 * sin(t * 6.2)
        const radius =
          (0.285 * charge +
            0.83 * travel +
            1.73 * grow +
            0.87 * draw +
            0.5 * recoil +
            0.25 * bell(t, 4.73, 0.18)) *
          (1 - pow(crush, 1.2)) *
          pulse
        const speed = t * 1.48 + 2.2 * s(0, 0.68, t) + 2.05 * travel + 4.5 * draw + 3.8 * crush
        const light = 0.86 + 0.37 * recoil + 0.42 * bell(t, 0.7, 0.13) + 0.68 * crush + 0.11 * sin(9 * t)
        hole.visible = radius > 0.008
        hole.position.copy(focus)
        hole.scale.setScalar(max(0.001, radius))
        lens.lookAt(h.camera.position)
        const distortion = 1 / sqrt(1 - min(0.6, (radius / eye.length()) ** 2))
        rim.scale.setScalar(distortion)
        lens.rotateZ(0.166 + 0.119 * sin(t * 1.79) + 0.86 * (1 - travel) + 0.35 * crush)
        const pitch = 0.223 + 0.051 * sin(t * 1.27) + 0.16 * (1 - travel)
        plane.rotation.x = -PI / 2 + pitch

        disc.rotation.z = speed
        cloud.rotation.z = speed * 1.38
        streak.rotation.z = speed * 0.56
        arc.material.map!.offset.x = fract(-speed * 0.19)
        arc.material.color.setRGB(2.45 * light, 1.9 * light, 1.53 * light)
        disc.material.color.setRGB(3.34 * light, 1.99 * light, 1.46 * light)
        cloud.material.color.setRGB(1.18 * light, 0.53 * light, 0.43 * light)
        rim.material.opacity = light
        haze.material.opacity = light
        const refract = s(1.05, 1.58, t)
        bent.visible = refract > 0
        lensShade.material.opacity = 0.93 * refract
        lensDisc.rotation.x = plane.rotation.x
        lensDisc.material.color.copy(disc.material.color).multiplyScalar(0.57 * refract)
        lensRim.material.opacity = 0.6 * refract * light
        lensArc.material.color.copy(arc.material.color).multiplyScalar(0.68 * refract)
        lensGlow.material.opacity = 0.8 * refract * light
        trail.begin()
        const wind = s(0, 0.29, t) * s(1.09, 0.68, t)
        if (wind > 0.001) {
          const knot = t < h.release ? hold : socket
          // Two intertwined helices rise from each hand and spiral into the held void.
          for (let k = 0; k < 4; k++) {
            const hand = k < 2 ? sample.bones.LeftHand : sample.bones.RightHand
            trail.run(26, k % 2 === 0 ? hot : lilac, (p, u, i) => {
              const a = t * 12 + u * 4.8 + k * PI
              const taper = sin(PI * u)
              p.copy(hand).lerp(knot, u)
              p.x += 0.14 * cos(a) * taper
              p.z += 0.14 * sin(a) * taper
              p.y += (0.13 + 0.17 * sin(a)) * taper
              trail.set(i, 0.017 + 0.019 * taper, wind * (0.27 + 0.69 * taper))
            })
          }
          for (let k = 0; k < 90; k++) {
            const q = sparks[k],
              z = fract(t * (0.74 + q.k * 0.74) + q.p)
            trail.run(3, q.color, (p, u, i) => {
              const w = max(0, z - (1 - u) * (0.017 + 0.09 * q.r * q.r)),
                a = q.a - 3.1 * w * w
              const r = (1 - w) * (0.47 + 1.38 * q.c)
              p.set(cos(a) * r, q.b * (1 - w) * 1.47, sin(a) * r).add(knot)
              trail.set(i, (0.003 + 0.029 * q.f) * (0.1 + u), wind * sin(PI * z) * (0.25 + 1.4 * u))
            })
          }
          for (let k = 0; k < 4; k++) {
            trail.run(40, k === 0 ? lilac : flame, (p, u, i) => {
              const a = 3.14 * k + 3.85 * u - 5.8 * t
              const r = (1.15 - 0.19 * k) * (1 - u) + radius * 0.4
              p.set(cos(a) * r, r * (0.26 + 0.52 * cos(a + 0.7 * k)), sin(a) * r).add(knot)
              trail.set(i, 0.038 * sin(PI * u), wind * 0.7)
            })
          }
        }
        const launch = s(0.59, 0.76, t) * s(1.96, 1.22, t)
        if (launch > 0.001) {
          // Re-sample the actual flight for the wake, so the leading edge never slips.
          for (let k = 0; k < 6; k++) {
            const lead = min(1.54, t),
              tail = max(0.6, t - 0.6)
            const q = sparks[k]
            trail.run(42, k === 0 ? white : k % 2 === 0 ? lilac : flame, (p, u, i) => {
              const time = mix(tail, lead, u)
              const a = k * 2.4 + time * 14 - t * 5
              const r = (0.18 + q.c * 0.96) * (1 - u * 0.63) * s(0.62, 0.91, time)
              p.set(cos(a) * r, sin(a) * r, 0.36 * r * cos(a)).add(handPath(time))
              const e = sin(u * PI)
              trail.set(i, (0.016 + 0.106 * q.f) * e, launch * (k === 0 ? 0.69 : 0.82) * e)
            })
          }
          for (let k = 0; k < 68; k++) {
            const q = sparks[k]
            const time = t - 0.67 * q.p
            const power = launch * s(0.66, 0.88, time) * s(1.49, 1.12, time)
            if (power < 0.01) continue
            trail.run(3, q.color, (p, u, i) => {
              const r = (0.07 + q.p * 1.42) * q.f
              p.set(cos(q.a) * r, sin(q.a) * r + q.p * 0.77, 0.4 * r * cos(q.a)).add(
                handPath(time - 0.034 * (1 - u)),
              )
              trail.set(i, (0.02 + 0.037 * q.c) * u, power * (0.2 + u))
            })
          }
        }
        const arrivals = s(1.17, 1.85, t)
        const tide = arrivals * s(5.32, 4.99, t)
        const radiation = bell(t, final + 0.075, 0.14)
        const dusk = s(6.9, 5.47, t)
        const lift = arrivals * (1 - crush)
        const wake = (0.28 * wind + 0.29 * launch) * s(0.08, 0.34, t) * s(1.29, 0.87, t)
        pool2.visible = wake > 0
        pool2.position.copy(sample.hero)
        pool2.position.y = 0.058
        handWash.scale.setScalar(3.1)
        handWash.material.color.setRGB(0.7, 0.28, 0.15).multiplyScalar(wake)
        handRipple.scale.setScalar(0.32 + t * 2.55)
        handRipple.material.color.setRGB(2.42, 0.83, 0.47).multiplyScalar(wake)
        handRipple.rotation.z = -3 * t
        pool.visible = arrivals * dusk > 0
        pool.position.copy(focus)
        pool.position.y = 0.065
        pool.scale.setScalar(1)
        sundial.scale.setScalar(18 + 10 * s(5.28, 6.33, t))
        sundial.material.color
          .setRGB(0.63, 0.19, 0.11)
          .multiplyScalar(tide + 0.33 * dusk * arrivals + 2.6 * radiation)
        splash.scale.setScalar(8 + 0.97 * radius + 1.7 * sin(t * 2))
        splash.material.color.setRGB(0.78, 0.4, 0.64).multiplyScalar(tide)
        splash.rotation.z = speed
        rings.forEach((ring, i) => {
          const u = fract((t + 0.34 * i) * 0.63)
          ring.rotation.z = 1.6 * i + 1.15 * t
          ring.scale.setScalar(mix(15, 3, u))
          ring.material.color.setRGB(1.73, 0.59, 0.19).multiplyScalar(tide * sin(PI * u))
        })
        // Ionized debris spirals toward the rotating disk. The normal component of the
        // motion is damped as parcels collide and settle onto the equatorial plane.
        diskQ.multiplyQuaternions(lens.quaternion, plane.quaternion)
        xBasis.set(1, 0, 0).applyQuaternion(diskQ)
        yBasis.set(0, 1, 0).applyQuaternion(diskQ)
        zBasis.set(0, 0, 1).applyQuaternion(diskQ)
        const field = s(0.74, 1.42, t) * s(5.34, 5.12, t)
        if (field > 0) {
          for (let k = 0; k < 381; k++) {
            const q = sparks[k],
              tail = k < 27
            const cycle = (t - 1.25) * (0.24 + q.k * 0.35) + q.p
            const u = fract(cycle)
            const peak = sin(PI * u) * field
            const size = mix(0.49, 1, arrivals) * mix(1, 0.14, crush)
            const len = tail ? 0.07 + 0.076 * q.r : 0.006 + 0.024 * q.r
            const width = (tail ? 0.102 + 0.136 * q.k : 0.027 + 0.117 * q.f) * mix(0.51, 1, arrivals)
            const a0 = q.a + t * 0.31 + 1.5 * crush
            trail.run(tail ? 13 : 3, q.color, (p, w, i) => {
              const b = max(0, u - len * (1 - w))
              const a = a0 + b * b * 4.6
              const r = (1 - b ** 1.65) * (9 + 14 * q.c) + 1.95
              const z = (3.26 + 9 * q.f) * q.b * pow(1 - b, 1.1) + 0.38 * sin(q.a + 3 * b)
              p.copy(focus)
                .addScaledVector(xBasis, size * r * cos(a))
                .addScaledVector(yBasis, size * r * sin(a))
                .addScaledVector(zBasis, size * z)
              const gain = peak * (0.11 + 0.89 * w) * s(-0.48, 0.32, p.y)
              trail.set(i, width * (0.031 + 0.969 * w), gain * (tail ? 0.83 : 1.45))
            })
          }
          // Sheet-like arcs along the lips of the fast outer vortex.
          for (let k = 0; k < 9; k++) {
            const q = sparks[k + 70],
              f = fract(q.p + t * (0.27 + 0.22 * q.k))
            const z = q.b * 1.04 * (1 - f)
            const a = q.a + speed * 0.71
            const power = sin(f * PI) * field
            trail.run(52, k % 3 === 0 ? lilac : k % 3 === 1 ? hot : flame, (p, u, i) => {
              const r = radius * (4.96 - 0.9 * u - 1.85 * f + 0.6 * q.c)
              const az = a + u * (0.78 + q.r * 2.56) + f * 1.19
              const b = sin(u * PI)
              p.copy(focus)
                .addScaledVector(xBasis, r * cos(az))
                .addScaledVector(yBasis, r * sin(az))
                .addScaledVector(zBasis, z * radius + 0.33 * sin(u * tau))
              trail.set(i, radius * (0.037 + 0.039 * q.r) * b, b * power * (0.31 + q.f * 0.34))
            })
          }
        }
        chunks.visible = lift > 0.001
        if (chunks.visible) {
          for (let k = 0; k < 75; k++) {
            const q = sparks[398 + k],
              u = fract((t - 1.37) * (0.16 + q.f * 0.19) + q.p * 0.72)
            const z = 1 - (1 - u) * lift
            const r = (6 + 11 * q.r) * (1 - z ** 2) + radius * 0.31
            const a = q.a + z ** 2 * 3.72 + t * 0.48
            const y = 0.09 + (focus.y - 0.09) * s(0, 0.76, u) + q.b * sin(PI * u) * (4.7 + 4 * q.p)
            rock.position.set(focus.x + r * cos(a), mix(0, y, s(1.32, 2.45, t)), focus.z - r * sin(a))
            rock.rotation.set(q.b + t * q.f * 3, t * q.c * 1.95, t * 1.7 + q.a)
            const scale = lift * (0.105 + 0.48 * q.k ** 3) * sin(PI * u)
            rock.scale.set(0.69 * scale, 1.33 * scale, 0.91 * scale)
            rock.updateMatrix()
            chunks.setMatrixAt(k, rock.matrix)
          }
          chunks.instanceMatrix.needsUpdate = true
        }
        // Spiral spray reaching from the waterline to the horizon.
        if (tide > 0) {
          for (let k = 0; k < 126; k++) {
            const q = sparks[k + 407],
              beam = k < 9
            const u = fract(q.p + t * (0.44 + 0.52 * q.f))
            trail.run(beam ? 22 : 3, beam ? (k % 3 === 0 ? lilac : flame) : q.color, (p, w, i) => {
              const z = beam ? w : max(0, u - (1 - w) * 0.066 * q.c)
              const a = q.a + z * z * 2.7 + speed * 0.61
              const r = (4 + 8 * q.f) * pow(1 - z, 1.35) + radius * 0.74
              const y = mix(0.11, focus.y - 0.8, z ** 1.36)
              p.set(focus.x + cos(a) * r, y, focus.z - sin(a) * r)
              const k0 = beam ? sin(PI * w) * sin(u * PI) * 0.46 : w * sin(u * PI)
              trail.set(i, (beam ? 0.14 : 0.08) * (0.33 + 0.89 * k0), tide * k0)
            })
          }
        }
        const age = t - final
        const opening = s(-0.022, 0.029, age)
        const flash =
          opening *
          (0.73 * bell(age, 0.06, 0.135) + 0.56 * bell(age, 0.15, 0.44) + 0.09 * bell(age, 0.52, 0.38))
        const eject = opening * s(1.14, 0.19, age)
        const late = opening * s(1.58, 0.38, age)
        const pre = bell(age, -0.117, 0.111)
        const entry = bell(t, 1.736, 0.19)
        const snap = bell(t, 0.728, 0.071)
        const swell = opening * (1 - exp(-4 * max(0, age)))
        const glare = flash + 0.13 * pre + 0.13 * entry + 0.18 * snap
        nova.visible = glare > 0.003 || late > 0
        nova.position.copy(focus)
        nova.lookAt(h.camera.position)
        core.rotation.z = 0.116 + age * 0.13
        const size = s(1.05, 1.46, t) * 0.86 + 0.14
        glow.scale.setScalar((11.7 + 7 * swell) * size)
        glow.material.color.setRGB(3.81, 1.21, 0.78).multiplyScalar(glare)
        hotDot.scale.setScalar((4.14 - 2.38 * swell) * size)
        hotDot.material.color.setRGB(19, 14.6, 9.1).multiplyScalar(flash + pre * 0.14 + 0.18 * snap)
        for (let k = 0; k < beams.length; k++) {
          const beam = beams[k]
          const long = k === 0 || k === 1
          const extent = long ? (k === 0 ? 32 : 25) : 10 + 8 * sin(k * 7)
          beam.rotation.z = k === 0 ? 0 : k === 1 ? 1.69 : k * 1.215
          const width = k === 0 ? 0.98 : k === 1 ? 1.56 : 0.89
          beam.scale.set(
            size * extent * (0.37 + 0.76 * Math.min(1, glare * 1.4)),
            size * width * (0.38 + 0.74 * flash),
            1,
          )
          beam.material.color
            .setRGB(k === 1 ? 4.4 : 9, k === 1 ? 3.7 : 3.86, k === 1 ? 9 : 1.63)
            .multiplyScalar((long ? 1 : 0.69) * glare)
        }
        explosion.rotation.z = 0.15 + age * 0.3
        shock.rotation.x = -0.34 - age * 0.36
        shock.rotation.z = -age * 0.65
        shock.scale.setScalar(0.1 + swell * 19)
        shock.material.color.setRGB(1.58, 0.46, 0.21).multiplyScalar(eject)
        shock2.scale.setScalar(0.1 + swell * 23)
        shock2.rotation.z = 2.6 * age
        shock2.material.color.setRGB(0.8, 0.31, 0.77).multiplyScalar(eject)
        wave.scale.setScalar(0.2 + (1 - exp(-2.13 * max(0, age))) * 29)
        wave.rotation.z = age * 0.68
        wave.material.color.setRGB(2.55, 1.12, 0.31).multiplyScalar(late)
        wake2.scale.setScalar(0.1 + max(0, age) * 19.6)
        wake2.rotation.z = -age
        wake2.material.color.setRGB(1.9, 0.87, 0.39).multiplyScalar(late)
        // An initial contraction, followed by jets from the poles.
        if (t > 4.74 && age < 1.57) {
          const world = nova.quaternion
          const peak = bell(age, -0.154, 0.18)
          for (let k = 0; k < 114; k++) {
            const q = sparks[k],
              a = q.a
            if (peak > 0.01) {
              const progress = s(-0.63, -0.014, age - 0.12 * q.b)
              const r = (1 - progress) * (12 + 16 * q.c) + 0.15
              trail.run(5, q.color, (p, u, i) => {
                const x = r + (1 - u) * (1.1 + 4 * q.f)
                const b = a + (1 - u) * q.b * 0.28
                p.set(cos(b) * x, sin(b) * x, x * q.b).add(focus)
                trail.set(i, 0.11 * (0.05 + 0.95 * u), peak * (0.59 + q.r) * u)
              })
            }
          }
          if (opening > 0) {
            for (let k = 0; k < 19; k++) {
              const q = sparks[k + 124],
                sign = k % 2 === 0 ? 1 : -1
              const len = (6 + 19 * q.p) * (0.47 + swell)
              const power = eject * (0.21 + 0.66 * q.p)
              trail.run(23, k % 4 === 1 ? ice : k % 3 === 0 ? hot : lilac, (p, u, i) => {
                const z = u * len * sign
                const d = (0.115 + 0.52 * q.r) * (0.29 + u * 5)
                const a = u * 5 + age * 8 + q.a
                p.set(-z * 0.235 + d * cos(a), z, 0.35 * z + d * sin(a))
                  .applyQuaternion(world)
                  .add(focus)
                trail.set(i, (0.08 + 0.37 * q.k) * (1 - u), power * (1 - u) ** 2)
              })
            }
            for (let k = 0; k < 522; k++) {
              const q = sparks[k],
                line = k < 44
              const u = phase(0.095 * q.f, 0.53 + 1.1 * q.c, age)
              if (u <= 0 || u >= 1) continue
              const reach = (9 + q.p * 20) * (line ? 1.11 : 0.91)
              const dist = sqrt(1 - q.b * q.b)
              const tail = (line ? 0.31 : 0.036) * (0.22 + q.k)
              const power = opening * s(1, 0.26, u)
              trail.run(line ? 14 : 3, q.color, (p, w, i) => {
                const z = max(0, u - (1 - w) * tail)
                const r = reach * (1 - (1 - z) ** 2.3)
                const a = q.a + q.r * z * 0.41
                p.set(r * dist * cos(a), r * dist * sin(a), r * q.b)
                  .applyQuaternion(world)
                  .add(focus)
                p.y -= z * z * 7.2
                const profile = (0.06 + 0.94 * w) * s(0.02, 0.18, p.y)
                trail.set(i, profile * (0.038 + 0.18 * q.r * q.r), power * profile * (0.53 + q.f))
              })
            }
            for (let k = 0; k < 19; k++) {
              const q = sparks[200 + k]
              const z = phase(0, 0.76 + 0.54 * q.c, age)
              const scale = 3 + z * (7 + 18 * q.k)
              const a = q.a + z * 2.25
              trail.run(26, k % 3 === 0 ? lilac : flame, (p, u, i) => {
                const r = scale * (0.51 + 0.63 * u)
                const angle = a + 0.8 * u
                p.set(r * cos(angle), r * sin(angle) * 0.46, r * q.b + u * 1.91)
                  .applyQuaternion(world)
                  .add(focus)
                const k1 = sin(u * PI)
                trail.set(i, k1 * (0.14 + 0.34 * q.k), k1 * (1 - z) * opening * 0.36)
              })
            }
          }
        }
        const swellA = bell(t, 2.61, 0.29),
          swellB = bell(t, 3.95, 0.36)
        const feeding = swellA + swellB
        const flicker = 0.58 + 0.22 * sin(t * 12.4) + 0.19 * sin(t * 17)
        impact.visible = feeding > 0.01
        impact.scale.setScalar(
          t < 3.29 ? mix(4.6, 1.15, s(2.06, 2.85, t)) : mix(5.56, 1.17, s(3.28, 4.26, t)),
        )
        impact.rotation.x = t < 3.29 ? 0.37 : -0.53
        impact.rotation.z = speed
        impact.material.color.setRGB(0.64, 0.33, 0.96).multiplyScalar(feeding * 0.69)
        lower.material.color
          .setRGB(3.76, 1.22, 0.46)
          .multiplyScalar(0.52 * flicker + 0.79 * feeding + 0.75 * recoil)
        node.material.color
          .setRGB(0.7, 0.47, 1.63)
          .multiplyScalar(0.37 * flicker + 0.87 * feeding + 0.43 * recoil)
        if (t < 1.77) {
          ignition.position.copy(t < 0.7 ? hold : socket)
          ignition.lookAt(h.camera.position)
          castWave.scale.setScalar(0.05 + 1.47 * s(0.61, 1, t))
          castWave.material.color.setRGB(1.65, 0.7, 0.24).multiplyScalar(bell(t, 0.767, 0.14))
          vapor.scale.setScalar(0.47 + 0.27 * sin(t * 6))
          vapor.material.color.setRGB(1.47, 0.54, 0.17).multiplyScalar(0.53 * wind + 0.63 * snap)
          if (wind > 0.002) {
            for (let k = 0; k < 5; k++) {
              const a0 = k * 1.52 + t * 5
              const palm = k % 2 === 0 ? sample.bones.RightHand : sample.bones.LeftHand
              trail.run(32, k < 2 ? lilac : flame, (p, u, i) => {
                const a = a0 + u * (5.34 + 0.24 * k)
                const r = (0.38 + 0.102 * k) * sin(u * PI)
                p.copy(sample.hero).lerp(palm, u)
                p.y += 0.31 * sin(a) * r
                p.x += r * cos(a)
                p.z += r * sin(a)
                const shape = sin(PI * u)
                trail.set(i, 0.036 * shape, shape * wind * 0.34)
              })
            }
            for (let k = 0; k < 38; k++) {
              const q = sparks[k + 32],
                u = fract(t * 1.11 + q.p)
              trail.run(3, q.color, (p, z, i) => {
                const b = u + 0.086 * z
                const r = (1.25 - b) * q.k
                p.copy(sample.hero).lerp(hold, b)
                p.x += cos(q.a + 2.12 * b) * r
                p.z += sin(q.a + 2.12 * b) * r
                trail.set(i, 0.017 * (0.16 + z), wind * z * sin(PI * u))
              })
            }
          }
          ripples.forEach((wave, i) => {
            const k = phase([0.69, 0.81, 1.04][i], [1.27, 1.49, 1.77][i], t)
            wave.visible = k > 0 && k < 1
            wave.scale.setScalar((0.12 + s(0, 1, k)) * (1.42 + i * 0.98))
            wave.material.color.setRGB(1.23, 0.52, 0.91).multiplyScalar(0.65 * sin(PI * k))
          })
        } else {
          ripples.forEach(g => (g.visible = false))
          ignition.visible = false
        }
        if (feeding > 0.01 || recoil > 0.01) {
          const burst = feeding + 0.65 * recoil
          for (let k = 0; k < 43; k++) {
            const q = sparks[k + 355]
            const progress = fract(t * 0.88 + q.p)
            const arm = k < 15
            trail.run(arm ? 20 : 4, k % 2 === 0 ? lilac : hot, (p, u, i) => {
              const b = progress + (u - 1) * (arm ? 0.27 : 0.041)
              const a = q.a + b * b * 2.63 + t * 0.52
              const r = (1.35 + 1.74 * q.f - 0.96 * b) * radius
              const z = radius * (0.69 + q.c) * (1 - b) * 3 + 0.29
              p.copy(focus)
                .addScaledVector(zBasis, z)
                .addScaledVector(xBasis, r * cos(a))
                .addScaledVector(yBasis, r * sin(a))
              const w = sin(progress * PI) * u
              trail.set(i, 0.16 * w, burst * w * (arm ? 0.56 : 1.61))
            })
          }
        }
        trail.finish()
      }
      return {
        object,
        update,
        dispose() {
          disposable.forEach(e => e.dispose())
          disposable.clear()
        },
      }
    },
  })
}

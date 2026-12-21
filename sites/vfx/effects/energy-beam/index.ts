import type { Host, Frame } from '../../stage/player.ts'
import { defineEffect } from '@threert/vfx/webgpu'
import * as T from 'three/webgpu'
import { attribute, uv, uniform, vec3, positionWorld, cameraPosition } from 'three/tsl'

export const playback = 'player'
export const tint = [1, 0.52, 0.14]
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

// SUNSPEAR
const V = T.Vector3
type Point = T.Vector3
const up = new V(0, 1, 0)
const { sin, cos, sqrt, PI, min, max, pow, exp, abs } = Math
const TAU = PI * 2
const clamp = (x: number) => max(0, min(1, x))
const frac = (x: number) => x - Math.floor(x)
const smooth = (a: number, b: number, t: number) => {
  const f = clamp((t - a) / (b - a))
  return f * f * (3 - 2 * f)
}
const arc = (x: number) => max(0, sin(x * PI))
const rand = (x: number) => frac(32729.2 * sin(x * 375.83 + 27.731))
const white = new V(1.65, 1.21, 0.65),
  honey = new V(1.5, 0.69, 0.083),
  sun = new V(1.28, 0.32, 0.024)
const vermilion = new V(1, 0.082, 0.014),
  crimson = new V(1, 0.015, 0.068),
  lilac = new V(0.66, 0.11, 1)
const point = (o: Point, x: Point, a: number, y: Point, b: number) =>
  new V().copy(o).addScaledVector(x, a).addScaledVector(y, b)
const radial = (o: Point, x: Point, y: Point, r: number, a: number) => point(o, x, r * cos(a), y, r * sin(a))
const unit = (x: Point, y: Point, a: number) =>
  new V().copy(x).multiplyScalar(cos(a)).addScaledVector(y, sin(a))
const basis = (axis: Point) => {
  const side = new V().crossVectors(axis, up).normalize()
  return [side, new V().crossVectors(side, axis).normalize()]
}

// Pack the drawn strips, energy shell and soft lights into three streaming meshes.
function batch(group: T.Group, kind: 'fire' | 'soft' | 'ray', capacity: number) {
  const pos = new T.BufferAttribute(new Float32Array(capacity * 3), 3)
  const col = new T.BufferAttribute(new Float32Array(capacity * 3), 3)
  const uv0 = new T.BufferAttribute(new Float32Array(capacity * 2), 2)
  const index = new T.BufferAttribute(new Uint16Array(capacity * 4), 1)
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', pos)
  geo.setAttribute('flux', col)
  geo.setAttribute('uv', uv0)
  geo.setIndex(index)
  const attrs = [pos, col, uv0, index]
  for (const a of attrs) a.setUsage(T.DynamicDrawUsage)
  const mat = new T.MeshBasicNodeMaterial({
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide,
    fog: false,
  })
  mat.forceSinglePass = true
  const time = uniform(0)
  const tint = attribute('flux', 'vec3')
  mat.colorNode = tint
  if (kind === 'fire') {
    const edge = uv().x.abs()
    mat.opacityNode = edge.mul(edge).oneMinus().max(0)
  }
  if (kind === 'soft') {
    const d = uv().length().oneMinus().max(0)
    mat.opacityNode = d.mul(d).mul(d)
  }
  if (kind === 'ray') {
    // Winding textures in cylindrical coordinates, with a hot axial core.
    const u = uv().x,
      v = uv().y
    const a = v.mul(5).sub(u.mul(1.8)).add(time.mul(12))
    const b = v.mul(11).add(u.mul(0.63)).sub(time.mul(18))
    const f = a.add(b.sin().mul(0.65)).sin()
    const fine = v.mul(27).sub(u.mul(2.3)).add(time.mul(26)).add(f.mul(3)).sin()
    const lava = f.mul(0.55).add(fine.mul(0.25)).add(b.sin().mul(0.3))
    const facing = cameraPosition.sub(positionWorld).normalize().dot(tint.normalize()).abs()
    const streak = lava.abs().mul(3.6).oneMinus().max(0)
    const lens = facing.mul(1.32).sub(0.42).max(0)
    const pulse = u.mul(1.3).sub(time.mul(31)).sin().mul(0.13).add(0.98)
    const core = lens.pow(3).mul(1.53).mul(pulse)
    const rim = vec3(0.62, 0.012, 0.016).mul(lava.mul(0.3).add(0.69))
    const light = vec3(1, 0.63, 0.19)
      .mul(core)
      .add(rim)
      .add(vec3(1.5, 0.42, 0.03).mul(streak.pow(2)))
    mat.colorNode = light.mul(tint.length())
  }
  const mesh = new T.Mesh(geo, mat)
  mesh.frustumCulled = false
  group.add(mesh)
  let n = 0,
    j = 0
  return {
    begin(t: number) {
      n = 0
      j = 0
      time.value = t
    },
    vertex(p: Point, c: Point, k: number, u = 0, v = 0) {
      pos.setXYZ(n, p.x, p.y, p.z)
      col.setXYZ(n, c.x * k, c.y * k, c.z * k)
      uv0.setXY(n, u, v)
      return n++
    },
    quad(a: number, b: number, c: number, d: number) {
      index.setXYZ(j, a, b, c)
      index.setXYZ(j + 3, c, b, d)
      j += 6
    },
    end() {
      geo.setDrawRange(0, j)
      mesh.visible = j > 0
      if (!j) return
      for (const a of attrs) {
        a.clearUpdateRanges()
        a.addUpdateRange(0, a === index ? j : n * a.itemSize)
        a.needsUpdate = true
      }
    },
    dispose() {
      geo.dispose()
      mat.dispose()
    },
  }
}

export function create(h: Host) {
  return defineEffect({
    duration: h.duration,
    create() {
      const object = new T.Group(),
        draw = batch(object, 'fire', 22500),
        glow = batch(object, 'soft', 3000),
        beam = batch(object, 'ray', 4096)
      const eye = new V(),
        right = new V(),
        top = new V()
      const release = h.release,
        hit = release + 0.23,
        stop = 4.45
      const saved = h.at(stop).marks
      const endpoint = saved.contact?.clone() ?? new V(44, 1.6, -36)
      const startPos = saved.anchor?.clone() ?? new V(0.37, 3.3, -0.2)
      const direction = saved.axis?.clone() ?? new V(0.77, -0.03, -0.64)
      function spot(o: Point, x: Point, y: Point, w: number, d: number, c: Point, k: number) {
        if (k <= 0.0001 || w <= 0 || d <= 0) return
        const i = glow.vertex(point(o, x, -w, y, -d), c, k, -1, -1)
        glow.vertex(point(o, x, w, y, -d), c, k, 1, -1)
        glow.vertex(point(o, x, -w, y, d), c, k, -1, 1)
        glow.vertex(point(o, x, w, y, d), c, k, 1, 1)
        glow.quad(i, i + 1, i + 2, i + 3)
      }
      function mist(o: Point, r: number, c: Point, k: number) {
        spot(o, right, top, r, r, c, k)
      }
      function flare(o: Point, r: number, k: number) {
        mist(o, 4.9 * r, vermilion, k * 0.63)
        mist(o, 2 * r, sun, k * 1.5)
        mist(o, r, white, k * 6)
        spot(o, right, top, r * 5, r * 0.115, honey, k * 1.5)
        spot(o, right, top, r * 0.105, r * 2.35, white, k)
      }
      // Each path carries independent pressure, colour and thickness along its length.
      const delta = new V(),
        cross = new V(),
        toEye = new V(),
        before = new V(),
        after = new V()
      function strip(
        n: number,
        fn: (f: number, i: number) => Point,
        w: number | ((f: number) => number),
        c: Point,
        k: number | ((f: number) => number),
      ) {
        let cur = fn(0, 0),
          next = fn(1 / n, 1),
          last = cur
        for (let i = 0; i <= n; i++) {
          const f = i / n,
            width = typeof w === 'number' ? w : w(f),
            brightness = typeof k === 'number' ? k : k(f)
          delta.subVectors(next, last)
          cross.crossVectors(toEye.subVectors(eye, cur), delta).normalize()
          const thickness = max(width * 1.33, 0.00269 * toEye.length())
          const lum = (brightness * 1.5 * width) / thickness
          const a = draw.vertex(before.copy(cur).addScaledVector(cross, -thickness), c, lum, -1)
          draw.vertex(after.copy(cur).addScaledVector(cross, thickness), c, lum, 1)
          if (i) draw.quad(a - 2, a - 1, a, a + 1)
          last = cur
          cur = next
          if (i < n - 1) next = fn((i + 2) / n, i + 2)
        }
      }
      function ring(
        o: Point,
        x: Point,
        y: Point,
        r: number,
        w: number,
        c: Point,
        k: number,
        a = 0,
        len = TAU,
        taper = false,
      ) {
        strip(
          Math.ceil(9 * abs(len)),
          f => radial(o, x, y, r, a + len * f),
          taper ? f => w * arc(f) : w,
          c,
          k,
        )
      }
      function spark(p: Point, v: Point, l: number, w: number, c: Point, k: number) {
        if (k < 0.001) return
        cross.crossVectors(toEye.subVectors(eye, p), v).normalize()
        const a = draw.vertex(before.copy(p).addScaledVector(v, -l), c, k * 0.12)
        draw.vertex(before.copy(p).addScaledVector(cross, -w), c, k)
        draw.vertex(before.copy(p).addScaledVector(cross, w), c, k)
        draw.vertex(before.copy(p).addScaledVector(v, l * 0.45), c, k * 0.42)
        draw.quad(a, a + 1, a + 2, a + 3)
      }
      function star(p: Point, x: Point, y: Point, r: number, c: Point, k: number) {
        spark(p, x, r, r * 0.105, c, k)
        spark(p, y, r * 0.91, r * 0.09, c, k)
        mist(p, r * 0.98, c, k * 0.46)
      }
      const waterX = new V(1, 0, 0),
        waterZ = new V(0, 0, 1)
      function ripple(p: Point, r: number, k: number, t: number) {
        const o = new V(p.x, 0.047, p.z)
        for (let j = 0; j < 4; j++) {
          const a = j * PI * 0.5 + t * 0.46
          strip(
            19,
            f =>
              radial(
                o,
                waterX,
                waterZ,
                r * (1 + 0.012 * sin(27 * f + 3 * t) + 0.006 * sin(47 * f)),
                a + f * 1.49,
              ),
            f => r * 0.012 * arc(f),
            j % 2 ? sun : honey,
            k * 0.76,
          )
        }
        ring(o, waterX, waterZ, r * 0.94, r * 0.004, sun, k * 0.35)
      }

      // A rotating crown of cusps with an inner track of hammered gold.
      function crown(o: Point, x: Point, y: Point, r: number, k: number, angle: number, teeth: number) {
        ring(o, x, y, r, 0.008 * r, honey, k)
        ring(o, x, y, r * 0.936, 0.004 * r, sun, k * 0.86)
        for (let j = 0; j < teeth; j++) {
          const a = angle + (j * TAU) / teeth,
            step = TAU / teeth
          const peak = j % 2 === 0 ? 1 : 0.66
          const v = unit(x, y, a),
            tangent = unit(x, y, a + PI / 2)
          const tip = radial(o, x, y, r * (1 + 0.185 * peak), a)
          for (const sign of [-1, 1]) {
            strip(
              9,
              f =>
                radial(
                  o,
                  x,
                  y,
                  r * (1 + peak * (0.024 + 0.22 * pow(1 - f, 4))),
                  a + sign * step * (0.43 * f + 0.012),
                ),
              f => r * (0.003 + 0.015 * arc(f) * (1 - f)),
              honey,
              f => k * (0.68 + 1.64 * (1 - f)),
            )
            strip(
              6,
              f =>
                radial(o, x, y, r * (1 + 0.04 * arc(f) + peak * 0.37 * (1 - f)), a + sign * step * 0.064 * f),
              f => r * 0.011 * arc(f),
              sun,
              k * 1.8,
            )
          }
          spark(tip, v, r * 0.12, r * 0.037, white, k * 1.6)
          if (j % 2 === 0) star(tip, v, tangent, 0.168 * r, honey, k * 1.5)
          for (let m = 1; m < 6; m++) {
            const theta = a + (m * step) / 6
            const v2 = unit(x, y, theta)
            spark(radial(o, x, y, 0.896 * r, theta), v2, r * (m === 3 ? 0.083 : 0.045), r * 0.008, honey, k)
          }
        }
      }
      // Four asymmetrical hooked sun rays spin off the drive ring.
      function blades(o: Point, axis: Point, x: Point, y: Point, r: number, k: number, roll: number) {
        for (let j = 0; j < 4; j++) {
          const a = j * PI * 0.5 + roll
          const path = (u: number, edge: number) => {
            const angle = a + u * 0.74 + edge * arc(u) * 0.076
            const radius = r * (1.27 + u * u * 0.75 + 0.16 * sin(u * PI * 1.75) + edge * 0.06 * arc(u))
            return radial(o, x, y, radius, angle).addScaledVector(axis, r * (u * u * 1.82 - 0.46 * u))
          }
          strip(
            16,
            u => path(u, 0),
            u => 0.13 * r * arc(u),
            j % 2 ? crimson : vermilion,
            k * 0.98,
          )
          strip(
            24,
            u => path(u, 1),
            u => 0.032 * r * arc(u),
            honey,
            k * 1.45,
          )
          strip(
            24,
            u => path(u, -1.5),
            u => 0.017 * r * arc(u),
            j % 2 ? lilac : sun,
            k * 1.13,
          )
          mist(path(0.45, 0), r * 0.52, vermilion, k * 0.54)
          const tip = path(0.9, 0)
          spark(tip, tip.clone().sub(path(0.84, 0)).normalize(), r * 0.19, r * 0.027, honey, k * 1.7)
        }
      }
      function charge(t: number, o: Point, axis: Point, x: Point, y: Point) {
        const wind = smooth(0, 0.53, t),
          rise = smooth(0.25, 2.32, t),
          choke = smooth(2.26, 2.505, t),
          exit = smooth(2.54, 2.74, t)
        const live = wind * (1 - exit)
        if (live <= 0.0001) return
        const size =
          (0.24 + 0.33 * rise + 0.045 * sin(6 * t)) * (0.45 + 0.55 * wind) * (1 - 0.6 * choke + exit * 1.38)
        const roll = t * 1.75 + t * t * 0.76
        const pulse = 1 + 0.07 * sin(t * 18) + 0.041 * cos(t * 27)
        const core = (0.059 + 0.078 * rise) * (1 + 0.38 * choke) * pulse
        flare(o, core * 2.05, live * (1 + 0.61 * rise))
        mist(o, size * 3.4, crimson, live * 0.27)
        // A compact heliosphere and the turbulent outer limb.
        for (let j = 0; j < 4; j++) {
          const b = unit(x, y, j * PI * 0.25 + roll)
          const tilt = unit(unit(x, y, j * PI * 0.25 + roll + PI * 0.5), axis, 0.54 + 0.41 * sin(t * 3 + j))
          ring(o, b, tilt, core * (0.88 + 0.1 * j), core * 0.038, j % 2 ? sun : white, live * 2.4)
        }
        for (let j = 0; j < 3; j++) {
          const a = j * 2.094 + roll * 2.1
          strip(
            48,
            (f, i) => {
              const r =
                core *
                (1.15 +
                  0.28 * f +
                  0.18 * rand(i + Math.floor(21 * t) * 823 + j * 29) +
                  0.21 * sin(f * 10 + roll))
              return radial(o, x, y, r, a + f * 2.8)
            },
            f => core * 0.065 * arc(f),
            honey,
            live * 2.1,
          )
        }
        const pitch = 0.28 * sin(roll * 0.7)
        const y2 = unit(y, axis, pitch)
        crown(o, x, y2, size, live * (0.51 + 0.32 * rise), roll * 0.44, 8)
        // Oblique intersecting rings and a bright fireball on each orbit.
        for (let j = 0; j < 3; j++) {
          const u = unit(x, y, roll * 0.52 + (j * TAU) / 3)
          const v = unit(
            unit(x, y, roll * 0.52 + (j * TAU) / 3 + PI * 0.5),
            axis,
            0.86 + 0.17 * sin(t * 5 + j * 2),
          )
          const a = roll * 1.91 + j * 2.74
          const radius = size * (1.22 + j * 0.15)
          const tip = radial(o, u, v, radius, a)
          ring(o, u, v, radius, 0.0045 * size, honey, live * 0.92)
          ring(o, u, v, radius, 0.021 * size, j === 2 ? crimson : sun, live * 1.42, a, -4, true)
          ring(o, u, v, radius * 0.967, 0.01 * size, white, live * 1.5, a, -2.12, true)
          star(tip, u, v, size * 0.12, white, live * 2.8)
          mist(tip, size * 0.2, vermilion, live * 2.2)
        }
        // Lopsided currents coil inward. Each one tightens into a flash.
        for (let j = 0; j < 7; j++) {
          const phase = frac(t * (0.79 + 0.38 * rand(j + 1)) + j * 0.567)
          const theta = j * 2.395 + roll * 0.43 + phase
          const k = arc(phase) * live
          const radius = (0.95 + 0.44 * rand(j * 43)) * (1 - 0.61 * choke)
          const tail = (f: number) => {
            const u = 1 - phase + f * 0.6
            const r = 0.075 + radius * u * u * 0.67
            const a = theta - u * 2.99
            return radial(o, x, y, r, a).addScaledVector(axis, r * (rand(j + 76) - 0.5) * 1.8)
          }
          strip(
            30,
            tail,
            f => 0.018 * (1 + 0.57 * rise) * arc(pow(f, 0.55)),
            j % 3 ? vermilion : lilac,
            f => 1.67 * k * (1 - f),
          )
          strip(
            30,
            tail,
            f => 0.0067 * (1 - f),
            j % 3 ? honey : white,
            f => 2.1 * k * (1 - f),
          )
          const p = tail(0)
          mist(p, 0.163, j % 3 ? sun : lilac, k * 2.8)
          spark(p, tail(0).sub(tail(0.055)).normalize(), 0.063, 0.011, white, k * 2.36)
        }
        for (let j = 0; j < 105; j++) {
          const f = frac(t * (0.47 + rand(j * 71) * 0.94) + rand(j + 6))
          const a = j * 2.39 + roll * 0.2 + f * 0.56
          const l = 0.07 + pow(1 - f, 1.8) * (0.73 + 1.35 * rand(j + 197)) * (1 - 0.59 * choke)
          const p = radial(o, x, y, l, a).addScaledVector(axis, l * (rand(j + 112) - 0.5) * 1.32)
          const k = live * pow(arc(f), 0.69) * (0.57 + rise)
          const v = new V().subVectors(o, p).normalize()
          v.addScaledVector(unit(x, y, a + PI * 0.5), 0.49)
          spark(
            p,
            v,
            (0.015 + 0.113 * rand(j * 87)) * l,
            0.003 + 0.008 * rand(j + 8),
            j % 4 ? honey : white,
            k * 1.7,
          )
          if (j % 3 === 0) mist(p, 0.108, j % 2 ? vermilion : lilac, k * 0.82)
        }
      }

      function lance(t: number, o: Point, target: Point) {
        const elapsed = t - release
        const cut = smooth(stop, stop + 0.11, t)
        const firing = smooth(0, 0.07, elapsed) * (1 - cut)
        if (firing <= 0.0001) return
        const axis = new V().subVectors(target, o).normalize()
        const [x, y] = basis(axis)
        const len = target.distanceTo(o)
        const burst = exp(-((elapsed - 0.093) ** 2) / 0.012)
        const width =
          (0.315 + 0.074 * burst + 0.024 * cos(elapsed * 23) + 0.041 * smooth(3.9, 4.38, t)) * sqrt(firing)
        const at = (s: number) => o.clone().addScaledVector(axis, s)
        // The body is a continuous 3D plasma column with a flared throat and cap.
        const tube = (s: number) => {
          const neck = 0.26 + 0.74 * smooth(0, 1.37, s)
          return (
            width *
            neck *
            (1 +
              0.54 * exp(-((s - 1.65) ** 2) / 0.78) +
              0.44 * exp(-((len - s) ** 2) / 2.7) +
              0.05 * sin(s * 3.9 - 42 * t))
          )
        }
        const slices = min(132, Math.ceil(len * 4)),
          segments = 18
        const radialDirection = new V(),
          surface = new V()
        for (let i = 0; i <= slices; i++) {
          const s = (len * i) / slices
          const p = at(s),
            r = tube(s)
          const wind = t * 9 - 1.31 * s
          for (let j = 0; j <= segments; j++) {
            const a = (j * TAU) / segments,
              v = radialDirection.copy(x).multiplyScalar(cos(a)).addScaledVector(y, sin(a))
            const rr = r * (1 + sin(a * 3 + wind) * 0.076 + 0.043 * sin(a * 7 + wind * 3.2))
            const id = beam.vertex(surface.copy(p).addScaledVector(v, rr), v, firing, s, a)
            if (i && j) beam.quad(id - segments - 2, id - segments - 1, id - 1, id)
          }
        }
        const n = Math.ceil(len * 3)
        const line = (f: number) => at(f * len)
        for (let j = 0; j < 3; j++) {
          const c = [vermilion, honey, white][j],
            w = [1.17, 0.76, 0.48][j]
          strip(
            n,
            line,
            f => w * tube(f * len),
            c,
            f => firing * (0.58 + j * 0.47) * (0.88 + 0.18 * sin(5 * f * len - t * 46)),
          )
        }
        const step = 1.51
        for (let s = 0.6; s < len; s += step) {
          const p = at(s)
          mist(p, 1.85 + width * 1.2, crimson, firing * 0.28)
          mist(p, 1.11, vermilion, firing * 0.44)
          const floor = new V(p.x, 0.05, p.z)
          spot(floor, axis.clone().setY(0).normalize(), x, 3.8, 2.26, sun, 0.13 * firing)
        }
        // Crimson edges split off and return in two long braided loops.
        for (let j = 0; j < 5; j++) {
          const a = t * (j === 4 ? -6.5 : 9.5) + (j * TAU) / 4
          const r = j === 4 ? 1.41 : 0.92
          const contour = (f: number, offset = 0) => {
            const s = f * len
            const theta = a - s * (j === 4 ? -0.64 : 0.72) - 0.3 * sin(s * 0.63 - 7 * t)
            const radius =
              (r + 0.22 * sin(t * 11 - 0.79 * s + j * PI) + 0.15 * sin(s * 1.9 - 17 * t)) *
              (0.4 + 0.6 * smooth(0, 1.61, s)) *
              (0.47 + 0.53 * smooth(0, 2.2, len - s))
            return radial(at(s), x, y, (radius + offset) * sqrt(firing), theta)
          }
          const power = (f: number) => 0.5 + 0.47 * sin(f * len * 0.94 - t * 14 + j)
          const d = min(140, Math.ceil(len * 4.4))
          strip(
            d,
            f => contour(f),
            f => arc(f) ** 0.43 * (0.036 + 0.126 * power(f)) * firing,
            j === 4 ? lilac : j % 2 ? vermilion : crimson,
            f => firing * (0.41 + power(f)),
          )
          strip(
            d,
            f => contour(f, -0.068),
            f => arc(f) ** 0.35 * (0.006 + 0.023 * power(f)),
            j % 2 ? white : honey,
            f => 1.44 * firing * power(f),
          )
        }
        // Lightning darts from wave to wave along the outer skin.
        for (let j = 0; j < 8; j++) {
          const f = frac(j * 0.381 + t * 1.3)
          const s = f * len
          const l = min(len - s, 2.1 + rand(j + 5) * 5)
          const theta = j * 2.4 + t * 4
          const tick = Math.floor(t * 24) * 811 + j * 29
          const bolt = (u: number, i: number) => {
            const z = s + u * l
            const a = theta - 0.76 * u + 0.17 * sin(17 * u + t * 5) + 0.14 * rand(tick + i * 3)
            return radial(at(z), x, y, (0.53 + arc(u) * (0.46 + rand(tick + i) * 0.68)) * sqrt(firing), a)
          }
          strip(23, bolt, u => 0.064 * arc(u), crimson, firing * 0.61)
          strip(23, bolt, u => 0.021 * arc(u), j % 3 ? white : honey, firing * 1.62)
        }
        // Moving pressure fronts, thin leading edge and trailing fragments.
        for (let j = 0; j < 7; j++) {
          const s = (j + frac(t * 3.6)) * 6.5 + 1.4
          if (s >= len) continue
          const fade = smooth(0, 1.61, s - 1.4) * smooth(0, 2, len - s) * firing
          const r = (1.33 + 0.48 * sin(j * 4 + t * 4.4)) * sqrt(firing)
          for (let q = 0; q < 3; q++) {
            const a = j * 2.97 + t * 3 + (q * TAU) / 3
            const curve = (f: number) =>
              radial(at(s - 0.55 * pow(f * 2 - 1, 2)), x, y, r * (1 + 0.09 * arc(f)), a + f * 1.72)
            strip(13, curve, f => 0.048 * arc(f), j % 2 ? honey : vermilion, fade * 1.2)
          }
          ring(at(s + 0.15), x, y, r * 0.94, 0.013, sun, fade * 0.86)
        }
        for (let j = 0; j < 115; j++) {
          const u = frac((t * (24 + rand(j * 39) * 18) + rand(j * 3 + 7) * 47) / 45)
          const s = u * 45
          if (s > len) continue
          const a = j * 2.39 + t * 1.78
          const r = 0.45 + s * 0.02 + 1.27 * rand(j + 78)
          const p = radial(at(s), x, y, r, a)
          spark(
            p,
            axis,
            0.18 + 0.86 * rand(j + 41),
            0.011 + 0.022 * rand(j + 95),
            j % 3 ? honey : white,
            firing * smooth(0, 2, s) * 1.77,
          )
        }
        flare(o, 0.25 + burst * 0.3, firing * 1.3)
        const mouth = at(min(len, 1.55))
        const scale = sqrt(firing) * (1 + 0.05 * sin(t * 19) + burst * 0.49)
        crown(mouth, x, y, 1.11 * scale, firing * 0.92, t * 1.28, 8)
        flare(mouth, 0.5 * scale, firing * 0.93)
        blades(mouth, axis, x, y, scale, firing, t * 1.28)
        for (let j = 0; j < 3; j++) {
          const q = frac(elapsed * 2.8 + j / 3)
          const p = at(0.91 + q * 1.74)
          ring(p, x, y, scale * (0.45 + q * 1.3), 0.03 * scale, honey, arc(q) * firing * 0.94)
        }
        if (elapsed < 0.5) {
          const f = elapsed * 2,
            r = 0.3 + 3.7 * (1 - (1 - f) ** 2)
          const edge = at(1.13 + f * 3)
          ring(edge, x, y, r, 0.026 * (1 - f), white, firing * pow(1 - f, 1.3))
          for (let j = 0; j < 12; j++) {
            const a = (j * PI) / 6 + f * 0.55
            strip(
              13,
              u => radial(edge, x, y, r * (0.938 + 0.035 * u + 0.022 * sin(6 * u)), a + 0.48 * u),
              u => 0.105 * (1 - f) * arc(u),
              j % 3 ? vermilion : lilac,
              firing * (1 - f),
            )
            spark(
              radial(edge, x, y, r, a),
              unit(x, y, a),
              0.44,
              0.037,
              j % 3 ? honey : white,
              firing * (1 - f),
            )
          }
        }
        if (t < hit) flare(target, 1.4, firing * 1.64)
      }

      const hits = [hit, 3.1, 3.36, 3.705, 3.98, 4.25, stop].map((at, j) => {
        const rec = h.at(at).marks
        const p = rec.contact?.clone() ?? endpoint.clone()
        const a = rec.axis?.clone() ?? direction.clone()
        return {
          at,
          p,
          a,
          scale: j === 6 ? 1.64 : j === 5 ? 1.29 : j === 0 ? 1.15 : 0.87,
          seed: j * 1237 + 7,
        }
      })
      function contact(t: number, p: Point, axis: Point) {
        const k = smooth(hit - 0.015, hit + 0.044, t) * (1 - smooth(stop, stop + 0.39, t))
        if (k <= 0.001) return
        const [x, y] = basis(axis),
          r = (1.29 + 0.19 * sin(23 * t) + 0.07 * sin(t * 47)) * (1 + 0.69 * smooth(4.12, 4.45, t))
        flare(p, r * 1.4, k * 1.7)
        mist(p, r * 6.6, vermilion, k * 0.87)
        for (let j = 0; j < 13; j++) {
          const a = (TAU * j) / 13 + 0.22 * sin(t * 9 + j)
          const v = unit(x, y, a).addScaledVector(axis, 0.74 * sin(3.27 * j) - 0.26)
          const extent = r * (1.35 + 0.83 * sin(18 * t + j * 37) + rand(j * 84) * 1.71)
          const tip = p.clone().addScaledVector(v, extent)
          const mid = p.clone().lerp(tip, 0.32)
          strip(
            3,
            f => p.clone().lerp(tip, f),
            f => r * (0.166 + 0.093 * rand(j * 18)) * (1 - f) ** 2,
            j % 2 ? honey : sun,
            f => k * 1.82 * (1 - f),
          )
          mist(mid, r * 0.73, sun, k * 0.78)
        }
        for (let j = 0; j < 3; j++) {
          const a = j * 2.1 + t * 9
          strip(
            36,
            (f, i) =>
              radial(
                p,
                x,
                y,
                r * (1.31 + 0.16 * rand(j * 97 + i + Math.floor(t * 23) * 948) + 0.17 * cos(f * 13 - t * 8)),
                a + 2.14 * f,
              ),
            f => r * 0.067 * arc(f),
            j % 2 ? honey : white,
            k * 1.73,
          )
        }
        for (let j = 0; j < 8; j++) {
          const a = (j * PI) / 4 + t * 0.86
          const radialDir = unit(x, y, a)
          const extent = r * (2.41 + rand(j + 31) * 1.42 + 0.55 * sin(t * 14 + j * 3))
          const carve = (f: number) =>
            p
              .clone()
              .addScaledVector(radialDir, extent * f)
              .addScaledVector(axis, -f * f * r * 2.24)
          strip(
            11,
            carve,
            f => 0.114 * r * arc(sqrt(f)),
            j % 2 ? crimson : sun,
            f => k * 1.57 * (1 - f),
          )
          strip(11, carve, f => 0.038 * r * arc(sqrt(f)), honey, k * 1.38)
        }
        const water = new V(p.x, 0.066, p.z)
        spot(water, waterX, waterZ, 9, 9, sun, k * 0.96)
      }
      // Retain earlier points of impact while debris and secondary shocks dissipate.
      function eject(t: number, { at, p, a, scale, seed }: (typeof hits)[number]) {
        const d = t - at,
          last = at === stop
        if (d < 0 || d > 1.96) return
        const [x, y] = basis(a),
          s = scale
        const dissolve = 1 - smooth(0.42, last ? 1.92 : 1.19, d)
        const flash = exp(-d * 5)
        const impulse = smooth(0, 0.057, d)
        const blast = (1 - exp(-d * 4)) * s
        if (d < 0.82) {
          const shock = pow(1 - d / 0.82, 2)
          const r = 0.33 + 5.46 * blast
          const center = p.clone().addScaledVector(a, d * 1.72)
          ring(center, x, y, r, 0.044 * s, honey, shock * 1.7)
          ring(center, x, y, r * 0.942, 0.023 * s, vermilion, shock)
          for (let j = 0; j < 6; j++) {
            const angle = (j * TAU) / 6 + d * 1.3
            ring(center, x, y, r * 1.03, 0.12 * s, j % 3 ? sun : white, shock * 1.2, angle, 0.83, true)
          }
          flare(p, s * (1.32 + blast), flash * 1.22)
          mist(p, r * 1.76, crimson, shock * 0.44)
        }
        ripple(p, 0.64 + (1 - exp(-d * 2)) * 7.38 * s, dissolve * 0.78, t)
        if (d > 0.14) ripple(p, 0.44 + (1 - exp(-2 * (d - 0.14))) * 5.96 * s, dissolve * 0.56, t)
        if (dissolve <= 0.001) return
        // Long comet arcs and hot diamonds have ballistic vertical motion.
        for (let j = 0; j < 59; j++) {
          const id = seed + j * 71
          const angle = rand(id) * TAU
          const velocity = unit(x, y, angle).addScaledVector(a, rand(id + 434) * 2 - 1.21)
          velocity.y += 0.29
          const size = 0.43 + 0.74 * rand(id + 11)
          const speed = (1.34 + 3.52 * rand(id + 7)) * s
          const age = d / (0.64 + rand(id + 83) * 0.76)
          const life = clamp(1 - age * (last ? 0.67 : 1.11))
          if (life < 0.001) continue
          const trail = (f: number) => {
            const u = max(0, d - min(d, 0.06 + 0.13 * rand(id + 44)) * f)
            const r = speed * (1 - exp(-u * 3.4))
            const pos = p.clone().addScaledVector(velocity, r)
            pos.y += u * (2 + rand(id + 23) * 2.7) - 5.8 * u * u
            return pos
          }
          const q = trail(0)
          if (q.y <= 0) continue
          const color = j % 5 === 0 ? white : j % 3 ? honey : vermilion
          const hot = life * impulse * dissolve * (1.23 + 0.28 * sin(j * 4.32 + t * 28))
          if (j < 24) {
            strip(
              4,
              trail,
              f => 0.045 * s * size * (1 - f),
              j % 3 ? sun : crimson,
              f => 1.77 * hot * (1 - f),
            )
            if (j % 2 === 0) mist(q, 0.63 * s, sun, hot)
          }
          spark(
            q,
            q.clone().sub(trail(0.21)).normalize(),
            s * (0.21 + 0.63 * life) * size,
            0.079 * s * size,
            color,
            hot * 3,
          )
        }
      }

      // Feed the nozzle directly from the charge marker between the palms.
      function channel(t: number, o: Point, p: Point, axis: Point, x: Point, y: Point) {
        const d = t - release
        const k = smooth(0.035, 0.125, d) * (1 - smooth(stop, stop + 0.095, t))
        if (k <= 0.0001) return
        const focus = p.clone().addScaledVector(axis, 0.38)
        const vein = (u: number) => o.clone().lerp(focus, u)
        strip(8, vein, u => 0.041 + 0.054 * u, honey, k * 1.65)
        strip(8, vein, u => 0.021 + 0.04 * u, white, k * 1.71)
        flare(o, 0.169, k * 0.86)
        for (let j = 0; j < 4; j++) {
          const a = (j * PI) / 2 + t * 12
          strip(
            14,
            u => radial(vein(u), x, y, 0.056 + 0.129 * arc(u), a - u * 3.14),
            u => 0.016 * arc(u),
            j % 2 ? lilac : sun,
            k * 1.77,
          )
        }
        for (let j = 0; j < 4; j++) {
          const f = frac(d * 1.16 + j * 0.25)
          const angle = t * 3.2 + j * TAU * 0.25
          const swing = (u: number) => {
            const r = 0.12 + 0.89 * u
            return radial(p, x, y, r, angle - u * 0.91).addScaledVector(axis, 0.71 - 1.81 * u)
          }
          const blade = (u: number) => swing(1 - f + u * 0.63)
          strip(
            16,
            blade,
            u => 0.017 * arc(u),
            j % 2 ? vermilion : lilac,
            u => k * arc(f) * (1 - u),
          )
          const q = blade(0)
          spark(q, q.clone().sub(blade(0.1)).normalize(), 0.149, 0.02, honey, k * arc(f) * 2.17)
          mist(q, 0.213, vermilion, k * arc(f))
        }
      }
      // Residual heat and dust remain in the beam's wake after the hands pull back.
      function cinders(t: number) {
        const d = t - stop
        if (d < -0.23 || d >= 1.949) return
        const k = smooth(-0.23, 0.055, d) * (1 - smooth(0.16, 1.71, d))
        const [x, y] = basis(direction)
        const epoch = max(0, d)
        const v = 1 - exp(-3.6 * epoch)
        const origin = startPos.clone().addScaledVector(direction, 1.42)
        for (let j = 0; j < 156; j++) {
          const id = j * 157 + 331
          const s = rand(id) ** 2 * 27
          const phi = rand(id + 14) * TAU + epoch * 0.38
          const r = (0.45 + 0.69 * rand(id + 4)) * (0.87 + 1.49 * v)
          const p = radial(origin, x, y, r, phi).addScaledVector(direction, s + 2.3 * v)
          p.y += epoch * (0.17 + 1.5 * rand(id + 16)) - 1.12 * epoch * epoch
          const e = rand(id + 8)
          const lum = k * (0.76 + 0.36 * cos(7.8 * t + id)) * (1 - smooth(0.3 + e * 0.7, 1.38 + e * 0.51, d))
          const c = j % 5 === 0 ? lilac : j % 3 ? sun : honey
          const vel = direction
            .clone()
            .multiplyScalar(1.12 - v)
            .addScaledVector(up, (0.22 + rand(id + 16) * 1.5 - 2.24 * epoch) * 0.8)
            .normalize()
          spark(p, vel, 0.041 + 0.174 * e * (1 - 0.65 * v), 0.012 + e * 0.028, c, lum * 2.26)
          if (j % 3 === 0) mist(p, 0.245, c, lum * 0.98)
          if (j % 13 === 0) star(p, right, top, 0.14 * (0.64 + e), j % 2 ? white : lilac, lum * 1.85)
        }
        if (d < 0.82) {
          const fade = k * (1 - smooth(0.08, 0.82, d))
          for (let j = 0; j < 4; j++) {
            const a = stop * 1.28 + (j * PI) / 2 + v * 1.43
            const path = (u: number) => {
              const r = 1.27 + v * 1.7 + u * u * 0.86
              const p = radial(origin, x, y, r, a + u * (1.16 - 0.62 * v))
              return p.addScaledVector(direction, 1.7 * u * u + v * 3.9)
            }
            strip(27, path, u => 0.057 * arc(u), j % 2 ? crimson : sun, fade * 1.32)
            strip(27, path, u => 0.019 * arc(u), j % 2 ? honey : lilac, fade * 1.94)
            const p = path(0.81)
            mist(p, 0.52, j % 2 ? vermilion : lilac, fade * 1.66)
          }
          const center = origin.clone().addScaledVector(direction, 10 * v)
          flare(center, 0.57 + v * 0.16, fade * exp(-4 * epoch))
        }
      }

      function update({ time: t }: Frame) {
        draw.begin(t)
        beam.begin(t)
        glow.begin(t)
        eye.copy(h.camera.position)
        right.setFromMatrixColumn(h.camera.matrixWorld, 0).normalize()
        top.setFromMatrixColumn(h.camera.matrixWorld, 1).normalize()
        const rec = h.at(t),
          m = rec.marks
        const axis = m.axis?.clone().normalize() ?? direction
        const [x, y] = basis(axis)
        const solar = m.solar?.clone() ?? m.anchor?.clone() ?? startPos.clone()
        const o = m.anchor?.clone() ?? startPos.clone()
        charge(t, solar, axis, x, y)
        if (t >= release) {
          const u = clamp((t - release) / (hit - release))
          const p =
            t < hit
              ? o.clone().addScaledVector(axis, max(0.045, 27.15 * u))
              : (m.contact?.clone() ?? endpoint.clone())
          lance(t, o, p)
          channel(t, solar, o, axis, x, y)
          cinders(t)
          if (t > stop && t < stop + 1.25) {
            const age = t - stop
            const life = smooth(0, 0.08, age) * (1 - smooth(0.11, 1.24, age))
            for (const key of ['LeftHand', 'RightHand']) {
              const palm = rec.bones[key]
              if (!palm) continue
              mist(palm, 0.36, sun, life * 0.87)
              for (let j = 0; j < 9; j++) {
                const u = frac(age * 1.1 + j * 0.388)
                const p = radial(palm, x, y, 0.087 + u * 0.087, j * 2.39 + t * 3)
                p.y += u * 0.49
                spark(p, up, 0.056, 0.016, j % 3 ? honey : lilac, arc(u) * life * 1.62)
              }
            }
          }
          contact(t, p, axis)
          for (const event of hits) eject(t, event)
          const d = t - release
          const base = new V(rec.hero.x, 0.055, rec.hero.z)
          const light = smooth(0, 0.085, d) * (1 - smooth(stop, stop + 0.48, t))
          spot(base, waterX, waterZ, 5, 5, sun, light * 0.54)
          if (d < 1.41)
            ripple(base, 0.18 + 4.26 * (1 - exp(-2.18 * d)), 0.77 * (1 - smooth(0.15, 1.41, d)), t)
        }
        glow.end()
        draw.end()
        beam.end()
      }
      return {
        object,
        update,
        dispose() {
          draw.dispose()
          beam.dispose()
          glow.dispose()
        },
      }
    },
  })
}

import type { Host, Frame } from '../../stage/player.ts'
import * as T from 'three/webgpu'
import { defineEffect } from '@threert/vfx/webgpu'

export const playback = 'player'
export const tint = [1, 0.18, 0.077]
export const parameters = [
  {
    id: 'height',
    label: 'Hit height',
    value: 2.35,
    min: 0.35,
    max: 8.35,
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

// Sunbird. Distances are in world units, colors in linear HDR.
type V = T.Vector3
type RGB = readonly [number, number, number]
const white: RGB = [4.4, 3.65, 2.6],
  sun: RGB = [4.7, 2.25, 0.39],
  gold: RGB = [3.6, 0.72, 0.06]
const ember: RGB = [2.65, 0.11, 0.025],
  red: RGB = [1.04, 0.009, 0.044],
  violet: RGB = [0.45, 0.07, 0.96]
const wine: RGB = [0.16, 0.004, 0.032],
  soot: RGB = [0.028, 0.004, 0.03]
const { PI, sin, cos, sqrt, pow, floor } = Math,
  tau = PI * 2
const up = new T.Vector3(0, 1, 0)
const sat = (u: number) => Math.min(1, Math.max(0, u))
const fract = (v: number) => v - floor(v)
function smooth(a: number, b: number, v: number) {
  const k = sat((v - a) / (b - a))
  return k * k * (3 - 2 * k)
}
const bell = (u: number) => Math.max(0, 4 * u * (1 - u))

// One streaming indexed mesh per blend mode. Only the populated ranges are uploaded.
function batch(root: T.Group, order: number, size: number, map: T.Texture | null = null, additive = true) {
  const geo = new T.BufferGeometry()
  const pos = new T.BufferAttribute(new Float32Array(3 * size), 3).setUsage(T.DynamicDrawUsage)
  const col = new T.BufferAttribute(new Float32Array(4 * size), 4).setUsage(T.DynamicDrawUsage)
  const tex = new T.BufferAttribute(new Float32Array(2 * size), 2).setUsage(T.DynamicDrawUsage)
  const idx = new T.BufferAttribute(new Uint16Array(size * 6), 1).setUsage(T.DynamicDrawUsage)
  geo.setIndex(idx)
  geo.setAttribute('position', pos)
  geo.setAttribute('color', col)
  if (map) geo.setAttribute('uv', tex)
  const mat = new T.MeshBasicMaterial({
    vertexColors: true,
    map,
    fog: false,
    toneMapped: false,
    transparent: true,
    side: T.DoubleSide,
    depthWrite: false,
    forceSinglePass: true,
    blending: additive ? T.AdditiveBlending : T.NormalBlending,
  })
  const mesh = new T.Mesh(geo, mat)
  mesh.frustumCulled = false
  mesh.renderOrder = order
  root.add(mesh)
  let n = 0,
    m = 0
  return {
    reset() {
      n = m = 0
    },
    pt(v: V, c: RGB, k: number, u = 0, w = 0) {
      const j = n++
      pos.setXYZ(j, v.x, v.y, v.z)
      col.setXYZW(j, c[0], c[1], c[2], sat(k))
      if (map) tex.setXY(j, u, w)
      return j
    },
    quad(a: number, b: number, c: number, d: number) {
      idx.setX(m++, a)
      idx.setX(m++, b)
      idx.setX(m++, c)
      idx.setX(m++, c)
      idx.setX(m++, b)
      idx.setX(m++, d)
    },
    join(j: number, step = 2) {
      this.quad(j - step, j - step + 1, j, j + 1)
    },
    flush() {
      geo.setDrawRange(0, m)
      mesh.visible = m > 0
      if (!m) return
      for (const attr of [pos, col, idx, tex]) {
        if (attr === tex && !map) continue
        attr.clearUpdateRanges()
        attr.addUpdateRange(0, attr === idx ? m : n * attr.itemSize)
        attr.needsUpdate = true
      }
    },
    dispose() {
      geo.dispose()
      mat.dispose()
    },
  }
}

function falloff() {
  const size = 128,
    bytes = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    const r = Math.hypot((i % size) - 63.5, floor(i / size) - 63.5) / 63.5
    const a = pow(sat(1 - r), 2.1) / (1 + 11 * r * r)
    bytes.set([255, 255, 255, Math.round(255 * a)], 4 * i)
  }
  const map = new T.DataTexture(bytes, size, size)
  map.magFilter = T.LinearFilter
  map.minFilter = T.LinearFilter
  map.needsUpdate = true
  return map
}

export function create(h: Host) {
  return defineEffect({
    id: 'sunbird',
    duration: h.duration,
    create() {
      const object = new T.Group(),
        halo = falloff()
      const wash = batch(object, 30, 4096, halo),
        ink = batch(object, 31, 12000, null, false)
      const fire = batch(object, 32, 60000),
        glint = batch(object, 33, 4096, halo)
      const batches = [wash, ink, fire, glint]
      let seed = h.seed | 0
      const rand = Float32Array.from(
        { length: 8192 },
        () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 0) / 4294967296,
      )
      const R = (i: number) => rand[i & 8191]

      // Scratch vectors are reset each frame. All sampled coordinates stay immutable.
      const vectors: V[] = []
      let top = 0
      const vec = () => vectors[top++] ?? (vectors[top - 1] = new T.Vector3())
      const offset = (o: V, x: V, r: number) => vec().copy(o).addScaledVector(x, r)
      const polar = (x: V, y: V, a: number) => vec().copy(x).multiplyScalar(cos(a)).addScaledVector(y, sin(a))
      const cross = (a: V, b: V) => vec().crossVectors(a, b).normalize()
      const dir = (a: V, b: V) => vec().subVectors(b, a).normalize()
      const axis = new T.Vector3(),
        contact = new T.Vector3(),
        source = new T.Vector3()
      const right = new T.Vector3(),
        vertical = new T.Vector3(),
        eye = new T.Vector3(),
        view = new T.Vector3()

      function glow(c: V, r: number, color: RGB, gain: number, ry = r, front = false) {
        if (gain <= 0.002 || r <= 0) return
        const b = front ? glint : wash
        const base = b.pt(offset(c, right, -r).addScaledVector(vertical, -ry), color, gain, 0, 0)
        b.pt(offset(c, right, r).addScaledVector(vertical, -ry), color, gain, 1, 0)
        b.pt(offset(c, right, -r).addScaledVector(vertical, ry), color, gain, 0, 1)
        b.pt(offset(c, right, r).addScaledVector(vertical, ry), color, gain, 1, 1)
        b.quad(base, base + 1, base + 2, base + 3)
      }
      function spark(a: V, b: V, w: number, color: RGB, k: number, tail = 0.18) {
        if (k < 0.005 || w < 0.0001) return
        const n = cross(vec().subVectors(b, a), view)
        const m = vec().lerpVectors(a, b, 0.7)
        const i = fire.pt(a, color, k * tail)
        fire.pt(offset(m, n, -w), color, k)
        fire.pt(offset(m, n, w), color, k)
        fire.pt(b, color, k * 0.7)
        fire.quad(i, i + 1, i + 2, i + 3)
      }
      function star(c: V, r: number, k: number, rot: number) {
        const x = polar(right, vertical, rot),
          y = polar(right, vertical, rot + PI * 0.5)
        for (const v of [x, y]) {
          for (const s of [-1, 1]) spark(offset(c, v, r * s), c, r * 0.047, sun, k, 0)
        }
        glow(c, r * 0.72, gold, k, r * 0.72, true)
      }
      // Tapered 3D paths, including smooth colored edges down both sides.
      function stroke(
        n: number,
        width: number,
        color: RGB,
        gain: number,
        path: (u: number) => V,
        edge: RGB = color,
      ) {
        if (gain < 0.004 || width <= 0) return
        let a = path(0),
          b = path(1 / n),
          prev = a
        for (let j = 0; j <= n; j++) {
          const u = j / n
          const nrm = cross(vec().subVectors(b, prev), view)
          const w = width * pow(bell(u), 0.8)
          const m = fire.pt(offset(a, nrm, -w), edge, gain * 0.15)
          fire.pt(a, color, gain)
          fire.pt(offset(a, nrm, w), edge, gain * 0.15)
          if (j) {
            fire.join(m, 3)
            fire.join(m + 1, 3)
          }
          prev = a
          a = b
          if (j + 1 < n) b = path((j + 2) / n)
        }
      }
      function arc(
        o: V,
        x: V,
        y: V,
        r: number,
        w: number,
        a: number,
        sweep: number,
        c: RGB,
        k: number,
        tip = true,
      ) {
        if (k < 0.003) return
        const n = Math.max(5, Math.ceil(Math.abs(sweep) * 16))
        for (let j = 0; j <= n; j++) {
          const u = j / n,
            v = polar(x, y, a + sweep * u)
          const thick = w * (tip ? pow(bell(u), 0.72) : 1)
          const m = fire.pt(offset(o, v, r - thick), c, k)
          fire.pt(offset(o, v, r + thick), c, k)
          if (j) fire.join(m)
        }
      }
      // A white-hot center with a scalloped red and amber corona.
      function sunfire(o: V, r: number, t: number, k: number) {
        if (k < 0.003 || r < 0.001) return
        glow(o, r * 5.4, ember, k * 0.63)
        glow(o, r * 2.7, gold, k)
        for (let i = 0; i <= 64; i++) {
          const a = (tau * i) / 64,
            p = polar(right, vertical, a)
          const f = sin(7 * a - t * 13) * 0.065 + sin(11 * a + t * 9) * 0.09 + sin(18 * a + t * 25) * 0.034
          const m = fire.pt(o, white, k)
          fire.pt(offset(o, p, r * (0.69 + f * 0.5)), white, k)
          fire.pt(offset(o, p, r * (0.88 + f)), sun, k)
          fire.pt(offset(o, p, r * (1.06 + f)), ember, k * 0.87)
          fire.pt(offset(o, p, r * (1.38 + f * 2)), red, 0)
          if (i) for (let j = 0; j < 4; j++) fire.join(m + j, 5)
        }
        glow(o, r * 5.5, sun, k * 0.76, r * 0.24, true)
        glow(o, r * 2.7, white, k * 0.45, r * 0.16, true)
      }
      // Overlapping pinions, with a dark enamel spine separating each pair.
      function plume(
        o: V,
        x: V,
        y: V,
        z: V,
        angle: number,
        r: number,
        len: number,
        bend: number,
        wide: number,
        depth: number,
        k: number,
        t: number,
        cool = false,
      ) {
        if (k < 0.005) return
        const n = 20
        for (let i = 0; i <= n; i++) {
          const u = i / n,
            q = bell(u)
          const a =
            angle +
            bend * u +
            0.049 * sin(8 * u + t * 7 + angle) * q +
            0.022 * sin(14 * u - t * 6 + angle) * u
          const v = polar(x, y, a),
            s = polar(x, y, a + PI / 2)
          const p = offset(o, v, r + len * (1.2 - 0.2 * u) * u).addScaledVector(z, depth * u * u)
          const w = wide * pow(q, 0.93) * (1.3 - 0.7 * u) * (1 + 0.14 * sin(15 * u + t * 8 + angle))
          const fade = k * (1 - 0.65 * u)
          const j = ink.pt(offset(p, s, -w * 1.65), soot, k * 0.86)
          ink.pt(offset(p, s, w * 1.5), wine, k * 0.93)
          if (i) ink.join(j)
          const m = fire.pt(offset(p, s, -1.43 * w), cool ? violet : red, fade * 0.1)
          fire.pt(offset(p, s, -w), cool ? violet : red, fade * 0.87)
          fire.pt(offset(p, s, w * 0.45), cool ? red : ember, fade * 0.28)
          fire.pt(offset(p, s, w * 0.89), u < 0.35 ? white : sun, k)
          fire.pt(offset(p, s, w * 1.26), gold, k * 0.4)
          fire.pt(offset(p, s, w * 1.66), red, 0)
          if (i) for (let j = 0; j < 5; j++) fire.join(m + j, 6)
        }
      }

      function update({ time: t }: Frame) {
        top = 0
        for (const b of batches) b.reset()
        const sample = h.at(t),
          marks = sample.marks,
          dt = t - h.release,
          hit = t - 2.78
        const shot = dt >= 0,
          end = t - 4.45
        const launch = smooth(-0.04, 0.09, dt),
          charge = smooth(0.04, 2.37, t)
        const bloom = smooth(0, 0.065, dt) * smooth(0.61, 0.09, dt)
        const pulse = 0.5 + 0.5 * sin(t * 31)
        const suck = smooth(0.04, 0.48, t) * smooth(0.05, -0.15, dt)
        const hold = smooth(0.06, 0.48, t) * smooth(0.28, -0.02, end)
        const ray = smooth(0, 0.055, dt) * smooth(0.19, 0.045, end)
        const corona = smooth(0.27, 0.92, t) * smooth(0.26, -0.02, end)
        const pinch = 1 - 0.55 * smooth(-0.25, -0.025, dt) * (1 - launch)
        const intensity = hold * (0.55 + 0.45 * charge)
        h.camera.getWorldPosition(eye)
        h.camera.getWorldDirection(view)
        right.setFromMatrixColumn(h.camera.matrixWorld, 0).normalize()
        vertical.setFromMatrixColumn(h.camera.matrixWorld, 1).normalize()
        if (marks.axis) axis.copy(marks.axis).normalize()
        if (marks.solar) source.copy(marks.solar)
        if (marks.anchor && shot) source.lerp(marks.anchor, launch)
        if (marks.contact) contact.copy(marks.contact)
        else if (hit < 0) contact.copy(source).addScaledVector(axis, 27.6)
        const x = cross(up, axis),
          y = cross(axis, x)
        const center = offset(source, axis, launch * (0.47 + 0.2 * bloom))
        const radius =
          (0.072 + 0.131 * charge + 0.076 * launch + 0.081 * bloom) * pinch * (1 + 0.044 * sin(25 * t))
        const base =
          (0.24 + 0.23 * charge + 0.315 * launch + 0.15 * bloom) *
          pinch *
          (1 + 0.74 * smooth(-0.01, 0.34, end))
        const twist = t * 0.6 + 0.8 * charge + launch * 0.62 + Math.max(0, dt) * 1.38

        // First glints stay on the fingers, then four winding paths feed the sun.
        if (suck > 0) {
          for (const bone of [sample.bones.LeftHand, sample.bones.RightHand]) {
            glow(bone, 0.35, ember, suck * 0.8)
            sunfire(bone, 0.044 * (1 - 0.55 * charge), t, suck * 0.72)
          }
          for (let i = 0; i < 4; i++) {
            const a = (i * tau) / 4 + twist * 1.48 + sin(i * 2.4 + t * 3) * 0.14
            const lx = polar(x, y, a)
            const ly = vec()
              .copy(axis)
              .multiplyScalar(i % 2 ? 0.8 : -0.75)
              .addScaledVector(polar(x, y, a + PI / 2), 0.8)
              .normalize()
            const feed = (u: number, k = 0) => {
              const v = polar(
                lx,
                ly,
                u * 4.8 +
                  t * 0.75 +
                  k +
                  0.092 * sin(u * 14 + t * 4 + i) +
                  0.027 * cos(u * 39 + t * 14 + i * 9),
              )
              return offset(
                center,
                v,
                (0.15 + 1.92 * u * u) * (1 + 0.28 * sin(i + t * 3)) * pinch,
              ).addScaledVector(axis, 0.31 * u)
            }
            stroke(70, 0.016 + 0.017 * charge, i % 2 ? gold : sun, suck * 0.84, u => feed(u), ember)
            stroke(
              65,
              0.012,
              i % 2 ? red : violet,
              suck * 0.73,
              u => feed(u, 0.094 + 0.07 * sin(u * 16 + i + t)),
              red,
            )
            stroke(60, 0.072 + 0.043 * charge, red, suck * 0.35, u => feed(u, 0.026), red)
            for (let j = 0; j < 4; j++) {
              const q = fract(0.47 * t + t * t * 0.105 + 0.25 * j + 0.17 * i)
              const k = suck * bell(q)
              stroke(16, 0.034, sun, k, u => feed(1 - q + u * 0.19, -0.04), red)
              glow(feed(1 - q, -0.04), 0.22, ember, k * 0.74)
            }
            const f = fract(t * 1.35 + i * 0.25)
            star(feed(1 - f), 0.092, suck * bell(f), t * 0.89)
          }
          for (let i = 0; i < 116; i++) {
            const u = 1 - fract(t * (0.55 + 0.76 * R(i)) + R(129 + i))
            const a = i * 2.4 + twist + u * 1.56
            const h = R(i + 302) * 2 - 1
            const v = polar(x, y, a)
              .multiplyScalar(sqrt(1 - h * h))
              .addScaledVector(axis, h)
            const r = 0.1 + pow(u, 1.6) * (1.2 + 1.5 * R(i + 614)) * pinch
            const pos = offset(center, v, r)
            const k = bell(u) * suck
            spark(
              offset(pos, v, 0.029 + 0.22 * R(i + 221) * u),
              pos,
              0.005 + 0.012 * R(436 + i),
              i % 3 ? sun : red,
              k,
              0.01,
            )
            if (i % 4 === 0) glow(pos, 0.13, gold, k * 0.49)
            if (i % 13 === 0) star(pos, 0.075, k, t + i)
          }
        }
        if (corona > 0) {
          const frame = offset(center, axis, base * (0.06 + launch * 0.41))
          for (let i = 0; i < 6; i++) {
            const a = twist + (i * tau) / 6,
              scale = 1 + 0.06 * sin(8 * t + i * 1.9)
            const l = base * (0.86 + 0.24 * charge + 0.34 * bloom) * scale * (i % 2 ? 0.82 : 1.08)
            plume(
              frame,
              x,
              y,
              axis,
              a,
              0.7 * base,
              l,
              0.81,
              0.21 * base,
              -0.56 * l,
              corona * 0.95,
              t,
              i % 2 === 1,
            )
            plume(
              frame,
              x,
              y,
              axis,
              a + 0.35,
              0.94 * base,
              l * 0.81,
              0.62,
              0.074 * base,
              -0.42 * l,
              corona * 0.86,
              t,
            )
            arc(frame, x, y, base * 1.09, 0.018 * base, a + 0.18, 0.86, gold, corona)
            arc(frame, x, y, base * 1.68, 0.014 * base, a + 0.47, 0.68, ember, corona * 0.95)
            arc(frame, x, y, base * 1.73, 0.008 * base, a + 0.59, 0.67, sun, corona * 0.8)
            const p = offset(frame, polar(x, y, a + 0.23), base * 1.08)
            star(p, base * 0.163, corona * 0.92, t * 0.79)
          }
          arc(frame, x, y, base * 0.8, base * 0.014, 0, tau, sun, corona, false)
          arc(frame, x, y, base * 0.87, base * 0.008, 0, tau, ember, corona, false)
          for (let i = 0; i < 3; i++) {
            const a = (i * tau) / 3 - t * 2
            const q = vec()
              .copy(y)
              .addScaledVector(axis, 0.73 * sin(a * 1.5))
              .normalize()
            arc(center, x, q, 0.59 * base, 0.026 * base, a, 1.81, sun, corona)
            arc(center, x, q, 0.64 * base, 0.013 * base, a + 0.19, 1.58, red, corona)
          }
        }
        sunfire(center, radius, t, hold)
        glow(center, 0.75 + charge * 1.12, red, intensity * 0.54)
        if (suck > 0) {
          const glimmer = suck * (0.13 + 0.43 * charge) * (0.84 + 0.16 * cos(11 * t))
          glow(center, 0.056, sun, glimmer, 0.63, true)
          glow(center, 0.96, gold, glimmer, 0.044, true)
        }
        if (bloom > 0 || (dt > -0.12 && dt < 0.03)) {
          const flash = smooth(-0.12, -0.02, dt) * smooth(0.31, 0.04, dt)
          glow(center, 3.6, white, flash, 0.064, true)
          glow(center, 0.058, gold, flash, 3.6, true)
          glow(center, 2.2, gold, flash * 0.74, 0.89, true)
        }

        // The front advances at 120 m/s until it catches the tracked collision.
        // The first part of the column stays aligned with the palms, even when
        // the environmental collision sample jumps to another piece of debris.
        const length = Math.max(1, contact.distanceTo(source))
        const delta = vec().subVectors(contact, source).addScaledVector(axis, -length)
        const head = Math.min(length, Math.max(0.001, dt * 120))
        const tail = smooth(-0.035, 0.195, end) * length
        const line = (d: number) => offset(source, axis, d).addScaledVector(delta, smooth(0.1, 1, d / length))
        const rAt = (d: number) =>
          0.075 + 0.24 * smooth(0.08, 1.2, d) + 0.41 * smooth(1, 9, d) + 0.38 * smooth(4, 34, d)
        if (shot && ray > 0 && tail + 0.002 < head) {
          // Fire lance. Its shell has a traveling ridge, a fine rolling edge and
          // interleaved helical filaments flowing down the shaft.
          const sides = 12,
            segments = Math.ceil(head * 3.5) + 24
          const facing = cross(axis, dir(source, eye))
          const nozzle = sample.bones.RightHand
          if (tail < 0.05) {
            stroke(6, 0.092, white, ray, u => vec().lerpVectors(nozzle, line(0.96), u), gold)
            stroke(6, 0.066, sun, ray, u => vec().lerpVectors(sample.bones.LeftHand, line(0.94), u), ember)
            glow(source, 0.57, ember, ray)
          }
          for (let i = 0; i <= segments; i++) {
            const u = i / segments,
              d = tail + (head - tail) * u
            const c = line(d)
            const wave = pow(0.5 + 0.5 * cos(d * 0.55 - dt * 17), 5)
            const w =
              rAt(d) * (0.89 + 0.086 * sin(d * 4 - dt * 33) + 0.075 * cos(d * 7.3 - dt * 54) + 0.38 * wave)
            const k = ray * smooth(0.0, 0.3, d - tail)
            for (let j = 0; j <= sides; j++) {
              const a = (j * tau) / sides
              const f = sin(a * 3 + d * 1.8 - dt * 41) + 0.64 * sin(a * 4 - d * 5.2 + dt * 54)
              const p = offset(c, polar(x, y, a), w * (0.46 + 0.081 * f))
              const m = fire.pt(p, f > 1 ? gold : white, k * (0.32 + 0.05 * f))
              // Rows alternate with the ten outer rim vertices.
              if (i && j) fire.join(m - 1, sides + 1 + 10)
            }
            for (const s of [-1, 1]) {
              const q = w * s * (1.01 + 0.1 * sin(s * 13 + d * 3.6 - dt * 34))
              const m = fire.pt(c, sun, k * 0.62)
              fire.pt(offset(c, facing, 0.58 * q), gold, k * 0.77)
              fire.pt(offset(c, facing, 0.93 * q), ember, k * 0.69)
              fire.pt(offset(c, facing, 1.42 * q), red, k * 0.33)
              fire.pt(offset(c, facing, 2.47 * q), red, 0)
              if (i) for (let j = 0; j < 4; j++) fire.join(m + j, sides + 1 + 10)
            }
          }
          for (let j = 0; j < 3; j++) {
            // Large counter-curving streamers around the beam.
            const helix = (u: number, da: number) => {
              const d = tail + (head - tail) * u
              const a = (j * tau) / 3 + da + d * 0.73 - dt * 10.6 + 0.21 * sin(d * 1.26 - dt * 18)
              const r =
                rAt(d) * (1.58 + 0.61 * cos(d * 1.48 - dt * 20 + j) + 0.06 * sin(d * 10 + t * 41) + da * 0.94)
              return offset(line(d), polar(x, y, a), r)
            }
            stroke(segments, 0.17, j === 1 ? ember : gold, ray * 0.9, u => helix(u, 0), red)
            stroke(segments, 0.063, j === 1 ? violet : sun, ray * 0.69, u => helix(u, 0.35), red)
          }

          for (let j = 0; j < 42; j++) {
            const d0 = fract(R(96 + j) + dt * (0.42 + 0.36 * R(j + 555))) * 63
            const len = 0.78 + R(j + 119) * 5.1
            if (d0 > head + len || d0 < tail) continue
            const a0 = j * 2.4 + dt * 3.1
            const r0 = 1.1 + R(340 + j) * 1.56
            const slash = (u: number) => {
              const d = Math.max(tail, d0 - len + len * u)
              const a = a0 - u * 0.8 + sin(7 * u + j) * 0.1
              const r = rAt(d) * (r0 + 0.25 * sin(u * 9 + j + t * 19) + 0.16 * cos(31 * u + j + t * 24))
              return offset(line(d), polar(x, y, a), r)
            }
            stroke(
              24,
              0.032 + 0.088 * R(j + 990),
              j % 3 ? sun : violet,
              ray * smooth(head + len, head, d0),
              slash,
              ember,
            )
          }
          for (let i = 0; i < 172; i++) {
            const d = fract(R(1331 + i) + dt * (0.29 + 0.6 * R(1602 + i))) * 63
            if (d > head || d < tail) continue
            const a = i * 2.4 + dt * 2.2
            const radius = (0.94 + 3.25 * R(2000 + i)) * rAt(d)
            const e = offset(line(d), polar(x, y, a), radius)
            const l = 0.08 + R(809 + i) ** 2 * 1.94
            const start = offset(e, axis, -l).addScaledVector(polar(x, y, a + PI / 2), l * 0.11)
            const k = ray * bell(fract(i * 0.53 + t * 2.6))
            spark(start, e, 0.013 + 0.036 * R(i + 1790), i % 5 ? (i % 2 ? sun : gold) : violet, k, 0)
            if (i % 7 === 0) glow(e, 0.27, ember, k)
          }
          // Traveling pressure fronts.
          for (let j = 0; j < 4; j++) {
            const d = fract(dt * 0.72 - j * 0.25) * 54
            if (d > head || d < tail) continue
            const o = line(d),
              r = rAt(d) * (1.28 + 1.67 * smooth(0, 5, d))
            const k = ray * smooth(0, 2, d - tail) * smooth(21, 5, d)
            for (let l = 0; l < 3; l++) {
              const a = twist * 2 + (l * tau) / 3
              arc(o, x, y, r, 0.041 * r, a, 1.85, sun, k * 0.88)
              arc(offset(o, axis, -r * 0.18), x, y, r * 1.06, 0.017 * r, a + 0.45, 1.4, ember, k)
            }
          }
          if (hit < 0) {
            sunfire(line(head), rAt(head) * 1.77, t, ray)
            for (let i = 0; i < 7; i++) {
              const a = (i * tau) / 7 + t * 5
              plume(line(head), x, y, axis, a, 0.25, 1.58, 0.91, 0.19, -3, ray * 0.76, t)
            }
          }
        }

        // Muzzle shock spreads past the shoulders, followed by a slower ring.
        if (dt >= 0 && dt < 0.84) {
          const launchPos = h.at(h.release + 0.13).marks.anchor ?? source
          for (let j = 0; j < 2; j++) {
            const u = sat((dt - 0.075 * j) / 0.72)
            const size = 0.22 + (3.32 - j * 0.8) * (1 - (1 - u) ** 3)
            const p = offset(launchPos, axis, -u * 0.53 + 0.25)
            const k = smooth(0, 0.071, u) * pow(1 - u, 2.85)
            for (let i = 0; i < 7; i++) {
              const a = (i * tau) / 7 + u + j
              const span = 0.71 + 0.12 * sin(a * 3)
              arc(p, x, y, size, 0.009 * size, a, span, j ? gold : sun, k * 0.84)
              arc(p, x, y, size * 1.042, 0.014 * size, a + 0.14, 0.59, red, k)
              arc(p, x, y, size * 0.982, 0.029 * size, a + 0.08, 0.56, ember, k * 0.56)
              arc(p, x, y, size * 1.052, 0.003 * size, a - 0.27, 0.8, gold, k)
            }
          }
          for (let i = 0; i < 94; i++) {
            const u = sat(dt / (0.19 + 0.66 * R(72 + i)))
            const a = i * 2.4
            const v = polar(x, y, a)
              .addScaledVector(axis, R(i + 344) * 1.3 - 0.79)
              .normalize()
            const dist = (1 - (1 - u) ** 2) * (0.87 + R(510 + i) * 3.28)
            const p = offset(launchPos, v, dist + 0.23)
            spark(
              offset(p, v, -0.62 * (1 - u)),
              p,
              0.012 + 0.031 * R(i + 162),
              i % 2 ? gold : sun,
              (1 - u) * 0.85,
            )
          }
        }
        // Impact bloom and radial jets. The visible contact light touches the
        // collision point every frame, while ejected sparks stay in world space.
        const finalBurst = smooth(0.025, 0.16, end) * smooth(0.77, 0.15, end)
        const hitLife = smooth(-0.012, 0.04, hit) * smooth(0.62, 0.17, end)
        const impactPulse = Math.exp(-Math.max(0, hit) * 6) + finalBurst
        if (hitLife > 0.001) {
          const k = hitLife
          const r = (0.94 + 0.14 * pulse + 1.04 * impactPulse) * (1 + 0.33 * smooth(22, 50, length))
          sunfire(contact, r, t * 1.47, k)
          glow(contact, r * 4.2, ember, k * 0.45)
          glow(contact, r * 6.1, red, k * 0.65)
          glow(contact, r * 8, sun, k * 0.69, r * 0.154, true)
          glow(contact, r * 0.21, gold, k * 0.87, r * 6.7, true)
          for (let i = 0; i < 19; i++) {
            const a = i * 2.4 + sin(i * 8 + t * 9) * 0.08
            const v = polar(x, y, a).addScaledVector(axis, R(3322 + i) * 1.8 - 1.3)
            const len = r * (1.24 + 3.46 * R(i + 1303)) * (0.82 + 0.26 * sin(t * 26 + i))
            const p = offset(contact, v, len)
            spark(p, contact, r * (0.06 + 0.15 * R(113 + i)), i % 3 ? gold : ember, k * 0.91, 0)
            spark(offset(p, v, 0.37), contact, r * 0.034, sun, k, 0)
          }
          for (let i = 0; i < 6; i++) {
            const a = (i * tau) / 6 + t * 4.2
            const p = offset(contact, axis, 0.26)
            plume(
              p,
              x,
              y,
              axis,
              a,
              r * 0.54,
              r * (2.62 + 0.56 * sin(t * 21 + i)),
              0.78,
              r * 0.31,
              -r * 1.76,
              k * 0.81,
              t,
              i % 2 === 0,
            )
          }
        }

        // Shock travels through air, then throws out flattened wavelets on water.
        for (const start of [2.78, 3.1, 3.64, 3.92, 4.23, 4.45]) {
          const age = t - start
          if (age < 0 || age > 1.77) continue
          const p = h.at(start).marks.contact
          if (!p) continue
          const last = start === 4.45
          const u = sat(age / (last ? 1.77 : 1.06))
          const k = smooth(0, 0.058, u) * pow(1 - u, 1.63)
          const r = (last ? 13 : 7.3) * (1 - (1 - u) ** 2)
          const water = vec().copy(p)
          water.y = 0.055
          const horizontal = vec().set(axis.x, 0, axis.z).normalize()
          if (k > 0) {
            for (let i = 0; i < 4; i++) {
              const a = (i * tau) / 4 + u
              arc(water, x, horizontal, r, 0.15, a, 1.32, gold, k * 0.83)
              arc(water, x, horizontal, r * 0.86, 0.069, a + 0.24, 1.1, ember, k * 0.72)
            }
            for (let i = 0; i < 5; i++) {
              const a = (i * tau) / 5 - u * 1.6
              arc(p, x, y, r * 0.85, 0.078, a, 0.89, sun, k * 0.94)
              arc(p, x, y, r * 0.78, 0.043, a + 0.1, 1.01, red, k * 0.77)
            }
          }
          // Incandescent chips on ballistic paths.
          const salt = floor(900 * start)
          for (let i = 0; i < (last ? 148 : 67); i++) {
            const a = i * 2.4 + start
            const id = i + salt
            const lift = (R(id + 734) - 0.29) * 1.76
            const v = polar(x, axis, a).addScaledVector(up, lift)
            const life = (0.32 + 0.68 * R(id)) * (last ? 1.72 : 1.03)
            const f = age / life
            if (f >= 1) continue
            const speed = (0.43 + R(172 + id)) * (last ? 13 : 9)
            const path = (s: number) => {
              const pos = offset(p, v, (speed * s) / (1 + 0.78 * s))
              pos.y -= 4.9 * s * s
              return pos
            }
            const e = path(age)
            if (e.y < 0) continue
            const c = i % 4 ? gold : violet
            const strength = smooth(1, 0.35, f)
            const w = 0.022 + 0.069 * R(250 + id)
            spark(
              path(Math.max(0, age - (0.024 + R(495 + id) ** 3 * 0.19) * (1 - f))),
              e,
              w,
              i % 3 ? sun : c,
              strength,
              0,
            )
            if (i % 2 === 0) glow(e, 0.45, c, strength * 0.48)
            if (i % 9 === 0) star(e, w * 2.52, strength, t * 2 + i)
          }
        }

        // A train of heat ripples just above the water, underneath the column.
        // Rows arrive successively, rather than sliding with the target.
        if (hit >= 0 && end < 1.14) {
          const hDir = vec().set(axis.x, 0, axis.z).normalize()
          const start = h.at(2.78).marks.anchor ?? source
          const wakeGain = smooth(0, 0.17, hit) * smooth(1.14, 0.04, end)
          for (let i = 0; i < 9; i++) {
            const d = 9 + i * 2.76
            const u = fract(hit * 1.42 - i * 0.12)
            const k = smooth(0, 0.12, hit - 0.027 * i) * bell(u) * wakeGain
            const origin = offset(start, hDir, d)
            origin.y = 0.056 + 0.042 * sin(i * 33 + t * 4.8)
            for (const side of [-1, 1]) {
              const sweep = (f: number) => {
                const v = offset(
                  origin,
                  x,
                  side * (0.44 + u * 3.62 + 0.84 * f + 0.15 * sin(f * 15 + i + t * 7)),
                )
                v.y += 0.225 * sin(f * 3.14) * u
                return v.addScaledVector(hDir, (0.47 - f) * 5)
              }
              stroke(16, 0.083, gold, k * 0.64, sweep, red)
              stroke(16, 0.23, ember, k * 0.42, sweep, red)
            }
          }
          // Hot fragments ricochet above the surface as the beam passes.
          for (let i = 0; i < 80; i++) {
            const u = fract(t * (0.82 + R(i + 110)) + 0.37 * i)
            const d = 16 + R(1569 + i) * 17
            const side = i % 2 ? 1 : -1
            const k = smooth(0, 0.12, hit - 0.011 * (d - 16)) * bell(u) * wakeGain
            const origin = offset(start, hDir, d)
            origin.y = 0.07
            const arcPoint = (a: number) => {
              const v = offset(origin, x, side * (0.38 + a * R(2300 + i) * 5.3))
              v.y += bell(a) * (0.36 + 1.28 * R(1730 + i))
              return v.addScaledVector(hDir, a * 2.15)
            }
            const pos = arcPoint(u)
            spark(arcPoint(u * 0.8), pos, 0.039, i % 3 ? gold : sun, k)
            if (i % 4 === 0) glow(pos, 0.61, ember, k * 0.47)
          }
        }
        // Each hit leaves a fan of incandescent trails. They keep the original
        // contact and decelerate independently, even as the column drills on.
        for (const start of [2.78, 3.15, 3.64, 4.04, 4.23]) {
          const age = t - start
          const late = start > 4.1
          const duration = late ? 1.74 : 0.86
          const origin = h.at(start).marks.contact
          if (age <= 0 || age > duration || !origin) continue
          const id = floor(start * 177)
          const k = smooth(0, 0.08, age) * smooth(duration, 0.11, age)
          const f = age / duration
          glow(origin, 6.3, red, k * 0.47)
          for (let i = 0; i < 11; i++) {
            const a = i * 2.4 + start
            const v = polar(x, y, a).addScaledVector(axis, -0.96 * R(61 + id + i))
            const len = (late ? 11.6 : 8.7) * (0.68 + 0.41 * R(id + i))
            const height = 2.92 * R(371 + i + id)
            const path = (s: number) => {
              const p = offset(origin, v, len * (1 - (1 - s) ** 2))
              p.y += height * s * 1.4 - 5 * s * s
              return p.addScaledVector(x, 0.68 * sin(s * 3.14) * sin(8 * s + a))
            }
            const head = path(f)
            if (head.y < 0.05) continue
            const trail = (u: number) => path(f * (1 - u * 0.79 * (1 - f ** 2)))
            stroke(24, 0.095, i % 2 ? gold : sun, k * 0.92, trail, ember)
            stroke(24, 0.245, i % 2 ? red : ember, k * 0.47, trail, red)
            star(head, 0.48, k, a + t * 1.48)
            glow(head, 0.96, ember, k * 0.61)
          }
        }

        // The hot shell unravels into slow contrails and falling pinions.
        // A few small floating embers follow through the recovery pose.
        if (end > -0.29) {
          const origin = h.at(4.45).marks.anchor ?? source
          const releaseTime = sat(end + 0.06)
          const k = smooth(-0.26, 0.1, end) * smooth(1.13, 0.12, end)
          for (let i = 0; i < 5; i++) {
            const trail = (u: number) => {
              const d = 1.1 + u * (16 + 3.9 * i) + releaseTime * (3.1 + R(i + 309) * 6.2)
              const r =
                rAt(d) *
                (0.89 +
                  releaseTime * (1.18 + R(73 + i) * 1.81) +
                  0.38 * sin(13 * u + t * 6 + i) +
                  0.09 * sin(45 * u + i + t * 7))
              const p = offset(origin, axis, d)
              const v = polar(
                x,
                y,
                (i * tau) / 5 + (0.32 + 0.21 * R(i + 533)) * d - 2.6 * end + 0.36 * sin(u * 12 + end * 9 + i),
              )
              p.y += (0.38 + 2.5 * R(119 + i)) * u * releaseTime
              return p.addScaledVector(v, r)
            }
            stroke(84, 0.054, i % 2 ? gold : ember, k * 0.68, trail, red)
            stroke(84, 0.18, red, k * 0.39, trail, red)
            for (let j = 0; j < 3; j++) {
              const f = fract(end * 0.64 + R(i * 3 + j))
              const curve = (u: number) => trail(f + 0.16 * u)
              stroke(16, 0.092, i % 2 ? gold : violet, k * bell(f) * 0.86, curve, ember)
            }
          }
          for (let i = 0; i < 210; i++) {
            const start = 0.33 * R(i + 5312) - 0.22
            const u = (end - start) / (1.12 + 0.71 * R(i + 5201))
            if (u <= 0 || u >= 1) continue
            const d = 0.62 + 32 * R(i + 4802) ** 2
            const a = i * 2.4 + u * 1.26
            const r = (0.58 + R(i + 5100) + 2.12 * (1 - (1 - u) ** 3)) * rAt(d)
            const o = offset(origin, axis, d + u * (1.7 + R(i + 4218) * 3.83))
            o.addScaledVector(polar(x, y, a), r)
            o.y += u * (0.58 + 3.33 * R(4390 + i)) - u * u * 1.42
            if (o.y < 0.04) continue
            const size = (0.098 + 0.241 * R(i + 6163)) * rAt(d)
            const k = smooth(0, 0.23, u) * smooth(1, 0.31, u) * (0.57 + 0.43 * sin(t * 12 + i * 9) ** 2)
            if (i % 6 === 0) {
              // Curl the surviving feathers along their length.
              const b = polar(x, y, a + u * 4.48)
              const side = polar(x, y, a + u * 4.48 + PI / 2)
              const len = size * 3.5
              for (let j = 0; j <= 9; j++) {
                const s = j / 9
                const center = offset(o, b, len * s).addScaledVector(side, -0.27 * len * s * s)
                center.addScaledVector(axis, len * s * cos(a + u * 8))
                const width = bell(s) * size * 0.47
                const m = fire.pt(offset(center, side, -width), i % 12 ? red : violet, k * 0.89)
                fire.pt(offset(center, side, width * 0.21), gold, k)
                fire.pt(offset(center, side, width), ember, k * 0.6)
                if (j) {
                  fire.join(m, 3)
                  fire.join(m + 1, 3)
                }
              }
              glow(o, size * 2.7, ember, k * 0.39)
            } else {
              const v = polar(x, y, a + t)
              spark(offset(o, v, -size), offset(o, v, size * 0.42), size * 0.3, i % 3 ? gold : sun, k)
              if (i % 4 === 0) glow(o, size * 3.8, ember, k * 0.69)
              if (i % 7 === 0) star(o, size * 1.9, k, t * 0.9 + i)
            }
          }
          const fading = smooth(-0.08, 0.16, end) * smooth(1.35, 0.03, end)
          for (const hand of [sample.bones.LeftHand, sample.bones.RightHand]) {
            glow(hand, 0.76, red, fading * 0.42)
            glow(hand, 0.22, ember, fading * 0.78)
            star(hand, 0.073 * fading, fading, t * 2)
          }
        }

        for (const b of batches) b.flush()
      }
      return {
        object,
        update,
        dispose() {
          for (const b of batches) b.dispose()
          halo.dispose()
        },
      }
    },
  })
}

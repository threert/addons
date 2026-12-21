import type { Host, Frame } from '../../stage/player.ts'
import * as T from 'three/webgpu'
import {
  cameraPosition,
  normalWorld,
  positionWorld,
  positionLocal,
  vec3,
  uniform,
  sin as wave,
} from 'three/tsl'
import { defineEffect } from '@threert/vfx/webgpu'

export const playback = 'player'
export const tint = [0.14, 0.76, 1]

const V = T.Vector3,
  C = T.Color
type Pt = T.Vector3
type Tint = T.Color
const tau = Math.PI * 2,
  { sin, cos, pow, sqrt, exp, abs } = Math
const sat = (x: number) => Math.min(1, Math.max(x, 0))
const ease = (x: number) => sat(x) ** 2 * (3 - 2 * sat(x))
const ramp = (a: number, b: number, x: number) => ease((x - a) / (b - a))
const out = (x: number) => 1 - (1 - sat(x)) ** 3
const color = (x: number, y: number, z: number) => new C().setRGB(x, y, z)
const ice = color(0.32, 1, 1.36),
  ocean = color(0.024, 0.29, 1.0),
  teal = color(0.025, 0.9, 0.83)
const sun = color(1, 0.5, 0.105),
  flame = color(1, 0.21, 0.035),
  white = color(1, 0.91, 0.62),
  pearl = color(0.87, 1, 1)
const zero = color(0, 0, 0),
  mix = (a: Tint, b: Tint, k: number) => a.clone().lerp(b, k)

// A streaming triangle buffer keeps all the small sparks, calligraphic
// strokes and moving wave fronts in a handful of submissions.
function batch(parent: T.Group, size: number, texture?: T.DataTexture) {
  const geo = new T.BufferGeometry()
  const attr = (name: string, n: number) => {
    const a = new T.BufferAttribute(new Float32Array(size * n), n).setUsage(T.DynamicDrawUsage)
    geo.setAttribute(name, a)
    return a
  }
  const pos = attr('position', 3),
    rgb = attr('color', 3),
    uv = texture ? attr('uv', 2) : null
  const index = new T.BufferAttribute(new Uint32Array(size * 5), 1).setUsage(T.DynamicDrawUsage)
  geo.setIndex(index)
  const mat = new T.MeshBasicMaterial({
    side: T.DoubleSide,
    transparent: true,
    depthWrite: false,
    fog: false,
    blending: T.AdditiveBlending,
    vertexColors: true,
    map: texture ?? null,
  })
  mat.forceSinglePass = true
  const obj = new T.Mesh(geo, mat)
  obj.frustumCulled = false
  obj.renderOrder = 10
  parent.add(obj)
  let n = 0,
    m = 0
  function point(p: Pt, c: Tint = zero, s = 1, u = 0, v = 0) {
    pos.setXYZ(n, p.x, p.y, p.z)
    rgb.setXYZ(n, c.r * s, c.g * s, c.b * s)
    uv?.setXY(n, u, v)
    return n++
  }
  const tmp = new V()
  const offset = (p: Pt, d: Pt, w: number, c?: Tint, s?: number) =>
    point(tmp.copy(p).addScaledVector(d, w), c, s)
  function tri(a: number, b: number, c: number) {
    index.setX(m++, a)
    index.setX(m++, b)
    index.setX(m++, c)
  }
  function quad(a: number, b: number, c: number, d: number) {
    tri(a, b, c)
    tri(a, c, d)
  }
  function join(i: number, gap = 2) {
    quad(i - gap, i - gap + 1, i + 1, i)
  }
  return {
    point,
    tri,
    quad,
    join,
    offset,
    finish() {
      for (const a of [pos, rgb, index, uv])
        if (a) {
          a.clearUpdateRanges()
          a.addUpdateRange(0, a === index ? Math.max(m, 1) : Math.max(1, n) * a.itemSize)
          a.needsUpdate = true
        }
      obj.visible = m > 0
      geo.setDrawRange(0, m)
      n = m = 0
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
      const object = new T.Group()
      const origin = h.at(4.1).marks.center?.clone() ?? new V(24.4, 0, -20.7)
      const U = new V(0, 1, 0),
        F = origin.clone().sub(h.at(0).hero).setY(0).normalize()
      const R = F.clone().cross(U).normalize()
      // Reuse intermediate vertices between frames, reserving the first
      // entries for the immutable trajectory anchors created below.
      const scratch: Pt[] = []
      let cursor = 0
      function take(p: Pt) {
        if (cursor === scratch.length) scratch.push(new V())
        return scratch[cursor++].copy(p)
      }
      const add = (p: Pt, d: Pt, s: number) => take(p).addScaledVector(d, s)
      const shift = (p: Pt, x: number, y: number, z: number) =>
        take(p).addScaledVector(R, x).addScaledVector(U, y).addScaledVector(F, z)
      const P = (x: number, y: number, z: number) => shift(origin, x, y, z)
      const pole = (p: Pt, a: number, r: number, y = 0) => shift(p, r * cos(a), y, r * sin(a))
      const gate = P(-9.25, 21, -7.7)
      const view = new V(),
        ex = new V(),
        ey = new V()
      let state = 6311
      function rand() {
        state = (state * 16807) % 2147483647
        return state / 2147483647
      }
      const list = <A>(count: number, cb: (i: number) => A) => Array.from({ length: count }, (_, i) => cb(i))
      const seeds = list(1024, i => ({
        i,
        a: rand() * tau,
        b: rand(),
        c: rand(),
        d: rand(),
        e: rand(),
        f: rand(),
        g: rand(),
      }))
      const texels = new Uint8Array(128 * 128 * 4)
      for (let y = 0; y < 128; y++)
        for (let x = 0; x < 128; x++) {
          const r = Math.hypot((x - 63.5) / 63.5, (y - 63.5) / 63.5)
          texels.set(
            [255, 255, 255, Math.round((255 * sat(1 - r) ** 3) / (1 + 12 * r * r))],
            (y * 128 + x) * 4,
          )
        }
      const bloom = new T.DataTexture(texels, 128, 128)
      bloom.magFilter = bloom.minFilter = T.LinearFilter
      bloom.needsUpdate = true
      const ink = batch(object, 72000),
        lights = batch(object, 4096, bloom)
      const { point, offset, join, tri } = ink
      function glow(p: Pt, w: number, c: Tint, k: number, h = w) {
        if (k < 0.001) return
        const v = (i: number, j: number) =>
          lights.point(add(add(p, ex, w * i), ey, h * j), c, k, 0.5 + 0.5 * i, 0.5 + 0.5 * j)
        lights.quad(v(-1, -1), v(1, -1), v(1, 1), v(-1, 1))
      }
      // Faceted points of light and four-spoked diffraction stars
      const edge = new V()
      function dart(p: Pt, d: Pt, w: number, c: Tint, k: number) {
        const normal = edge.subVectors(view, p).cross(d).normalize().multiplyScalar(w)
        const i = point(p, c, k)
        offset(p, normal, 1)
        offset(p, d, 1, c, k * 0.12)
        offset(p, normal, -1)
        offset(p, d, -0.53, c, k * 0.3)
        tri(i, i + 1, i + 2)
        tri(i, i + 2, i + 3)
        tri(i, i + 3, i + 4)
        tri(i, i + 4, i + 1)
      }
      const starX = new V(),
        starY = new V(),
        spike = new V()
      function star(p: Pt, r: number, c: Tint, k: number, angle = 0, stretch = 1) {
        const a = starX.copy(ex).multiplyScalar(cos(angle)).addScaledVector(ey, sin(angle))
        const b = starY.copy(ey).multiplyScalar(cos(angle)).addScaledVector(ex, -sin(angle))
        const j = point(p, c, k * 2)
        for (let i = 0; i < 8; i++) {
          const x = (i * tau) / 8,
            w = i % 2 ? 0.12 : 1
          point(
            spike
              .copy(p)
              .addScaledVector(a, r * w * cos(x) * (i % 2 ? 1 : stretch))
              .addScaledVector(b, r * w * sin(x)),
            c,
            k * (i % 2 ? 0.56 : 0.04),
          )
        }
        for (let i = 0; i < 8; i++) tri(j, j + i + 1, j + ((i + 1) % 8) + 1)
      }
      // Three columns for a feathered stroke with an emissive spine
      function stroke(n: number, sample: (s: number, i: number) => void) {
        last = null
        for (let i = 0; i <= n; i++) sample(i / n, i)
      }
      let last: Pt | null = null
      const normal = new V(),
        delta = new V()
      function line(p: Pt, w: number, c: Tint, k: number) {
        if (last) {
          normal.subVectors(view, p).cross(delta.subVectors(p, last)).normalize().multiplyScalar(w)
        } else normal.setScalar(0)
        const j = offset(p, normal, -1)
        point(p, c, k)
        offset(p, normal, 1)
        if (last) {
          join(j, 3)
          join(j + 1, 3)
        }
        last = p
      }
      function ring(
        p: Pt,
        r: number,
        w: number,
        c: Tint,
        k: number,
        a = 0,
        length = tau,
        x = R,
        y = F,
        n = 96,
      ) {
        if (k <= 0.003 || r <= 0.01) return
        stroke(n, s => {
          const b = a + s * length,
            fade = length === tau ? 1 : pow(sin(s * Math.PI), 0.5)
          line(add(p, x, r * cos(b)).addScaledVector(y, r * sin(b)), w * fade, c, k * fade)
        })
      }

      const now = uniform(0),
        heat = uniform(0)
      const shell = new T.MeshBasicNodeMaterial({ fog: false })
      const q = positionLocal

      const swirls = wave(q.z.mul(10).add(q.x.mul(4)).add(now.mul(2)))
        .mul(2.9)
        .add(wave(q.y.mul(13).sub(q.x.mul(9)).add(now.mul(3))).mul(1.4))
      const band = q.y
        .mul(17)
        .add(q.x.mul(7))
        .add(now.mul(5))
        .add(swirls)
        .add(wave(q.z.mul(22).sub(q.x.mul(31)).add(swirls.mul(2))).mul(0.42))
      const veining = wave(band.add(wave(band.mul(1.74)).mul(0.72)))
        .mul(0.5)
        .add(0.5)
      const fresnel = normalWorld.dot(cameraPosition.sub(positionWorld).normalize()).clamp(0, 1).oneMinus()
      shell.colorNode = vec3(0.002, 0.007, 0.028)
        .add(vec3(0.016, 0.18, 0.59).mul(veining.pow(4)).mul(fresnel.add(0.12)))
        .add(vec3(0.02, 0.9, 1.95).mul(fresnel.pow(2.45)))
        .add(vec3(2, 1, 0.1).mul(fresnel.pow(5.2)))
        .add(vec3(2.23, 0.71, 0.1).mul(veining.pow(7)).mul(heat))
      const orb = new T.Mesh(new T.SphereGeometry(1, 64, 40), shell)
      object.add(orb)

      function cast(t: number) {
        const sample = h.at(t)
        const foot = sample.hero.clone().setY(0.08)
        const aura = ramp(0, 0.19, t) * ramp(5.95, 4.3, t)
        if (aura <= 0) return
        for (const side of [-1, 1]) {
          const hand = sample.bones[side === 1 ? 'RightHand' : 'LeftHand']
          const active =
            aura * (0.6 + 1.2 * exp(-((t - 0.36) ** 2) / 0.09) + 0.7 * exp(-((t - 3.86) ** 2) / 0.04))
          const hue = side === 1 ? sun : ice
          glow(hand, 0.89, hue, active * 1.17)
          star(hand, 0.26 * active, hue, active * 3, t * side, 0.62)
          stroke(15, s => {
            const p = h.at(Math.max(t - 0.25 * s, 0)).bones[side === 1 ? 'RightHand' : 'LeftHand']
            line(p, 0.052 * (1 - s), hue, 2 * active * (1 - s))
          })

          const plumes = ramp(0.018, 0.27, t) * ramp(1.26, 0.45, t)
          if (plumes > 0) {
            for (let i = 0; i < 6; i++) {
              const a = i / 5
              const start = hand.clone().lerp(sample.bones.Spine02 ?? sample.hero, 0.62)
              const len = plumes * (1.26 + 1.53 * a)
              const tip = shift(
                start,
                side * len * (1 - a * 0.17),
                len * (0.92 * a - 0.31),
                len * (0.15 + 0.7 * a),
              )
              const bend = (u: number) =>
                shift(
                  start.clone().lerp(tip, u),
                  side * 0.23 * len * sin(Math.PI * u),
                  -0.24 * len * sin(Math.PI * u),
                  0,
                )
              stroke(15, s => {
                const w = sin(Math.PI * s)
                line(bend(s), (0.061 + 0.09 * a) * w, hue, plumes * (1.86 - 0.93 * s) * w)
              })
              stroke(15, s => {
                const w = sin(Math.PI * s)
                line(shift(bend(s), 0, 0.083 * w, 0), 0.032 * w, white, plumes * 2.59)
              })
              star(tip, 0.15 * plumes, hue, plumes * 3.1, side * 0.41)
            }
          }
          const u = sat((t - h.release) / 0.68)
          if (u > 0 && t < 1.48) {
            const path = (s: number) => {
              const a = s * tau * 1.09
              const k = side * sin(s * Math.PI)
              const p = hand.clone().lerp(gate, s * s)
              return shift(
                p,
                k * (5.43 + cos(a) * 1.53),
                s * (1 - s) * 9 + k * 2.7 * sin(a),
                k * sin(a) * 3.5,
              )
            }
            const fade = ramp(1.48, 0.75, t) * ramp(0, 0.088, u)
            const tip = path(u)
            glow(tip, 2.48 + 1.32 * u, hue, 2.8 * fade)
            star(tip, 0.94 + 0.56 * u, hue, 5 * fade, t * side)
            for (let layer = 0; layer < 3; layer++) {
              stroke(56, s => {
                const b = u * s,
                  k = sin(Math.PI * s)
                const p = shift(
                  path(b),
                  layer === 2 ? k * 0.36 * side : 0,
                  layer === 2 ? k * 0.6 * sin(b * 14) : 0,
                  0,
                )
                line(
                  p,
                  (layer === 0 ? 0.54 : layer === 1 ? 0.105 : 0.037) * (0.11 + sqrt(k)) * (0.46 + b),
                  layer === 0 ? ocean : layer === 1 ? hue : white,
                  fade * (0.12 + s) * (layer === 0 ? 0.9 : 3.2),
                )
              })
            }
            for (let i = 0; i < 44; i++) {
              const { b, c, d, e } = seeds[i + 55]
              const p = shift(path(u * b), (c - 0.5) * 1.9, d * 1.8 - 0.8, (e - 0.5) * 1.9)
              star(p, 0.08 + e * 0.11, hue, fade * (1.7 + d))
            }
          }
          for (let n = 0; n < 3; n++) {
            const b = t * side * (1 + n * 0.53) + 2.1 * n
            stroke(28, s => {
              const a = b + s * 2.65
              const p = pole(
                sample.hero,
                a,
                (1.62 + n * 0.32) * out(t * 3),
                -0.92 + s * 0.8 + 0.42 * cos(a + t) + 0.15 * n,
              )
              line(
                p,
                (n === 0 ? 0.066 : 0.028) * sin(s * Math.PI),
                n === 0 ? ice : hue,
                aura * (n === 0 ? 0.95 : 0.65),
              )
            })
          }
        }
        const pulse = out(t * 2)
        ring(foot, 2.46 * pulse, 0.059, ice, aura * 0.9)
        ring(foot, 2.62 * pulse, 0.022, sun, aura * 1.35)
        for (let i = 0; i < 62; i++) {
          const { a, b, c, d, e } = seeds[104 + i],
            u = (b + t * 0.63) % 1
          const p = pole(foot, a + t * (d + 0.19), (0.81 + e * 2.1) * (1 - 0.39 * u), u * 5.2)
          star(p, 0.043 + c * 0.073, i % 4 ? ice : sun, aura * sin(u * Math.PI) * 2)
        }
      }

      const hit = 4.105
      const mainPos = (t: number) => {
        const s = sat((t - 3.375) / (hit - 3.375))
        const u = s ** 2.4
        return shift(
          gate.clone().lerp(P(0, 0.66, -1.2), u),
          -1.3 * sin(u * Math.PI),
          1.4 * sin(u * Math.PI) + 0.42 * sin((t - 0.8) * 2.38),
          -0.9 * sin(u * Math.PI),
        )
      }
      function sky(t: number) {
        const swell = out((t - 0.53) / 0.67)
        const grow = ramp(2.19, 3.55, t)
        const plunge = ramp(3.51, hit, t)
        const power = swell * ramp(4.19, 4.077, t)
        const p = mainPos(t)
        const r = (2.18 + grow * 3.04 + 0.095 * sin(6 * t)) * power
        orb.visible = r > 0.01
        if (!orb.visible) return
        orb.position.copy(p)
        orb.scale.setScalar(r)
        now.value = t
        heat.value = grow * 0.7 + plunge * 0.75
        const gold = mix(ice, sun, grow)
        glow(p, r * 3.4, ocean, 2 * power)
        glow(p, r * 2.25, gold, 1.18 * power)
        const heartbeat = Math.max(0, sin(t * 7.1 - 0.64)) ** 5
        const halo = (9.8 + 0.63 * sin(t * 3) + 0.92 * heartbeat) * swell * (1 - 0.31 * plunge)
        const A = F.clone()
          .multiplyScalar(0.19 + 0.19 * sin(t * 2.47))
          .addScaledVector(R, 0.97)
          .normalize()
        const B = U.clone()
          .multiplyScalar(0.97)
          .addScaledVector(F, 0.19 + 0.25 * sin(t * 2.85))
          .addScaledVector(R, -0.05)
          .normalize()
        const astral = (a: number, rho: number) => add(add(p, A, rho * cos(a)), B, rho * sin(a))
        const spin = 0.4 * t + 0.19 * t * t + plunge * 1.2
        const strength = power * ramp(3.93, 3.29, t)
        if (strength > 0.001) {
          ring(p, halo, 0.085, sun, 2.15 * strength, spin, tau, A, B)
          ring(p, halo * 0.954, 0.038, ice, 1.9 * strength, spin, tau, A, B)
          ring(p, halo * 0.741, 0.05, teal, 1.8 * strength, spin, tau, A, B)
          for (let i = 0; i < 12; i++) {
            const a = (tau * i) / 12 - spin * 0.36
            const x = astral(a, halo)
            const y = astral(a, halo * (i % 3 === 0 ? 1.29 : 1.13))
            const d = y.clone().sub(x)
            dart(x, d, halo * 0.04, white, 4.4 * strength)
            if (i % 3 === 0) {
              star(x, halo * 0.18, sun, 3.7 * strength, a)
              glow(x, halo * 0.34, sun, 1.7 * strength)
            }
            stroke(8, s => {
              line(
                astral(a + (s * tau) / 12, halo * (0.945 - 0.123 * sin(Math.PI * s))),
                halo * 0.008,
                ice,
                strength * 1.68,
              )
            })
            for (let l = 1; l <= 3; l++) {
              const g = a + (l * tau) / 48
              const q = astral(g, halo * 0.898)
              dart(q, q.clone().sub(p).multiplyScalar(0.046), 0.093, sun, 2.27 * strength)
            }
          }
          // Fountain of charged filaments winding down into the star
          for (let i = 0; i < 11; i++) {
            const a = (tau * i) / 11 + spin + i * 2
            const size = halo * (0.78 + (i % 3) * 0.083)
            stroke(43, s => {
              const ang = a + s * (1.38 + 0.31 * (i % 4))
              const amp = sin(Math.PI * s)
              const x = astral(ang, size * (1 - s) + s * r * 0.85)
              x.addScaledVector(F, 0.45 * sin(ang * 4))
              line(
                x,
                (i % 3 === 0 ? 0.89 : 0.13) * amp,
                i % 3 === 0 ? ocean : i % 3 === 1 ? teal : sun,
                (i % 3 === 0 ? 0.83 : 1.58) * amp * strength,
              )
            })
          }
          for (let i = 0; i < 132; i++) {
            const { a, b, c, d, e } = seeds[i + 258]
            const s = (e + t * (0.3 + c * 0.3)) % 1
            const w = astral(a + spin + s * 1.13, halo * (0.4 + b * 0.9 - 0.25 * s))
            w.addScaledVector(F, 3.3 * d - 1)
            star(
              w,
              (i % 12 === 0 ? 0.49 : 0.15) * (0.42 + c),
              i % 3 ? ice : sun,
              strength * 3 * sin(Math.PI * s),
              a + t,
            )
          }
        }
        // Precessing orbital belts, graceful tilted ellipses with a warm leading edge.
        for (let i = 0; i < 2; i++) {
          const angle = (i === 0 ? 0.37 : -0.48) + 0.18 * sin(t * 2) + plunge * 1.13
          const X = R.clone().multiplyScalar(cos(angle)).addScaledVector(U, sin(angle))
          const Y = F.clone()
            .multiplyScalar(0.97)
            .addScaledVector(U, 0.26 * cos(angle))
            .addScaledVector(R, -0.26 * sin(angle))
          const radius = (r * (1.6 + 0.24 * i) + 1.28 * swell) * (1 - 0.29 * plunge)
          ring(p, radius, 0.22, i ? ocean : flame, 0.68 * power, 0, tau, X, Y)
          ring(p, radius, 0.07, i ? ice : sun, 3.65 * power, 0, tau, X, Y)
          ring(p, radius * 1.06, 0.033, i ? teal : white, 2.31 * power, 0, tau, X, Y)
          for (let j = 0; j < 3; j++) {
            const a = t * (i ? 2.7 : -2.8) + (tau * j) / 3 + spin
            const x = add(add(p, X, radius * cos(a)), Y, radius * sin(a))
            star(x, 1.16, i ? ice : sun, power * 4.5, angle)
            glow(x, 2.65, i ? ocean : sun, 1.6 * power)
            ring(p, radius, 0.31, i ? ice : white, 1.2 * power, a - 0.73, 0.8, X, Y, 16)
          }
        }
        // Intensify the nucleus just as it is released.
        const tension = exp(-((t - 3.49) ** 2) / 0.025) * swell
        const shine = add(p, F, -r * 0.95)
        shine.y += r * 0.31
        glow(shine, halo * 2.32, sun, tension * 2.33, halo * 0.52)
        star(shine, r * 1.28, white, tension * 4.7, 0.07, 2.5)

        const trail = ramp(3.46, 3.83, t) * power
        if (trail > 0) {
          for (let i = 0; i < 32; i++) {
            const { a, b, d, e } = seeds[i]
            const side = i % 4
            const width = [2.6, 0.81, 0.19, 0.12][side]
            stroke(36, s => {
              const ang = a - 0.99 * s + t * 3.71 + 0.08 * sin(s * 12 + e * 8)
              const dist = r * (0.74 + 0.43 * s + sin(s * 2.92) * 0.07)
              const x = pole(mainPos(t - s * 0.36), ang, dist * (0.92 + 0.23 * d), s * (8 + 21 * b))
              const k = sin(s * tau * 2 + t * 9 + a) * 0.2 + 0.8
              const tint = side === 0 ? ocean : side === 1 ? mix(flame, ocean, s) : side === 2 ? ice : sun
              line(
                x,
                width * k * (0.53 + b) * pow(1 - s, 0.84),
                tint,
                [0.53, 0.93, 1.53, 1.68][side] * (1 - s) * trail,
              )
            })
          }
          for (let i = 0; i < 156; i++) {
            const { a, b, c, d, e } = seeds[i + 69]
            const u = (t * (1.12 + c) + d) % 1
            const p = pole(mainPos(t - u * 0.36), a, (1.04 + e * u * 1.14) * r, u * (13 + 15 * b))
            const v = shift(new V(), -c, 0.42 + 2.44 * e, 0)
            dart(p, v, 0.05 + 0.17 * d, i % 2 ? ice : sun, trail * 4.15 * pow(1 - u, 0.7))
          }
          glow(shift(p, 0, 0.8, -3.1), 2 * r, flame, trail * 1.4)
        }
      }

      // Three volleys sweep across the basin. The final pair cross paths
      // before the central star drops through the opening.
      const salvos = [
        [1.41, -14, -5, 1.27],
        [1.58, 9, -3, 0.91],
        [1.73, 3, -11, 1.33],
        [1.92, 19, 3, 0.71],
        [2.08, -23, 1, 0.85],
        [2.11, -11, -9, 0.73],
        [2.26, 15, -9, 1.18],
        [2.43, -3, 4, 0.85],
        [2.55, 6, -2, 1.02],
        [2.69, 25, 4, 0.91],
        [2.79, -17, -3, 1.41],
        [2.95, -5, -8, 0.95],
        [2.99, 13, -10, 1.4],
        [3.18, 23, -2, 1.16],
        [3.23, -21, 2, 0.81],
        [3.37, 7, -6, 0.89],
        [3.46, -4, -3, 1.19],
      ].map(([land, x, z, scale], i) => {
        const { a, b, c, d } = seeds[33 + i]
        const from = P(x - (9 + 13 * b), 41 + 12 * c, z - 5 + d * 7)
        const goal = P(x, 0.25, z)
        const control = P(x - (7 + 11 * b), 24, z - 3.5 + d * 3)
        const flight = 0.69 + 0.12 * b
        const warm = i % 3 !== 1
        const pos = (u: number) => {
          const v = 0.62 * u + 0.38 * u * u
          return from
            .clone()
            .multiplyScalar((1 - v) ** 2)
            .addScaledVector(control, 2 * v * (1 - v))
            .addScaledVector(goal, v * v)
        }
        return { land, pos, goal, flight, i, scale, warm, a }
      })
      function rain(t: number) {
        for (const { land, pos, goal, flight, i, scale, warm, a } of salvos) {
          const age = t - land
          if (age < -flight || age > 0.96) continue
          const tint = warm ? sun : ice
          const mid = warm ? flame : teal
          const u = (age + flight) / flight
          const flash = ramp(0, 0.18, u) * ramp(0.22, 0, age)
          if (flash > 0) {
            const p = pos(Math.min(1, u))
            const head = (s: number) => pos(u - 0.53 * s)
            const N = head(0.02).sub(head(0)).normalize()
            const x = N.clone().cross(F).normalize()
            const z = x.clone().cross(N).normalize()
            for (let j = 0; j < 7; j++) {
              const seed = seeds[i * 10 + j]
              const side = seed.a
              const wide = j === 0
              stroke(28, s => {
                const y = head(s)
                const tw = side + s * 6 + 6 * t
                const thick = pow(1 - s, 0.78) * scale
                const alive = flash * ramp(-1, 0.08, y.y) * ramp(0, 0.12, u - 0.53 * s)
                if (j >= 3) {
                  const rho = scale * (0.58 + 0.83 * seed.e + 1.45 * s) * ramp(0, 0.1, s)
                  y.addScaledVector(x, cos(tw) * rho).addScaledVector(z, sin(tw) * rho)
                }
                const c =
                  j === 0
                    ? ocean
                    : j === 1
                      ? mix(mid, ocean, s)
                      : j === 2
                        ? mix(white, tint, s)
                        : j === 3
                          ? ice
                          : tint
                line(
                  y,
                  thick * (wide ? 2.51 : j === 1 ? 0.91 : j === 2 ? 0.38 : 0.105),
                  c,
                  alive * (wide ? 0.55 : j === 1 ? 2.65 : j === 2 ? 5.4 : 1.5) * pow(1 - s, 1.53),
                )
              })
            }
            glow(p, 7.8 * scale, mid, flash * 2)
            glow(p, 3.7 * scale, tint, flash * 3)
            star(p, 2.63 * scale, pearl, 6.3 * flash, t * 0.3 + a, 0.82)
            dart(p, N.multiplyScalar(2.59 * scale), scale * 1.23, white, 9 * flash)
            for (let j = 0; j < 40; j++) {
              const { a, b, c, d, e } = seeds[i * 45 + j]
              const f = (b + t * 2.9) % 1
              if (f * 0.64 > u) continue
              const y = head(f * 1.25)
              if (y.y < 0.1) continue
              const rho = (0.38 + sqrt(f) * 3.42) * scale * d
              y.addScaledVector(x, cos(a) * rho).addScaledVector(z, sin(a) * rho)
              dart(
                y,
                N.clone().multiplyScalar(0.12 + c * 0.22),
                0.074 * scale,
                i % 2 ? tint : ice,
                3 * e * flash * (1 - f),
              )
            }
          }
          // Telegraph each landing with concentric rings on the surface
          if (age < 0) {
            const k = ramp(-0.5, -0.26, age)
            ring(goal, (2.35 - 4 * age) * scale, 0.065, tint, k * 2, 0, tau, R, F, 40)
            ring(goal, (2.33 + 2 * age) * scale, 0.13, ice, k * 1.7, 0, tau, R, F, 40)
          } else {
            const fade = pow(1 - age, 2)
            const shock = exp(-age * 9)
            const r = out(age) * scale * 9.25
            ring(goal, r, 0.085 + fade * 0.22, ice, fade * 3.75, 0, tau, R, F, 65)
            ring(goal, r * 0.79, 0.095, tint, fade * 3.3, 0, tau, R, F, 65)
            glow(goal, scale * 13, tint, shock * 3.1, scale * 7)
            star(goal, 4 * scale, white, shock * 6.1, 0, 2.14)
            for (let l = 0; l < 34; l++) {
              const { a, b, c, d, e } = seeds[i * 43 + l + 9]
              const u = age / (0.28 + c * 0.62)
              if (u >= 1) continue
              const arcs = (s: number) =>
                pole(
                  goal,
                  a + 0.17 * s,
                  s * (4.5 + d * 4.5) * scale,
                  (0.96 + b * 6.62) * scale * 4 * s * (1 - s),
                )
              const g = arcs(u)
              const hue = l % 4 === 0 ? tint : l % 4 === 1 ? ocean : ice
              if (l < 11) {
                stroke(9, s => {
                  const q = u * (1 - s * 0.68)
                  line(
                    arcs(q),
                    (0.16 + e * 0.29) * (1 - s) * scale,
                    hue,
                    (1.93 + s) * (1 - s) * pow(1 - u, 0.74),
                  )
                })
              }
              dart(g, g.clone().sub(arcs(u - 0.05)), scale * (0.054 + 0.22 * e), hue, 3 * (1 - u))
            }
          }
        }
      }

      const water = origin.clone().setY(0.165)
      function blast(t: number) {
        const sec = t - hit
        if (sec < -0.69) return
        if (sec < 0) {
          const k = ramp(-0.69, -0.25, sec)
          const r = 4.5 + 18 * (1 - out((sec + 0.5) / 0.5))
          ring(water, r, 0.25, teal, k * 2.1)
          ring(water, r + 1.2, 0.078, sun, k * 2.85)
          for (let i = 0; i < 14; i++) {
            const a = (tau * i) / 14
            ring(water, 14.5 + sec * 6, 0.11, sun, 1.62 * k, a + t, 0.35, R, F, 10)
            const x = pole(water, a, r)
            dart(x, water.clone().sub(x).normalize().multiplyScalar(3), 0.36, ice, k * 4.8)
          }
          for (let i = 0; i < 78; i++) {
            const { a, b, c, d } = seeds[543 + i]
            const u = (b + t * 1.9) % 1
            const p = pole(water, a, r + 21 * u, d * 4 * u * u)
            dart(
              p,
              water.clone().sub(p).multiplyScalar(0.165),
              0.13,
              c > 0.37 ? ice : sun,
              k * 2.47 * (1 - u),
            )
          }
          glow(water, 16, ice, k * 1.62, 4)
          return
        }
        const fade = ramp(2.15, 1.44, sec)
        if (fade <= 0) return
        const pulse = exp(-sec * 6.4)
        const push = out(sec / 0.41)
        const flux = ramp(0.86, 0.15, sec)
        const heart = shift(water, -0.4, 2.63, 0.15)
        const g = shift(water, -1, 4.3 + 0.8 * push, -0.1)
        glow(g, 42, ocean, pulse * 4.6 + flux * 1.05, 30)
        glow(heart, 36, sun, pulse * 4.8, 16)
        glow(g, 24, ice, pulse * 3.6, 29)

        if (sec < 0.25) {
          const r = 6 + 6 * push
          star(heart, r, white, 7.4 * ramp(0.24, 0.03, sec), 0.042, 2.05)
          glow(heart, 33, sun, 1.7 * ramp(0.24, 0.07, sec), 3)
        }
        // The two orbital belts flare out as independent, oblique bow waves.
        // Splinters detach along their rims, slow in the air and dissolve.
        if (sec < 0.81) {
          for (let j = 0; j < 2; j++) {
            const age = Math.max(0, sec - j * 0.045)
            const phase = age / (0.74 - j * 0.06)
            const size = (j ? 25 : 32) * out(phase * 1.9)
            const light = ramp(0, 0.14, phase) * ramp(1, 0.4, phase)
            const inclination = j ? 0.29 : -0.21
            const axis = R.clone().multiplyScalar(cos(inclination)).addScaledVector(U, sin(inclination))
            const deep = F.clone()
              .multiplyScalar(0.81)
              .addScaledVector(U, j ? -0.17 : 0.2)
            const center = add(heart, U, 4.72 * out(phase * 2.8))
            const shade = j ? ice : sun
            const rim = (a: number, r: number) => add(add(center, axis, r * cos(a)), deep, r * sin(a))
            if (light <= 0) continue
            for (let l = 0; l < 5; l++) {
              const a = -0.35 + (tau * l) / 5 + age * (j ? 1.48 : -1.72)
              ring(center, size, 0.13, shade, light * 3.3, a, 1.25, axis, deep, 33)
              ring(
                center,
                size * 0.976,
                0.43,
                j ? ocean : flame,
                light * 0.82,
                a - 0.17,
                1.28,
                axis,
                deep,
                33,
              )
              ring(center, size * 0.94, 0.048, white, light * 2.73, a + 0.41, 1.21, axis, deep, 33)
              const tip = rim(a + 0.49, size)
              if (tip.y > 0.45) {
                star(tip, 1.7, shade, light * 3.35, inclination, 1.5)
                glow(tip, 4.12, shade, light * 1.21)
              }
            }
            for (let l = 0; l < 78; l++) {
              const { a, b, c, d, e } = seeds[l + j * 97 + 621]
              const angle = a + age * (j ? 0.72 : -0.56)
              const tip = rim(angle, size * (0.9 + 0.36 * c))
              tip.y += (b - 0.48) * size * 0.26 + age * d * 6
              if (tip.y <= 0.1) continue
              const dir = tip
                .clone()
                .sub(center)
                .normalize()
                .multiplyScalar(0.26 + 0.82 * e)
              dart(tip, dir, 0.21 * d + 0.062, shade, 4 * light)
            }
          }
        }
        // Vertical lance, with a hollow eye at the base
        if (sec < 0.79) {
          const energy = ramp(0.79, 0.13, sec)
          for (let j = 0; j < 15; j++) {
            const { a, b, c } = seeds[j + 77]
            stroke(35, s => {
              const p = pole(
                water,
                a + 4.2 * s + 9 * sec,
                (0.68 + 1.05 * b) * (1 + 2.6 * pow(s - 0.6, 2)),
                s * (25 + 22 * c) * out(sec / 0.24),
              )
              const x = j === 0 ? shift(water, 0, s * 51 * out(sec / 0.24), 0) : p
              const f = pow(1 - s, 0.93)
              line(
                x,
                j === 0 ? 1.83 * f : j % 3 === 1 ? 0.23 * f : 0.77 * f,
                j === 0 ? white : j % 2 === 1 ? ice : ocean,
                energy * (j === 0 ? 4.95 : 1.83) * f * pow(1 - sec, 1.35),
              )
            })
          }
          for (let j = 0; j < 53; j++) {
            const { a, b, c, d, e } = seeds[j + 417]
            const rim = 11 + 25 * d
            const direction = pole(new V(), a, rim * (1 - c * 0.37), (0.18 + 0.68 * c) * rim)
            const u = sat(sec / (0.15 + 0.19 * b))
            if (u >= 1) continue
            const tip = add(heart, direction, out(u))
            const delta = direction.clone().multiplyScalar(1 - u)
            const col = j % 3 === 0 ? sun : j % 3 === 1 ? ice : ocean
            stroke(5, s => {
              const x = add(tip, delta, s - 1)
              line(x, (0.082 + 0.38 * e) * sin(Math.PI * s), col, (1 - u) ** 1.4 * 3.3)
            })
            star(tip, 0.28 + 0.45 * e, col, (1 - u) * 2.3, a)
          }
        }
        // The first breaking wave forms the crown. Each crest bends outward
        // as it climbs and rolls back down into the pool.
        if (sec < 1.4) {
          for (let j = 0; j < 17; j++) {
            const { b, c, d, e, f } = seeds[140 + j]
            const angle = (tau * (j + 0.25 * b)) / 17
            const s = sec - 0.039 * f
            const live = s / (1.1 + 0.25 * d)
            if (live < 0 || live >= 1) continue
            const front = sat(-sin(angle))
            const tall = j % 2 === 1
            const h = (tall ? 17 + 19 * c : 9 + 13 * c) * (1 - 0.52 * front)
            const tipHeight = h * out(s / (0.32 + 0.14 * f)) * ramp(1, 0.4, live)
            const radius = (tall ? 13.2 + 6.2 * d : 18.7 + 12 * d) * (1 - 0.32 * front)
            const extent = radius * (0.35 + 0.88 * out(s / 0.91))
            const sustain = (1 - live ** 2) * ramp(0, 0.078, s)
            const width = (tall ? 3.38 : 2.41) * (1 - 0.28 * front)
            function crest(u: number, edge: number) {
              const fray = sin(u * 19 + b * 6.28 - sec * 11) * 0.07 + sin(u * 37 + e * 8 + sec * 4) * 0.045
              const r = extent * (0.19 + 0.53 * u + 0.36 * u ** 3 + 0.45 * live)
              const a = angle - 0.42 * u + 0.19 * (u * u) + 0.62 * live
              const w = width * (0.29 + sin(Math.PI * u) ** 0.77) * (1 - u ** 5) * (1 + fray * edge)
              const v = pole(water, a, r, tipHeight * (0.08 + 0.98 * u - 0.12 * u ** 8))
              v.addScaledVector(R, w * edge * (-sin(a) + cos(a) * 0.67))
              v.addScaledVector(F, w * edge * (cos(a) + sin(a) * 0.67))
              v.y += w * edge * (0.25 + fray)
              return v
            }
            for (let i = 0; i <= 31; i++) {
              const u = i / 31,
                f = sin(Math.PI * u) ** 0.65
              const k = sustain * f
              const left = point(crest(u, -1), ocean, 0.035 * k)
              point(crest(u, -0.55), ocean, 0.49 * k)
              point(crest(u, 0.03), teal, 0.17 * k)
              point(crest(u, 0.66), ice, 0.65 * k)
              point(crest(u, 1), ocean, 0.01 * k)
              if (i) for (let n = 0; n < 4; n++) join(left + n, 5)
            }
            for (let l = 0; l < 4; l++) {
              stroke(32, u => {
                const gap = l === 0 ? -0.94 : l === 1 ? 0.74 : l === 2 ? 0.36 : -1.36
                const x = crest(u, gap + 0.19 * sin(14 * u + 5 * sec + l * 2))
                const amp = sin(Math.PI * u) ** 0.57
                const color = l === 0 ? teal : l === 1 ? (j % 3 ? ice : sun) : l === 2 ? ocean : sun
                line(
                  x,
                  (l === 1 ? 0.32 : l === 2 ? 0.49 : 0.12) * amp * width * 0.42,
                  color,
                  amp * (l === 1 ? 2.95 : 1.78) * sustain,
                )
              })
            }
            const tip = crest(1, 0)
            star(tip, 1.32, j % 3 ? ice : sun, sustain * 3.6, j)
            glow(tip, 3.15, ocean, sustain * 0.91)
          }
        }
        // Water pulled down in hundreds of lances, then suspended star motes
        for (let i = 0; i < 628; i++) {
          const { a, b, c, d, e, f, g } = seeds[i]
          const life = 0.43 + 1.57 * pow(d, 1.32)
          const u = (sec - e * 0.22) / life
          if (u <= 0 || u >= 1) continue
          const r = (8 + 29 * c) * (1 - 0.31 * sat(-sin(a)))
          const h = (2 + b * b * 24) * (1 - 0.39 * sat(-sin(a))) * (0.36 + sqrt(d))
          const path = (v: number) =>
            pole(water, a + 0.066 * v, r * (1.58 * v - 0.58 * v * v), h * 4 * v * (1 - v))
          const p = path(u)
          const tint = i % 3 === 1 ? sun : i % 3 === 2 ? ice : teal
          const k = fade * ramp(0, 0.08, u) * ramp(1, 0.74, u)
          const dir = p.clone().sub(path(Math.max(0, u - 0.018 * (1 + c))))
          const size = (0.058 + 0.161 * f) * (1 - 0.4 * u)
          dart(p, dir, size, tint, k * (2.5 + 2.4 * g))
          if (i % 7 === 0) {
            star(p, 0.17 + 0.47 * g, white, k * (2 + sin(t * 8 + a)), a + sec)
            stroke(9, s => {
              const v = Math.max(0, u - s * (0.08 + 0.16 * c))
              line(path(v), (0.04 + 0.16 * f) * (1 - s), i % 2 ? ocean : tint, k * (1 - s) * 1.76)
            })
          }
          if (i % 17 === 1) glow(p, 1.35 + 1.61 * b, tint, k * 0.91)
        }
        tide(sec, fade)
      }

      function tide(sec: number, fade: number) {
        // Surface wake with nested dark troughs, luminous foam and a gold rim
        for (let j = 0; j < 4; j++) {
          const v = (sec - 0.185 * j) / (1.51 + j * 0.21)
          if (v <= 0 || v >= 1) continue
          const amount = ramp(0, 0.052, v) * ramp(1, 0.44, v) * fade
          const r = (j === 0 ? 38 : 34 - 2.41 * j) * (1 - (1 - v) ** 2.5)
          const width = 2.6 + 2.3 * amount
          function front(a: number, u: number) {
            const amp =
              sin(a * 14 + sec * 6 + j) + 0.53 * sin(a * 31 - sec * 7) + 0.24 * sin(a * 54 + j + sec * 4)
            const height = Math.max(0.12, (j ? 0.75 : 1.44) + amp * (j ? 0.35 : 0.59)) * amount
            return pole(water, a, r + width * u + 0.31 * amp, height * pow(sat(1 - abs(u) * 1.53), 2.3))
          }
          for (let i = 0; i <= 340; i++) {
            const a = (tau * i) / 340
            const z = point(front(a, -1.35))
            point(front(a, -0.47), ocean, 0.23 * amount)
            point(front(a, -0.14), teal, 0.35 * amount)
            point(front(a, 0), ice, 1.87 * amount)
            point(front(a, 0.16), ocean, 0.66 * amount)
            point(front(a, 0.61))
            if (i) for (let q = 0; q < 5; q++) join(z + q, 6)
          }
          stroke(250, s => {
            const a = s * tau
            line(front(a, 0.22), 0.092, j % 2 ? ice : sun, 2.31 * amount)
          })
          ring(water, r + 0.95, 0.095, sun, amount * 2.65)
          ring(water, r + 2.13, 0.17, ocean, amount * 1.33)
          for (let i = 0; i < 122; i++) {
            const { a, b, c, d, e } = seeds[i + j * 140]
            const u = (sec * (1.25 + c) + b) % 1
            const p = front(a + sec * 0.11, 0.33 - d * 0.56)
            p.y += (0.45 + 2.38 * e) * amount * 4 * u * (1 - u)
            const q = add(p, U, 0.12 + e * 0.34)
            dart(q, p.clone().sub(q), 0.056 + 0.144 * d, i % 3 ? ice : white, amount * 3.33 * (1 - u))
          }
        }
        if (sec < 0.66) return
        const echo = fade * ramp(0.66, 1.17, sec)
        const r = 13.4 + 2.15 * sin(sec * 2.63)
        for (let i = 0; i < 12; i++) {
          const a = (i * tau) / 12 + sec * 0.32
          const b = a + tau / 24
          const peak = pole(water, b, r)
          const h = 2.33 + 0.69 * cos(i * 2.2 + sec * 9)
          star(peak, h * 0.51, sun, echo * 2.66, 0, 0.71)
          glow(peak, h * 2.17, teal, echo * 1.42, h * 1.14)
          stroke(18, s => {
            const ratio = sin(Math.PI * s)
            const x = pole(water, a + (s * tau) / 12, r * (0.73 + 0.24 * ratio), 0.07 + 0.58 * ratio ** 2)
            line(x, 0.11, ice, echo * (0.48 + 1.7 * ratio))
          })
          ring(water, r * 1.27, 0.087, sun, echo * 2, a, tau / 14, R, F, 14)
        }
        ring(water, r, 0.165, ice, echo * 1.63)
        ring(water, r * 1.19, 0.056, sun, echo * 2.42)
        ring(water, r * 1.4, 0.074, teal, echo * 1.76)
        for (let i = 0; i < 177; i++) {
          const { a, b, c, d, e } = seeds[i + 505]
          const u = (b + sec * (0.36 + 0.41 * c)) % 1
          const p = pole(water, a + sec * 0.17, (0.45 + 1.43 * d) * r, (0.31 + u * u * 10) * (0.43 + 0.7 * c))
          const k = echo * sin(Math.PI * u)
          star(p, 0.11 + e * 0.36, i % 3 ? ice : sun, k * 3.47, sec * 0.22)
          if (i % 7 === 0) glow(p, 2.2, teal, k * 0.54)
        }
      }

      const firstDynamic = cursor
      return {
        object,
        update({ time: t }: Frame) {
          cursor = firstDynamic
          view.copy(h.camera.position)
          if (view.lengthSq() < 1) view.copy(h.at(t).marks.view ?? new V(-5, 3, 6))
          ex.copy(origin).sub(view).cross(U).normalize()
          ey.copy(ex).cross(origin.clone().sub(view)).normalize()
          cast(t)
          sky(t)
          rain(t)
          blast(t)
          ink.finish()
          lights.finish()
        },
        dispose() {
          ink.dispose()
          lights.dispose()
          bloom.dispose()
          orb.geometry.dispose()
          shell.dispose()
          scratch.length = 0
        },
      }
    },
  })
}

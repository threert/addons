import type { Host, Frame } from '../../stage/player.ts'
import { defineEffect } from '@threert/vfx/webgpu'
import * as T from 'three/webgpu'
import { normalView, positionLocal, positionViewDirection, uniform, vec3 } from 'three/tsl'

export const playback = 'player'
export const tint = [0.075, 0.86, 1]
export const parameters = [
  {
    id: 'height',
    label: 'Flight height',
    value: 5,
    min: 1,
    max: 9,
    step: 0.1,
  },
]

// Sun eater • four hooked, gold-edged obsidian blades and a furnace at their heart.
type V = T.Vector3
type RGB = [number, number, number]
const v = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z)
const up = v(0, 1, 0)
const { sin, cos, pow, PI, exp, max, min, abs } = Math
const tau = PI * 2
function s(a: number, b: number, x: number) {
  const q = min(1, max(0, (x - a) / (b - a)))
  return q * q * (3 - 2 * q)
}
const env = (t: number, a: number, b: number, c: number, d: number) => s(a, b, t) * s(d, c, t)
const pulse = (t: number, when: number, width: number) => exp(-((t - when) ** 2) / (width * width))
const rand = (k: number) => {
  const f = sin(k * 591.271 + 12) * 48593.4
  return f - Math.floor(f)
}
const hot: RGB = [7, 4.5, 1.75],
  sun: RGB = [4.6, 1.18, 0.083],
  ember: RGB = [2.2, 0.105, 0.016],
  rust: RGB = [0.56, 0.023, 0.011]
const black: RGB = [0.011, 0.003, 0.018],
  bronze: RGB = [0.26, 0.052, 0.017],
  steel: RGB = [0.038, 0.07, 0.095]
const mint: RGB = [0.12, 2.2, 2.95],
  frost: RGB = [1.4, 4.1, 4.9]
const polar = (p: V, r: number, a: number, y = 0) => v(p.x + r * cos(a), p.y + y, p.z + r * sin(a))

// Disjoint strips, rings, sparks and liquid filaments batched by blend mode.
class Ink {
  geom = new T.BufferGeometry()
  p = new T.BufferAttribute(new Float32Array(65532 * 3), 3).setUsage(T.DynamicDrawUsage)
  c = new T.BufferAttribute(new Float32Array(65532 * 4), 4).setUsage(T.DynamicDrawUsage)
  indices = new T.BufferAttribute(new Uint16Array(65532 * 3), 1).setUsage(T.DynamicDrawUsage)
  mat: T.MeshBasicMaterial
  mesh: T.Mesh
  i = 0
  n = 0
  constructor(add: boolean, parent: T.Group) {
    this.geom.setAttribute('position', this.p)
    this.geom.setAttribute('color', this.c)
    this.geom.setIndex(this.indices)
    this.mat = new T.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
      blending: add ? T.AdditiveBlending : T.NormalBlending,
      toneMapped: false,
    })
    this.mat.forceSinglePass = true
    this.mesh = new T.Mesh(this.geom, this.mat)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = add ? 6 : 4
    parent.add(this.mesh)
  }
  start() {
    this.i = this.n = 0
  }
  vertex(p: V, c: RGB, a: number) {
    this.p.setXYZ(this.i, p.x, p.y, p.z)
    this.c.setXYZW(this.i++, c[0], c[1], c[2], a)
  }
  pair(fresh: boolean, p: V, q: V, c: RGB, a = 1, d: RGB = c, b = a) {
    const k = this.i
    if (k > 65529) return
    this.vertex(p, c, a)
    this.vertex(q, d, b)
    if (!fresh) {
      const ix = this.indices.array
      ix[this.n++] = k - 2
      ix[this.n++] = k - 1
      ix[this.n++] = k
      ix[this.n++] = k
      ix[this.n++] = k - 1
      ix[this.n++] = k + 1
    }
  }
  end() {
    this.mesh.visible = this.n > 0
    this.geom.setDrawRange(0, this.n)
    if (this.n) {
      for (const a of [this.p, this.c, this.indices]) {
        a.clearUpdateRanges()
        a.addUpdateRange(0, a === this.indices ? this.n : this.i * a.itemSize)
        a.needsUpdate = true
      }
    }
  }
  dispose() {
    this.geom.dispose()
    this.mat.dispose()
  }
}

// A wrapped, domain-warped vapour texture for the spray and fading edges.
function vapourMap() {
  const n = 256,
    bytes = new Uint8Array(n * n * 4)
  const lut = Float32Array.from({ length: 16384 }, (_, i) => rand(i + 812))
  function noise(x: number, y: number, d: number) {
    const ix = Math.floor(x * d),
      iy = Math.floor(y * d)
    const a = s(0, 1, x * d - ix),
      b = s(0, 1, y * d - iy)
    const hash = (x: number, y: number) => lut[(x & (d - 1)) + 128 * (y & (d - 1))]
    return (
      (hash(ix, iy) * (1 - a) + hash(ix + 1, iy) * a) * (1 - b) +
      (hash(ix, iy + 1) * (1 - a) + hash(ix + 1, iy + 1) * a) * b
    )
  }
  for (let i = 0; i < n * n; i++) {
    const x = ((i % n) + 0.5) / n,
      y = (Math.floor(i / n) + 0.5) / n
    const X = x + 0.27 * noise(x, y, 4) + 0.032 * noise(x, y, 16),
      Y = y + 0.21 * noise(y, x, 8)
    const u =
      0.42 * noise(X, Y, 8) +
      0.26 * noise(X, Y, 16) +
      0.19 * noise(X, Y, 32) +
      0.08 * noise(X, Y, 64) +
      0.05 * noise(X, Y, 128)
    const w = s(0.32, 0.75, u)
    bytes[4 * i] = bytes[4 * i + 1] = bytes[4 * i + 2] = 255
    bytes[4 * i + 3] = Math.round(255 * w * w)
  }
  const tex = new T.DataTexture(bytes, n, n)
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.generateMipmaps = true
  tex.magFilter = T.LinearFilter
  tex.minFilter = T.LinearMipmapLinearFilter
  tex.needsUpdate = true
  return tex
}

class Mist extends Ink {
  uv = new T.BufferAttribute(new Float32Array(65532 * 2), 2).setUsage(T.DynamicDrawUsage)
  constructor(parent: T.Group) {
    super(true, parent)
    this.geom.setAttribute('uv', this.uv)
    this.mat.map = vapourMap()
    this.mesh.renderOrder = 5
  }
  veil(fresh: boolean, p: V, q: V, u: number, v: number, c: RGB, a: number, b = 0, w = 0.63) {
    this.uv.setXY(this.i, u, v)
    this.uv.setXY(this.i + 1, u, v + w)
    this.pair(fresh, p, q, c, a, c, b)
  }
  end() {
    if (this.i) {
      this.uv.clearUpdateRanges()
      this.uv.addUpdateRange(0, this.i * 2)
      this.uv.needsUpdate = true
    }
    super.end()
  }
  dispose() {
    this.mat.map?.dispose()
    super.dispose()
  }
}

function glowMap() {
  const n = 128,
    bytes = new Uint8Array(n * n * 4)
  for (let i = 0; i < n * n; i++) {
    const r = Math.hypot(((i % n) + 0.5) / 64 - 1, (Math.floor(i / n) + 0.5) / 64 - 1)
    bytes[4 * i] = bytes[4 * i + 1] = bytes[4 * i + 2] = 255
    bytes[4 * i + 3] = 255 * pow(max(0, 1 - r), 3.4)
  }
  const tex = new T.DataTexture(bytes, n, n)
  tex.magFilter = tex.minFilter = T.LinearFilter
  tex.needsUpdate = true
  return tex
}

export function create(h: Host) {
  return defineEffect({
    duration: h.duration,
    create() {
      const object = new T.Group(),
        light = new Ink(true, object),
        ink = new Ink(false, object),
        mist = new Mist(object)
      const tex = glowMap()
      const glows = Array.from({ length: 10 }, () => {
        const g = new T.Sprite(
          new T.SpriteMaterial({
            map: tex,
            blending: T.AdditiveBlending,
            depthWrite: false,
            transparent: true,
            toneMapped: false,
          }),
        )
        object.add(g)
        g.renderOrder = 7
        return g
      })
      let gix = 0
      function glow(p: V, r: number, c: RGB, strength: number, ry = r) {
        if (strength < 0.001 || gix === glows.length) return
        const g = glows[gix++]
        g.position.copy(p)
        g.visible = true
        g.scale.set(r, ry, 1)
        g.material.color.setRGB(...c)
        g.material.opacity = strength
      }
      const phase = uniform(0),
        surge = uniform(0)
      const coreMaterial = new T.MeshBasicNodeMaterial()
      const n = positionLocal.normalize()
      const edge = normalView.dot(positionViewDirection).abs().oneMinus()
      const vein = n.y
        .mul(9)
        .add(n.x.mul(4).add(n.z.mul(3)).add(phase).sin().mul(2.2))
        .sub(phase.mul(0.66))
        .sin()
      const fire = edge.pow(2.2).mul(1.8).add(vein.abs().pow(18).mul(0.22)).add(surge)
      coreMaterial.colorNode = vec3(0.038, 0.002, 0.012)
        .add(vec3(4, 0.42, 0.025).mul(fire))
        .add(vec3(3, 4, 2).mul(fire.pow(3)))
      const core = new T.Mesh(new T.SphereGeometry(1, 42, 30), coreMaterial)
      object.add(core)
      let fin = h.at(6.53)
      for (let i = 0; i < 60 && !fin.marks.blade; i++) fin = h.at(6.53 - i / 60)
      const finalPoint = fin.marks.blade!.clone()
      const aim = finalPoint.clone().setY(0).normalize()
      const anchor = h.at(1.5).hero.clone().setY(0.048)
      const cast = h.at(2.7).marks.blade!.clone()
      const across = v(-aim.z, 0, aim.x)
      const eye = v()
      function slash(p: V, vec: V, w: number, c: RGB, strength = 1) {
        if (w < 0.0001 || strength < 0.002) return
        const side = eye.copy(h.camera.position).sub(p).cross(vec).normalize().multiplyScalar(w)
        const a = p.clone().sub(vec),
          b = p.clone().add(vec)
        light.pair(true, a, a, c, 0)
        light.pair(false, p.clone().sub(side), p.clone().add(side), c, strength)
        light.pair(false, b, b, c, 0.3 * strength)
      }
      function ring(
        o: V,
        r: number,
        w: number,
        alpha: number,
        col: RGB,
        a = 0,
        len = tau,
        tilt = 0,
        rot = 0,
        segments = 64,
      ) {
        if (alpha <= 0.002 || r <= 0) return
        const xx = v(cos(rot), 0, sin(rot)),
          yy = v(-sin(rot) * cos(tilt), sin(tilt), cos(rot) * cos(tilt))
        for (let j = 0; j <= segments; j++) {
          const u = j / segments,
            b = a + u * len,
            taper = len === tau ? 1 : sin(u * PI)
          const dir = xx.clone().multiplyScalar(cos(b)).addScaledVector(yy, sin(b))
          const p = o.clone().addScaledVector(dir, r)
          light.pair(!j, p, p.clone().addScaledVector(dir, -w * taper), col, alpha, col, alpha * 0.09)
        }
      }
      function update({ time: t }: Frame) {
        const sample = h.at(t)
        const center = sample.marks.blade?.clone() ?? finalPoint.clone()
        const axis = sample.marks.bladeUp?.clone() ?? fin.marks.bladeUp!.clone()
        const q = new T.Quaternion().setFromUnitVectors(up, axis.normalize())
        light.start()
        ink.start()
        mist.start()
        gix = 0
        for (const g of glows) g.visible = false
        const ignite = s(0.04, 0.45, t),
          gather = s(0.33, 2.35, t),
          launch = s(2.68, 2.98, t)
        const bloom = s(3.17, 3.62, t),
          fold = s(6.17, 6.6, t)
        const beat =
          pulse(t, 1.18, 0.095) +
          pulse(t, 2.64, 0.088) +
          pulse(t, 3.26, 0.12) +
          pulse(t, 4.22, 0.12) +
          pulse(t, 5.13, 0.13) +
          pulse(t, 5.94, 0.12)
        const burst = pulse(t, 6.74, 0.095)
        const live = ignite * s(6.96, 6.73, t)
        const spin = -t * (3.7 + 2.72 * min(t, 2.8)) - 9 * max(0, t - 2.8) + 6 * max(0, t - 3.4)
        const radius =
          (0.12 + 0.43 * gather + 0.24 * launch + 0.5 * bloom + 0.17 * beat + 0.04 * sin(t * 14)) *
            (1 - 0.78 * fold) +
          1.5 * burst
        core.visible = live > 0.001
        core.position.copy(center)
        core.scale.setScalar(radius * live)
        core.rotation.y = -spin * 0.58
        phase.value = t * 8
        surge.value = beat * 0.18 + burst
        if (live > 0.001) {
          glow(center, radius * 10, ember, live * (0.45 + 0.25 * beat))
          glow(center, radius * (10 + beat * 8), sun, live * (0.38 + 0.52 * beat), radius * 0.83)
          for (let i = 0; i < 3; i++) {
            ring(
              center,
              radius * (1.2 + i * 0.23),
              0.065 * radius,
              live * 1.6,
              i === 0 ? hot : sun,
              spin * 0.68 + 2 * i,
              4.8,
              0.64 + i * 0.88,
              spin * 0.29 + 1.8 * i,
              40,
            )
          }
        }
        // The blade spines bend up out of the plane so the profile reads at grazing angles.
        const R =
          (0.37 * ignite + 2.36 * s(0.44, 2.26, t) + 0.68 * launch + 4.28 * bloom + 0.67 * beat) * (1 - fold)
        function blade(r: number, a: number, y: number) {
          return v(cos(a) * r * R, y * R, sin(a) * r * R)
            .applyQuaternion(q)
            .add(center)
        }
        if (R > 0.01) {
          for (let k = 0; k < 4; k++) {
            const a = spin + (k * PI) / 2,
              sign = k % 2 === 0 ? 1 : -1
            const height = (u: number) => sign * (0.254 * u + 0.066 * sin(PI * 2 * u) + bloom * 0.077 * u)
            const breadth = (u: number) =>
              (1 - u) * (0.83 + 0.46 * sin(PI * u) + 0.56 * max(0, 1 - abs(u - 0.39) * 8.4))
            const curve = (u: number) => a + 0.74 * u * u - 0.15 * sin(PI * u)
            for (let j = 0; j <= 32; j++) {
              const u = j / 32,
                r = 0.135 + 0.865 * u
              const bend = curve(u),
                w = breadth(u),
                y = height(u)
              const p = blade(r, bend - w * 0.54, y),
                mid = blade(r, bend - w * 0.31, y + 0.075 * (1 - u))
              ink.pair(!j, p, mid, bronze, 0.96, steel, 0.98)
              light.pair(!j, p, blade(r, bend - w * 0.26, y + 0.045), hot, 1.15, sun, 0.48)
              // trailing bevel is a separate dark face, rendered below
            }
            for (let j = 0; j <= 32; j++) {
              const u = j / 32,
                r = 0.135 + 0.865 * u,
                bend = curve(u)
              const w = breadth(u),
                y = height(u)
              const mid = blade(r, bend - w * 0.31, y + 0.075 * (1 - u)),
                b = blade(r, bend + w * 0.54, y - 0.13 * (1 - u) * sign)
              ink.pair(!j, mid, b, black, 0.98, rust, 0.86)
              light.pair(!j, b, blade(r, bend + w * 0.4, y - 0.11 * (1 - u) * sign), sun, 0.9, ember, 0.04)
            }
            // Narrow blue inlay across the black flank of each hooked blade.
            for (let j = 0; j <= 24; j++) {
              const u = 0.14 + (0.74 * j) / 24,
                r = 0.135 + 0.865 * u
              const b = curve(u) + breadth(u) * 0.18,
                y = height(u) - 0.056 * (1 - u) * sign
              const w = 0.083 * sin((PI * j) / 24)
              light.pair(!j, blade(r, b, y), blade(r, b - w, y + 0.39 * w), frost, 0.61, mint, 0.09)
            }
            for (let f = 0; f < 4; f++) {
              for (let j = 0; j <= 32; j++) {
                const u = j / 32,
                  phi = a + 0.74 + u * (1.35 + 0.45 * f)
                const y = height(1) * (1 - u * 0.76) + 0.022 * sin(u * 6 + f)
                const r = 1 - u * 0.21 - f * 0.035
                const width = (1 - u) * (f === 0 ? 0.31 : 0.026)
                const c = f === 0 ? ember : f === 1 ? hot : sun
                light.pair(
                  !j,
                  blade(r, phi, y),
                  blade(r - width, phi, y - width * 0.33 * sign),
                  c,
                  (1 - u) * (f === 0 ? 0.91 : 1),
                  c,
                  f === 0 ? 0 : (1 - u) * 0.5,
                )
              }
            }
            const tip = blade(1, a + 0.74, height(1))
            glow(tip, R * 0.54, sun, 0.55)
            for (let j = 0; j < 12; j++) {
              const x = (rand(j * 7 + k) + t * (1.9 + rand(j + 4) * 0.44)) % 1
              const b = a + 0.74 + 2.86 * x,
                r = 1 + x * rand(j * 3 + 9) * 0.51
              const y = height(1) + x * (rand(j + 20) - 0.51) * 0.62
              const p = blade(r, b, y),
                dir = p.clone().sub(blade(r, b + 0.11, y))
              slash(p, dir, 0.013 * R * (1 - x), j % 2 ? hot : sun, (1 - x) ** 2)
            }
          }
        }
        // Wind charge. The same streamlines feed the blade from the tips of the ripples.
        const pointAt = (u: number) => h.at(u).marks.blade?.clone() ?? finalPoint.clone()
        const warm = env(t, 0.04, 0.57, 2.73, 2.96)
        const wound = env(t, 0.18, 1.02, 2.61, 2.9)
        const arm = sample.bones.RightHand.clone()
        if (t < 3.65) {
          const ground = env(t, 0.1, 0.64, 2.64, 3.54)
          glow(anchor, 6.8, sun, ground * 0.26)
          // Silver water spinning in reverse, as if pulled upward.
          for (let k = 0; k < 11; k++) {
            const i = k % 3,
              a = 0.57 * k + 2.35 * (i + 1) * t
            const r =
              (0.79 + 0.73 * i + 0.16 * sin(k * 15 + t * 3.5)) * (0.44 + 0.56 * s(0.12, 0.82, t)) +
              4.6 * s(2.62, 3.62, t)
            ring(
              anchor,
              r,
              0.13 + 0.083 * i,
              ground * (0.36 + 0.17 * sin(k + t * 4)),
              i === 1 ? sun : mint,
              a,
              1 + i * 0.8,
              0,
              0,
              29,
            )
            ring(
              anchor,
              r + 0.1,
              0.041,
              ground * 0.68,
              i === 1 ? hot : frost,
              a + 0.4,
              0.6 + i * 0.48,
              0,
              0,
              23,
            )
          }
          // Floating amber dust follows the forearm's movement through the cast.
          if (warm > 0) {
            const mid = sample.bones.Hips.clone().lerp(arm, 0.6)
            glow(arm, 1.36, sun, warm * 0.64)
            for (let i = 0; i < 4; i++) {
              const a = i * PI * 0.5 - 9 * t
              for (let j = 0; j <= 20; j++) {
                const u = j / 20,
                  b = a + u * 6
                const p = mid.clone().lerp(center, u)
                const radius = (0.12 + 0.1 * sin(u * PI)) * (1 - u * 0.84)
                const width = 0.044 * pow(sin(u * PI), 0.7)
                const tail = polar(p, radius, b)
                light.pair(!j, tail, tail.clone().addScaledVector(up, width), i === 0 ? frost : sun, warm)
              }
            }
          }
          for (let k = 0; k < 5 && wound > 0; k++) {
            const a = (k * tau) / 5 - t * 2.45
            const stream = (u: number, offset: number) => {
              const r =
                pow(1 - u, 0.73) * (2.07 + 0.35 * sin(k * 16) + 0.12 * sin(u * 8 + t * 7)) + 0.1 + offset
              return polar(anchor.clone().lerp(center, u), r, a - 3.5 * u - 0.67 * pow(u, 3))
            }
            for (let lane = 0; lane < 3; lane++) {
              const head = lane === 0 ? 1 : (t * 1.37 + rand(k * 7 + lane)) % 1.42
              const boost = lane === 0 ? 0.21 : 1
              const col = lane === 0 ? (k % 2 ? rust : mint) : k % 2 ? sun : frost
              for (let j = 0; j <= 32; j++) {
                const f = j / 32,
                  u = lane === 0 ? f : min(1, max(0, head - (1 - f) * 0.38))
                const radius = lane === 0 ? 0.24 : 0.041
                const off = lane === 0 ? 0 : (lane * 0.135 - 0.19) * sin(u * 7)
                const p = stream(u, off)
                const amp = pow(sin(PI * f), 0.8)
                const w = radius * amp
                if (lane === 0) {
                  mist.veil(
                    !j,
                    p,
                    stream(u, w * 2.82).addScaledVector(up, -w * 0.84),
                    u * 1.4 - t * 0.67,
                    k,
                    k % 2 ? ember : mint,
                    wound * amp * 0.89,
                  )
                }
                light.pair(
                  !j,
                  p,
                  stream(u, w + off).addScaledVector(up, w * 0.4),
                  col,
                  wound * boost,
                  col,
                  lane === 0 ? 0 : 0.58 * wound,
                )
              }
            }
          }
          for (let i = 0; i < 154 && ground > 0; i++) {
            const speed = 0.4 + 0.59 * rand(i + 39)
            const u = (t * speed + rand(i + 25)) % 1,
              b = rand(i) * tau - 2.3 * t - u * 2.6
            const amp = ground * pow(sin(PI * u), 0.6)
            const lifted = (2.2 + rand(i + 74)) * (1 - u) + 0.23
            const p = polar(anchor.clone().lerp(cast, u), lifted, b)
            p.y += 0.33 * sin(PI * u) * sin(t * 4 + i)
            const extent = 0.032 + 0.19 * rand(i + 5) ** 4
            const dir = v(lifted * sin(b), 1.5, -lifted * cos(b))
              .normalize()
              .multiplyScalar(extent)
            slash(p, dir, amp * (0.018 + 0.022 * rand(4 * i)), i % 5 === 0 ? mint : i % 3 ? sun : hot, amp)
          }
          const fire = pulse(t, 2.72, 0.074)
          glow(cast, 8, hot, fire * 1.8)
          glow(cast, 18, hot, fire * 1.9, 0.38)
          const throwAxis = Math.atan2(across.z, across.x)
          for (let i = 0; i < 3; i++) {
            const u = (t - 2.69 - i * 0.063) / 0.377
            if (u < 0 || u > 1) continue
            const p = cast.clone().addScaledVector(aim, 1.4 * i + u * 2)
            const r = (1 - (1 - u) ** 3) * (3.6 - 0.45 * i)
            ring(
              p,
              r,
              r * 0.134,
              0.98 * (1 - u),
              i === 1 ? mint : sun,
              u * 4 + i * 2.61,
              3.41,
              PI / 2,
              throwAxis,
            )
            ring(p, r, 0.079, 1.4 * (1 - u), hot, u * 4 + i * 2.61, 3.41, PI / 2, throwAxis)
            for (let j = 0; j <= 36; j++) {
              const x = j / 36,
                b = u * 4 + i * 2.61 + 3.41 * x
              const dir = across.clone().multiplyScalar(cos(b)).addScaledVector(up, sin(b))
              mist.veil(
                !j,
                p.clone().addScaledVector(dir, r),
                p.clone().addScaledVector(dir, r * 0.63),
                x * 1.3 + u,
                i * 0.32,
                i === 1 ? mint : sun,
                (1 - u) * sin(x * PI) * 1.28,
              )
            }
          }
        }
        if (t > 2.69 && t < 3.94) {
          const u = t - 2.69
          // Braided vapour, wound around the actual flight path.
          const tail = s(3.8, 3.14, t),
            paths: V[] = []
          for (let j = 0; j <= 44; j++) {
            paths.push(pointAt(min(3.22, t) - (j * 0.46) / 44))
          }
          for (let k = 0; k < 11; k++) {
            const phase = k * 2.4
            for (let j = 0; j < paths.length; j++) {
              const x = j / 44,
                p = paths[j],
                f = p.distanceTo(cast) / 26
              const a = phase - 14 * f - 9 * u
              const r =
                (k === 0 ? 0 : 0.54 + 1.22 * rand(k + 58)) *
                (0.88 + 0.27 * sin(7 * f + phase)) *
                (1 - 0.63 * s(3.13, 3.52, t))
              const e = v(0, sin(a), 0).addScaledVector(across, cos(a))
              const w = (k === 0 ? 0.46 : k % 3 ? 0.12 : 0.48) * (1 - 0.87 * x)
              const strength = tail * s(0.01, 0.12, f) * (1 - x * 0.72)
              const c = k === 0 ? hot : k % 3 === 0 ? ember : k % 2 ? mint : sun
              light.pair(
                !j,
                p.clone().addScaledVector(e, r),
                p
                  .clone()
                  .addScaledVector(e, r + w)
                  .addScaledVector(up, 0.6 * w),
                c,
                strength,
                c,
                0,
              )
            }
          }
          for (let i = 0; i < 99; i++) {
            const f = rand(i + 7),
              b = rand(i) * tau - u * 4,
              dt = t - 2.862 - f * 0.295
            if (dt < 0 || dt > 0.72) continue
            const p = cast.clone().lerp(finalPoint, f)
            const r = 0.65 + dt * 4.8 * rand(i + 22)
            p.addScaledVector(across, cos(b) * r).addScaledVector(up, sin(b) * r - dt * dt * 3)
            const w = 0.016 + 0.046 * rand(i + 42)
            slash(
              p,
              aim.clone().multiplyScalar(0.31 * exp(-dt * 4) + 0.045),
              w * (1 - dt),
              i % 4 ? sun : mint,
              1 - dt / 0.72,
            )
          }
          // Paired sheets of water split down the flight line.
          for (let i = 0; i < 8; i++) {
            const f = (i + 1) / 9,
              u = (t - 2.88 - 0.31 * f) / 0.69
            if (u < 0 || u > 1) continue
            const p = cast.clone().lerp(finalPoint, f).setY(0.055)
            const r = u * 4.6
            ring(p, r, 0.37, 0.53 * (1 - u), mint, 0, tau)
            for (let k = 0; k < 11; k++) {
              const c = rand(9 * i + k),
                dir = k % 2 ? 1 : -1
              const pp = p
                .clone()
                .addScaledVector(across, dir * r * (0.4 + 0.4 * c))
                .addScaledVector(up, u * (1 - u) * 4.3 * c)
              slash(
                pp,
                v(0, 0.28 * (1 - 2 * u), 0).addScaledVector(across, 0.13 * dir),
                0.06,
                frost,
                0.72 * (1 - u),
              )
            }
          }
        }
        // A pressure wave and a whirlpool hold the vortex to the surface.
        const foot = finalPoint.clone().setY(0.091)
        const storm = env(t, 3.14, 3.67, 6.18, 6.62)
        const lift = env(t, 3.15, 3.5, 6.4, 7.13)
        const release = env(t, 6.57, 6.74, 7.06, 8.1)
        const lake = env(t, 3.16, 3.49, 7.11, 9.66)
        if (lake > 0) {
          // Tattered warm mist casts the silhouette of the waterline in relief.
          for (let k = 0; k < 3; k++) {
            const a = k * 2.094 + 1.7 * t
            for (let j = 0; j <= 48; j++) {
              const u = j / 48,
                b = a + u * 2.75
              const r = (5 + 2.8 * sin(u * 5 + k) + 3.7 * release + 3.2 * s(7.21, 8.6, t)) * lake
              const p = polar(foot, r, b)
              const q = polar(foot, r + 3.6, b + 0.33, 3.54 + 0.54 * sin(u * 9 + t * 4))
              mist.veil(
                !j,
                p,
                q,
                u * 0.85 - t * 0.43,
                t * 0.21 + k * 0.4,
                k === 2 ? frost : mint,
                lake * sin(u * PI) * 0.76,
              )
            }
          }
          for (let j = 0; j < 6; j++) {
            const u = (t - [3.17, 4.2, 5.1, 5.94, 6.7, 6.88][j]) / (j < 4 ? 1.46 : 2.73)
            if (u < 0 || u >= 1) continue
            const r = (j < 4 ? 13 : 22) * pow(u, 0.63)
            ring(foot, r, max(0.24, r * 0.096), (0.76 - u * 0.65) * lake, j === 4 ? hot : mint)
            ring(foot, r + 0.23, 0.16, lake * (1 - u), j % 2 ? frost : sun)
            for (let k = 0; k < 8; k++) {
              const a = k * 0.786 + rand(k) * 0.15
              ring(
                foot,
                r * (0.79 + 0.17 * rand(k + 7)),
                0.07 + 0.24 * rand(k),
                lake * (1 - u) * 0.6,
                frost,
                a,
                0.61,
                0,
                0,
                16,
              )
            }
          }
          for (let j = 0; j < 18; j++) {
            const a = j * 6.11 - 1.93 * t
            const r = (0.9 + 8 * rand(78 + j)) * (0.32 + 0.68 * lake) + s(6.68, 8.63, t) * 6
            const w = rand(j + 34)
            for (let i = 0; i <= 24; i++) {
              const u = i / 24,
                b = a + u * 1.86,
                z = r + u * 2
              const p = polar(foot, z, b, 0.11 * w * sin(PI * u))
              const q = polar(foot, z - w * sin(PI * u), b)
              light.pair(!i, p, q, j % 5 ? mint : sun, lake * 0.45 * sin(PI * u), steel, 0)
            }
          }
        }
        if (lift > 0) {
          glow(foot, 15, mint, lift * 0.54, 7)
          // Torn sheets of spray roll inward from a rotating crown.
          for (let i = 0; i < 7; i++) {
            const a = (i * tau) / 7 - 3.2 * t
            for (let j = 0; j <= 24; j++) {
              const u = j / 24,
                b = a + u * 1.54,
                r = (1.6 + u * 4.3) * (0.42 + 0.58 * lift)
              const height = (1 - u) * 3.6 * lift + 0.17
              const p = polar(foot, r, b, height)
              const q = polar(foot, r - 0.42 * sin(u * PI), b, height * (1 - 0.86 * sin(u * PI)))
              const power = lift * sin(u * PI) * (0.18 + 0.17 * (0.5 + 0.5 * sin(9 * t + i + u * 9)))
              light.pair(!j, p, q, mint, power, steel, 0)
              mist.veil(!j, p, polar(foot, r + 1.46, b), u + t * 0.72, i * 0.37, mint, power * 3.42)
            }
          }
          for (let i = 0; i < 206; i++) {
            const a = rand(i) * tau - 3.85 * t
            const x = (rand(7 * i + 11) + t * (0.42 + 0.9 * rand(i + 5))) % 1
            const r = (3 + 6 * rand(i + 20)) * pow(1 - x, 0.72)
            const y = pow(x, 1.5) * (4 + 2 * rand(i + 19)) * lift
            const p = polar(foot, r, a, y)
            const dir = v(sin(a) * r * 0.3, 0.47 + x, -cos(a) * r * 0.3)
            slash(
              p,
              dir.multiplyScalar(0.06 + rand(7 * i) ** 2 * 0.23),
              0.026 + 0.073 * rand(i + 18),
              i % 6 ? mint : frost,
              lift * (1 - x * x),
            )
          }
        }
        if (storm > 0) {
          const age = t - 3.15
          // Two coiling scythes spin out from the furnace, with finer edge filaments.
          const breathing = 1 + 0.068 * sin(5.7 * t) + beat * 0.21
          const size = storm * breathing
          const wind = (a: number, u: number, lane: number, off: number) => {
            const b = a + 5.82 * u + u * u * 1.68 + lane * 0.045
            const r = (2 + 7.84 * pow(u, 0.59) + 0.14 * sin(10 * t + u * 12) + lane * 0.52) * size
            const y = (0.35 + u * (9.4 + 1.28 * sin(5 * t)) + 0.67 * sin(8 * u + lane * 0.42) - off) * size
            return polar(center, r - off * 0.87 * size, b, y)
          }
          for (let i = 0; i < 2; i++) {
            const a = i * PI - 5.66 * age
            for (let lane = -1; lane < 5; lane++) {
              for (let j = 0; j <= 68; j++) {
                const u = j / 68
                const w = pow(sin(PI * u), 0.74)
                const width = lane === 0 ? 1.67 : lane === -1 ? 2.75 : lane === 1 ? 0.31 : 0.08
                const p = wind(a, u, lane, 0),
                  q = wind(a, u, lane, width * w)
                const pulse = 0.77 + 0.23 * sin(15 * u + 7 * t + i)
                if (lane < 0) ink.pair(!j, p, q, black, w * 0.59 * storm, bronze, 0)
                else {
                  const col = lane === 0 ? ember : lane === 1 ? hot : lane === 2 ? sun : ember
                  const intensity = lane === 0 ? 0.47 : lane === 1 ? 0.92 : 0.54
                  if (lane === 0) {
                    mist.veil(
                      !j,
                      p,
                      wind(a, u, lane, 3.76 * w),
                      2.4 * u - age * 0.78,
                      i + 0.26 * t,
                      ember,
                      storm * w * (1.21 + 0.49 * pulse),
                    )
                  }
                  light.pair(
                    !j,
                    p,
                    q,
                    col,
                    w * storm * intensity * pulse,
                    lane === 1 ? sun : rust,
                    lane === 1 ? 0.32 * w : 0,
                  )
                }
              }
            }
            // Wind-carried cinders leave tangential streaks.
            for (let j = 0; j < 98; j++) {
              const u = (rand(j + 98 * i) + t * 0.41) % 1
              const b = a + 1.47 * rand(j + 4) * sin(j)
              const lane = rand(j + 10) * 7 - 3
              const p = wind(b, u, lane, 1.8 * rand(i * 87 + j))
              const dir = p
                .clone()
                .sub(wind(b + 0.026 + rand(j * 6 + 84) * 0.073, u, lane, 1.8 * rand(i * 87 + j)))
              slash(p, dir, 0.038 + 0.083 * rand(j + 484), j % 3 ? sun : hot, storm * pow(sin(u * PI), 0.43))
            }
          }
          for (let i = 0; i < 5; i++) {
            const a = 3.6 * age + (tau * i) / 5
            const r = storm * (8.1 + i * 1.45)
            const z = (3.66 - i * 0.86) * storm
            const p = center.clone().addScaledVector(up, z)
            ring(
              p,
              r,
              0.14 + 0.17 * sin(i) ** 2,
              storm * 0.47,
              i % 3 ? sun : mint,
              a,
              2.35,
              0.24,
              0.52 * i + age,
            )
          }
        }
        // Oblique cuts accelerate through the vortex in alternating directions.
        const bladeAngle = Math.atan2(across.z, across.x)
        const cuts = [3.18, 3.61, 4.15, 4.45, 5.04, 5.49, 5.88, 6.14]
        for (let k = 0; k < cuts.length; k++) {
          const u = (t - cuts[k]) / 0.59
          if (u < 0 || u > 1) continue
          const a = k % 2 === 0 ? 1 : -1
          const turn = bladeAngle + 0.24 * sin(k * 9.1)
          const slope = a * (0.47 + 0.31 * rand(k))
          const angle = PI * (0.16 + 2.5 * u - u * u)
          const sweep = 0.34 + 4.5 * pow(sin(u * PI), 0.65)
          const p = finalPoint.clone().addScaledVector(up, 2.8)
          const r = (12.2 + rand(k) * 2) * (1 - 0.47 * pow(1 - u, 3))
          const f = sin(u * PI)
          const col = k % 2 ? mint : sun
          for (let j = 0; j <= 46; j++) {
            const x = j / 46,
              a = angle + sweep * x
            const dir = v(
              cos(turn) * cos(a) - sin(turn) * cos(slope) * sin(a),
              sin(slope) * sin(a),
              sin(turn) * cos(a) + cos(turn) * cos(slope) * sin(a),
            )
            mist.veil(
              !j,
              p.clone().addScaledVector(dir, r),
              p.clone().addScaledVector(dir, r - 4.6 * sin(x * PI)),
              2 * x + u,
              k * 0.3 - 0.42 * u,
              col,
              f * sin(x * PI) * 1.7,
            )
          }
          ring(p, r, 1.9, 0.79 * f, col, angle, sweep, slope, turn, 56)
          ring(p, r, 0.34, 1.76 * f, k % 2 ? frost : hot, angle, sweep, slope, turn, 56)
          ring(p, r + 0.36, 0.16, f, col, angle + 0.25, sweep * 0.76, slope, turn, 42)
          ring(p, r + 0.98, 0.14, 0.61 * f, col, angle + 0.74, sweep * 0.46, slope, turn, 36)
        }
        // Draw the upper and lower currents into a single edge before the last cut.
        const compression = env(t, 6.18, 6.44, 6.57, 6.72)
        if (compression > 0) {
          for (let k = 0; k < 86; k++) {
            const a = k * 1.78,
              b = (rand(k + 5) - 0.48) * 2.63
            const dir = v(cos(b) * cos(a), sin(b), cos(b) * sin(a))
            const fall = 1 - s(6.18 + rand(k) * 0.22, 6.68, t)
            const p = finalPoint.clone().addScaledVector(dir, 0.24 + fall * (4.2 + rand(k + 8) * 9))
            slash(p, dir.multiplyScalar(1.14 * fall + 0.19), 0.075, k % 5 === 0 ? mint : sun, compression)
          }
          for (let k = 0; k < 3; k++) {
            const r = s(6.68, 6.15, t) * (10 + k) + 0.61
            ring(finalPoint, r, 0.25, compression, k === 1 ? frost : sun, 0, tau, 0.42 + k * 0.51, -t * 4 + k)
          }
        }
        const flower = env(t, 6.54, 6.7, 7.02, 7.64)
        if (flower > 0) {
          const growth = s(6.51, 6.83, t)
          const shatter = s(6.87, 7.63, t)
          const r = 0.22 + 12.4 * growth + 7.9 * shatter
          const turn = bladeAngle - 0.25 + 0.59 * growth
          const pitch = 1.17
          const dx = v(cos(turn), 0, sin(turn))
          const dy = v(-sin(turn) * cos(pitch), sin(pitch), cos(turn) * cos(pitch))
          const normal = v().crossVectors(dx, dy)
          // Four curved blades turn face-on as the storm splits open.
          const point = (x: number, b: number, depth = 0) =>
            finalPoint
              .clone()
              .addScaledVector(dx, r * cos(b) * x)
              .addScaledVector(dy, r * sin(b) * x)
              .addScaledVector(normal, depth * r)
          const spin = -0.29 + 2.83 * (1 - growth) + 1.14 * shatter
          const hole = 0.044 + 0.76 * shatter
          for (let i = 0; i < 4; i++) {
            const a = spin + i * PI * 0.5
            const gold = i % 2 === 0
            for (let l = 0; l < 6; l++) {
              for (let j = 0; j <= 36; j++) {
                const u = j / 36,
                  x = hole + (1 - hole) * u
                const b = a + 0.92 * u * u
                const w = (0.12 + 0.71 * pow(1 - u, 1.37)) * (1 - 0.77 * shatter) * (1 - u ** 6)
                const z = 0.08 * sin(u * PI) * (gold ? 1 : -1)
                const p = point(x, b, z)
                const q = point(x, b + w, z)
                if (l === 0) {
                  ink.pair(!j, p, q, black, 0.93 * flower, steel, 0.32 * flower)
                  mist.veil(
                    !j,
                    p,
                    point(x, b + w * 1.74, z),
                    u + t * 0.71,
                    i * 0.39,
                    gold ? ember : mint,
                    flower * 1.26,
                  )
                } else if (l === 1) light.pair(!j, p, q, gold ? ember : mint, 0.78 * flower, rust, 0)
                else if (l === 2)
                  light.pair(
                    !j,
                    p,
                    point(x, b + w * 0.21, z),
                    hot,
                    1.15 * flower,
                    gold ? sun : frost,
                    0.46 * flower,
                  )
                else {
                  const y = b + w * (0.43 + (l - 3) * 0.51)
                  light.pair(
                    !j,
                    point(x, y, z),
                    point(x, y + w * 0.086, z),
                    gold ? sun : frost,
                    flower * 0.9,
                    ember,
                    0,
                  )
                }
              }
            }
            for (let l = 0; l < 3; l++) {
              const b = a + 0.92 + l * 0.12,
                x = 1 + 0.028 * l
              ring(
                finalPoint,
                r * x,
                (l === 0 ? 0.097 : 0.012) * r,
                flower * (l === 0 ? 0.61 : 0.99),
                gold ? sun : mint,
                b,
                1.28 - l * 0.3,
                pitch,
                turn,
                36,
              )
            }
          }
          glow(finalPoint, 22, hot, pulse(t, 6.73, 0.064) * 1.16)
          glow(finalPoint, 46, sun, flower * 0.88, 1.07)
          glow(finalPoint, 1.14, sun, flower * 0.83, 32)
          for (let i = 0; i < 3; i++) {
            ring(
              finalPoint,
              r * (0.16 + 0.026 * i),
              0.42,
              flower * 1.28,
              i % 2 ? hot : sun,
              spin * 4 + i * 2.11,
              3.3,
              pitch + 0.61 * i,
              turn + i,
            )
          }
        }
        if (t >= 6.68 && t < 9.62) {
          const u = t - 6.68
          glow(foot, 26, mint, release * 0.37, 7)
          // Ballistic spray, split along the wake of the four blades.
          for (let k = 0; k < 264; k++) {
            const a = tau * rand(k + 19)
            const life = 0.6 + rand(k * 5 + 4) * 2.07
            const f = (u - 0.19 * rand(k + 7)) / life
            if (f <= 0 || f >= 1) continue
            const amp = s(1, 0.53, f)
            const speed = 4 + rand(k + 10) * 17
            const r = (1 - (1 - f) ** 3) * speed
            const apex = rand(k + 41) ** 2 * 16
            const y = 4 * f * (1 - f) * apex
            const b = a + f * 0.46
            const p = polar(finalPoint, r, b, y - f * 4.82)
            const d = v(
              (1 - f) ** 2 * cos(b),
              (1 - 2 * f) * apex * 0.088 - 0.14,
              (1 - f) ** 2 * sin(b),
            ).normalize()
            const length = (0.15 + rand(k + 8) ** 3 * 1.82) * pow(1 - f, 3) + 0.071
            const col = k % 7 === 0 ? frost : k % 3 ? sun : hot
            slash(p, d.multiplyScalar(length), (0.036 + 0.074 * rand(k * 2)) * amp, col, amp)
            if (k % 4 === 0) {
              for (let j = 0; j <= 12; j++) {
                const z = max(0, f - j * 0.014),
                  h = 4 * z * (1 - z) * apex - z * 4.82
                const p = polar(finalPoint, speed * (1 - (1 - z) ** 3), a + z * 0.46, h)
                const taper = 1 - j / 12
                light.pair(
                  !j,
                  p,
                  p.clone().addScaledVector(up, 0.17 * taper),
                  k % 7 ? ember : mint,
                  0.71 * amp * taper,
                )
              }
            }
          }
          for (let k = 0; k < 24; k++) {
            const life = 1.34 + rand(k) * 1.02
            const f = (u - 0.03 - 0.23 * rand(k + 10)) / life
            if (f <= 0 || f >= 1) continue
            const a = (k * tau) / 24
            const size = rand(k * 2 + 1)
            const amp = sin(f * PI)
            const distance = (2.2 + size * 6.9) * pow(f, 0.54) + 3.1
            // Branching fans of water, from dense bases to wisps.
            for (let j = 0; j <= 22; j++) {
              const z = j / 22,
                height = (1.9 + size * 6.3) * z * amp
              const b = a + z * 0.26
              const r = distance + z * z * (2.25 + 1.81 * size)
              const p = polar(foot, r, b, height)
              const q = polar(foot, r - 0.8 * (1 - z), b + 0.28 * (1 - z), height * (0.48 + 0.52 * z))
              light.pair(!j, p, q, mint, amp * (1 - z * z) * 0.11, steel, 0)
              mist.veil(
                !j,
                p,
                q,
                0.34 * z + 0.19 * k + f * 0.18,
                k * 0.23 + f * 0.39,
                mint,
                amp * (1 - z * z) * 1.34,
                0.06 * amp,
                0.28,
              )
            }
            for (let j = 0; j < 12; j++) {
              const b = a + 0.48 * rand(k * 15 + j)
              const radius = distance + rand(k * 12 + j) * 6
              const p = polar(foot, radius, b, amp * (2 + size * 8) * rand(k * 41 + j))
              slash(p, v(0.16 * cos(b), 0.41 * (1 - 2 * f), 0.16 * sin(b)), 0.076 * amp, frost, 0.7 * amp)
            }
          }
        }
        light.end()
        ink.end()
        mist.end()
      }
      return {
        object,
        update,
        dispose() {
          core.geometry.dispose()
          coreMaterial.dispose()
          tex.dispose()
          for (const g of glows) g.material.dispose()
          light.dispose()
          ink.dispose()
          mist.dispose()
        },
      }
    },
  })
}

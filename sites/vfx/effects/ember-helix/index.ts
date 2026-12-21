import * as T from 'three/webgpu'
import {
  normalView,
  positionViewDirection,
  positionLocal,
  vec3,
  uniform,
  mix,
  sin as wave,
  uv,
  texture,
  vec2,
} from 'three/tsl'
import type { Host, Frame } from '../../stage/player.ts'

export const playback = 'frame'
export const tint = [1, 0.18, 0.035]
export const parameters = [
  {
    id: 'height',
    label: 'Flight height',
    value: 5,
    min: 1,
    max: 9,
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

const { sin, cos, sqrt, PI, pow, min, max } = Math
const tau = 2 * PI
const sat = (x: number) => max(0, min(1, x))
function smooth(a: number, b: number, x: number) {
  const u = sat((x - a) / (b - a))
  return u * u * (3 - 2 * u)
}
const frac = (x: number) => x - Math.floor(x)
type RGB = [number, number, number]
type Pt = [number, number, number, ...RGB, number]
const ember: RGB = [1.6, 0.031, 0.05],
  coral: RGB = [3, 0.16, 0.035],
  gold: RGB = [5, 1.7, 0.19],
  white: RGB = [8, 5, 2.4],
  red: RGB = [0.41, 0.002, 0.023],
  black: RGB = [0.012, 0.001, 0.019]
function col(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]
}
function polar(r: number, y: number, a: number, c: RGB, o = 1): Pt {
  return [r * cos(a), y, r * sin(a), ...c, o]
}
class Silk {
  xyz: number[] = []
  rgba: number[] = []
  tri: number[] = []
  strip(n: number, f: (u: number) => Pt[]) {
    for (let i = 0; i <= n; i++) {
      const row = f(i / n),
        m = row.length
      for (let j = 0; j < m; j++) {
        const k = this.xyz.length / 3,
          p = row[j]!
        this.xyz.push(p[0], p[1], p[2])
        this.rgba.push(p[3], p[4], p[5], p[6])
        if (i && j) this.tri.push(k - m - 1, k - m, k, k, k - 1, k - m - 1)
      }
    }
  }
  bake() {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(this.xyz, 3))
    g.setAttribute('color', new T.Float32BufferAttribute(this.rgba, 4))
    g.setIndex(this.tri)
    return g
  }
}
export function create(h: Host) {
  const object = new T.Group(),
    Y = new T.Vector3(0, 1, 0)
  const resources = new Set<{ dispose: () => void }>()
  function own<R extends { dispose: () => void }>(r: R) {
    resources.add(r)
    return r
  }
  let seed = h.seed | 0
  function rand() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  function group(root: T.Object3D = object) {
    const g = new T.Group()
    root.add(g)
    return g
  }
  function draw(s: Silk | T.BufferGeometry, parent: T.Object3D, add = true, order = add ? 3 : 1) {
    const mat = own(
      new T.MeshBasicMaterial({
        vertexColors: true,
        side: T.DoubleSide,
        transparent: true,
        depthWrite: false,
        blending: add ? T.AdditiveBlending : T.NormalBlending,
        fog: false,
        toneMapped: false,
        forceSinglePass: true,
      }),
    )
    const m = new T.Mesh(own(s instanceof Silk ? s.bake() : s), mat)
    parent.add(m)
    m.renderOrder = order
    return m
  }
  // Hold the last stable center and orientation after the track disappears.
  const last = h.at(6.5)
  const hit = last.marks.blade!.clone()
  const finalAxis = last.marks.bladeUp!.clone()
  const weapon = group(),
    spin = group(weapon),
    heart = group(weapon)
  // A glassy garnet with rolling currents inside its corona.
  const phase = uniform(0)
  const orbMat = own(new T.MeshBasicNodeMaterial())
  const facing = normalView.dot(positionViewDirection).abs()
  const p = positionLocal
  const grain = wave(
    p.y
      .mul(16)
      .add(p.x.mul(3))
      .add(wave(p.z.mul(5).add(phase)).mul(2))
      .add(phase),
  )
  const fire = facing.oneMinus().add(grain.mul(0.05)).clamp()
  orbMat.colorNode = mix(vec3(0.004, 0.0003, 0.024), vec3(0.32, 0.001, 0.051), fire.pow(2.7))
    .add(vec3(6, 0.32, 0.094).mul(fire.pow(5)))
    .add(vec3(11, 7, 3).mul(fire.pow(10)))
  orbMat.toneMapped = false
  orbMat.fog = false
  const orb = new T.Mesh(own(new T.SphereGeometry(1, 48, 32)), orbMat)
  heart.add(orb)
  const pixels = new Uint8Array(128 * 128 * 4)
  for (let y = 0; y < 128; y++)
    for (let x = 0; x < 128; x++) {
      const i = (x + 128 * y) * 4,
        d = Math.hypot(x - 63.5, y - 63.5) / 64
      pixels[i] = pixels[i + 1] = pixels[i + 2] = 255
      pixels[i + 3] = Math.round((255 * pow(sat(1 - d), 3)) / (1 + 6 * d * d))
    }
  const tex = own(new T.DataTexture(pixels, 128, 128))
  tex.magFilter = T.LinearFilter
  tex.minFilter = T.LinearFilter
  tex.needsUpdate = true
  function haze(root: T.Object3D, c: RGB) {
    const m = own(
      new T.SpriteMaterial({
        map: tex,
        color: new T.Color(...c),
        transparent: true,
        blending: T.AdditiveBlending,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      }),
    )
    const b = new T.Sprite(m)
    b.renderOrder = 5
    root.add(b)
    return b
  }
  const halo = haze(heart, [1.3, 0.062, 0.052]),
    beam = haze(heart, [4, 1, 0.23])
  halo.scale.setScalar(10)
  beam.scale.set(19, 0.31, 1)
  // Recurved vanes. A stepped bevel makes the silhouette read edge-on too.
  const vanes = new Silk(),
    teeth = new Silk()
  for (let i = 0; i < 4; i++) {
    const a = (i * PI) / 2
    vanes.strip(42, u => {
      const g = pow(1 - u, 0.88),
        r = 0.16 + 0.84 * u,
        b = a + 0.66 * u * u + 0.2 * u
      const y = 0.139 * u * u - 0.074 * sin(tau * u)
      return [
        polar(r, y - 0.12 * g, b - 0.62 * g, [1.74, 0.049, 0.14]),
        polar(r, y - 0.07 * g, b - 0.48 * g, black),
        polar(r, y + 0.02 * g, b - 0.08 * g, black),
        polar(r, y + 0.13 * g, b + 0.22 * g, col(red, ember, u)),
        polar(r, y + 0.09 * g, b + 0.51 * g, black),
        polar(r, y, b + 0.73 * g, coral),
      ]
    })
    teeth.strip(42, u => {
      const g = pow(1 - u, 0.88),
        r = 0.16 + 0.84 * u,
        b = a + 0.66 * u * u + 0.2 * u + 0.73 * g
      const y = 0.139 * u * u - 0.074 * sin(tau * u)
      return [
        polar(r, y + 0.12 * g, b - 0.3 * g, coral, 0),
        polar(r, y + 0.037 * g, b - 0.05 * g, gold),
        polar(r, y, b, white),
        polar(r, y - 0.018 * g, b + 0.03 * g, coral, 0.8),
        polar(r, y - 0.041 * g, b + 0.12 * g, ember, 0),
      ]
    })
    for (let j = 0; j < 3; j++) {
      teeth.strip(46, u => {
        const b = a + 0.86 - u * (1.36 + 0.1 * j),
          r = 1 - 0.057 * j - 0.19 * u * u,
          y = 0.139 - 0.044 * j - 0.13 * u - 0.056 * sin(u * 5)
        const w = pow(1 - u, 0.65) * (j ? 0.01 : 0.032)
        return [
          polar(r, y, b, j ? [1.68, 0.034, 0.175] : white, 1 - u),
          polar(r - w, y - w, b, j ? gold : coral, 1 - u),
          polar(r - 5 * w, y - 2 * w, b, ember, 0),
        ]
      })
    }
  }
  draw(vanes, spin, false)
  const gleam = draw(teeth, spin)
  // Sparks following the gyroscopic orbit.
  function sickle(arc: number, width: number, rise: number, count: number) {
    const s = new Silk()
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < 3; j++)
        s.strip(64, u => {
          const a = (tau * i) / count - arc * (u + j * 0.094),
            z = pow(sin(PI * u), 0.74),
            y = (u - 0.5) * rise
          const r = 1 - 0.13 * u * u + 0.013 * j + j * 0.04 * z,
            w = width * z * (j ? 0.07 : 1)
          return [
            polar(r - w * 2, y - w * 0.9, a, red, 0),
            polar(r - w * 0.36, y - w * 0.45, a, j ? ember : coral, 0.8 * z),
            polar(r, y, a, j ? gold : white, z),
            polar(r + w * 0.14, y + w * 0.09, a, j ? coral : gold, z),
            polar(r + w * 0.48, y + w * 0.4, a, ember, 0),
          ]
        })
    }
    return own(s.bake())
  }
  const orbitGeo = sickle(2.8, 0.12, 0.18, 2)
  const orbits = [-1, 1].map(side => {
    const g = group(heart),
      ring = draw(orbitGeo, g)
    g.rotation.set(side * 0.95, side * 1.17, 0, 'YXZ')
    g.scale.setScalar(1.32)
    return { g, ring, side }
  })
  const gather = group()
  // Long spirals converge onto the hand. They foreshadow the same shape at impact.
  const stream = new Silk()
  for (let i = 0; i < 6; i++) {
    stream.strip(65, u => {
      const a = (tau * i) / 6 - u * 4.3,
        r = 1.7 * u + 0.1,
        y = -1.65 * u * u + 0.13 * sin(u * 6 + i) * u,
        w = 0.017 * sin(PI * u)
      return [
        polar(r, y, a, gold, 1 - u),
        polar(r + w, y - w, a, coral, 0.7 * (1 - u)),
        polar(r + 4 * w, y - 3 * w, a, red, 0),
      ]
    })
  }
  const wisps = draw(stream, gather)

  // A broken spiral of ink behind each edge. Ribbons are interrupted to leave
  // windows onto the target and keep the spinning vanes visible inside.
  const storm = group(),
    funnel = group(storm),
    husk = new Silk(),
    filaments = new Silk()
  function stormCoord(i: number, u: number) {
    const a = PI * i + u * 6.6 - 0.36 * sin(7 * u)
    const r = 1.65 + 6.55 * pow(u, 1.75) + 1.7 * pow(1 - u, 6)
    const y = -5.05 + 14 * u
    return { a, r, y }
  }
  for (let i = 0; i < 2; i++) {
    husk.strip(141, u => {
      const { a, r, y } = stormCoord(i, u)
      const b = pow(sat(sin(PI * pow(u, 1.24))), 0.63)
      const w = b * (2.9 + u * 1.35)
      const ripple = 0.24 * sin(35 * u) + 0.15 * sin(64 * u)
      return [
        polar(r - 1, y - 0.55 * w, a + 0.25, black, 0),
        polar(r - 0.52, y - 0.14 * w, a + 0.1, red, 0.29 * b),
        polar(r, y + 0.23 * w + ripple, a, black, 0.91 * b),
        polar(r + 0.1, y + 0.43 * w, a, black, 0.99 * b),
        polar(r + 0.14, y + 0.48 * w, a, ember, 0.72 * b),
        polar(r + 0.16, y + 0.5 * w, a + 0.04, coral, 0.15 * b),
      ]
    })
    for (let j = 0; j < 19; j++) {
      const start = rand() * 0.71,
        length = min(1 - start, 0.15 + rand() * 0.48),
        off = rand() * 3 - 1
      const w = (0.065 + 0.66 * rand()) * (j < 5 ? 1 : 0.17)
      const dark = rand() < 0.46,
        da = rand() * 0.17
      const strip = dark ? husk : filaments
      strip.strip(43, t => {
        const u = start + t * length,
          { a, r, y } = stormCoord(i, u)
        const b = a + da,
          z = pow(sin(PI * t), 1.3),
          l = y + off + 0.32 * sin(7 * t + i),
          x = r + 0.24 + off * 0.38
        return [
          polar(x, l, b, dark ? black : ember, 0.15 * z),
          polar(x + 0.045, l - w * z, b, dark ? black : coral, 0.81 * z),
          polar(
            x + 0.08,
            l - w * 1.35 * z,
            b,
            dark ? black : j % 2 ? gold : ember,
            dark ? 0.93 * z : 0.56 * z,
          ),
        ]
      })
    }
    filaments.strip(155, u => {
      const { a, r, y } = stormCoord(i, u)
      const z = pow(sat(sin(PI * u)), 0.7)
      const w = (0.67 + 0.2 * sin(u * 16)) * z
      const m = y + (0.38 + 0.14 * sin(PI * u)) * (2.9 + u * 1.35) * pow(sat(sin(PI * pow(u, 1.24))), 0.63)
      return [
        polar(r - 0.7 * w, m - 2.4 * w, a, red, 0),
        polar(r, m - 0.4 * w, a, ember, 0.48 * z),
        polar(r + 0.21 * w, m - 0.14 * w, a, coral, z),
        polar(r + 0.4 * w, m, a, gold, z),
        polar(r + 0.55 * w, m + 0.13 * w, a, white, z * 0.77),
        polar(r + 0.83 * w, m + 0.24 * w, a, ember, 0),
      ]
    })
  }
  const shade = draw(husk, funnel, false),
    floss = draw(filaments, funnel)

  // Tiled turbulence maps. Stretch the flow along the same pitch as the
  // double helix, with a slower secondary current to break up the long edges.
  let noiseSeed = 262717
  function noiseRand() {
    noiseSeed = Math.imul(noiseSeed, 16807) >>> 0
    return noiseSeed / 4294967296
  }
  const nt = new Uint8Array(256 * 256 * 4),
    noise = new Float32Array(256 * 256)
  for (let side = 4, amount = 0.54; side <= 128; side *= 2, amount *= 0.54) {
    const values = Array.from({ length: side * side }, noiseRand)
    const n = (x: number, y: number) => values[(x % side) + (y % side) * side]!
    for (let y = 0; y < 256; y++)
      for (let x = 0; x < 256; x++) {
        const px = (x * side) / 256,
          py = (y * side) / 256,
          i = px | 0,
          j = py | 0
        const s = smooth(0, 1, px - i),
          v = smooth(0, 1, py - j)
        const value =
          (1 - v) * ((1 - s) * n(i, j) + s * n(i + 1, j)) + v * ((1 - s) * n(i, j + 1) + s * n(i + 1, j + 1))
        noise[256 * y + x]! += amount * value
      }
  }
  for (let i = 0; i < noise.length; i++) {
    nt[4 * i] = sat(noise[i]!) * 255
    nt[4 * i + 1] = sat(noise[(i + 10587) % 65536]!) * 255
    nt[4 * i + 2] = sat(noise[(i + 27003) % 65536]!) * 255
    nt[4 * i + 3] = 255
  }
  const air = own(new T.DataTexture(nt, 256, 256))
  air.wrapS = air.wrapT = T.RepeatWrapping
  air.magFilter = T.LinearFilter
  air.minFilter = T.LinearMipmapLinearFilter
  air.generateMipmaps = true
  air.needsUpdate = true
  const curtainGeo = own(new T.CylinderGeometry(1, 1, 1, 88, 48, true))
  const pos = curtainGeo.attributes.position!
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getY(i) + 0.5,
      a = Math.atan2(pos.getZ(i), pos.getX(i))
    const w = 2.04 + 4.66 * u * u + 1.94 * pow(1 - u, 8) + sin(2 * a - 12 * u) * 0.45
    pos.setXYZ(i, cos(a) * w, 15.65 * u - 5.02, sin(a) * w)
  }
  const curtainMat = own(
    new T.MeshBasicNodeMaterial({
      fog: false,
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
      forceSinglePass: true,
    }),
  )
  const v = uv().y,
    wind = uniform(0),
    luminance = uniform(0)
  const r = uv().x.sub(v.mul(1.06))
  const windMap = texture(air, vec2(uv().x.sub(wind.mul(0.54)), v.mul(2.2).sub(wind.mul(0.64))))
  const wiggle = windMap.r.mul(0.14).add(windMap.g.mul(0.1))
  const puff = texture(
    air,
    vec2(v.mul(2.9).sub(wind.mul(1.4)), r.mul(4).add(wiggle.mul(3)).sub(wind.mul(0.17))),
  )
  const curl = texture(air, vec2(v.mul(1.26).sub(wind.mul(0.8)), r.mul(2).add(wiggle).add(wind.mul(0.21))))
  const heatmap = curl.r.mul(0.53).add(puff.r.mul(0.26)).add(windMap.g.mul(0.21))
  const streak = heatmap.smoothstep(0.41, 0.72)
  const base = mix(vec3(0.012, 0.001, 0.027), vec3(0.41, 0.004, 0.058), streak.pow(2))
  curtainMat.colorNode = base.add(vec3(1.31, 0.038, 0.105).mul(streak.pow(9)))
  const shape = heatmap.smoothstep(0.29, 0.55).mul(v.smoothstep(0.01, 0.17))
  const topFade = v.add(windMap.g.mul(0.28)).add(puff.g.mul(0.13)).smoothstep(0.72, 1.21).oneMinus()
  curtainMat.opacityNode = shape.mul(topFade).mul(luminance)
  const curtain = new T.Mesh(curtainGeo, curtainMat)
  funnel.add(curtain)
  const cutGeo = sickle(4.17, 0.086, 0.27, 1)
  const cuts = Array.from({ length: 7 }, (_, i) => {
    const g = group(storm),
      s = draw(cutGeo, g)
    return { g, s, i, offset: rand() * tau }
  })
  const vertical = group(storm)
  const saws = [-1, 1].map(dir => {
    const g = group(vertical),
      s = draw(orbitGeo, g)
    return { g, s, dir }
  })
  // Cross-cut on arrival, then three short shears as the vortex accelerates.
  const shear = group()
  shear.position.copy(hit)
  const finger = group(shear)
  const edgeWave = sickle(3.47, 0.097, 0.58, 2)
  const paired = [-1, 1].map(d => {
    const g = group(finger),
      m = draw(edgeWave, g)
    g.rotation.set(0, 0.4, d * 0.83, 'YXZ')
    return { m, g, d }
  })
  const impactLight = haze(shear, [4.15, 0.56, 0.082]),
    impactRay = haze(shear, [5.25, 2.1, 0.63])
  // Rippling gold on the lake, just above the mirror.
  const pool = group()
  pool.position.copy(hit)
  pool.position.y = 0.045
  const surf = new Silk(),
    spray = new Silk()
  for (let i = 0; i < 56; i++) {
    const start = tau * rand(),
      a0 = 0.2 + rand() * 0.9,
      r0 = 1.4 + rand() * 6,
      w = 0.09 + rand() * 0.54
    const o = rand() * 0.54
    surf.strip(16, u => {
      const a = start + u * a0,
        z = sin(u * PI),
        r = r0 + 0.27 * u + 0.07 * sin(u * 11)
      return [
        polar(r + w * z, 0.01, a, ember, 0),
        polar(r, 0.02, a, i % 4 ? coral : gold, o * z),
        polar(r - w * 0.4 * z, 0.02, a, coral, 0.31 * z),
        polar(r - 2 * w * z, 0.01, a, red, 0),
      ]
    })
  }
  for (let i = 0; i < 72; i++) {
    const a0 = rand() * tau,
      r0 = 1.6 + rand() * 3.2,
      dy = 0.35 + pow(rand(), 3) * 1.7,
      dr = 0.42 + rand(),
      w = 0.1 + rand() * 0.21
    spray.strip(8, u => {
      const a = a0 + 0.35 * u,
        r = r0 + dr * u,
        y = dy * u,
        b = w * (1 - u)
      return [
        polar(r - b, y, a - 0.1 * b, [0.02, 0.07, 0.12], 0),
        polar(r, y, a, [0.13, 0.23, 0.32], 0.6),
        polar(r + b * 0.53, y, a + b * 0.18, i % 4 ? [0.51, 0.65, 0.69] : gold, 0.7 * (1 - u)),
      ]
    })
  }
  const froth = draw(spray, pool),
    flow = draw(surf, pool)
  const surface = new Silk()
  surface.strip(90, u => [
    polar(0, 0, tau * u, coral, 0.82),
    polar(0.43, 0, tau * u, ember, 0.23),
    polar(1, 0, tau * u, red, 0),
  ])
  const poolLight = draw(surface, pool)
  poolLight.scale.setScalar(7)

  const surfaceRay = draw(surface, object)
  const spring = draw(surf, object),
    wreath = draw(sickle(2.51, 0.055, 0, 2), object)
  spring.position.y = 0.045
  wreath.position.y = 0.052
  // Soft brushes of irradiated mist spiralling up to the blade.
  const silk = new Silk()
  for (let i = 0; i < 6; i++) {
    silk.strip(84, u => {
      const a = (i * tau) / 3 + u * 5.51 + (i % 2) * 0.22,
        r = (1 - pow(u, 1.9)) * (1.28 + 0.24 * cos(7 * u + i)) + 0.12,
        y = u - 0.024
      const b = sin(PI * u),
        w = (i % 2 ? 0.022 : 0.084) * b
      return [
        polar(r - w, y - 0.11 * w, a, red, 0),
        polar(r - 0.32 * w, y, a, [0.12, 0.001, 0.013], 0.6 * b),
        polar(r, y + 0.072 * w, a, ember, 0.62 * b),
        polar(r + w * 0.052, y + 0.085 * w, a, [1.55, 0.46, 0.15], 0.55 * b),
        polar(r + w * 0.22, y + 0.27 * w, a, coral, 0),
      ]
    })
  }
  const inflow = draw(silk, object)
  surfaceRay.position.y = 0.025
  const ripple = new Silk()
  ripple.strip(140, u => {
    const a = u * tau,
      r = 1 + 0.004 * sin(31 * a) + 0.004 * sin(11 * a)
    const o = 0.4 + 0.27 * sin(9 * a) + 0.22 * sin(7 * a) + 0.1 * cos(29 * a)
    return [
      polar(r - 0.104, 0, a, coral, 0),
      polar(r - 0.011, 0.012, a, ember, 0.49 * o),
      polar(r, 0.04, a, gold, o),
      polar(r + 0.005, 0.04, a, white, 0.62 * o),
      polar(r + 0.02, 0.011, a, coral, 0.23 * o),
      polar(r + 0.042, 0, a, ember, 0),
    ]
  })
  for (let j = 0; j < 28; j++) {
    const start = j * 2.559,
      l = 0.32 + 0.14 * cos(7 * j),
      off = 0.033 * cos(j * 7.412)
    ripple.strip(12, u => {
      const a = start + l * u,
        r = 0.97 + off - 0.022 * u,
        z = sin(u * PI)
      return [
        polar(r, 0.01, a, coral, 0.28 * z),
        polar(r + 0.003 * z, 0.02, a, gold, 0.54 * z),
        polar(r + 0.012 * z, 0.025, a, ember, 0),
      ]
    })
  }
  const ringGeo = own(ripple.bake())
  function waveAt(start: number, duration: number, size: number, level: number, power = 1) {
    const m = draw(ringGeo, object)
    m.position.copy(hit)
    m.position.y = level
    return { m, start, duration, size, power }
  }
  const pulses = [
    waveAt(3.17, 1.2, 11, 0.066),
    waveAt(3.29, 1.55, 14, 0.035, 0.61),
    waveAt(4.1, 1.4, 10, 0.056, 0.46),
    waveAt(5.05, 1.5, 12, 0.063, 0.82),
    waveAt(6.48, 1.83, 20, 0.039, 0.71),
    waveAt(6.58, 2.65, 15, 0.034, 0.45),
  ]
  // The cast leaves two interlocking helices unspooling along the recorded path.
  const trail = group()
  const launch = h.at(2.68).marks.blade!.clone()
  const dir = hit.clone().sub(launch).normalize(),
    cross = dir.clone().cross(Y).normalize()
  const thread = new Silk()
  const strips = 10,
    steps = 56
  const tracks = Array.from({ length: strips }, (_, j) => {
    const head = thread.xyz.length / 3
    const thin = j >= 2
    thread.strip(steps, u => {
      const z = (1 - u) * (1 - u)
      return [
        [0, 0, 0, ...ember, 0],
        [0, 0, 0, ...coral, z * 0.71],
        [0, 0, 0, ...(thin ? gold : white), z],
        [0, 0, 0, ...ember, 0],
      ]
    })
    return {
      head,
      a: PI * j + (thin ? rand() * 0.84 : 0),
      r: thin ? 0.68 + rand() * 0.66 : 0.85,
      width: thin ? 0.066 : 0.31,
    }
  })
  const wake = draw(thread, trail)
  wake.frustumCulled = false
  const line = wake.geometry.getAttribute('position') as T.BufferAttribute
  line.setUsage(T.DynamicDrawUsage)
  function trailAt(t: number) {
    trail.visible = t > 2.72 && t < 3.57
    if (!trail.visible) return
    wake.material.opacity = 0.35 * smooth(3.57, 3.12, t)
    for (let i = 0; i <= steps; i++) {
      const u = i / steps,
        then = t - u * 0.61
      const mid = h.at(then).marks.blade!
      const d = mid.distanceTo(launch),
        q = smooth(2.66, 2.83, then)
      for (let k = 0; k < strips; k++) {
        const { head, a, r, width } = tracks[k]!,
          b = a - d * 0.51 + t * 4 + u * k * 0.07
        const size = (1.28 + u * 0.98) * r * q
        for (let v = 0; v < 4; v++) {
          const x = cos(b),
            y = sin(b),
            w = (v - 2) * width * q
          const dz = x * (size + w) - 0.4 * y * w
          line.setXYZ(
            head + i * 4 + v,
            mid.x + cross.x * dz,
            mid.y + y * (size + w) + 0.4 * x * w,
            mid.z + cross.z * dz,
          )
        }
      }
    }
    line.needsUpdate = true
  }
  const hoops = Array.from({ length: 4 }, (_, i) => {
    const m = draw(ringGeo, object)
    m.position.lerpVectors(launch, hit, 0.04 + i * 0.255)
    m.quaternion.setFromUnitVectors(Y, dir)
    return { m, i }
  })

  // Burst into faceted cinders. Long cuts cross in the plane facing the caster.
  const finish = group()
  finish.position.copy(hit)
  finish.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), dir.clone().negate())
  const rift = new Silk(),
    shards = new Silk()
  for (let i = 0; i < 8; i++) {
    const a = (i * PI) / 4 + 0.24,
      r = i % 2 ? 8.2 : 14.6
    for (let j = 0; j < 4; j++) {
      const b = a + rand() * 0.094 - 0.047
      const w = j ? 0.047 : 0.7
      rift.strip(41, u => {
        const x = u * r * (j ? 1.35 : 1),
          y = u * u * (j * 0.31 - 0.6),
          z = 1 - u
        const point = (d: number, c: RGB, o: number): Pt => [
          x * cos(b) - (y + d * w * z) * sin(b),
          x * sin(b) + (y + d * w * z) * cos(b),
          -0.3 * u,
          ...c,
          o,
        ]
        return [
          point(-3, red, 0),
          point(-0.73, coral, z),
          point(-0.18, gold, z),
          point(0.06, white, sqrt(z)),
          point(0.3, coral, z),
          point(1, ember, 0),
        ]
      })
    }
  }

  // Thin, tumbling fragments of the shell. Each throws a ripple at its own
  // first crossing of the water plane, then sinks out of sight.
  const rains = new Silk()
  const dish = 16
  const jets = Array.from({ length: 118 }, (_, _i) => {
    const az = rand() * tau
    const spread = 0.5 + 0.76 * rand(),
      rise = (rand() - 0.36) * 14
    const width = 0.049 + 0.3 * pow(rand(), 2),
      length = width * (3 + 3 * rand())
    const turn = rand() * tau,
      hue = rand(),
      speed = 2 + rand() * 5,
      delay = rand() * 0.26
    const vx = cos(az) * spread * 12,
      vz = sin(az) * spread * 12
    let t0 = 0,
      t1 = 3
    for (let k = 0; k < 14; k++) {
      const age = (t0 + t1) * 0.5
      if (hit.y + rise * (1 - Math.exp(-3 * age)) - 4.91 * age * age > 0) t0 = age
      else t1 = age
    }
    const contact = (t0 + t1) * 0.5,
      change = 1 - Math.exp(-3 * contact)
    const px = hit.x + vx * change,
      pz = hit.z + vz * change
    rains.strip(dish, u => [
      polar(0.7, 0.038, tau * u, coral, 0),
      polar(0.91, 0.047, tau * u, gold, 0.62),
      polar(1, 0.041, tau * u, coral, 0.31),
      polar(1.03, 0.03, tau * u, ember, 0),
    ])
    const hue0 = col([0.03, 0.0005, 0.012], red, hue * hue),
      hue1 = col(ember, coral, hue)
    const c = (u: number, r: number, z: number, a: RGB): Pt => [
      (u - 0.38) * length,
      r * width,
      z * width,
      ...a,
      1,
    ]
    shards.strip(2, u => {
      const edge = u === 0.5 ? 1 : 0
      return [
        c(u, -edge, 0, hue1),
        c(u, -0.84 * edge, 0.06 * edge, hue0),
        c(u, -0.1 * edge, 0.47 * edge, black),
        c(u, 0.7 * edge, 0.18 * edge, hue0),
        c(u, 0.83 * edge, 0, hue1),
        c(u, 0.54 * edge, -0.24 * edge, black),
        c(u, -0.32 * edge, -0.48 * edge, hue0),
        c(u, -edge, 0, black),
      ]
    })
    return { az, spread, rise, width, length, turn, hue, speed, delay, vx, vz, contact, px, pz }
  })
  const rays = draw(rift, finish)
  const burst = draw(shards, object, false),
    puddles = draw(rains, object)
  burst.frustumCulled = puddles.frustumCulled = false
  const bb = burst.geometry.getAttribute('position') as T.BufferAttribute
  const rr = puddles.geometry.getAttribute('position') as T.BufferAttribute
  bb.setUsage(T.DynamicDrawUsage)
  rr.setUsage(T.DynamicDrawUsage)
  const basis = new T.Matrix4(),
    tilt = new T.Euler(),
    proxy = new T.Vector3()
  function breakShell(time: number) {
    burst.visible = time > 0 && time < 2.24
    puddles.visible = time > 0.05 && time < 3.3
    if (!burst.visible && !puddles.visible) return
    for (let i = 0; i < jets.length; i++) {
      const { az, rise, width, turn, hue, speed, delay, vx, vz, contact, px, pz } = jets[i]!
      const age = max(0, time - delay),
        change = 1 - Math.exp(-3 * age)
      if (burst.visible) {
        const x = hit.x + change * vx,
          z = hit.z + change * vz,
          y = hit.y + rise * change - 4.91 * age * age
        const size = smooth(0, 0.11, age) * smooth(contact + 0.04, contact - 0.12, age)
        tilt.set(turn + speed * age, hue * age * 5 - az, turn * 0.46 + speed * 0.71 * age, 'YXZ')
        basis.makeRotationFromEuler(tilt)
        for (let k = i * 24; k < i * 24 + 24; k++) {
          proxy.fromArray(shards.xyz, k * 3).applyMatrix4(basis)
          bb.setXYZ(k, x + size * proxy.x, y + size * proxy.y, z + size * proxy.z)
        }
      }
      if (puddles.visible) {
        const u = sat((age - contact) / (0.42 + 1.44 * width))
        const size = (0.49 + 2.5 * width) * (1 - pow(1 - u, 3))
        const start = i * 4 * (dish + 1)
        for (let j = 0; j < 4; j++) {
          const radius = j === 0 ? 0.7 : j === 1 ? 0.91 : j === 2 ? 1 : 1.03
          const w = size * (1 - u + u / radius)
          for (let k = start + j; k < start + 4 * (dish + 1); k += 4) {
            rr.setXYZ(k, px + rains.xyz[k * 3]! * w, 0.031, pz + rains.xyz[k * 3 + 2]! * w)
          }
        }
      }
    }
    if (burst.visible) bb.needsUpdate = true
    if (puddles.visible) rr.needsUpdate = true
  }
  const nova = haze(finish, [6, 1.15, 0.13])
  const seam = haze(finish, [7, 4, 1])
  const echo = Array.from({ length: 3 }, (_, i) => {
    const g = group(finish),
      m = draw(ringGeo, g)
    g.rotation.set(0.36 + i * 0.2, 0, i * 1.17)
    return { g, m, i }
  })
  // Tiny double pyramids, batched, stream into the hand, up the waterspout,
  // then away from the final cut. Motion is analytic in the playback time.
  const particles = group()
  const sparks = new T.BufferGeometry()
  const data = Array.from({ length: 760 }, (_, i) => ({
    i,
    a: rand() * tau,
    b: rand(),
    c: rand(),
    d: rand(),
    e: rand(),
    f: rand(),
    j: rand(),
    color: rand() < 0.3 ? coral : rand() < 0.7 ? gold : white,
  }))
  const flightSeeds = data.slice(176, 380).map(d => h.at(2.76 + d.c * 0.42).marks.blade!.clone())
  const pp = new T.BufferAttribute(new Float32Array(18 * data.length), 3).setUsage(T.DynamicDrawUsage)
  const pc = new T.BufferAttribute(new Float32Array(24 * data.length), 4).setUsage(T.DynamicDrawUsage)
  const faces: number[] = []
  for (let i = 0; i < data.length; i++) {
    const o = i * 6
    for (let k = 0; k < 4; k++)
      faces.push(o, o + k + 2, o + ((k + 1) % 4) + 2, o + 1, o + ((k + 1) % 4) + 2, o + k + 2)
  }
  sparks.setAttribute('position', pp)
  sparks.setAttribute('color', pc)
  sparks.setIndex(faces)
  const specks = draw(sparks, particles)
  specks.frustumCulled = false
  function paint(t: number, center: T.Vector3, bloom: number, implode: number) {
    let n = 0
    function dot(
      x: number,
      y: number,
      z: number,
      dx: number,
      dy: number,
      dz: number,
      r: number,
      c: RGB,
      energy: number,
    ) {
      if (energy <= 0.007 || y < 0.015) return
      const o = n * 6
      n++
      pp.setXYZ(o, x + dx * 0.35, y + dy * 0.35, z + dz * 0.35)
      pp.setXYZ(o + 1, x - dx, y - dy, z - dz)
      const a = Math.atan2(dx, dz)
      const l = sqrt(dx * dx + dz * dz),
        v = Math.atan2(dy, l),
        s = sin(a) * r,
        q = cos(a) * r
      pp.setXYZ(o + 2, x + q, y, z - s)
      pp.setXYZ(o + 3, x - s * sin(v), y + r * cos(v), z - q * sin(v))
      pp.setXYZ(o + 4, x - q, y, z + s)
      pp.setXYZ(o + 5, x + s * sin(v), y - r * cos(v), z + q * sin(v))
      for (let j = 0; j < 6; j++) pc.setXYZW(o + j, c[0], c[1], c[2], j === 1 ? 0 : energy)
    }
    if (t < 3.46) {
      for (let i = 0; i < 118; i++) {
        const { a, b, c, d, e, f, color } = data[i]!
        const u = frac(t * (0.57 + e * 0.77) + d),
          arm = a + 5 * u,
          amp = 0.31 + 1.69 * bloom
        const r = amp * (2.1 - u * 1.45) * (0.45 + 0.61 * c)
        const y = 1.42 * (b - 0.58) * (1 - u) * amp
        const z = sin(PI * u) * smooth(0.07, 0.64, t) * smooth(3.12, 2.68, t)
        const w = 0.006 + 0.014 * f * f
        dot(
          launch.x + cos(arm) * r,
          center.y + y,
          launch.z + sin(arm) * r,
          -sin(arm) * w * 7,
          w * 2,
          cos(arm) * w * 7,
          w,
          color,
          z,
        )
      }
    }
    if (t > 2.72 && t < 4.19) {
      for (let i = 176; i < 380; i++) {
        const { a, b, c, d, e, f, color } = data[i]!
        const age = t - (2.76 + c * 0.42),
          u = age / (0.36 + 0.6 * f)
        if (u <= 0 || u >= 1) continue
        const p = flightSeeds[i - 176]!,
          q = pow(u, 0.55),
          r = 0.7 + b * (1.5 + q * 1.3),
          x = cross.x * r * cos(a),
          z = cross.z * r * cos(a)
        const w = 0.027 + 0.027 * d
        dot(
          p.x + x,
          p.y + r * sin(a) - u * u * 2.5,
          p.z + z,
          dir.x * w * 8,
          w * (e - 0.5),
          dir.z * w * 8,
          w,
          color,
          1 - u,
        )
      }
    }
    if (t > 3.13 && t < 7.18) {
      const amp = smooth(3.14, 3.73, t) * smooth(7.16, 6.1, t)
      for (let i = 0; i < 380; i++) {
        const { a, b, c, d, e, f, j, color } = data[i]!
        const u = frac(t * (0.46 + 0.25 * e) + d),
          arm = a + u * 6.4,
          r = (2 + u * u * 6 + 4.3 * c) * implode
        const w = 0.015 + 0.072 * f * f,
          height = -0.05 + u * (14 + 4 * b) * implode + 5 * (1 - implode)
        const l = w * (j < 0.78 ? 2 : 9)
        dot(
          hit.x + r * cos(arm),
          height,
          hit.z + r * sin(arm),
          -sin(arm) * l,
          w * 2,
          l * cos(arm),
          w,
          color,
          amp * sin(PI * u),
        )
      }
    }
    if (t > 7.18) {
      for (let i = 0; i < 380; i++) {
        const { a, b, c, d, e, f, j, color } = data[i]!
        const u = sat((t - 7.18 - 0.38 * e) / (1.31 + 0.99 * j)),
          arm = a + u * 0.59
        const r = (2 + 12 * c) * (0.87 + 0.27 * u)
        const w = 0.02 + 0.047 * d,
          height = 1.41 + 12 * b - 14 * u * u
        const amp = sin(PI * u) * (0.68 + 0.32 * sin(t * 11 + a))
        dot(
          hit.x + r * cos(arm),
          height,
          hit.z + r * sin(arm),
          -w * sin(arm),
          -w * (2 + f * 5),
          w * cos(arm),
          w,
          color,
          amp,
        )
      }
    }
    if (t > 6.42) {
      for (let i = 380; i < data.length; i++) {
        const { a, b, c, d, e, f, j, color } = data[i]!
        const age = t - 6.44 - 0.23 * d
        const u = age / (0.8 + 2.3 * f)
        if (u < 0 || u > 1) continue
        const speed = 1 - Math.exp(-4 * age),
          r = (2 + c * 15) * speed,
          dy = (b - 0.29) * 16
        const height = hit.y + dy * speed - age * age * 3.1
        const w = 0.028 + 0.09 * j * j,
          l = w * (0.7 + 13 * (1 - speed))
        dot(
          hit.x + r * cos(a),
          height,
          hit.z + r * sin(a),
          cos(a) * l,
          l * (b - 0.29) - w * age,
          sin(a) * l,
          w,
          color,
          smooth(1, 0.33, u) * (0.73 + 0.27 * cos(t * 11 + e * 14)),
        )
      }
    }
    specks.visible = n > 0
    sparks.setDrawRange(0, n * 24)
    if (n) {
      pp.needsUpdate = true
      pc.needsUpdate = true
    }
  }
  function update({ time: t }: Frame) {
    const sample = h.at(t),
      center = sample.marks.blade || hit
    const bloom = smooth(0.18, 2.14, t),
      ignition = smooth(0, 0.39, t)
    const flying = smooth(2.63, 2.91, t),
      land = smooth(3.14, 3.62, t)
    const stage = smooth(4.17, 5.66, t)
    const inhale = smooth(6.03, 6.47, t),
      implode = 1 - 0.85 * inhale
    const contract = 1 - 0.16 * smooth(2.38, 2.64, t) + 0.16 * smooth(2.64, 2.79, t)
    const surge =
      sin(PI * smooth(0.42, 0.84, t)) + sin(PI * smooth(1.52, 1.99, t)) + sin(PI * smooth(2.18, 2.46, t))
    const pulse = 1 + 0.036 * sin(11 * t) + 0.021 * sin(19 * t) + 0.085 * surge
    const disk = (0.35 + bloom * 2.24 + 1.05 * flying + 3.4 * land + 2.15 * stage) * ignition * contract
    const strike = sin(PI * smooth(3.14, 3.64, t)),
      pop = sin(PI * smooth(2.59, 2.93, t))
    weapon.visible = t > 0.004 && t < 6.565
    weapon.position.copy(center)
    weapon.quaternion.setFromUnitVectors(Y, sample.marks.bladeUp || finalAxis)
    gleam.material.opacity = 0.69 - 0.26 * land + strike * 0.35 + pop * 0.4 + surge * 0.27
    // Once released, cap the angular velocity to keep four separate edges
    // distinguishable at a 30 Hz display rate.
    const lag = max(0, t - h.release)
    spin.rotation.y = -5 * t - 1.94 * (t * t - lag * lag)
    spin.scale.setScalar(disk * implode * (1 + strike * 0.44 + pop * 0.15))
    const radius = (0.13 + 0.39 * bloom + 0.39 * flying + 1.18 * land + 0.46 * stage) * ignition * contract
    heart.scale.setScalar(
      radius * pulse * (1 + strike * 0.38 + pop * 0.45) * (1 - 0.49 * inhale) * smooth(6.57, 6.49, t),
    )
    heart.rotation.y = -t * 3
    phase.value = t * 3
    for (const { g, ring, side } of orbits) {
      g.rotation.x = side * (1 + 0.32 * sin(2.7 * t))
      ring.rotation.y = t * side * 8
      ring.material.opacity = 0.48
    }
    halo.material.opacity = 0.49 + 0.17 * sin(10 * t) + pop * 0.67 + strike + surge * 0.49
    beam.material.opacity = 0.32 + 0.1 * sin(12 * t) + pop + strike + inhale + surge * 0.83
    gather.visible = t < 3.19
    gather.position.copy(launch)
    if (gather.visible) gather.position.y = h.at(min(t, 2.58)).marks.blade!.y
    gather.rotation.y = -3.5 * t
    gather.scale.setScalar((0.32 + 1.48 * bloom) * contract)

    const coil = smooth(0.16, 1.07, t) * smooth(3.08, 2.57, t)
    wisps.material.opacity = ignition * 0.34 * smooth(3.14, 2.64, t)
    inflow.visible = spring.visible = wreath.visible = coil > 0
    inflow.scale.set(0.5 + 1.65 * bloom, gather.position.y, 0.5 + 1.65 * bloom)
    inflow.rotation.y = -2.61 * t
    inflow.material.opacity = coil * 0.34
    spring.scale.setScalar(0.18 + 0.27 * bloom)
    spring.rotation.y = -2.53 * t
    spring.material.opacity = coil * 0.16
    wreath.scale.setScalar(0.8 + 2 * bloom)
    wreath.rotation.y = -3.5 * t
    wreath.material.opacity = coil * 0.31
    surfaceRay.visible = t < 3.4
    surfaceRay.position.x = center.x
    surfaceRay.position.z = center.z
    surfaceRay.material.opacity = 0.098 * ignition * smooth(3.42, 3.1, t)
    surfaceRay.scale.setScalar(disk * 1.43)
    trailAt(t)
    for (const { m, i } of hoops) {
      const u = sat((t - 2.77 - i * 0.098) / 0.68)
      m.visible = u > 0 && u < 1
      m.scale.setScalar(0.67 + sqrt(u) * 3.08)
      m.material.opacity = 0.57 * pow(1 - u, 2.36)
    }
    storm.position.copy(hit)
    storm.visible = t > 3.14 && t < 6.55
    const impact = t < 4.2 ? 3.16 : t < 5.01 ? 4.23 : t < 5.68 ? 5.04 : 5.72
    const u = sat((t - impact) / 0.56),
      accent = impact === 3.16 ? 1 : 0.59
    const power = smooth(0, 0.13, u) * smooth(0.93, 0.21, u)
    shear.visible = power > 0
    shear.rotation.y = impact * 3.55
    finger.rotation.y = -1.81 * u
    impactLight.material.opacity = power * accent * 0.85
    impactLight.scale.setScalar(12 + 11 * u)
    impactRay.material.opacity = power * accent
    impactRay.scale.set(28, 1.48 * (1 - u), 1)
    for (const { m, g, d } of paired) {
      g.scale.setScalar(1.5 + 11.55 * (1 - pow(1 - u, 3)))
      m.rotation.y = d * 6 * u
      m.material.opacity = power * accent
    }
    const stormLife = smooth(3.14, 3.81, t)
    const diameter = (0.937 + 0.28 * stage + 0.07 * sin(4 * t)) * stormLife * implode
    luminance.value = stormLife * 0.83
    wind.value = t * 0.68
    funnel.rotation.y = -t * 3.91 + 0.36 * sin(t * 5)
    funnel.scale.set(diameter, stormLife * (1 - 0.74 * inhale), diameter)
    shade.material.opacity = 0.91 * stormLife
    floss.material.opacity = (0.75 + 0.15 * sin(t * 6)) * stormLife
    for (const { g, s, i, offset } of cuts) {
      const u = frac(t * 0.71 + i / 7),
        z = sin(PI * u)
      const a = (0.53 + u * 0.62 + 0.11 * z) * diameter
      g.scale.setScalar(a * (8.18 + 1.54 * sin(offset)))
      g.position.y = (-4.08 + 13.95 * u) * stormLife * implode
      g.rotation.set(0.09 + 0.21 * sin(t * 3 + offset), offset + t * 0.34, 0.09 * cos(offset), 'YXZ')
      s.rotation.y = -t * (5.2 + 0.58 * i)
      s.material.opacity = z * 0.56 * stormLife
    }
    vertical.rotation.y = t * 1.41
    for (const { g, s, dir: d } of saws) {
      g.scale.setScalar(diameter * (6.7 + strike * 5))
      g.rotation.z = d * (1.08 + 0.27 * sin(t * 3))
      s.rotation.y = -t * 6
      s.material.opacity = stormLife * 0.53
    }
    pool.visible = t > 3.14 && t < 8.85
    const glow = sin(PI * smooth(6.4, 7.45, t))
    const heat =
      smooth(3.15, 3.45, t) * (0.47 + 0.105 * stage + 0.22 * glow + 0.21 * strike) * smooth(8.8, 6.98, t)
    flow.rotation.y = -t * 2.14
    froth.rotation.y = -t * 3.11
    flow.material.opacity = heat
    froth.material.opacity = heat
    poolLight.material.opacity = heat
    pool.scale.setScalar(0.83 + 0.23 * stage + 0.29 * strike + 0.44 * glow)
    for (const { m, start, duration, size, power } of pulses) {
      const u = sat((t - start) / duration)
      m.visible = u > 0 && u < 1
      m.scale.setScalar(size * (1 - pow(1 - u, 2.5)))
      m.material.opacity = power * pow(1 - u, 1.65)
    }
    const since = t - 6.47,
      flash = smooth(0, 0.095, since)
    finish.visible = since > 0 && since < 1.55
    rays.rotation.z = 0.4 * since - 0.28
    rays.scale.setScalar(flash * (0.86 + 0.28 * sin(since * 5)))
    rays.material.opacity = flash * smooth(0.52, 0.08, since)
    nova.scale.setScalar(34 * flash + 6 * since)
    nova.material.opacity = flash * smooth(0.86, 0.04, since)
    seam.scale.set(57 * flash, 0.69, 1)
    seam.material.opacity = flash * smooth(0.68, 0.11, since)
    breakShell(since)
    for (const { m, g, i } of echo) {
      const u = sat((since - 0.042 * i) / (1.18 + i * 0.09))
      g.scale.setScalar(15 * (1 - pow(1 - u, 3)))
      m.visible = u > 0 && u < 1
      m.material.opacity = 0.48 * pow(1 - u, 2.83)
    }
    paint(t, center, bloom, implode)
  }
  return {
    object,
    update,
    dispose() {
      for (const r of resources) r.dispose()
      resources.clear()
      object.clear()
    },
  }
}

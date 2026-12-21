import * as T from 'three/webgpu'
import { attribute, wgslFn } from 'three/tsl'
import type { BatchRow, Instance, Params, Preset } from './types.ts'

type Ink = readonly [number, number, number]
type Paint = (pen: Ribbon, time: number, seed: number, params: Params) => void
const { sin, cos, PI } = Math
const tau = 2 * PI
const brass: Ink = [1, 0.47, 0.07]
const ice: Ink = [0.065, 0.76, 1]
const violet: Ink = [0.32, 0.09, 1]
const jade: Ink = [0.05, 1, 0.56]
const pearl: Ink = [1, 0.93, 0.7]

function noise(key: number) {
  let bits = Math.imul(key ^ (key >>> 16), 0x7feb352d)
  bits = Math.imul(bits ^ (bits >>> 15), 0x846ca68b)
  return ((bits ^ (bits >>> 16)) >>> 0) / 4294967296
}

const stroke = wgslFn<T.Node[]>(`
fn traceLight(ink: vec4f, shape: vec2f) -> vec4f {
  let d = abs(ink.w);
  let broad = exp(-5.0 * d * d) * (1.0 - d);
  let filament = exp(-90.0 * d * d);
  let edge = exp(-640.0 * (d - 0.41) * (d - 0.41));
  let grain = sin(62.0 * ink.w + 8.0 * sin(shape.y * 5.0 + ink.w));
  let satin = 0.4 + 0.11 * grain + 0.6 * edge;
  let profile = mix(0.23 * broad + filament, satin * broad + edge * 0.3, max(shape.x, 0.0));
  let fade = select(1.0, 1.0 - abs(shape.y), shape.x < 0.0);
  let light = ink.rgb * profile * fade;
  let peak = max(max(light.r, light.g), light.b);
  return vec4f(light + vec3f(0.22 * peak * peak), min(1.0, peak));
}`)

// Each sample supplies the midpoint and a perpendicular half-width vector.
// The same strip indices work for every frame, even when a trail narrows to a point.
class Ribbon {
  readonly object: T.Mesh<T.BufferGeometry, T.MeshBasicNodeMaterial>
  private readonly vertices: T.InterleavedBuffer
  private readonly index: T.BufferAttribute
  private vertex = 0
  private end = 0
  private written = 0
  private first = true
  private ink = pearl
  private satin = 0
  x = 0
  y = 0
  constructor(pairs: number) {
    const geometry = new T.BufferGeometry()
    this.vertices = new T.InterleavedBuffer(new Float32Array(2 * pairs * 9), 9).setUsage(T.DynamicDrawUsage)
    const attr = (size: number, offset: number) =>
      new T.InterleavedBufferAttribute(this.vertices, size, offset)
    geometry.setAttribute('position', attr(3, 0))
    geometry.setAttribute('ink', attr(4, 3))
    geometry.setAttribute('shape', attr(2, 7))
    const Index = pairs < 32768 ? Uint16Array : Uint32Array
    this.index = new T.BufferAttribute(new Index(6 * pairs), 1)
    geometry.setIndex(this.index)
    geometry.setDrawRange(0, 0)
    const material = new T.MeshBasicNodeMaterial()
    material.fragmentNode = stroke(attribute('ink', 'vec4'), attribute('shape', 'vec2'))
    material.side = T.DoubleSide
    material.forceSinglePass = true
    material.transparent = true
    material.depthWrite = false
    material.blending = T.CustomBlending
    material.blendSrc = T.OneFactor
    material.blendDst = T.OneFactor
    material.blendDstAlpha = T.OneMinusSrcAlphaFactor
    this.object = new T.Mesh(geometry, material)
    this.object.frustumCulled = false
  }
  begin(ink: Ink, satin = 0) {
    this.first = true
    this.ink = ink
    this.satin = satin
  }
  point(x: number, y: number, nx: number, ny: number, energy: number, u = 0, z = 0) {
    const n = this.vertex
    if (n + 2 > this.vertices.count) throw new RangeError('Ribbon sample budget exceeded')
    if (!this.first) {
      if (this.end >= this.written) {
        this.index.setXYZ(this.end, n - 2, n - 1, n)
        this.index.setXYZ(this.end + 3, n, n - 1, n + 1)
      }
      this.end += 6
    }
    this.first = false
    const buffer = this.vertices.array
    for (let side = -1; side <= 1; side += 2) {
      let i = 9 * this.vertex++
      buffer[i++] = this.x + Math.fround(x + nx * side)
      buffer[i++] = this.y + Math.fround(y + ny * side)
      buffer[i++] = z
      buffer[i++] = this.ink[0] * energy
      buffer[i++] = this.ink[1] * energy
      buffer[i++] = this.ink[2] * energy
      buffer[i++] = side
      buffer[i++] = this.satin
      buffer[i] = u
    }
  }
  spark(ink: Ink, x: number, y: number, angle: number, length: number, width: number, energy: number) {
    const c = cos(angle),
      s = sin(angle)
    this.begin(ink, -1)
    this.point(x - length * c, y - length * s, -width * s, width * c, 0, -1)
    this.point(x, y, -width * s, width * c, energy)
    this.point(x + length * c, y + length * s, -width * s, width * c, 0, 1)
  }
  flare(ink: Ink, x: number, y: number, angle: number, scale: number) {
    this.spark(ink, x, y, angle, 0.17 * scale, 0.042 * scale, 3)
    this.spark(ink, x, y, angle + PI / 2, 0.105 * scale, 0.031 * scale, 2)
    this.spark(pearl, x, y, angle + 0.72, 0.051 * scale, 0.01 * scale, 3)
  }
  flush() {
    if (this.end > this.written) {
      this.index.needsUpdate = true
      this.written = this.end
    }
    this.object.visible = this.end > 0
    this.object.geometry.setDrawRange(0, this.end)
    this.vertices.clearUpdateRanges()
    this.vertices.addUpdateRange(0, 9 * this.vertex)
    this.vertices.needsUpdate = true
    this.vertex = this.end = 0
  }
  dispose() {
    this.object.geometry.dispose()
    this.object.material.dispose()
  }
}

function trail(id: string, tags: string[], params: Params, pairs: number, paint: Paint): Preset {
  return {
    id,
    tags,
    duration: 3,
    params,
    create({ seed, params }) {
      const pen = new Ribbon(pairs)
      return {
        object: pen.object,
        update({ time }) {
          paint(pen, time, seed, params)
          pen.flush()
        },
        dispose() {
          pen.dispose()
        },
      }
    },
    createBatch(count, params): Instance<readonly BatchRow[]> {
      const pen = new Ribbon(pairs * count)
      return {
        object: pen.object,
        update(rows) {
          if (rows.length > count) throw new RangeError('Ribbon batch capacity exceeded')
          for (const { seed, x, y, time } of rows) {
            pen.x = Math.fround(x)
            pen.y = Math.fround(y)
            paint(pen, time, seed, params)
          }
          pen.flush()
        },
        dispose() {
          pen.dispose()
        },
      }
    },
  }
}

// A broad cutting edge followed by displaced echoes. Tangential flecks
// stream off the outside of the curve as the point of the blade advances.
const bladeColors: Ink[] = [ice, [0.02, 0.19, 1], ice, pearl, violet, brass]
const bladeOffsets = [0, -0.012, -0.11, 0.053, -0.18, 0.1]
const swordArc = trail(
  'swordArc',
  ['sword', 'crescent', 'ice', 'melee', 'tapered ribbon', 'slash'],
  { speed: 1, width: 1 },
  560,
  (pen, time, seed, { speed, width }) => {
    const t = time * speed
    const beat = Math.sin(tau * (t * 1.1 + noise(seed) * 0.1))
    const head = 0.86 + 2.7 * t + 0.57 * beat + noise(seed) * 0.37
    const reach = 3.75 + 0.54 * beat
    for (let lane = 0; lane < 6; lane++) {
      const edge = lane === 0
      const offset = bladeOffsets[lane]
      pen.begin(bladeColors[lane], lane === 1 ? 1 : 0)
      for (let i = 0; i <= 58; i++) {
        const u = i / 58,
          fade = sin(PI * u)
        const theta = head - reach * (1 - u) - lane * 0.035
        const r =
          0.722 +
          offset * (1 - u * 0.7) -
          0.21 * (1 - u) ** 2 +
          (edge ? 0 : 0.017 * sin(8 * u + t * 5 + lane))
        const c = cos(theta),
          s = sin(theta)
        const w = width * (edge ? 0.093 : lane === 1 ? 0.21 : 0.019) * (0.04 + fade) ** 0.78
        const lum = (edge ? 2.8 : lane === 1 ? 1.45 : 0.72) * fade ** 0.41 * u ** 0.6
        pen.point(r * c, r * s, c * w, s * w, lum, 4 * u - t * 2, 0.14 * sin(theta + 0.4))
      }
    }
    for (let i = 0; i < 53; i++) {
      const a = noise(seed + i * 7 + 1)
      const life = (a + t * (0.51 + noise(seed + 7 * i + 3))) % 1
      const theta = head - (1.24 * a + 1.9 * life)
      const r = 0.7 + (noise(seed + 7 * i + 2) - 0.47) * (0.11 + life * 0.31)
      pen.spark(
        i % 4 ? ice : brass,
        r * cos(theta),
        r * sin(theta),
        theta + 1.22,
        0.013 + 0.069 * a,
        0.005 + 0.015 * a,
        1.95 * (1 - life),
      )
    }
    pen.flare(ice, 0.72 * cos(head), 0.72 * sin(head), head + PI / 2, 1.2 + 0.28 * beat)
  },
)

// A multi-frequency displacement shared by the trunk, its halo and each branch root.
// The two ends stay pinned even while the central filaments jitter.
const plasmaFork = trail(
  'plasmaFork',
  ['lightning', 'chain', 'strike', 'plasma', 'branching ribbon'],
  { speed: 1, spread: 1 },
  600,
  (pen, time, seed, { speed, spread }) => {
    const t = time * speed,
      phase = noise(seed) * tau
    const surge = (0.5 + 0.5 * sin(t * 24 + phase)) ** 5
    function arc(u: number) {
      return (
        spread *
        sin(PI * u) *
        (0.18 * sin(8 * u + 3 * t + phase) +
          0.082 * sin(26 * u + t * 17) +
          0.04 * cos(72 * u - t * 28) +
          0.027 * cos(154 * u + t * 54))
      )
    }
    const orchid: Ink = [1, 0.016, 0.33]
    for (let lane = 0; lane < 3; lane++) {
      pen.begin([violet, orchid, ice][lane], lane === 0 ? 1 : 0)
      for (let i = 0; i <= 88; i++) {
        const u = i / 88
        const y =
          arc(u) + 0.34 * (u - 0.5) + (lane === 1 ? 0.064 * sin(u * 18 + t * 13 + phase) * sin(PI * u) : 0)
        const pulse = 0.6 + 0.27 * cos(19 * u - 23 * t) + surge
        pen.point(
          1.6 * (u - 0.5),
          y,
          0,
          (lane === 0 ? 0.165 : lane === 1 ? 0.045 : 0.025) * pulse,
          (lane === 2 ? 3.2 : 1.4) * pulse,
          4 * u - t,
        )
      }
    }
    for (let i = 0; i < 9; i++) {
      const u = (i + 2) / 13,
        x = 1.6 * (u - 0.5),
        y = arc(u) + 0.34 * (u - 0.5)
      const side = i % 2 ? 1 : -1
      const length = 0.2 + 0.23 * noise(seed + i)
      const light = 0.6 + 0.5 * sin(t * 18 + i * 1.6)
      pen.begin(i % 3 ? violet : orchid)
      for (let j = 0; j <= 19; j++) {
        const v = j / 19
        const dx = 0.065 * arc(v) * 4 + 0.08 * sin(v * 8 + i) * v
        pen.point(x + v * 0.17 + dx, y + v * length * side, 0.027 * (1 - v), 0, 2.85 * (1 - v) * light)
      }
      pen.spark(pearl, x, y, PI / 2, 0.05, 0.015, light * 2)
    }
    for (let i = 0; i < 28; i++) {
      const u = noise(seed + i * 3),
        f = (noise(seed + i * 3 + 1) + t * 0.85) % 1
      const x = 1.6 * (u - 0.5),
        y = 0.34 * (u - 0.5) + (i % 2 ? 1 : -1) * (0.1 + f * 0.43)
      pen.spark(i % 2 ? orchid : ice, x, y, 0.46, 0.008 + u * 0.023, 0.009, 1.8 * sin(PI * f))
    }
    for (const side of [-1, 1])
      pen.flare(orchid, 0.8 * side, 0.17 * side, 0.45 + surge * 0.28, 0.9 + 0.23 * surge)
  },
)

// Long exposure of a tilted orrery. Independent ellipses sweep behind the
// corona, with moving knots of light at the head of each orbit.
const solarWeave = trail(
  'solarWeave',
  ['gold', 'orbit', 'celestial', 'sigil', 'spiral ribbon'],
  { speed: 1, tilt: 0.35 },
  680,
  (pen, time, seed, { speed, tilt }) => {
    const t = time * speed,
      phase = noise(seed) * tau
    const ember: Ink = [1, 0.075, 0.011]
    for (let k = 0; k < 3; k++) {
      const angle = (k * PI) / 3 + 0.34 * t + phase
      const c = cos(angle),
        s = sin(angle),
        head = 5.4 * t + (tau * k) / 3 + phase
      const height = tilt * (1 + 0.15 * cos(t * 4 + k))
      for (let lane = 0; lane < 2; lane++) {
        pen.begin(lane ? ember : brass, lane)
        const r = 0.8 - lane * 0.047
        for (let j = 0; j <= 62; j++) {
          const u = j / 62,
            a = head - tau * (1 - u)
          const x = r * cos(a),
            y = height * sin(a)
          const w = (lane ? 0.106 : 0.031) * (0.48 + u * u * 0.6)
          const dx = w * cos(a),
            dy = w * sin(a)
          pen.point(
            c * x - s * y,
            s * x + c * y,
            c * dx - s * dy,
            s * dx + c * dy,
            0.54 + u * u * 1.8,
            u * 2 - t,
            0.45 * sin(a),
          )
        }
      }
      const x = 0.8 * cos(head),
        y = height * sin(head)
      pen.flare(brass, c * x - s * y, s * x + c * y, angle + PI / 2, 0.87)
    }
    for (let lane = 0; lane < 2; lane++) {
      pen.begin(lane ? pearl : ember, 0)
      for (let j = 0; j <= 62; j++) {
        const a = (tau * j) / 62
        const size = lane ? 0.145 : 0.21 + 0.034 * cos(a * 8 + t * 6)
        const w = lane ? 0.022 : 0.145
        pen.point(size * cos(a), size * sin(a), w * cos(a), w * sin(a), lane ? 1.4 : 1.02)
      }
    }
    for (let i = 0; i < 36; i++) {
      const theta = (i * tau) / 36 - t * 0.37
      const r = 0.67 + 0.039 * sin(i * 1.3 + 3 * t),
        major = i % 3 === 0
      pen.spark(
        major ? brass : pearl,
        r * cos(theta),
        r * sin(theta),
        theta,
        major ? 0.05 : 0.015,
        major ? 0.014 : 0.009,
        1.2,
      )
    }
    pen.flare(pearl, 0, 0, t * 0.5, 1.14)
  },
)

// Paired silk trails unfold as petals. The tips release drifting seeds,
// while a second, counter-rotating flower opens inside the first.
const jadeBloom = trail(
  'jadeBloom',
  ['silk', 'bloom', 'healing', 'nature', 'ribbon'],
  { speed: 1, opening: 1 },
  800,
  (pen, time, seed, { speed, opening }) => {
    const t = time * speed,
      rotation = noise(seed) * tau
    const leaf: Ink = [0.007, 0.55, 0.35]
    for (let k = 0; k < 12; k++) {
      const inner = k >= 6
      const angle = rotation + (k * PI) / 3 + (inner ? -0.49 : 0.31) * t
      const c = cos(angle),
        s = sin(angle)
      const open = opening * (0.84 + 0.12 * sin(4 * t + rotation + 0.4 * k))
      const len = (inner ? 0.49 : 0.86) * open
      for (let lane = 0; lane < 2; lane++) {
        pen.begin(lane ? (inner ? brass : jade) : leaf, lane ? 0 : 1)
        for (let j = 0; j <= 26; j++) {
          const u = j / 26,
            fade = sin(PI * u),
            tangent = cos(PI * u)
          const radial = 0.047 + len * fade
          const bend = 0.11 * fade * fade * sin(3 * t + rotation + 1.3 * u)
          const across = bend + len * 0.39 * fade * tangent
          const x = radial * c - across * s,
            y = radial * s + across * c
          const w = (lane ? 0.013 : 0.099) * (0.1 + 0.86 * fade) * (inner ? 0.78 : 1)
          const nx = -w * 0.56 * cos(tau * u),
            ny = w * tangent
          pen.point(
            x,
            y,
            nx * c - ny * s,
            nx * s + ny * c,
            (lane ? 1.16 : 1.84) * fade ** 0.8,
            3 * u + t,
            0.28 * fade * tangent,
          )
        }
      }
    }
    for (let i = 0; i < 32; i++) {
      const a = rotation + tau * noise(seed + i * 5) + t * 0.33
      const life = (noise(seed + i * 5 + 1) + t * 0.42) % 1,
        r = 0.46 + 0.45 * life
      pen.spark(
        i % 4 ? jade : brass,
        r * cos(a),
        r * sin(a),
        a + 0.45,
        0.014 + 0.023 * life,
        0.016,
        sin(PI * life) * 1.9,
      )
    }
    pen.flare(brass, 0, 0, rotation - 0.82 * t, 1.3)
  },
)

export const trails: Preset[] = [swordArc, plasmaFork, solarWeave, jadeBloom]

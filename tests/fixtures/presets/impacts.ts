import * as T from 'three/webgpu'
import { attribute, positionGeometry, uv, wgslFn } from 'three/tsl'
import type { BatchRow, Params, Preset } from './types.ts'

// Keep local geometry and play origin separate. Translate the finished quad
// just as an individual mesh's world matrix does, even far from the origin.
const place = wgslFn<T.Node[]>(`
fn placeShard(p: vec3f, axis: vec4f, form: vec4f) -> vec3f {
  let c = cos(form.z);
  let s = sin(form.z);
  let delta = mat2x2f(vec2f(c,s),vec2f(-s,c)) * (p.xy * axis.zw);
  return vec3f((axis.xy + delta) + form.xy, 0.);
}`)

const shapes = { glow: 0, streak: 1, ring: 2, ice: 3, petal: 4, glint: 5 }
const light = wgslFn<T.Node[]>(`
fn lightShard(uv: vec2f, form: vec4f, ink: vec4f) -> vec4f {
  let p = uv * 2. - 1.;
  let q = abs(p);
  let d = length(p);
  let aa = clamp(fwidth(d), .002, .16);
  let f = ink.w;
  let peak = max(ink.r, max(ink.g, ink.b));
  var l = 0.;
  var rgb = ink.rgb;
  switch (u32(form.w + .5)) {
    case 0u: {
      l = exp2(-8.*d*d) * (1.-smoothstep(.7,1.,d));
    }
    case 1u: {
      let x = p.x*.5+.5;
      let blade = max(.001, 1.-abs(x-.72)*select(1.39,3.58,x>.72));
      l = (.85 - .85*smoothstep(.17*blade,.39*blade,q.y)
           + .38*exp2(-7.*p.y*p.y)) * blade;
    }
    case 2u: {
      let a = atan2(p.y,p.x+.00001);
      let r = d - .87 + .006*sin(9.*a+f);
      let gaps = smoothstep(-.74,.32, sin(5.*a+f)+.5*cos(11.*a-f));
      let line = (1.-smoothstep(.004,.009+aa,abs(r))) * min(1.,.02/aa);
      let side = 1.-smoothstep(.002,.007+aa, abs(r+.055));
      l = (line + .21*exp2(-980.*r*r))*(.12+.88*gaps) + .25*side*(1.-gaps);
    }
    case 3u: {
      // A tapered crystal with a long ridge, angled end facets and a lit edge.
      let edge = max((p.x-.48)/.52,(-p.x-.48)/.52) + q.y;
      let mask = 1.-smoothstep(.94,1.,max(q.y,edge));
      let ridge = p.y-.18*p.x + f;
      let tip = p.x+.56*q.y;
      let rim = smoothstep(.73,.98,max(q.y,edge));
      l = (.18 + .52*step(0.,ridge) + .87*step(.48,tip)
          + .35*step(.63,tip) + rim*.94 + .91*exp2(-90.*ridge*ridge)) * mask;
      rgb = mix(rgb,peak*vec3f(.65,.95,1.), .78*rim+.2*step(.48,tip));
    }
    case 4u: {
      let y = p.y + .23*p.x*p.x*f;
      let notch = smoothstep(.51,.98,p.x) * exp2(-18.*y*y);
      let petal = length(vec2f(p.x + .29*notch, y/(.68+.18*p.x)));
      let vein = exp2(-190.*y*y);
      l = (1.-smoothstep(.91,1.,petal)) * (.38 + .23*p.x + .32*vein
          + .54*smoothstep(.64,.93,petal) + .38*smoothstep(.04,.42,y));
      rgb = mix(rgb,peak*vec3f(1.,.67,.47),smoothstep(.26,1.,p.x)*.72);
    }
    default: {
      l = max(0.,1.-d) * (exp2(-36.*min(q.x,q.y)) + .66*exp2(-18.*d*d));
    }
  }
  let c = rgb*l;
  return vec4f(c, saturate(max(c.r,max(c.g,c.b))));
}`)

type Color = readonly [number, number, number]
type Stamp = (
  shape: keyof typeof shapes,
  x: number,
  y: number,
  angle: number,
  rx: number,
  ry: number,
  color: Color,
  power: number,
  phase?: number,
) => void
type Burst = (time: number, seed: number, controls: Params, stamp: Stamp) => void

function burst(id: string, tags: string[], params: Params, capacity: number, draw: Burst): Preset {
  const duration = 2.4
  function createBatch(count: number, controls: Params) {
    const data = new Float32Array(count * capacity * 12)
    const stream = new T.InstancedInterleavedBuffer(data, 12).setUsage(T.DynamicDrawUsage)
    const geometry = new T.InstancedBufferGeometry()
    geometry.setIndex([0, 1, 2, 0, 2, 3])
    geometry.setAttribute(
      'position',
      new T.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3),
    )
    geometry.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2))
    for (const [i, name] of ['axis', 'form', 'ink'].entries()) {
      geometry.setAttribute(name, new T.InterleavedBufferAttribute(stream, 4, 4 * i))
    }
    geometry.instanceCount = 0
    const material = new T.MeshBasicNodeMaterial()
    const form = attribute('form', 'vec4')
    material.positionNode = place(positionGeometry, attribute('axis', 'vec4'), form)
    material.fragmentNode = light(uv(), form, attribute('ink', 'vec4'))
    material.transparent = true
    material.depthWrite = false
    material.blending = T.CustomBlending
    material.blendSrc = T.OneFactor
    material.blendDst = T.OneFactor
    material.blendSrcAlpha = T.OneFactor
    material.blendDstAlpha = T.OneMinusSrcAlphaFactor
    const object = new T.Mesh(geometry, material)
    object.frustumCulled = false
    let n = 0,
      x0 = 0,
      y0 = 0,
      gain = 0
    const stamp: Stamp = (shape, x, y, angle, rx, ry, color, power, phase = 0) => {
      if (power <= 0 || rx <= 0 || ry <= 0) return
      const scale = power * gain
      data[n++] = x
      data[n++] = y
      data[n++] = rx
      data[n++] = ry
      data[n++] = x0
      data[n++] = y0
      data[n++] = angle
      data[n++] = shapes[shape]
      data[n++] = color[0] * scale
      data[n++] = color[1] * scale
      data[n++] = color[2] * scale
      data[n++] = phase
    }
    function update(rows: readonly BatchRow[]) {
      if (rows.length > count) throw RangeError('Impact batch capacity exceeded')
      n = 0
      for (const row of rows) {
        if (row.time < 0 || row.time >= duration) continue
        x0 = row.x
        y0 = row.y
        gain = controls.intensity * (1 - (row.time / duration) ** 2) ** 2
        draw(row.time, row.seed, controls, stamp)
      }
      if (n > data.length) throw RangeError('Impact stream capacity exceeded')
      geometry.instanceCount = n / 12
      object.visible = n > 0
      if (n) {
        stream.clearUpdateRanges()
        stream.addUpdateRange(0, n)
        stream.needsUpdate = true
      }
    }
    return {
      object,
      update,
      dispose() {
        geometry.dispose()
        material.dispose()
      },
    }
  }
  return {
    id,
    tags,
    duration,
    params,
    createBatch,
    create({ seed, params }) {
      const batch = createBatch(1, params)
      const row = { seed, time: 0, dt: 0, x: 0, y: 0 }
      const rows = [row]
      return {
        object: batch.object,
        dispose: batch.dispose,
        update({ time, dt }) {
          row.time = time
          row.dt = dt
          batch.update(rows)
        },
      }
    },
  }
}

// Sampling by index keeps each particle stable when seeking or removing a neighbour.
function random(seed: number, i: number) {
  let h = seed ^ Math.imul(i + 1, 0x9e3779b9)
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d)
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
const { sin, cos, exp, PI } = Math
const gold: Color = [1, 0.5, 0.066],
  flame: Color = [1, 0.097, 0.012],
  pearl: Color = [1, 0.94, 0.68]
const azure: Color = [0.03, 0.35, 1],
  frost: Color = [0.38, 0.96, 1],
  iris: Color = [0.38, 0.062, 1],
  rose: Color = [1, 0.05, 0.22]

const impact = burst(
  'impact',
  ['explosion', 'gold', 'shrapnel', 'shockwave'],
  { intensity: 1, spread: 1 },
  96,
  (t, seed, controls, stamp) => {
    const radius = (1 - exp(-2.8 * t)) * controls.spread
    const flash = 0.55 + exp(-3 * t)
    const tilt = random(seed, 0) * 0.54 - 0.27
    stamp('glow', 0, 0, tilt, 0.89, 0.57, flame, 0.63 * flash)
    stamp('ring', 0, 0, tilt, 0.82 * radius, 0.77 * radius, gold, 0.72 * flash, t * 5)
    stamp('glow', 0, 0, tilt, 0.98, 0.06, flame, 1.5 * flash)
    stamp('glint', 0, 0, tilt, 0.84, 0.42, pearl, 3 * flash)
    for (let i = 0; i < 72; i++) {
      const r = random(seed, i + 1)
      const a = i * 2.39996 + tilt + 0.43 * r
      const hot = i < 14
      const reach = (hot ? 0.34 + r * 0.26 : 0.28 + r * 0.58) * radius
      const length = hot ? 0.13 + 0.11 * r : 0.009 + 0.085 * r * r
      const w = hot ? 0.019 + 0.024 * r : 0.005 + 0.011 * random(seed, i + 73)
      const x = cos(a) * reach,
        y = sin(a) * reach - (hot ? 0 : 0.028 * t * t)
      const color = i % 3 === 0 ? flame : i % 4 === 0 ? pearl : gold
      stamp('streak', x, y, a, length, w, color, hot ? 2.15 * flash : 0.47 + 1.2 * r)
      if (hot) stamp('glow', x, y, a, length * 1.16, w * 2.6, flame, 0.57 * flash)
    }
    stamp('glow', 0, 0, tilt, 0.27, 0.21, gold, flash * 3.7)
  },
)

const rimeBreak = burst(
  'rimeBreak',
  ['ice', 'crystal', 'frost', 'shatter'],
  { intensity: 1, lift: 1 },
  76,
  (t, seed, controls, stamp) => {
    const y0 = -0.52,
      open = 1 - exp(-6 * t),
      rise = 1 - exp(-3 * t)
    stamp('ring', 0, y0, 0, 0.96 * rise, 0.22 * rise, frost, 1.2, 5 * t)
    stamp('glow', 0, y0, 0, 0.97, 0.24, azure, 2)
    stamp('glow', 0, 0.04, 0, 0.82, 0.87, azure, 0.36)
    for (let i = -4; i <= 4; i++) {
      const n = random(seed, i + 5)
      const a = PI / 2 + i * 0.245 + (0.07 * n - 0.035)
      const length = (0.65 - Math.abs(i) * 0.082 + 0.033 * n) * open * controls.lift
      const x = length * cos(a),
        y = y0 + length * sin(a)
      const w = (0.055 + 0.051 * n) * open
      stamp('glow', x, y, a, length, w * 2.5, azure, 0.64)
      stamp('ice', x, y, a, length, w, i % 2 ? azure : frost, 0.91 - 0.23 * n, 0.31 * n - 0.15)
      stamp(
        'glint',
        2 * x,
        y0 + 2 * length * sin(a),
        a + 0.17,
        0.091,
        0.054,
        frost,
        1.3 + 0.84 * cos(9 * t + 15 * n),
      )
    }
    for (let i = 0; i < 44; i++) {
      const s = random(seed, i + 19),
        size = 0.008 + 0.029 * s
      const a = 0.21 + 2.72 * random(seed, i + 78)
      const r = (0.37 + 0.54 * s) * rise
      const y = y0 + 1.46 * r * sin(a) - 0.13 * t * t
      if (y > -0.94)
        stamp(i % 4 ? 'ice' : 'glint', r * cos(a), y, 3 * a + 4 * t * s, size, size * 0.54, frost, 1.18)
    }
  },
)

const thunderSeal = burst(
  'thunderSeal',
  ['lightning', 'sigil', 'electric', 'arc'],
  { intensity: 1, spin: 0.56 },
  144,
  (t, seed, controls, stamp) => {
    const r = 0.72 * (1 - exp(-6 * t)),
      turn = controls.spin * t + random(seed, 96)
    stamp('glow', 0, 0, 0, 0.92, 0.92, iris, 0.36)
    stamp('ring', 0, 0, turn, r * 1.15, r * 1.15, iris, 1.58, t * 5)
    stamp('ring', 0, 0, -turn, r, r, frost, 1.05, -t * 4)
    for (let arm = 0; arm < 6; arm++) {
      const a = (arm * PI) / 3 + turn
      let x = 0,
        y = 0
      for (let i = 1; i <= 9; i++) {
        const n = random(seed, arm * 14 + i)
        const jitter = i === 9 ? 0 : 0.065 * sin(23 * t + 35 * n) + 0.036 * sin(14 * t + 70 * n)
        const d = (i * r) / 9
        const u = d * cos(a) - jitter * sin(a),
          v = d * sin(a) + jitter * cos(a)
        const len = 0.55 * Math.hypot(u - x, v - y)
        const angle = Math.atan2(v - y, u - x)
        const cx = 0.5 * (u + x),
          cy = 0.5 * (v + y)
        stamp('glow', cx, cy, angle, len * 1.64, 0.064, iris, 0.89)
        stamp('streak', cx, cy, angle, len * 1.32, 0.019, frost, 1.78)
        x = u
        y = v
      }
      stamp('glint', x, y, a + PI / 4, 0.133, 0.133, frost, 2.25)
      stamp('glow', x, y, a, 0.15, 0.15, iris, 0.91)
      stamp('ice', 1.16 * x, 1.16 * y, a, 0.07, 0.029, iris, 1.38)
    }
    stamp('ring', 0, 0, -turn, 0.25 * r, 0.25 * r, frost, 1.54, t * 3)
    stamp('glow', 0, 0, turn, 0.205, 0.205, iris, 1.7)
    stamp('glint', 0, 0, turn, 0.29, 0.29, pearl, 2.1)
  },
)

const petalBurst = burst(
  'petalBurst',
  ['bloom', 'vortex', 'cherry', 'petal'],
  { intensity: 1, spin: 1.15 },
  100,
  (t, seed, controls, stamp) => {
    const fan = 1 - exp(-4 * t),
      turn = controls.spin * t + random(seed, 13)
    stamp('glow', 0, 0, 0, 0.79, 0.79, rose, 0.36)
    for (let i = 0; i < 15; i++) {
      const a = (PI * 2 * i) / 5 + turn * 0.53 + (i % 3) * 2.5
      const r = fan * (0.1 + 0.065 * (i % 3))
      stamp(
        'petal',
        r * cos(a),
        r * sin(a),
        a + 0.24,
        r * 0.94,
        r * 0.65,
        i % 3 === 0 ? gold : rose,
        0.89,
        sin(a + t),
      )
    }
    for (let i = 0; i < 75; i++) {
      const n = random(seed, i),
        s = random(seed, i + 88)
      const r = (0.27 + 0.56 * n) * fan
      const a = i * PI * 0.4 + turn * (1.34 - 0.7 * n) - n * 1.66 + (s - 0.5) * n
      const x = r * cos(a),
        y = r * sin(a)
      if (i % 3 === 0) {
        const size = 0.024 + 0.052 * s
        stamp(
          'petal',
          x,
          y,
          a + 1.1 + t * s,
          size,
          size * (0.48 + 0.34 * sin(6 * t + s * 28)),
          rose,
          1.37,
          n * 2 - 1,
        )
      } else {
        const size = 0.009 + 0.04 * s
        stamp('glint', x, y, a, size * 1.3, size * 0.79, gold, 1.4 + 0.84 * sin(n * 50 + t * 8))
      }
    }
    stamp('glow', 0, 0, 0, 0.25, 0.25, gold, 2)
    stamp('glint', 0, 0, turn, 0.24, 0.24, pearl, 1.47)
  },
)

export const impacts: Preset[] = [impact, rimeBreak, thunderSeal, petalBurst]

import * as T from 'three/webgpu'
import { attribute, float, length, uniform, wgslFn, wgsl, positionLocal } from 'three/tsl'
import type { Host, Frame } from '../../stage/player.ts'
import { defineEffect } from '@threert/vfx/webgpu'

export const playback = 'player'
export const tint = [0.55, 0.27, 1]
export const parameters = [
  {
    id: 'width',
    label: 'Bolt width',
    min: 0.4,
    max: 1.8,
    step: 0.05,
    value: 1,
    unit: '×',
    live: true,
  },
  {
    id: 'branches',
    label: 'Side branches',
    min: 0,
    max: 10,
    step: 1,
    value: 10,
    live: true,
  },
]

// The Ecliptic · a pair of brass astrolabes turns the water into a lightning rod.
type V = T.Vector3
type RGB = readonly [number, number, number]
const v = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z)
const { sin, cos, PI, pow, min, max, floor, abs } = Math
const tau = 2 * PI
const sat = (x: number) => min(1, max(0, x))
const smooth = (p: number) => {
  const x = sat(p)
  return x * x * (3 - 2 * x)
}
const ramp = (t: number, a: number, b: number) => smooth((t - a) / (b - a))
const env = (t: number, a: number, b: number, c: number, d: number) => ramp(t, a, b) * ramp(t, d, c)
const out = (p: number) => 1 - (1 - sat(p)) ** 3
const polar = (a: number, r: number, y = 0) => v(r * cos(a), y, r * sin(a))
const offset = (p: V, x: number, y: number, z: number) => v(p.x + x, p.y + y, p.z + z)
function hash(i: number) {
  let x = Math.imul(i ^ 0x135b163d, 0x7feb352d)
  x = Math.imul(x ^ (x >>> 16), 0x846ca68b)
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296
}
const lavender: RGB = [0.54, 0.24, 1.9],
  iris: RGB = [0.25, 0.065, 1.15],
  purple: RGB = [0.33, 0.032, 0.89],
  aqua: RGB = [0.1, 0.64, 1.72],
  ice: RGB = [0.65, 1.12, 1.8],
  milk: RGB = [1, 0.88, 1.3],
  gold: RGB = [1.95, 0.79, 0.13],
  sun: RGB = [2.2, 1.32, 0.52],
  amber: RGB = [1.27, 0.29, 0.035]

// Shared dynamic strips and quads. UV encodes distance to the core of each
// filament or halo in its own local frame. The thin and broad passes use one draw.
function makeStream() {
  const capacity = 55000
  const geo = new T.BufferGeometry()
  const positions = new T.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(T.DynamicDrawUsage)
  const colors = new T.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(T.DynamicDrawUsage)
  const coords = new T.BufferAttribute(new Float32Array(capacity * 2), 2).setUsage(T.DynamicDrawUsage)
  const indices = new T.BufferAttribute(new Uint16Array(capacity * 3), 1).setUsage(T.DynamicDrawUsage)
  geo.setAttribute('position', positions)
  geo.setAttribute('radiance', colors)
  geo.setAttribute('field', coords)
  geo.setIndex(indices)
  const material = new T.MeshBasicNodeMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: T.DoubleSide,
    blending: T.AdditiveBlending,
    fog: false,
    toneMapped: false,
  })
  material.forceSinglePass = true
  const density = float(1)
    .sub(length(attribute('field', 'vec2')))
    .max(0)
  material.colorNode = attribute('radiance', 'vec3').mul(density.mul(density))
  const mesh = new T.Mesh(geo, material)
  mesh.frustumCulled = false
  mesh.renderOrder = 12
  let n = 0,
    k = 0
  function point(x: number, y: number, z: number, col: RGB, g: number, u: number, w: number) {
    positions.setXYZ(n, x, y, z)
    colors.setXYZ(n, col[0] * g, col[1] * g, col[2] * g)
    coords.setXY(n, u, w)
    n++
  }
  function join() {
    const i = n - 4
    indices.setXYZ(k, i, i + 1, i + 2)
    indices.setXYZ(k + 3, i + 2, i + 1, i + 3)
    k += 6
  }
  const right = v(),
    up = v(),
    view = v(),
    normal = v()
  function begin(cam: T.Camera) {
    n = k = 0
    right.setFromMatrixColumn(cam.matrixWorld, 0).normalize()
    up.setFromMatrixColumn(cam.matrixWorld, 1).normalize()
    view.copy(cam.position)
  }
  function end() {
    geo.setDrawRange(0, k)
    mesh.visible = k > 0
    for (const a of [positions, colors, coords, indices]) {
      a.clearUpdateRanges()
      a.addUpdateRange(0, a === indices ? k : n * a.itemSize)
      a.needsUpdate = true
    }
  }
  function quad(p: V, x: V, y: V, c: RGB, g: number, fall = 1) {
    if (g < 0.0001 || n + 4 > capacity) return
    point(p.x - x.x - y.x, p.y - x.y - y.y, p.z - x.z - y.z, c, g, -fall, -fall)
    point(p.x + x.x - y.x, p.y + x.y - y.y, p.z + x.z - y.z, c, g, fall, -fall)
    point(p.x - x.x + y.x, p.y - x.y + y.y, p.z - x.z + y.z, c, g, -fall, fall)
    point(p.x + x.x + y.x, p.y + x.y + y.y, p.z + x.z + y.z, c, g, fall, fall)
    join()
  }
  const u = v(),
    w = v()
  function light(p: V, r: number, c: RGB, g: number, h = r, a = 0) {
    if (g <= 0.0001 || r <= 0) return
    u.copy(right)
      .multiplyScalar(cos(a) * r)
      .addScaledVector(up, sin(a) * r)
    w.copy(up)
      .multiplyScalar(cos(a) * h)
      .addScaledVector(right, -sin(a) * h)
    quad(p, u, w, c, g)
  }
  function pool(p: V, r: number, c: RGB, g: number) {
    quad(p, u.set(r, 0, 0), w.set(0, 0, r), c, g)
  }
  const d = v(),
    e = v(),
    last = v()
  // Radius is half-width, in meters. Hard-edged glints can use a reduced falloff.
  function line(path: V[], r: number, c: RGB, g: number, end = 1, fall = 1, fade = 1, attack = 0) {
    if (r <= 0 || g < 0.0001 || n + path.length * 2 > capacity) return
    const m = path.length - 1
    for (let i = 0; i <= m; i++) {
      const p = path[i],
        f = i / m
      d.subVectors(path[min(m, i + 1)], path[max(0, i - 1)])
      e.subVectors(view, p)
      normal.crossVectors(d, e).normalize()
      if (i && normal.dot(last) < 0) normal.negate()
      last.copy(normal)
      normal.multiplyScalar(r * (1 + (end - 1) * f))
      const l = g * (1 + (fade - 1) * f) * (attack ? smooth(f / attack) : 1)
      point(p.x + normal.x, p.y + normal.y, p.z + normal.z, c, l, fall, 0)
      point(p.x - normal.x, p.y - normal.y, p.z - normal.z, c, l, -fall, 0)
      if (i) join()
    }
  }
  function shard(a: V, b: V, r: number, c: RGB, g: number) {
    line([a, b], r, c, g, 0.018, 0.25)
  }
  function flare(p: V, size: number, c: RGB, g: number, roll = 0) {
    if (g <= 0.001) return
    light(p, size * 0.83, c, g * 0.42)
    light(p, size * 0.31, c, g * 1.9)
    light(p, size, milk, g * 2.9, size * 0.025, roll)
    light(p, size * 0.52, c, g * 3, size * 0.04, roll + PI / 2)
    light(p, size * 0.17, milk, g * 4)
  }
  return {
    begin,
    end,
    mesh,
    light,
    pool,
    line,
    shard,
    flare,
    dispose() {
      geo.dispose()
      material.dispose()
    },
  }
}

// A shallow funnel of ionized cloud under the upper dial. Evaluate this in its
// own local XZ plane so the whorls keep their shape in the water reflection.
function buildStorm() {
  const time = uniform(0),
    strength = uniform(0),
    charge = uniform(0)
  const lib = wgsl(`
    fn stormHash(p:vec2f) -> f32 {
      var q = fract(p.xyx * vec3f(.1031, .11369, .13787));
      q = q+dot(q,q.yzx+19.19);
      return fract((q.x+q.y)*q.z);
    }

    fn stormNoise(p:vec2f) -> f32 {
      let cell=floor(p);
      let delta=fract(p);
      let u=delta*delta*(3.0-2.0*delta);
      let a=mix(stormHash(cell),stormHash(cell+vec2f(1.,0.)),u.x);
      let b=mix(stormHash(cell+vec2f(0.,1.)),stormHash(cell+vec2f(1.,1.)),u.x);
      return mix(a,b,u.y);
    }
  `)
  const plasma = wgslFn(
    `
    fn cloudColor(pos:vec3f,t:f32,g:f32,w:f32) -> vec4f {
      let r=length(pos.xz)*.05;
      let k=-2.83*sqrt(r)-t*.64;
      let s=sin(k);
      let c=cos(k);
      let p=mat2x2f(c,s,-s,c)*pos.xz*.24;
      let v=vec2f(.23,.15)*t;
      let d=stormNoise(p+v)*.55+stormNoise(p*2.73-v)*.26+
        stormNoise(p*6.92+v)*.13+stormNoise(p*13.01-v)*.06;
      let a=smoothstep(.02,.28,r)*(1.-smoothstep(.46,1.,r+.3*(d-.5)));
      let n=smoothstep(.29,.84,d);
      let thread=pow(1.-abs(d-.59),22.);
      let rim=(1.-smoothstep(.15,.88,r));
      let col=vec3f(.006,.002,.032)+vec3f(.088,.014,.29)*n+
        vec3f(.14,.095,.43)*thread*rim*(.74+w*3.)+vec3f(.15,.055,.43)*rim*n*w;
      return vec4f(col,g*a*(.32+.58*n));
    }
  `,
    [lib],
  )
  const cloud = new T.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    fog: false,
    toneMapped: false,
  })
  cloud.forceSinglePass = true
  cloud.colorNode = plasma(positionLocal, time, strength, charge) as T.Node<'vec4'>
  const funnel = new T.CylinderGeometry(20, 0.1, 4.25, 72, 10, true)
  const pos = funnel.getAttribute('position')
  for (let i = 0; i < pos.count; i++) {
    const u = (pos.getY(i) + 2.125) / 4.25
    pos.setY(i, 4.25 * pow(u, 0.51))
  }
  const mesh = new T.Mesh(funnel, cloud)
  mesh.frustumCulled = false
  mesh.renderOrder = 9
  return {
    mesh,
    update(t: number, g: number, hit: number) {
      mesh.visible = g > 0.001
      mesh.scale.setScalar(0.42 + 0.58 * g)
      time.value = t
      strength.value = g
      charge.value = hit
    },
    dispose() {
      funnel.dispose()
      cloud.dispose()
    },
  }
}

export function create(h: Host, settings: { width?: number; branches?: number } = {}) {
  return defineEffect({
    duration: h.duration,
    create() {
      const gfx = makeStream()
      const { line, light, pool, shard, flare } = gfx
      const root = new T.Group()
      root.add(gfx.mesh)
      const focus = h.at(1.62).marks.point!.clone()
      focus.y = 0.085
      const storm = buildStorm()
      storm.mesh.position.copy(focus)
      storm.mesh.position.y = 9.65
      root.add(storm.mesh)
      const start = h.at(h.release).bones.RightHand.clone()
      const forward = focus.clone().sub(start)
      forward.y = 0
      forward.normalize()
      const across = v(-forward.z, 0, forward.x)
      const at = (r: number, a: number, y = 0) => polar(a, r, y).add(focus)
      let t = 0
      function curve(count: number, get: (u: number) => V) {
        const path: V[] = []
        for (let i = 0; i <= count; i++) path.push(get(i / count))
        return path
      }
      function arc(o: V, r: number, a: number, span: number, tilt = 0, slope = 0) {
        return curve(max(6, Math.ceil(abs(span) * 15)), u => {
          const w = a + span * u
          return polar(w, r, r * (tilt * sin(w) + slope * cos(w))).add(o)
        })
      }
      // Midpoint displacement with correlated re-strikes and finer turbulent spurs.
      function tear(a: V, b: V, seed: number, chaos: number, levels: number, phase = 0) {
        const count = 1 << levels,
          path = new Array<V>(count + 1)
        path[0] = a
        path[count] = b
        let j = seed * 179
        for (let width = count; width > 1; width /= 2) {
          const amp = chaos * pow(width / count, 0.81)
          for (let i = width / 2; i < count; i += width) {
            const p = path[i - width / 2].clone().lerp(path[i + width / 2], 0.43 + 0.14 * hash(++j))
            p.x += amp * (hash(++j) * 2 - 1 + 0.22 * sin(phase + j))
            p.z += amp * (hash(++j) * 2 - 1 + 0.22 * cos(phase + j))
            p.y += amp * 0.56 * (hash(++j) * 2 - 1 + 0.17 * sin(phase - j))
            path[i] = p
          }
        }
        return path
      }
      function zap(path: V[], w: number, g: number, c: RGB = iris, tail = 0.35) {
        line(path, w * 4.8, c, g * 0.29, tail)
        line(path, w * 1.65, c, g * 1.63, tail)
        line(path, w * 0.44, ice, g * 3.6, tail, 0.35)
      }
      function charge() {
        const sample = h.at(t),
          hands = [sample.bones.RightHand, sample.bones.LeftHand]
        for (let i = 0; i < 2; i++) {
          const p = hands[i],
            s = i ? -1 : 1
          const power = env(t, 0.02 + i * 0.14, 0.64, 0.83, 1.12)
          if (power < 0.001) continue
          const R = (0.24 + 0.11 * power) * (0.72 + 0.28 * ramp(t, 1, 0.76))
          const a = s * (5 * t + 5 * t * t)
          light(p, R * 2, iris, 1.15 * power)
          flare(p, R * 1.22, sun, power, 0.4 * sin(a))
          for (let j = 0; j < 3; j++) {
            const theta = a + (tau * j) / 3
            const path = curve(16, u => {
              const angle = theta - u * 1.83 * s
              const r = R * (0.48 + u * 0.54)
              return polar(angle, r, 0.62 * r * sin(angle + j + 1.4 * t)).add(p)
            })
            line(path, 0.032, lavender, power * 2.8, 0.03)
            line(path, 0.011, sun, power * 3.4, 0.4, 0.27)
            light(path[0], 0.08, gold, 2 * power)
            if (j !== 2)
              zap(
                tear(p, path[11], i * 211 + j * 5 + floor(t * 16), R * 0.55, 4, t * 11),
                0.017,
                power,
                lavender,
              )
          }
          for (let k = 0; k < 26; k++) {
            const f = (t * 1.42 + hash(k * 3)) % 1,
              r = (0.15 + hash(k * 41)) * (1 - f)
            const angle = t * 2.4 + k * 2.4
            const pos = polar(angle, r, 0.6 * r * sin(k * 17)).add(p)
            shard(pos, pos.clone().lerp(p, 0.14), 0.009, k % 2 ? sun : lavender, power * sin(f * PI) * 3)
          }
        }
        const aura = env(t, 0.07, 0.52, 0.87, 1.52)
        if (aura > 0) {
          const o = sample.bones.Hips.clone()
          o.y -= 0.66
          const r = 0.39 + 0.4 * out(t / 0.7) + 0.36 * ramp(t, 0.82, 1.65)
          pool(o, 1.6, iris, 0.42 * aura)
          for (let j = 0; j < 4; j++) {
            const a = (j * PI) / 2 - t * 1.8
            line(arc(o, r, a, 1.31), 0.032, lavender, aura * 2, 0.2)
            line(arc(o, r * 0.91, a, 0.78), 0.011, sun, aura * 2, 0.45, 0.28)
            const from = polar(a, r).add(o)
            const p = hands[j % 2]
            const path = curve(24, u => polar(a + u * 2.7, r * (1 - u) ** 2).add(o.clone().lerp(p, u)))
            line(path, 0.042, j % 2 ? lavender : iris, aura * 0.92, 0.06)
            light(from, 0.074, gold, aura * 2)
          }
        }
      }

      function windup() {
        const g = env(t, 0.05, 0.53, 0.78, 1.14)
        const stamp = env(t, 0.71, 0.83, 0.88, 1.091)
        const trace = env(t, 0.6, 0.8, 1, 1.49)
        const sample = h.at(t)
        if (g > 0) {
          const anchor = sample.bones.Hips
          const p = sample.bones.RightHand
          const q = sample.bones.LeftHand
          // Golden streamers converge on each palm, tangential to the next orbit.
          for (let i = 0; i < 4; i++) {
            const side = i % 2 ? 1 : -1
            const hand = i % 2 ? p : q
            const path = curve(34, u => {
              const a = side * (0.25 + t * 3.8 + u * 2.6) + floor(i / 2) * PI
              const r = sin(u * PI * 0.69) * (1.21 + stamp * 0.38)
              const o = hand.clone().lerp(anchor, out(u))
              o.addScaledVector(across, r * cos(a))
              o.addScaledVector(forward, r * 0.69 * sin(a))
              o.y += sin(PI * u) * 0.54 + 0.38 * sin(a + 0.46) * u - u * u * 1.08
              return o
            })
            line(path, 0.077, iris, g * 1.15, 0.02, 1, 0.09)
            line(path, 0.016, i >= 2 ? gold : lavender, g * 1.57, 0.021, 0.31, 0.19)
            const j = floor(30 * (1 - ((t * 1.93 + i * 0.22) % 1)))
            light(path[j], 0.082, sun, g * 1.55)
          }
          for (let i = 0; i < 43; i++) {
            const k = 51 + i * 613
            const f = (hash(k) + t * (0.72 + 0.35 * hash(k + 1))) % 1
            const a = i * 2.4 + t * 1.35
            const r = 0.71 + 0.58 * hash(k + 11) + 0.55 * stamp
            const p = polar(a, r, f * 2.18 - 1.19).add(anchor)
            const fade = g * env(f, 0, 0.31, 0.62, 1)
            const size = 0.011 + 0.013 * hash(k + 2)
            const c = i % 3 ? gold : lavender
            light(p, size * 3.5, c, fade * 0.89)
            shard(p, offset(p, -0.036 * sin(a), 0.062, 0.036 * cos(a)), size * 0.62, c, fade * 1.93)
            if (i % 8 === 0) flare(p, 0.18, c, fade * 0.72)
          }
        }
        if (trace > 0) {
          for (let j = 0; j < 2; j++) {
            const path = curve(18, u => {
              const s = h.at(t - 0.33 * u).bones
              return j === 0 ? s.RightHand : s.LeftHand
            })
            line(path, 0.093, iris, trace * 0.97, 0.01)
            line(path, 0.034, gold, trace * 1.55, 0.01)
          }
        }
        if (stamp > 0) {
          const p = sample.bones.RightHand
          light(p, 1.85, gold, stamp * 0.61, 0.04)
          flare(p, 0.66, sun, stamp * 0.72, 0.13)
          const r = 0.34 + 0.82 * out((t - 0.71) / 0.5)
          for (let j = 0; j < 4; j++) {
            const a = (j * PI) / 2 + t * 3
            const path = curve(24, u => {
              const angle = a + u * 1.26
              const s = p.clone().addScaledVector(across, cos(angle) * r)
              s.y += r * sin(angle)
              return s.addScaledVector(forward, 0.15 * r * cos(angle))
            })
            line(path, 0.041, lavender, stamp * 1.47, 0.05)
            line(path, 0.012, sun, stamp * 2.41, 0.19, 0.22)
          }
        }
      }

      function cast() {
        const time = t - h.release
        if (time < 0 || time > 0.8) return
        const pos = (u: number, i: number) => {
          const p = start.clone().lerp(focus, u)
          const s = sin(PI * u)
          p.y += s * (1.25 + sin((i * tau) / 3 + u * 8) * 0.82) + 2.4 * u
          return p.addScaledVector(across, s * (1.05 * cos((i * tau) / 3 + u * 8) + 0.26))
        }
        const head = sat(time / 0.44),
          tail = sat((time - 0.24) / 0.5)
        for (let j = 0; j < 3; j++) {
          const path = curve(40, u => pos(head - u * (head - tail), j))
          const g = ramp(time, 0.74, 0.42) * (j === 0 ? 1 : 0.65)
          line(path, 0.45, iris, g * 0.56, 0.04)
          line(path, 0.099, j ? lavender : gold, g * 2.4, 0.03)
          line(path, 0.03, milk, g * 3, 0.03, 0.21)
          flare(path[0], j ? 0.51 : 0.84, j ? lavender : gold, g, 0)
          if (time > 0.035 && time < 0.44)
            zap(tear(path[0], path[18], j + floor(t * 20) * 29, 0.32, 4), 0.031, g, lavender, 0.1)
        }
      }

      function astrolabe() {
        const g = env(t, 0.36, 1.17, 1.46, 1.93)
        if (g < 0.001) return
        const f = out((t - 0.36) / 0.85)
        const spin = 3.9 * f + t * 0.4
        const r = 7.35 * f * (1 - 0.37 * ramp(t, 1.18, 1.52) + 0.77 * ramp(t, 1.54, 1.96))
        pool(focus, 1.52 * r, iris, 0.46 * g)
        for (let i = 0; i < 8; i++) {
          const a = spin + (i * PI) / 4
          const tip = at(r * 0.77, a),
            left = at(r * 0.91, a - 0.064),
            right = at(r * 0.91, a + 0.064),
            end = at(r * 1.16, a)
          line([left, tip, right, end, left], 0.095, gold, g * 2.5, 0.9, 0.4)
          line([tip, end], 0.14, lavender, g * 1.6, 0.06, 0.3)
          light(end, 0.63, amber, g * 0.83)
          line(arc(focus, r, a + 0.066, 0.65), 0.12, lavender, g * 2.5, 1)
          line(arc(focus, r * 1.04, a + 0.11, 0.35), 0.058, sun, g * 2, 1, 0.4)
          line(arc(focus, r * 0.77, a + 0.04, 0.7), 0.06, gold, g * 1.4, 1, 0.31)
          for (let k = 1; k <= 5; k++) {
            const b = a + (k * PI) / 24
            line([at(r * 0.94, b), at(r * (k === 3 ? 0.84 : 0.9), b)], 0.04, ice, g * 1.7, 0.44, 0.44)
          }
          if (i % 2 === 0) {
            const h = 1.8 * env(t, 0.76, 1.1, 1.29, 1.5)
            const diamond = at(r, a, h)
            const b = diamond.clone().addScaledVector(polar(a + PI / 2, 1), 0.29)
            const c = diamond.clone().addScaledVector(polar(a + PI / 2, 1), -0.29)
            const lo = offset(diamond, 0, -0.67, 0)
            const hi = offset(diamond, 0, 0.89, 0)
            line([lo, b, hi, c, lo], 0.068, sun, g * 1.8, 1, 0.22)
            line([hi, end], 0.09, gold, g * 1.7, 0.05)
            light(diamond, 0.74, gold, g * 0.61)
            flare(lo, 0.41, gold, g)
          }
        }
        const rise = env(t, 0.68, 1.09, 1.28, 1.59)
        const orb = offset(focus, 0, 2.37 * rise, 0)
        for (let i = 0; i < 3; i++) {
          const a = -t * 4 + (i * tau) / 3
          const path = curve(36, u => at((1 - u * u) * r * 0.75, a + u * 3.5, rise * (0.04 + 2.33 * u * u)))
          line(path, 0.19, iris, g * 1.6, 1)
          line(path, 0.061, ice, g * 2, 0.09, 0.44)
          line(arc(orb, r * 0.22, a, 1.7, 0.69, -0.32), 0.06, gold, g * 2, 0.37, 0.3)
        }
        light(orb, 3.2, iris, g * 0.99)
        flare(orb, 2.46, sun, rise * g, 0.02)
        light(orb, 0.29, ice, g * rise * 2, 4.3)
      }

      const hits = [1.48, 1.775, 2.055, 2.318]
      function pulse(time: number) {
        let g = 0
        for (const t0 of hits) if (time >= t0) g += Math.exp(-(time - t0) * 12)
        return g
      }
      function crown() {
        const g = env(t, 0.79, 1.33, 2.38, 3.24)
        storm.update(t, g, pulse(t))
        if (g < 0.001) return
        const c = offset(focus, 0, 10.9 + 0.63 * (1 - g), 0)
        const f = out((t - 0.79) / 0.76)
        const r = 8.3 * f * (0.65 + 0.35 * g) * (1 + 0.061 * pulse(t))
        const sp = t * 1.35 + f * 2.3
        const a0 = forward.x * 0.154,
          a1 = forward.z * 0.154
        const rim = (angle: number, scale: number, lift: number) => {
          const p = polar(angle, r * scale)
          p.y += lift + a0 * p.x + a1 * p.z
          return p.add(c)
        }
        light(c, 10, iris, g * 0.26, 3)
        light(c, 4.5, lavender, g * 0.31, 1.44)
        light(c, 5.8, iris, g * 0.31, 6.5)
        for (let i = 0; i < 12; i++) {
          const a = (i * tau) / 12 + sp
          const path = curve(14, u => rim(a + 0.48 * u, 1, 0))
          const spike = rim(a, 1.14, 0.54),
            low = rim(a, 0.93, -0.73)
          line(path, 0.31, purple, g * 0.87, 0.6)
          line(path, 0.101, gold, g * 2, 1, 0.37)
          line(
            curve(13, u => rim(a + 0.3 * u, 0.924, 0.18)),
            0.044,
            sun,
            g * 1.32,
            1,
            0.28,
          )
          line(
            [rim(a - 0.038, 1, 0), spike, rim(a + 0.038, 1, 0), low, rim(a - 0.038, 1, 0)],
            0.066,
            sun,
            g * 2,
            0.66,
            0.32,
          )
          light(low, 0.8, gold, g * 0.8)
          shard(low, offset(low, 0, -(0.25 + 0.89 * hash(i)), 0), 0.055, sun, g * 2.6)
          if (i % 2 === 0) {
            const swirl = curve(51, u =>
              rim(a + u * 2.79, 1.52 - 1.51 * u, 1.22 - 3.08 * u + sin(PI * u) * 0.57),
            )
            line(swirl, 1.15, iris, g * 0.35, 0.45, 1, 1, 0.12)
            line(swirl, 0.185, lavender, g * 1.07, 0.13, 1, 1, 0.09)
            line(swirl, 0.051, ice, g * 2.05, 0.04, 0.42, 1, 0.085)
            const q = tear(path[0], swirl[38], i * 179 + floor(t * 13), 1.85, 5, t * 16)
            zap(q, 0.069, g * 0.7)
          }
        }
        // Distant wisps wrapping up into the storm.
        for (let i = 0; i < 28; i++) {
          const a = hash(i * 5) * tau + sp * (0.42 + hash(i) * 0.6)
          const height = 1 + hash(i * 47) * 3
          const spread = 0.9 + 1.25 * hash(i * 67)
          const path = curve(18, u => rim(a + 0.84 * u, spread - u * 0.52, height - 0.99 * u))
          line(path, 0.32 + hash(i * 109), i % 2 ? lavender : iris, g * 0.13, 0.015, 1, 0.04, 0.28)
          line(path, 0.087, i % 4 ? lavender : gold, g * 0.73, 0.02, 1, 0.08, 0.22)
        }
      }
      function thunder() {
        const g = env(t, 1.25, 1.46, 2.35, 2.66)
        if (g < 0.001) return
        const flash = pulse(t)
        const power = env(t, 1.435, 1.495, 2.32, 2.63)
        const hit = max(0, hits.filter(time => time <= t + 0.043).length - 1)
        const seed = hit * 31 + 136
        const lane = floor(t * 12)
        const amp = [1, 0.83, 1.19, 0.95][hit]
        const w = (settings.width ?? 1) * amp * (0.13 + 0.26 * power + 0.24 * flash)
        const h = 11.05
        const top = offset(focus, 0, h, 0)
        const spine = tear(top, focus, seed, 2.73, 6, 21 * t)
        for (let i = 1; i < 64; i++) {
          const p = spine[i],
            f = sin((i * PI) / 64)
          p.addScaledVector(
            across,
            f *
              (1.44 * sin(i * 0.17 + hit * 2.5) +
                0.43 * sin(i * 0.63 + hit * 5) +
                0.089 * sin(i * 1.7 + t * 34)),
          )
        }
        const end = floor(64 * ramp(t, 1.215, 1.46))
        if (end < 2) return
        const shaft = spine.slice(0, end + 1)
        line(shaft, w * 6.4, iris, g * 0.24, 0.91)
        line(shaft, w * 2.5, lavender, g * 0.72, 0.77)
        line(shaft, w, ice, g * 2.5, 0.76)
        line(shaft, w * 0.35, milk, g * 3.45, 0.81, 0.22)
        if (end < 64) flare(spine[end], 2.56, ice, g * 1.2)
        light(top, 7, iris, g * 0.58, 2.51)
        flare(top, 3.5 + flash * 1.8, ice, g * 0.56, 0.034)
        // Split return strokes follow, and then briefly depart from, the ionized path.
        for (let i = 0; i < 3; i++) {
          const a = (i + 1) * 6
          const b = min(end, a + 31 + (i % 3) * 8)
          if (a >= b) continue
          const path = tear(spine[a], spine[b], lane * 373 + i, 2.45, 5, t * 18)
          zap(path, w * (0.166 + i * 0.066), g * (i % 2 ? 0.77 : 0.49), i % 2 ? purple : aqua, 0.26)
        }
        for (let i = 0; i < (settings.branches ?? 10); i++) {
          const k = floor(hash(i + seed) * 39)
          if (k >= end) continue
          const a = i * 2.39996 + hit * 0.94
          const r = 5.74 + hash(seed * 201 + i) * 6.22
          const ground = i % 3 === 1
          const carrier = ground ? at(r, a, 0.07) : at(r, a, max(0.68, spine[k].y - 2 - hash(i * 73) * 5))
          const path = tear(spine[k], carrier, seed * 7 + i, 2.73, 5, t * 19)
          const b = max(2, floor(ramp(t, 1.245, 1.47) * 32))
          const p = path.slice(0, b + 1)
          const l = g * (ground ? 0.96 : 0.64) * (0.65 + 0.35 * sin(t * 26 + i))
          zap(p, w * (ground ? 0.43 : 0.29), l, iris, ground ? 0.42 : 0.035)
          for (let j = 0; j < 3; j++) {
            const idx = 5 + floor(hash(i * 1781 + j * 71 + 3) * 22)
            if (idx > b) continue
            const to = path[idx].clone().add(polar(a + j - 1, 1.52 + hash(i + j) * 2.15, -1.74))
            to.y = max(to.y, 0.21)
            const branch = tear(path[idx], to, lane * 917 + i * 13 + j, 0.81, 4, t * 23)
            zap(branch, w * 0.14, l * 0.84, lavender, 0.008)
          }
          if (ground && b === 32) {
            light(carrier, 1.72, aqua, power * 0.91)
            flare(carrier, 1.16, sun, power * 1.12)
          }
        }
        light(offset(focus, 0, 4, 0), 5.25, iris, g * 0.21, 9)
        const contact = offset(focus, 0, 0.29, 0)
        pool(focus, 14, iris, power * 0.86)
        pool(focus, 6.6, aqua, power * 1.6)
        light(contact, 6.64, lavender, power * 0.58, 3.6)
        light(contact, 10.6, ice, power * (1.35 + flash), 0.49)
        flare(contact, 5.3 + 3 * flash, sun, power * 1.22)
        for (let j = 0; j < 22; j++) {
          const a = j * 2.4 + seed * 14
          const h = (1.6 + 4.7 * hash(j * 211 + seed)) * (0.42 + flash * 0.69)
          const r = 0.61 + hash(seed + j * 31) * 2.9
          const low = at(r * 0.2, a, 0.1)
          const high = at(r * 1.4, a, h)
          shard(low, high, 0.034 + 0.135 * hash(j + seed), j % 2 ? ice : gold, power * 2)
          light(high, 0.32, j % 2 ? ice : gold, power * 0.75)
        }
      }

      // Only the raised arena targets in this footprint conduct secondary strikes.
      function conduct() {
        const g = env(t, 0.98, 1.4, 2.59, 3.26)
        if (g < 0.001) return
        const tag = env(t, 1.06, 1.33, 1.42, 1.69)
        const hot = env(t, 1.51, 1.65, 2.58, 3.06)
        const turn = floor(t * 7)
        let index = 0
        for (const [name, p] of Object.entries(h.at(t).marks)) {
          if (name === 'point' || !p) continue
          const weight = g * ramp(p.distanceTo(focus), 14, 11) * ramp(p.y, 0.42, 1.72) * ramp(p.y, 9, 7)
          if (weight <= 0) continue
          const a = index++ * 2.39 + t * 2.9
          const contact = v(p.x, 0.075, p.z)
          // Half circlets close around each target just before the return stroke.
          if (tag > 0) {
            const extent = 1.58 + 0.83 * ramp(t, 1.52, 1.13)
            for (let j = 0; j < 2; j++) {
              const path = arc(p, extent, a + j * PI, 2.25, 0.42, 0.24)
              line(path, 0.078, gold, tag * weight * 1.74, 0.18, 0.4)
              flare(path[0], 0.52, sun, tag * weight * 0.9)
            }
          }
          if (hot <= 0) continue
          const pulse = 0.67 + 0.33 * sin(t * 20 + index * 2)
          const start = offset(focus, 0, 5.4 + 2.13 * sin(t * 6 + index), 0)
          const path = tear(start, p, index * 113 + turn, 1.89, 5, t * 24)
          const power = weight * hot * pulse
          zap(path, 0.182, power, lavender, 0.84)
          const end = tear(p, contact, index * 71 + turn, 0.92, 5, t * 30)
          zap(end, 0.186, power, aqua, 0.4)
          flare(p, 1.9, gold, power * 0.85)
          pool(contact, 3.09, aqua, power * 0.82)
          light(contact, 1.7, ice, power, 0.28)
        }
      }

      // Each expanding crest lifts a second, lower rim out of the water.
      function ripple(t0: number, duration: number, radius: number, intensity: number, id: number) {
        const f = (t - t0) / duration
        if (f < 0 || f >= 1) return
        const g = intensity * env(f, 0, 0.093, 0.35, 1)
        const spread = 1 - (1 - f) ** 2
        const r = 0.67 + spread * radius
        const count = 14
        for (let i = 0; i < count; i++) {
          const seed = i + id * 59
          const a = (i * tau) / count + id + 0.052 * sin(t * 2 + seed)
          const h = 0.16 + 0.62 * hash(seed * 83)
          const path = curve(13, u => {
            const angle = a + u * (tau / count) * 0.94
            const height = sin(PI * u) ** 2 * h * (0.16 + (1 - f) ** 2)
            return at(r + 0.34 * sin(angle * 11 + id) + 0.1 * sin(33 * angle + t * 12), angle, 0.014 + height)
          })
          line(path, 0.76, aqua, g * 0.39, 0.51)
          line(path, 0.159, ice, g * 1.66, 0.52)
          const path2 = arc(focus, r - 0.47 - h * 0.51, a, 0.21 + hash(seed) * 0.19)
          line(path2, 0.099, i % 4 ? lavender : sun, g * 1.37, 0.02, 0.48)
          const q = path[6]
          pool(q, 1.75, aqua, g * 0.27)
          for (let j = 0; j < 4; j++) {
            const k = i * 23 + j * 111 + id
            const u = (f * 3.1 + hash(k)) % 1
            const jh = (1 - u) * u * 4 * (1.37 * hash(k * 7) + 0.32) * (1 - f) ** 2
            const pos = offset(path[3 + j * 2], 0, jh, 0)
            const b = pos.clone().add(polar(a, 0.12 + 0.2 * hash(k * 31), 0.37 * (1 - f) * (1 - 2 * u)))
            shard(pos, b, 0.061, ice, g * sin(u * PI) * 1.56)
          }
        }
      }

      // Radial ground channels branch and extinguish from the inside out.
      function veins() {
        const g = env(t, 1.47, 1.87, 3.52, 5.08)
        if (g < 0.002) return
        const bright = 0.29 + 0.63 * env(t, 2.12, 2.78, 3.24, 4.67)
        for (let i = 0; i < 13; i++) {
          const seed = i * 753 + 181
          const a = i * 2.39996
          const f = out((t - 1.47 - hash(seed) * 0.32) / 1.35)
          const fade = ramp(t, 3.29 + hash(i) * 0.85, 5.24)
          const end = floor(f * 32),
            start = floor(32 * fade)
          if (end <= start) continue
          const p = at(6.63 + hash(seed * 113) * 6.21, a, 0.09)
          const intensity = g * bright * (0.49 + 0.28 * cos(t * 9 + i))
          const path = tear(focus, p, seed, 2.75, 5, t * 3)
          for (let k = 0; k < path.length; k++) {
            path[k].y = 0.09 + 0.23 * abs(sin(1.32 * k + i + 7 * t)) ** 5
          }
          const visible = path.slice(start, end + 1)
          zap(visible, 0.126, intensity, iris, 0.38)
          pool(visible[0], 2.3, iris, intensity * 0.44)
          for (let j = 0; j < 3; j++) {
            const idx = 7 + j * 8
            if (idx < start || idx > end) continue
            const tail = path[idx].clone().add(polar(a + j * 1.62 - 1, 1.32 + hash(i + j * 571) * 2.53, 0.07))
            const fork = tear(path[idx], tail, seed + j * 23, 0.83, 4, t * 8)
            for (const p of fork) p.y = 0.11 + abs(p.y) * 0.44
            zap(fork, 0.068, intensity, lavender, 0.01)
          }
          if (f < 1 || fade > 0) flare(visible[fade > 0 ? 0 : visible.length - 1], 0.69, ice, intensity)
        }
        pool(focus, 9.8, iris, g * 0.62)
        pool(focus, 4.6, aqua, g * 0.44)
      }

      function spray() {
        if (t < 1.45 || t > 4.93) return
        for (let i = 0; i < 238; i++) {
          const k = 193 * i + 109
          const wave = i % 5
          const start = (wave === 4 ? 2.8 : hits[wave]) + 0.19 * hash(k)
          const f = t - start
          if (f < 0) continue
          const v0 = (0.36 + 0.64 * hash(k + 11)) * (wave === 4 ? 9.2 : 12.6)
          const gravity = 14.3
          const life = (2 * v0) / gravity
          const a = hash(k + 2) * tau
          const v1 = 4.1 + 5.3 * hash(k + 5)
          const range = (s: number) => 0.44 + v1 * s * (1 - 0.134 * s)
          const pos = (s: number) => at(range(s), a, 0.043 + s * (v0 - 0.5 * gravity * s))
          const length = 0.018 + hash(k + 6) * 0.083
          const width = 0.017 + 0.055 * hash(k + 7)
          const c = i % 4 === 0 ? gold : i % 2 ? aqua : ice
          if (f <= life) {
            const tip = pos(f)
            const power = env(f, 0, 0.07, life * 0.74, life + 0.29) * (0.81 + 0.56 * hash(k + 73))
            const tail = pos(max(0, f - length))
            line([tip, tail], width * 2.2, c, power * 0.45, 0.25)
            line([tip, tail], width, c, power * 1.7, 0.08, 0.33)
            light(tip, width * 3, c, power * 0.81)
            if (i % 13 === 0) flare(tip, width * 9, c, power * 0.96)
          } else if (i % 4 === 0 && f < life + 0.53) {
            const q = f - life,
              r = 0.1 + q * 1.26
            const impact = pos(life)
            line(arc(impact, r, a, 5.1), 0.052, aqua, ramp(q, 0.53, 0) * 1.42, 0.14)
            light(impact, 0.72, ice, ramp(q, 0.22, 0), 0.19)
          }
        }
      }

      // A fading hemispherical cage of current rebounds out of the lake.
      function echo() {
        const g = env(t, 2.42, 2.99, 3.3, 4.18)
        if (g < 0.002) return
        const f = out((t - 2.3) / 1.09)
        const collapse = ramp(t, 3.15, 4.23)
        const r = 2.52 + f * 5.04 + 2.91 * collapse
        const h = (2 + f * 4.79) * (1 - 0.93 * collapse)
        const top = offset(focus, 0, h, 0)
        light(top, 4.8, iris, g * 0.6, 2.1)
        flare(top, 2.61, sun, g, 0.0)
        light(focus, 6.3, iris, g * 0.44, 3.6)
        for (let i = 0; i < 8; i++) {
          const a = (i * PI) / 4 + 1.42 * t + 0.7 * f
          const c = i % 2 ? aqua : lavender
          const path = curve(40, u => {
            const q = u * PI * 0.5
            return at(r * cos(q), a + 1.02 * u, h * sin(q))
          })
          const weight = g * (0.71 + 0.29 * sin(8 * t + i))
          const arcPath = path.map((p, j) =>
            p.clone().add(polar(4.18 * j + t * 12, 0.23 * sin((PI * j) / 40), 0.18 * sin(j * 3.2 + t * 9))),
          )
          line(path, 0.58, iris, weight * 0.41, 0.48)
          line(path, 0.123, c, weight * 1.25, 0.29)
          zap(arcPath, 0.106, weight * 0.86, iris, 0.24)
          const spark = path[floor(39 * ((0.85 * t + 0.17 * i) % 1))]
          light(spark, 0.63, gold, weight * 1.17)
          flare(path[0], 1.72, gold, weight)
          line(arc(focus, r, a, 0.74), 0.138, aqua, weight * 1.45, 0.18)
          const spur = tear(arcPath[17], at(r * 1.39, a + 0.36, 0.15), floor(t * 8) + i * 93, 1.53, 5, t * 25)
          zap(spur, 0.098, weight * 0.89, lavender, 0.14)
          pool(path[0], 2.7, aqua, weight * 0.58)
        }
        const bolt = tear(top, focus, floor(t * 8) + 96, 1.37, 5, t * 25)
        zap(bolt, 0.23, g, iris, 0.52)
        flare(focus, 3.14, ice, g * 0.56)
      }

      function embers() {
        if (t < 1.92 || t > 6.25) return
        // Tiny brass fragments drift upward through the receding violet light.
        for (let i = 0; i < 178; i++) {
          const seed = i * 349 + 51
          const age = t - 1.92 - hash(seed) * 2.41
          const f = age / (1.45 + hash(seed + 11) * 1.43)
          const g = env(f, 0, 0.09, 0.48, 1) * ramp(t, 6.22, 4.76)
          if (g < 0.002) continue
          const a = hash(seed + 1) * tau + age * 0.51
          const r = (2.8 + 9.5 * hash(seed + 2)) * (0.88 + 0.12 * f)
          const p = at(r, a, 0.26 + (0.51 + 7.8 * hash(seed + 3)) * f + 0.23 * sin(age * 5.23 + seed))
          const size = 0.03 + 0.089 * hash(seed + 4)
          const c = i % 3 ? gold : lavender
          const flicker = 0.59 + 0.41 * cos(i + t * 6)
          const axis = polar(a + PI / 2, size * 0.63, size * (0.71 + hash(seed + 6)))
          const hi = p.clone().add(axis),
            lo = p.clone().sub(axis)
          shard(p, hi, size * 0.64, c, g * 1.88)
          shard(p, lo, size * 0.64, c, g * 1.88)
          light(p, size * 3.8, c, g * flicker * 0.91)
          if (i % 13 === 0) flare(p, size * 9, sun, g * flicker)
        }
      }

      function residual() {
        const g = env(t, 3.3, 4.1, 4.59, 6.05)
        if (g < 0.002) return
        for (let i = 0; i < 10; i++) {
          const a = (i * tau) / 10 - t * 0.5
          const r = (1.85 + hash(i + 17) * 7) * (1 + 0.46 * out((t - 3.42) / 2.71))
          const k = t * 1.24 + i * 9.7
          const path = curve(20, u => at(r - 0.65 * u, a + 0.51 * u, 0.075 + 0.17 * abs(sin(u * 9 + k))))
          const l = (0.6 + 0.4 * sin(k * 2.2)) * g
          line(path, 0.48, iris, l * 0.68, 0.45)
          line(path, 0.092, lavender, l * 1.52, 0.18)
          const p = path[2]
          pool(p, 1.84, iris, l * 0.53)
          flare(p, 0.96, gold, l * 0.67)
          if (i % 2 === 0) {
            const q = at(r + 0.86, a + 0.57, 0.18)
            const fork = tear(p, q, i * 97 + floor(t * 4), 1.53, 5, t * 9)
            for (const o of fork) o.y = 0.1 + abs(o.y)
            zap(fork, 0.093, g * pow(0.5 + 0.5 * cos(k * 3), 3), lavender, 0.18)
          }
        }
        pool(focus, 10, iris, g * 0.44)
      }

      function reaction() {
        if (t < 1.41) return
        ripple(1.48, 0.94, 12.35, 0.89, 1)
        ripple(2.055, 1.34, 14.9, 0.91, 2)
        ripple(3.08, 1.73, 13.36, 0.71, 3)
        ripple(3.93, 1.92, 10.37, 0.39, 4)
        veins()
        spray()
        echo()
        embers()
        residual()
      }

      return {
        object: root,
        update({ time }: Frame) {
          t = time
          gfx.begin(h.camera)
          charge()
          windup()
          cast()
          astrolabe()
          crown()
          thunder()
          conduct()
          reaction()
          gfx.end()
        },
        dispose() {
          gfx.dispose()
          storm.dispose()
        },
      }
    },
  })
}

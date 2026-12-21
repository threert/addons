import * as T from 'three/webgpu'
import { attribute, positionWorld, uniform, wgslFn } from 'three/tsl'
import type { Host, Frame } from '../../stage/cast.ts'
import { Stream, V3, sat, lerp, frame, surface } from './stream.ts'
import type { V } from './stream.ts'
import { iris } from './iris.ts'

function fan(pressure: boolean, silkWidth: number) {
  const p: number[] = [],
    span: number[] = [],
    silk: number[] = [],
    index: number[] = []
  function strip(
    id: number,
    n: number,
    rows: number,
    start = 0,
    end = 1,
    offset = 0,
    lift = 0,
    width = 1,
    gain = 1,
  ) {
    if (pressure !== (id === 12)) return
    if (id >= 2 && id <= 11) {
      if (silkWidth === 0) return
      width *= silkWidth
    }
    const stride = rows + 1
    for (let x = 0; x <= n; x++)
      for (let y = 0; y <= rows; y++) {
        const i = p.length / 3
        p.push(x / n, y / rows, id)
        span.push(start, end)
        silk.push(offset, lift, width, gain)
        if (x !== n && y !== rows) index.push(i, i + 1, i + stride, i + stride, i + 1, i + stride + 1)
      }
  }
  strip(0, 128, 6)
  strip(1, 128, 2)
  strip(2, 96, 3, 0.01, 0.87, -0.3, 0.175, 0.129, 0.95)
  strip(3, 88, 3, 0.23, 0.99, 0.03, -0.144, 0.085, 0.84)
  strip(4, 90, 1, 0.06, 0.73, 0.0, 0.186, 0.014, 1)
  strip(5, 84, 1, 0.19, 0.87, -0.2, 0.145, 0.006, 0.66)
  strip(6, 70, 1, 0.5, 0.99, 0.12, -0.079, 0.0065, 0.88)
  strip(7, 76, 1, 0.27, 0.94, -0.48, -0.17, 0.009, 0.56)
  strip(8, 58, 1, 0.04, 0.41, 0.09, -0.116, 0.005, 0.54)
  strip(9, 48, 1, 0.6, 0.91, 0.1, 0.094, 0.0045, 0.57)
  strip(10, 48, 1, 0.09, 0.34, -0.39, 0.101, 0.0045, 0.46)
  strip(11, 52, 1, 0.44, 0.73, -0.32, -0.22, 0.005, 0.53)
  strip(12, 112, 2)
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(p, 3))
  g.setAttribute('span', new T.Float32BufferAttribute(span, 2))
  g.setAttribute('silk', new T.Float32BufferAttribute(silk, 4))
  g.setIndex(index)
  return g
}

export interface Cut {
  t: number
  origin: V
  x: V
  y: V
  z: V
  phase: number
  sweep: number
  kind: number
  radius: number
  endRadius: number
  dest: V
  duration: number
  scar: boolean
  step: number
  branch: number
}
export function strikes(h: Host) {
  const list: Cut[] = []
  let scars = 0
  for (const s of h.samples) {
    const m = s.marks
    for (let i = 0; m['a' + i]; i++) {
      const key = 'a' + i
      const { x: kind, y: phase, z: sweep } = m[key + 'K']
      const { x: radius, y: endRadius, z: duration } = m[key + 'R']
      const x = new V3(),
        y = new V3(),
        z = new V3()
      frame(x, y, z, m[key + 'F'], m[key + 'U'])
      list.push({
        t: s.t,
        origin: m[key],
        x,
        y,
        z,
        kind,
        phase,
        sweep,
        radius,
        endRadius,
        duration,
        dest: m[key + 'D'],
        scar: m.cadence.z > scars,
        step: m.form.z,
        branch: m.cadence.x,
      })
    }
    scars = m.cadence.z
  }
  return list
}

interface Tip {
  p: V
  v: V
  age: number
}
const point = wgslFn(/* wgsl */ `
fn irisPoint(uv:vec4f,y:f32,floorY:f32)->vec4f{
  let f=uv.x*(1.-smoothstep(.04,1.,abs(uv.y*2.-1.)))*smoothstep(0.,.105,y-floorY);
  return vec4f(mix(vec3f(.49,.69,1.36),vec3f(1.08,.47,1.13),uv.z)*f,.52*f);
}
`)

export function wake(h: Host, cuts: Cut[]) {
  const reach = h.params.cutReach ?? 1
  const sweep = h.params.sweepAngle ?? 1
  const width = h.params.cutWidth ?? 1
  const decay = h.params.trailLife ?? 1
  const silkWidth = h.params.silkWidth ?? 1
  const tipLife = 0.078 * decay
  const face = fan(false, silkWidth),
    wave = fan(true, silkWidth)
  function ribbon(pressure: boolean) {
    const shader = iris(pressure)
    const mesh = new T.Mesh(pressure ? wave : face, shader.material)
    mesh.name = shader.material.name
    mesh.matrixAutoUpdate = false
    mesh.frustumCulled = false
    if (pressure) mesh.layers.set(2)
    mesh.renderOrder = pressure ? 45 : 136
    h.root.add(mesh)
    return { mesh, ...shader }
  }
  // Keep the attack and the flying moon cut in sync with recorded contact.
  // Stretch only the decay, allowing the previous stroke to overlap the next.
  const lifetime = (c: Cut) => (c.kind === 3 ? c.duration : c.duration * (0.25 + 0.75 * decay))
  const perFrame = Math.max(
    1,
    ...cuts.map(c => cuts.filter(d => d.t <= c.t && d.t + lifetime(d) > c.t - 0.00001).length),
  )
  const pool = Array.from({ length: perFrame }, () => ribbon(false))
  const pressure = ribbon(true)
  const m = surface('Post-IK hairline')
  const floor = uniform(-1e4)
  m.fragmentNode = point(attribute('sUV', 'vec4'), positionWorld.y, floor)
  const trail = new Stream(m, 137, 122)
  h.root.add(trail.mesh)
  const tips = new Map<V, Tip[]>()
  let history: { v: V; p: V; at: number; point: V }[] = []
  for (const s of h.samples) {
    const mark = s.marks
    if (!mark.tip) {
      history = []
      continue
    }
    const dt = mark.clock.x
    if (dt > 0) {
      history = history.filter(p => s.t - p.at < tipLife)
      if (mark.flags.y && mark.tip.distanceToSquared(mark.pivot) > 0.12) {
        const d = history.length ? history[history.length - 1].point.distanceToSquared(mark.tip) : 0
        if (d > 1.75 || d < 20 * dt * dt) history = []
        if (history.length === 16) history.shift()
        history.push({ v: mark.tip.clone().sub(mark.pivot), p: mark.pivot, at: s.t, point: mark.tip })
      }
    }
    if (history.length > 1)
      tips.set(
        mark.tip,
        history.map(({ p, v, at }) => ({ p, v, age: s.t - at })),
      )
  }
  const origin = new V3(),
    scale = new V3(),
    edge = new V3(),
    p = new V3(),
    v = new V3()
  function show(c: Cut, b: ReturnType<typeof ribbon>, age: number) {
    const travel = c.kind === 3 ? sat(age / 0.392) : 0
    const k = travel * (1.24 - 0.24 * travel)
    const r = lerp(c.radius, c.endRadius, k) * reach
    origin.copy(c.origin)
    if (c.kind === 3) origin.addScaledVector(c.z, c.radius).lerp(c.dest, k).addScaledVector(c.z, -r)
    b.mesh.visible = true
    const progress = age / c.duration
    const phase =
      c.kind === 3 || progress <= 0.25 || decay === 1 ? progress : 0.25 + (progress - 0.25) / decay
    b.state.value.set(phase, c.kind, c.phase, c.sweep * sweep)
    b.shape.value.set([0.8, 0.79, 0.67, 0.74][c.kind] * (1 - 0.32 * travel) * width, r, travel, floor.value)
    b.mesh.matrix.makeBasis(c.x, c.y, c.z).scale(scale.setScalar(r)).setPosition(origin)
    b.mesh.matrixWorldNeedsUpdate = true
  }
  function tickTip(f: Frame) {
    const paths = silkWidth > 0 && tips.get(f.marks.tip)
    const ult = f.marks.form.x === 5 ? 1 : 0
    if (paths)
      for (let i = 1; i < paths.length; i++) {
        const a = paths[i - 1],
          b = paths[i]
        const angle = a.v.angleTo(b.v),
          sa = Math.sin(angle)
        const aa = a.v.length(),
          ba = b.v.length()
        for (let j = i === 1 ? 0 : 1; j <= 4; j++) {
          const k = j / 4
          const strength = (1 - lerp(a.age, b.age, k) / tipLife) * (i === 1 ? k : 1)
          if (Math.abs(sa) < 1e-5) v.copy(a.v).lerp(b.v, k)
          else {
            v.copy(a.v)
              .multiplyScalar(Math.sin((1 - k) * angle) / aa)
              .addScaledVector(b.v, Math.sin(k * angle) / ba)
            v.multiplyScalar(lerp(aa, ba, k) / sa)
          }
          p.copy(a.p).lerp(b.p, k).add(v)
          edge
            .copy(v)
            .normalize()
            .multiplyScalar(0.013 * strength * silkWidth)
          trail.add(p.sub(edge), strength, 0, ult, 0, 1, 1, 1, 1)
          trail.add(p.addScaledVector(edge, 2), strength, 1, ult, 0, 1, 1, 1, 1)
        }
      }
    if (trail.count > 2) trail.grid(0, trail.count / 2 - 1, 1)
    trail.flush()
  }
  function draw(f: Frame) {
    let count = 0
    floor.value = f.marks.ground.y + 0.06
    pressure.mesh.visible = false
    for (const c of cuts) {
      const age = f.t - c.t
      if (age < -0.00001 || age >= lifetime(c)) continue
      show(c, pool[count++], Math.max(age, 0))
      if (c.kind === 3) show(c, pressure, Math.max(age, 0))
    }
    for (let i = count; i < pool.length; i++) pool[i].mesh.visible = false
    tickTip(f)
  }
  function dispose() {
    for (const b of [...pool, pressure]) {
      b.mesh.removeFromParent()
      b.dispose()
    }
    face.dispose()
    wave.dispose()
    trail.dispose()
    tips.clear()
  }
  return { draw, dispose }
}

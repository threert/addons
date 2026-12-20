import assert from 'node:assert/strict'
import test from 'node:test'
import { MeshBasicNodeMaterial, Node } from 'three/webgpu'
import { float, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { floatInput, type MaterialContext } from '@threert/materials'
import { functionCatalog as data } from '@threert/materials/catalog'
import * as functions from '../src/functions/index.ts'
import * as cpu from '@threert/materials/cpu'
import {
  functionCatalog,
  valueNoise2D,
  heatRamp,
  swirlUV,
  flowUV,
  polarUV,
  stripeMask,
  ribbonMask,
  dissolveEdge,
  fresnelMask,
  detailVisibility,
  type FunctionDescriptor,
  type FunctionName,
} from '@threert/materials/nodes'

const near = (a: number, b: number, eps = 1e-10) => assert.ok(Math.abs(a - b) <= eps, a + ' vs ' + b)
const unit = (x: number) => assert.ok(x >= 0 && x <= 1, String(x))

test('the data-only catalog covers every exported node and describes callable literal defaults', () => {
  assert.equal(data, functionCatalog)
  assert.deepEqual(JSON.parse(JSON.stringify(functionCatalog)), functionCatalog)
  assert.deepEqual(
    Object.keys(functions)
      .filter(k => k !== 'functionCatalog')
      .sort(),
    Object.keys(functionCatalog).sort(),
  )
  const callable = { ...functions }
  function frozen(value: unknown) {
    if (value === null || typeof value !== 'object') return
    assert.ok(Object.isFrozen(value))
    Object.values(value).forEach(frozen)
  }
  frozen(functionCatalog)
  const sample = { float: 0.25, vec2: [0.1, 0.5], vec3: [1, 0, 0] }
  for (const [name, spec] of Object.entries<FunctionDescriptor>(functionCatalog)) {
    const args = spec.inputs.map(p => sample[p.type])
    const opts: Record<string, unknown> = {}
    for (const [key, p] of Object.entries(spec.parameters)) {
      assert.ok(p.description && p.unit)
      if (p.default === undefined) assert.equal(spec.automaticFootprint?.stage, 'fragment')
      else opts[key] = p.default
    }
    assert.ok(spec.output.description && spec.output.unit && spec.label && spec.description)
    assert.ok(Reflect.apply(callable[name as FunctionName], undefined, [...args, opts]) instanceof Node)
  }
})

test('literal diagnostics distinguish invalid values, channels, range and spelling', () => {
  assert.throws(() => polarUV([1, NaN]), { code: 'PARAM_TYPE', path: '/inputs/uv/1' })
  assert.throws(() => heatRamp(Number.MAX_VALUE), { code: 'PARAM_TYPE', path: '/inputs/heat' })
  assert.throws(() => heatRamp(0, { pivot: 0 }), { code: 'PARAM_RANGE', path: '/options/pivot' })
  assert.throws(() => heatRamp(0, { cold: [-1, 0, 0] }), { code: 'PARAM_RANGE', path: '/options/cold/0' })
  assert.throws(() => heatRamp(0, { hot: Array(3) as never }), { code: 'PARAM_TYPE', path: '/options/hot/0' })
  assert.throws(() => flowUV([0, 0], { velocity: [0, 0, 0] as never }), { path: '/options/velocity' })
  assert.throws(() => valueNoise2D([0, 0], { seed: 1.5 }), { code: 'PARAM_TYPE', path: '/options/seed' })
  assert.throws(() => valueNoise2D([0, 0], { scale: -1 }), { code: 'PARAM_RANGE', path: '/options/scale' })
  assert.throws(() => stripeMask(0, { footprint: -1 }), { path: '/options/footprint' })
  assert.throws(() => stripeMask(0, { footprint: undefined }), { path: '/options/footprint' })
  assert.throws(() => detailVisibility(Infinity), { code: 'PARAM_TYPE', path: '/inputs/coord' })
  assert.throws(() => detailVisibility(vec2(1) as never), { path: '/inputs/coord' })
  assert.throws(() => detailVisibility(0, { start: -0.01 }), { code: 'PARAM_RANGE', path: '/options/start' })
  assert.throws(() => detailVisibility(0, { end: -0.01 }), { code: 'PARAM_RANGE', path: '/options/end' })
  assert.throws(() => detailVisibility(0, { footprint: -1 }), { path: '/options/footprint' })
  assert.throws(() => detailVisibility(0, { footprint: undefined }), { path: '/options/footprint' })
  assert.throws(() => ribbonMask([0, 0], { 'x~/y': 1 } as never), {
    code: 'UNKNOWN_PARAMETER',
    path: '/options/x~0~1y',
  })
  assert.throws(() => dissolveEdge(1, null as never), { code: 'INVALID_INPUTS', path: '/options' })
  assert.throws(() => fresnelMask(vec2(1) as never, [1, 0, 0]), { path: '/inputs/normal' })
  assert.throws(() => heatRamp({ isNode: true } as never), { path: '/inputs/heat' })
})

test('program ports stay live through one shared field, opacity and HDR graph', () => {
  const progress = uniform(0.2),
    time = uniform(0),
    turns = uniform(0.25),
    emissive = uniform(1.4)
  const context: MaterialContext = {
    inputs: { progress, turns },
    uv: uv(),
    time,
    position: vec3(0),
    normal: vec3(0, 1, 0),
    view: vec3(0, 0, 1),
    tint: vec4(1),
    depth: float(2),
  }
  const p = flowUV(context.uv, { time: context.time, velocity: vec2(0.15, -0.1) })
  const coords = swirlUV(p, { turns: floatInput(context, 'turns', 0) })
  const field = valueNoise2D(coords, { scale: float(4), seed: 7 })
  const edge = dissolveEdge(field, { progress: floatInput(context, 'progress', 0) })
  const bands = stripeMask(polarUV(coords).y.mul(8), { duty: field })
  const rim = fresnelMask(context.normal, context.view, { power: floatInput(context, 'power', 2) })
  const hue = heatRamp(edge.y.add(rim), { hot: context.tint.rgb.mul(emissive) })
  const material = new MeshBasicNodeMaterial()
  material.colorNode = hue.mul(bands)
  material.opacityNode = ribbonMask(context.uv).mul(edge.x)
  const before = [material.colorNode, material.opacityNode, material.version]
  const graph = (root: Node) => {
    const children = new Set<Node>()
    root.traverse(n => children.add(n))
    return children
  }
  const color = graph(material.colorNode),
    opacity = graph(material.opacityNode)
  for (const input of [field, edge, time, progress, turns]) {
    assert.ok(color.has(input) && opacity.has(input), 'shared expressions must remain host-owned')
  }
  assert.ok(color.has(emissive))
  time.value = 4.2
  progress.value = 0.82
  assert.deepEqual([material.colorNode, material.opacityNode, material.version], before)
  material.dispose()
})

test('UV conventions include the center, quarter turns, signed scroll and reversible swirl', () => {
  const points = [
    [1, 0.5],
    [0.5, 1],
    [0, 0.5],
    [0.5, 0],
  ] as const
  for (const [k, p] of points.entries()) assert.deepEqual(cpu.polarUV(p), [k / 4, 0.5])
  assert.deepEqual(cpu.polarUV([0.5, 0.5], { rotation: -0.25 }), [0.75, 0])
  assert.deepEqual(
    cpu.flowUV([0.25, 0.5], { time: -2, velocity: [0.5, -1], warp: [1, -1], strength: 0.25 }),
    [1.5, -1.75],
  )
  assert.deepEqual(cpu.swirlUV([0.75, 0.5], { radius: 0 }), [0.75, 0.5])
  assert.deepEqual(cpu.swirlUV([1, 0.5], { radius: 0.5 }), [1, 0.5])
  for (let i = 0; i < 64; i++) {
    const q = [i / 64, 0.625] as const
    const r = cpu.swirlUV(q, { turns: 1.5 })
    near(cpu.polarUV(q)[1], cpu.polarUV(r)[1])
    const back = cpu.swirlUV(r, { turns: -1.5 })
    near(back[0], q[0])
    near(back[1], q[1])
  }
})

test('lattice noise is deterministic and continuous across negative cells without odd-coordinate mirroring', () => {
  for (let i = -15; i < 16; i++) {
    const n = cpu.valueNoise2D([i, 0.75], { seed: 139 })
    unit(n)
    assert.equal(n, cpu.valueNoise2D([i / 2, 0.375], { scale: 2, seed: 139 }))
    assert.notEqual(n, cpu.valueNoise2D([i, 0.75], { seed: 140 }))
    near(n, cpu.valueNoise2D([i - 1e-6, 0.75], { seed: 139 }))
    near(n, cpu.valueNoise2D([i + 1e-6, 0.75], { seed: 139 }))
    if (i % 2) assert.notEqual(cpu.valueNoise2D([i, 1]), cpu.valueNoise2D([-i, -1]))
  }
})

test('dissolve only removes coverage, never lets the edge exceed the body and handles hard thresholds', () => {
  for (const softness of [0, 0.01, 0.5, 1])
    for (const width of [0, 0.1, 1]) {
      for (let j = -1; j <= 17; j++) {
        const field = j / 16
        let previous = 1
        for (let i = 0; i <= 64; i++) {
          const [mask, rim] = cpu.dissolveEdge(field, { progress: i / 64, softness, width })
          unit(mask)
          unit(rim)
          assert.ok(mask <= previous && rim <= mask)
          if (!i) assert.deepEqual([mask, rim], [1, 0])
          if (i === 64) assert.deepEqual([mask, rim], [0, 0])
          if (!width) assert.equal(rim, 0)
          previous = mask
        }
      }
    }
  near(cpu.dissolveEdge(0.5)[0], 0.5)
})

test('the HDR ramp is continuous and Fresnel is double-sided, scale independent and zero-safe', () => {
  const ramp = { cold: [0, 1, 0], warm: [1, 2, 1], hot: [8, 4, 2], pivot: 0.25 } as const
  assert.deepEqual(cpu.heatRamp(-5, ramp), ramp.cold)
  assert.deepEqual(cpu.heatRamp(0.25, ramp), ramp.warm)
  assert.deepEqual(cpu.heatRamp(1.1, ramp), ramp.hot)
  assert.deepEqual(cpu.heatRamp(0.625, ramp), [4.5, 3, 1.5])
  assert.equal(cpu.fresnelMask([0, 0, 0], [0, 1, 0]), 0)
  assert.equal(cpu.fresnelMask([3, 0, 0], [0, 1, 0]), 1)
  assert.equal(cpu.fresnelMask([0, 0, -1], [0, 0, 4]), 0)
  near(cpu.fresnelMask([3, 0, 4], [0, 0, -5]), 0.2 ** 3)
})

test('ribbon width and longitudinal coverage are independent even for short intervals', () => {
  assert.equal(cpu.ribbonMask([0.5, 0.5]), 1)
  assert.equal(cpu.ribbonMask([0.5, 0.5], { width: 0 }), 0)
  assert.equal(cpu.ribbonMask([0.5, 0.5], { start: 0.6, end: 0.4 }), 0)
  assert.equal(cpu.ribbonMask([0, 1], { softness: 0, feather: 0 }), 1)
  near(cpu.ribbonMask([0.5, 0.5], { start: 0.49, end: 0.51, feather: 1 }), 1)
  near(cpu.ribbonMask([0.125, 0.875], { feather: 0.25, softness: 0.25 }), 0.25)
})

test('integrated stripes preserve mean duty at seams, over negative cycles and under minification', () => {
  for (const duty of [0, 0.125, 0.5, 1]) {
    for (const footprint of [0, 0.03125, 0.25, 0.75, 1, 2.25, 8.75]) {
      let sum = 0
      for (let i = -64; i < 64; i++) {
        const x = i / 128,
          opts = { duty, footprint }
        const pulse = cpu.stripeMask(x, opts)
        unit(pulse)
        near(pulse, cpu.stripeMask(x + 7, opts))
        sum += pulse
      }
      near(sum / 128, duty)
    }
  }
  near(cpu.stripeMask(0, { footprint: 0.1 }), 0.5)
})

test('detail visibility uses a derivative only when no footprint is bound', () => {
  assert.deepEqual(functionCatalog.detailVisibility.automaticFootprint, {
    source: 'coord',
    stage: 'fragment',
  })
  const coord = uv().y,
    span = uniform(0.023),
    start = uniform(0.008),
    end = uniform(0.038)
  const automatic = detailVisibility(coord)
  const explicit = detailVisibility(coord, { start, end, footprint: span })
  function inspect(root: Node) {
    const nodes = new Set<Node>()
    root.traverse(node => nodes.add(node))
    const derivatives = [...nodes].filter(node => 'method' in node && node.method === 'fwidth')
    return { nodes, derivatives }
  }
  const a = inspect(automatic),
    b = inspect(explicit)
  assert.equal(a.derivatives.length, 1)
  assert.ok(a.nodes.has(coord))
  assert.equal(b.derivatives.length, 0)
  assert.ok(!b.nodes.has(coord))
  for (const value of [span, start, end]) assert.ok(b.nodes.has(value))
  assert.equal(inspect(detailVisibility(coord, { footprint: 0 })).derivatives.length, 0)
})

test('detail visibility preserves the four recipe transitions and keeps collapsed intervals finite', () => {
  for (const [start, end] of [
    [0.06, 0.32],
    [0.008, 0.038],
    [0.001, 0.004],
    [0.012, 0.06],
  ]) {
    let previous = 1
    for (let i = 0; i <= 128; i++) {
      const footprint = (end * i) / 100
      const t = Math.max(0, Math.min(1, (footprint - start) / (Math.max(end, start + 1e-7) - start)))
      const value = cpu.detailVisibility(-4, { start, end, footprint })
      near(value, 1 - t * t * (3 - 2 * t))
      assert.ok(value <= previous)
      unit(value)
      previous = value
    }
    near(cpu.detailVisibility(0, { start, end, footprint: start }), 1)
    near(cpu.detailVisibility(0, { start, end, footprint: (start + end) / 2 }), 0.5)
    near(cpu.detailVisibility(0, { start, end, footprint: end }), 0)
  }
  near(cpu.detailVisibility(23, { footprint: 0.023 }), 0.5)
  near(cpu.detailVisibility(0, { start: 0, end: 0, footprint: 5e-8 }), 0.5)
  near(cpu.detailVisibility(0, { start: 100, end: 0, footprint: 100 }), 1)
  near(cpu.detailVisibility(0, { start: 100, end: 0, footprint: 100.001 }), 0)
})

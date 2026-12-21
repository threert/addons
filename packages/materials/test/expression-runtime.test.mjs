import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { vec2, vec4, uniform } from 'three/tsl'
import { chart } from './expressions/chart.ts'
import { materialBsdfSchema, materialCompositionSchema } from '@threert/authoring'
import { readParameters } from '../src/composition/checks.ts'
import { checkTextureInput, lowerFragmentGraph, splitGraphOptions } from '../src/composition/graph.ts'
import {
  COMPOSITION_ASSET_FORMAT,
  COMPOSITION_FORMAT,
  inspectCompositionProgram,
} from '@threert/materials/authoring'
import { BSDF_FORMAT, inspectBsdfProgram } from '@threert/materials/authoring'
import { bsdfOperand } from '@threert/materials/authoring'
import { evaluateExpressions } from '../src/composition/expression-runtime.ts'
import { evaluateExpressionValues } from '@threert/materials/cpu'
import * as reference from '@threert/materials/cpu'

const asset = (inputs, output, more = {}) => ({
  format: COMPOSITION_ASSET_FORMAT,
  kind: 'function',
  nodes: {},
  inputs,
  output,
  ...more,
})
const fn = asset => ({ kind: 'function', asset })
const slot = (resource, colorSpace = 'none') => ({
  type: 'texture2d',
  resource,
  colorSpace,
  stage: 'fragment',
})
const scalar = (value = 0) => ({ type: 'float', unit: 'ratio', min: -10, max: 10, default: value })
const near = (a, b, epsilon = 1e-10) => {
  if (Array.isArray(b)) {
    assert.equal(a.length, b.length)
    b.forEach((x, i) => near(a[i], x, epsilon))
  } else assert(Math.abs(a - b) < epsilon, a + ' vs ' + b)
}

function fixture() {
  const assets = {
    Plain: asset({ x: 'vec4' }, { arg: 'x' }),
    Color: asset(
      { rgba: 'vec4' },
      { node: 'sampled', channels: 'bgra' },
      {
        nodes: { sampled: { call: 'forward', inputs: { x: { arg: 'rgba' } } } },
        imports: { forward: fn('Plain') },
      },
    ),
    Cover: asset({ v: 'float' }, { arg: 'v' }, { kind: 'mask' }),
    Fixed: asset({}, [0.5, 0.8, 1]),
  }
  const textures = { paint: slot('Coating', 'srgb'), discard: slot('Hidden'), frame: slot('Normal') }
  const parameters = readParameters({ mip: scalar(), shift: scalar() })
  const raw = {
    imports: { alpha: { kind: 'mask', asset: 'Cover' }, swap: fn('Color'), literal: fn('Fixed') },
    functions: {
      alias: {
        inputs: { rgba: 'vec4' },
        nodes: { call: { call: 'swap', inputs: { rgba: { arg: 'rgba' } } } },
        output: { node: 'call' },
      },
    },
    nodes: {
      unusedAtLowTier: { sample: 'discard', uv: { input: 'screenUV' } },
      edge: { op: 'dFdx', a: { node: 'unusedAtLowTier', channels: 'r' } },
      hidden: { op: 'add', a: { node: 'edge' }, b: { param: 'shift' } },
      coord: {
        fn: 'tileUV',
        inputs: { uv: { input: 'uv' } },
        parameters: { scale: [2, 3], offset: [-0.1, 0.2] },
      },
      packed: { sample: 'paint', uv: { node: 'coord' }, level: { param: 'mip' } },
      paint: { call: 'alias', inputs: { rgba: { node: 'packed' } } },
      covered: { call: 'alpha', inputs: { v: { node: 'paint', channels: 'a' } } },
      fixed: { call: 'literal', inputs: {} },
    },
  }
  const graph = lowerFragmentGraph(raw, parameters, textures, assets)
  const root = (node, channels) => graph.read({ node, ...(channels && { channels }) }, '/root/' + node)
  const cold = root('hidden'),
    color = root('paint', 'rgb'),
    alpha = root('paint', 'a'),
    gate = root('covered')
  const fixed = root('fixed', 'g'),
    shared = root('packed')
  const plan = graph.finish(['frame'])
  return { plan, parameters, textures, cold, color, alpha, gate, fixed, shared }
}

test('The same wear graph resolves to the same values in an attribute layer and a BSDF mix', () => {
  const snippet = readFileSync(new URL('./expressions/wear-graph.json', import.meta.url), 'utf8')
  const common = {
    ...JSON.parse(snippet),
    parameters: { age: { type: 'float', unit: 'ratio', min: 0, max: 1, default: 0.6 } },
    textures: { packed: slot('SurfaceData') },
  }
  const base = {
    color: [0.31, 0.23, 0.11],
    roughness: { node: 'data', channels: 'g' },
    metalness: { node: 'data', channels: 'b' },
  }
  const surface = { color: [0.25, 0.56, 0.78], roughness: 0.39, metalness: 0.12 },
    wear = { node: 'wear' }
  const attr = inspectCompositionProgram({
    ...common,
    format: COMPOSITION_FORMAT,
    model: 'physical',
    surfaces: { base, surface },
    layers: [
      { surface: 'base', id: 'base' },
      { surface: 'surface', id: 'edge', mask: wear },
    ],
  })
  const bsdf = inspectBsdfProgram({
    ...common,
    format: BSDF_FORMAT,
    base,
    layers: [{ id: 'edge', kind: 'mix', surface, coverage: wear }],
  })
  const { roughness, metalness } = attr.layers[0].fields
  const a = [roughness, metalness, attr.layers[1].mask]
  const b = [base.roughness, base.metalness, wear].map(ref => bsdfOperand(bsdf, ref))
  for (const [plan, roots] of [
    [attr, a],
    [bsdf, b],
  ]) {
    let calls = 0
    const read = evaluateExpressionValues(plan.instructions, {
      parameters: { age: 0.6 },
      inputs: { uv: [0.45, 0.21] },
      sample(slot, uv) {
        calls++
        assert.equal(slot, 'packed')
        near(uv, [0.9, 0.42])
        return [0.67, 0.38, 0.24, 1]
      },
    })
    near(roots.map(read), [0.38, 0.24, 0.6 * reference.valueNoise2D([0.9, 0.42], { scale: 8, seed: 3 })])
    assert.equal(calls, 1)
  }
})

test('Output pruning retains exact host inputs, texture reads and lexical dependencies even for pass-throughs', () => {
  const { plan, cold, color, gate, fixed, shared } = fixture()
  const before = structuredClone(plan.instructions)
  assert.deepEqual(plan.dependencies, ['Color', 'Cover', 'Fixed', 'Plain'])
  assert.deepEqual(plan.samples, new Set(['discard', 'paint', 'frame']))
  assert(plan.derivatives)
  const visible = plan.prune([gate, color, fixed, shared])
  assert.deepEqual(visible.parameters, new Set(['mip']))
  assert.deepEqual(visible.inputs, new Set(['uv']))
  assert.deepEqual(visible.samples, new Set(['paint']))
  assert.deepEqual(visible.dependencies, ['Color', 'Cover', 'Fixed', 'Plain'])
  assert.equal(visible.derivatives, false)
  assert.deepEqual(
    visible.instructions.map(x => x.op ?? x.fn ?? x.sample),
    ['tileUV', 'paint', 'saturate'],
  )
  assert.deepEqual(
    visible.roots.map(o => o.value.index ?? o.value),
    [2, 1, 0.8, 1],
  )
  assert.equal(visible.roots[1].channels, 'zyx')
  assert.equal(visible.instructions[1].uv.value.index, 0)
  assert.equal(visible.instructions[2].a.value.index, 1)
  assert.deepEqual(plan.prune([fixed]).dependencies, ['Fixed'])
  assert.deepEqual(plan.prune([shared]).dependencies, [])
  assert.deepEqual(plan.prune([color]).dependencies, ['Color', 'Plain'])
  const hidden = plan.prune([cold])
  assert.deepEqual(hidden.inputs, new Set(['screenUV']))
  assert.deepEqual(hidden.parameters, new Set(['shift']))
  assert(hidden.derivatives)
  assert.deepEqual(plan.prune([]).instructions, [])
  assert.deepEqual(plan.instructions, before)
})

test('TSL and numeric readers share a packed sample across channels, with explicit UV and mip', () => {
  const { plan, parameters, textures, color, alpha, gate, shared } = fixture()
  for (const [v, kind] of [
    [color, 'color'],
    [alpha, 'data'],
  ]) {
    assert.doesNotThrow(() => checkTextureInput(v, '/field', plan.instructions, textures, kind))
  }
  assert.throws(() => checkTextureInput(color, '/field', plan.instructions, textures, 'data'), {
    path: '/field',
  })
  const { instructions, roots } = plan.prune([gate, color, shared])
  let reads = 0
  const values = {
    parameters: { mip: -0.8 },
    inputs: { uv: [0.3, 0.2] },
    sample(name, uv, mip) {
      reads++
      assert.equal(name, 'paint')
      near(uv, [0.5, 0.8])
      assert.equal(mip, 0)
      return [0.2, 0.3, 0.5, 1.7]
    },
  }
  const read = evaluateExpressionValues(instructions, values)
  assert.deepEqual(roots.map(read), [1, [0.5, 0.3, 0.2], [0.2, 0.3, 0.5, 1.7]])
  assert.equal(reads, 1)
  let nodes = 0
  const packed = vec4(0.2, 0.3, 0.5, 0.7)
  const tsl = evaluateExpressions(
    instructions,
    { parameters },
    { inputs: { mip: uniform(0.5) }, uv: vec2(0.3, 0.2) },
    {
      sample(name, uv, level) {
        nodes++
        assert.equal(name, 'paint')
        assert(uv.isNode && level.isNode)
        return packed
      },
    },
  )
  assert(roots.map(tsl).every(n => n.isNode))
  assert.equal(tsl(roots[2]), packed)
  assert.equal(nodes, 1)
  assert.throws(() => evaluateExpressionValues(instructions, { ...values, inputs: { uv: [0.5] } }), {
    path: '/inputs/uv',
  })
  assert.throws(() => evaluateExpressionValues(instructions, { ...values, sample: () => [1, 0.4] }), {
    path: '/textures/paint',
  })
  assert.throws(() => evaluateExpressionValues(instructions, { ...values, sample: undefined }), {
    path: '/textures/paint',
  })
  assert.throws(() => evaluateExpressionValues(instructions, { ...values, parameters: { mip: NaN } }), {
    path: '/parameters/mip',
  })
})

test('Fragment graph rejects unsupported sources, dead declarations and mismatched slots before optimization', () => {
  for (const value of [
    { stream: 'uv' },
    { varying: 'custom' },
    { input: 'sceneDepth' },
    { input: 'other' },
  ]) {
    const graph = lowerFragmentGraph({}, {}, {})
    assert.throws(() => graph.read(value, '/base/color'), { path: '/base/color/' + Object.keys(value)[0] })
  }
  for (const [v, path] of [
    [{ scene: 'color', uv: { input: 'uv' } }, '/scene'],
    [{ sample: 'tex', uv: { input: 'view' } }, '/uv'],
    [{ sample: 'tex', uv: { input: 'uv' }, level: -1 }, '/level'],
    [{ op: 'abs', a: { input: 'uv', channels: 'b' } }, '/a/channels'],
    [{ op: 'abs', a: { node: 'root' } }, '/a/node'],
    [{ fn: 'valueNoise2D', inputs: { uv: { input: 'view' } } }, '/inputs/uv'],
  ]) {
    const graph = lowerFragmentGraph({ nodes: { root: v } }, {}, { tex: slot('Texture') })
    assert.throws(() => graph.read({ node: 'root' }, '/layers/0/coverage'), { path: '/nodes/root' + path })
  }
  const graph = lowerFragmentGraph({}, {}, { frame: slot('Normal') })
  assert.throws(() => graph.finish(), { path: '/textures/frame' })
  assert.throws(() => graph.finish(['frame', 'typo']), { path: '/textures' })
  assert.throws(() => graph.finish(), { path: '/textures/frame' })
  assert.deepEqual(graph.finish(['frame']).samples, new Set(['frame']))
})

test('An immutable shared asset table can be reused without invoking options getters', () => {
  const assets = { Mask: asset({}, 0.4) }
  const a = splitGraphOptions({ assets, id: 'Paper' })
  assert.deepEqual(a.settings, { id: 'Paper' })
  assert(Object.isFrozen(a.assets) && Object.isFrozen(a.assets.Mask))
  assert.equal(splitGraphOptions({ assets: a.assets }).assets, a.assets)
  assets.Mask.output = 0.9
  const b = splitGraphOptions({ assets })
  assert.equal(a.assets.Mask.output, 0.4)
  assert.equal(b.assets.Mask.output, 0.9)
  assert.throws(
    () =>
      splitGraphOptions({
        get assets() {
          throw Error('executed')
        },
      }),
    { path: '/options/assets' },
  )
})

test('Numeric evaluation reuses the analytic catalogue chart with explicit pixel slopes', () => {
  const { source, verify } = chart()
  const context = { inputs: { uv: [0.3, 0.5] }, parameters: { u: 0.5, drive: 2.75 } }
  const full = inspectCompositionProgram(source)
  const dx = full.instructions.findIndex(i => i.op === 'dFdx')
  assert.throws(() => evaluateExpressionValues(full.instructions, context), { path: '/instructions/' + dx })
  // Analytic UV slope for the 256x256 test plane. GPU derivatives themselves
  // are covered by gpu.mjs. A single CPU sample never guesses those slopes.
  for (const op of ['dFdx', 'dFdy', 'fwidth']) source.nodes[op] = { op: 'divide', a: 1, b: 256 }
  const { instructions, layers } = inspectCompositionProgram(source)
  const read = evaluateExpressionValues(instructions, context)
  const line = new Uint8Array(256 * 256 * 4)
  for (const [index, l] of layers.entries()) {
    const x = Math.floor(((index + 0.5) * 256) / layers.length)
    const rgb = read(l.fields.color)
    assert(rgb.every(Number.isFinite))
    line.set(
      rgb.map(x => Math.round(x * 255)),
      (128 * 256 + x) * 4,
    )
  }
  const result = verify(line)
  assert.equal(result.measurements, 75)
  assert(result.peak <= 1)
})

test('Procedural noise, flow and striping use canonical catalog defaults and bounded live options', () => {
  const uv = { input: 'uv' },
    time = { input: 'time' },
    seed = { param: 'seed' }
  const nodes = {
    offset: { op: 'multiply', a: [0.1, 0.2], b: time },
    flow: { op: 'subtract', a: uv, b: { node: 'offset' } },
    grain: { fn: 'valueNoise2D', inputs: { uv: { node: 'flow' } }, parameters: { scale: 3, seed } },
    burning: { fn: 'heatRamp', inputs: { heat: { node: 'grain' } } },
    dissolve: { fn: 'dissolveEdge', inputs: { field: { node: 'grain' } } },
    fresnel: { fn: 'fresnelMask', inputs: { normal: { input: 'normal' }, view: { input: 'view' } } },
    polar: { fn: 'polarUV', inputs: { uv } },
    ribbon: { fn: 'ribbonMask', inputs: { uv } },
    swirl: { fn: 'swirlUV', inputs: { uv } },
    pattern: { fn: 'stripeMask', inputs: { phase: time }, parameters: { duty: 0.4, footprint: 0.1 } },
    automatic: { fn: 'stripeMask', inputs: { phase: time } },
  }
  const graph = lowerFragmentGraph({ nodes }, readParameters({ seed: scalar() }), {})
  const names = Object.keys(nodes).filter(k => k !== 'offset')
  const roots = names.map(node => graph.read({ node }, '/' + node))
  const plan = graph.finish()
  const point = plan.prune(roots.slice(0, -1))
  assert(!point.derivatives && plan.derivatives)
  const inputs = { uv: [0.61, 0.72], time: 0.375, normal: [0, 0, 1], view: [1, 0, 0] }
  const ctx = { parameters: { seed: 4.5 }, inputs }
  const read = evaluateExpressionValues(point.instructions, ctx)
  const [flow, grain, heat, edge, rim, polar, ribbon, swirl, stripe] = point.roots.map(read)
  near(flow, [0.5725, 0.645])
  near(grain, reference.valueNoise2D(flow, { scale: 3, seed: 4 }))
  near(heat, reference.heatRamp(grain))
  near(edge, reference.dissolveEdge(grain))
  near(rim, 1)
  near(polar, reference.polarUV(inputs.uv))
  near(ribbon, reference.ribbonMask(inputs.uv))
  near(swirl, reference.swirlUV(inputs.uv))
  near(stripe, 0.75)
  assert.throws(() => evaluateExpressionValues(plan.instructions, ctx), {
    path: '/instructions/' + (plan.instructions.length - 1),
  })
})

test('Numeric reference handles broadcast, folded swizzles, signed denominators and finite singularities', () => {
  const nodes = {
    reversed: { op: 'smoothstep', a: 1, b: 0, c: [0, 0.5, 1] },
    degenerate: { op: 'smoothstep', a: 0.3, b: 0.3, c: 0.6 },
    power: { op: 'pow', a: [-1, 0, 0.5], b: 2 },
    step: { op: 'step', a: 0.5, b: [1, 0.5, 0.1] },
    reverseClamp: { op: 'clamp', a: [0.7, -1], b: 1, c: 0 },
    division: { op: 'divide', a: [-1, 0.75, 1], b: [0, -0.5, 1e-8] },
    remainder: { op: 'mod', a: [-1, 0.2, 1], b: [0.8, 0, -0.7] },
    combined: {
      op: 'vec4',
      components: [
        { node: 'remainder', channels: 'yx' },
        { input: 'position', channels: 'xz' },
      ],
    },
  }
  const graph = lowerFragmentGraph({ nodes }, {}, {})
  const roots = Object.keys(nodes).map(node => graph.read({ node }, '/' + node))
  const read = evaluateExpressionValues(graph.finish().instructions, { inputs: { position: [7, 8, 9] } })
  const actual = roots.map(read)
  near(actual, [
    [1, 0.5, 0],
    0,
    [0, 0, 0.25],
    [1, 1, 0],
    [0.7, 0],
    [0, -1.5, 1000000],
    [0.6, 0.2, -0.4],
    [0.2, 0.6, 7, 9],
  ])
})

test('Detail visibility gates the same graph in composition and BSDF, with explicit footprint outside fragments', () => {
  const ref = { node: 'detail' }
  const detail = { fn: 'detailVisibility', inputs: { coord: { input: 'uv', channels: 'y' } } }
  const nodes = { detail }
  const source = {
    format: COMPOSITION_FORMAT,
    model: 'unlit',
    nodes,
    surfaces: { edge: { color: [1, 0.25, 0] } },
    layers: [{ id: 'edge', surface: 'edge', mask: ref }],
  }
  const bsdf = {
    format: BSDF_FORMAT,
    nodes,
    base: { color: [1, 0.25, 0], roughness: ref, metalness: 0 },
    layers: [],
  }
  const a = inspectCompositionProgram(materialCompositionSchema.parse(source))
  const b = inspectBsdfProgram(materialBsdfSchema.parse(bsdf))
  assert(a.spec.requirements.usesFragmentDerivatives)
  assert.deepEqual(a.instructions, b.instructions)
  const inputs = { uv: [0.2, 0.4] }
  for (const plan of [a, b]) {
    assert.throws(() => evaluateExpressionValues(plan.instructions, { inputs }), { path: '/instructions/0' })
  }
  source.vertex = { displacement: { space: 'normal', limit: 0.1, value: ref } }
  assert.throws(() => inspectCompositionProgram(source), { path: '/nodes/detail/parameters/footprint' })
  detail.parameters = { footprint: { param: 'span' } }
  source.parameters = bsdf.parameters = {
    span: { type: 'float', unit: 'none', min: -1, max: 1, default: 0.023 },
  }
  const c = inspectCompositionProgram(materialCompositionSchema.parse(source))
  const d = inspectBsdfProgram(materialBsdfSchema.parse(bsdf))
  assert.equal(c.spec.parameters.span.stage, 'both')
  assert(!c.spec.requirements.usesFragmentDerivatives)
  assert.deepEqual(c.vertexInstructions, c.instructions)
  assert.deepEqual(c.instructions, d.instructions)
  for (const [span, expected] of [
    [-0.2, 1],
    [0, 1],
    [0.008, 1],
    [0.023, 0.5],
    [0.038, 0],
    [0.8, 0],
  ]) {
    const context = { inputs, parameters: { span } }
    near(evaluateExpressionValues(c.instructions, context)(c.layers[0].mask), expected)
    near(evaluateExpressionValues(d.instructions, context)(bsdfOperand(d, ref)), expected)
  }
  delete source.parameters
  delete bsdf.parameters
  detail.parameters = { footprint: -1 }
  for (const inspect of [() => inspectCompositionProgram(source), () => inspectBsdfProgram(bsdf)]) {
    assert.throws(inspect, { path: '/nodes/detail/parameters/footprint' })
  }
})

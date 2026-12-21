import { test } from 'node:test'
import assert from 'node:assert/strict'
import { materialCompositionSchema, materialAssetSchema } from '@threert/authoring'
import {
  COMPOSITION_FORMAT,
  COMPOSITION_ASSET_FORMAT,
  compositionOperators,
  compositionFunctions,
  inspectCompositionProgram as inspect,
} from '@threert/materials/authoring'

function scalar(root) {
  return {
    format: COMPOSITION_FORMAT,
    model: 'unlit',
    nodes: { root },
    surfaces: { ink: { color: [0, 0.4, 0.8] } },
    layers: [{ id: 'ink', surface: 'ink', mask: { node: 'root' } }],
  }
}

test('The authoring schemas expose the full closed catalogue and typed arities', () => {
  for (const schema of [materialCompositionSchema, materialAssetSchema]) {
    const text = JSON.stringify(schema.toJSONSchema({ io: 'input', reused: 'ref', target: 'draft-2020-12' }))
    for (const fn of Object.keys(compositionFunctions)) assert(text.includes('"' + fn + '"'), fn)
    for (const op of Object.values(compositionOperators).flat()) assert(text.includes('"' + op + '"'), op)
  }
  assert.equal(Object.values(compositionOperators).flat().length, 39)
  assert.equal(Object.keys(compositionFunctions).length, 22)
  assert(!Object.hasOwn(compositionFunctions, 'flowUV'))
  assert(Object.isFrozen(compositionOperators.unary))
  assert(Object.isFrozen(compositionFunctions.ringMask.parameters))
  const good = scalar({ op: 'smoothstep', a: 0.3, b: 0.7, c: { input: 'time' } })
  assert.deepEqual(materialCompositionSchema.parse(good), good)
  assert.equal(inspect(good).spec.render.localTime, true)
})

test('Flipbook, arc and height nodes round-trip as a shared mask in both stages', () => {
  const asset = {
    format: COMPOSITION_ASSET_FORMAT,
    kind: 'mask',
    inputs: { point: 'vec2', frame: 'float', amount: 'float' },
    nodes: {
      cell: {
        fn: 'flipbookUV',
        inputs: { uv: { arg: 'point' }, frame: { arg: 'frame' } },
        parameters: { columns: 4, rows: 2, inset: [0.01, 0.02] },
      },
      arc: {
        fn: 'arcMask',
        inputs: { uv: { arg: 'point' } },
        parameters: { start: -0.125, sweep: { arg: 'amount' }, endFeather: 0.03 },
      },
      cover: {
        fn: 'heightBlend',
        inputs: { base: { node: 'cell', channels: 'x' }, layer: { node: 'arc' }, weight: { arg: 'amount' } },
      },
    },
    output: { node: 'cover' },
  }
  const source = scalar({
    call: 'sweep',
    inputs: { point: { input: 'uv' }, frame: { input: 'time' }, amount: { param: 'amount' } },
  })
  source.imports = { sweep: { kind: 'mask', asset: 'Impact' } }
  source.parameters = { amount: { type: 'float', unit: 'ratio', min: 0, max: 1, default: 0.5 } }
  source.vertex = { displacement: { space: 'normal', limit: 0.1, value: { node: 'root' } } }
  const restored = materialAssetSchema.parse(JSON.parse(JSON.stringify(asset)))
  const material = materialCompositionSchema.parse(JSON.parse(JSON.stringify(source)))
  assert.deepEqual(restored, asset)
  assert.deepEqual(material, source)
  const plan = inspect(material, { assets: { Impact: restored } })
  for (const instructions of [plan.vertexInstructions, plan.instructions]) {
    assert.deepEqual(
      instructions.map(item => item.fn ?? item.op),
      ['flipbookUV', 'arcMask', 'heightBlend', 'saturate'],
    )
    assert.equal(instructions[2].inputs[0].channels, 'x')
  }
  assert.equal(plan.spec.parameters.amount.stage, 'both')
  assert(plan.spec.render.localTime)
  assert(!plan.spec.requirements.usesFragmentDerivatives)
  assert(Object.isFrozen(compositionFunctions.flipbookUV.parameters.inset.default))
})

test('Width, arity, selector, operation and literal bounds are checked before TSL', () => {
  const cases = [
    [{ op: 'customWGSL', a: 1 }, 'op'],
    [{ op: 'abs', a: 1, b: 2 }, 'b'],
    [{ op: 'floor' }, 'a'],
    [{ op: 'pow', a: 0.5 }, 'b'],
    [{ op: 'mix', a: 0.5, b: 0.3 }, 'c'],
    [{ op: 'mix', a: 0.5, b: 0.3, c: [0.1, 0.2] }, 'c'],
    [{ op: 'smoothstep', a: [0.3, 0.4], b: 0.7, c: [0.2, 0.4] }, 'b'],
    [{ op: 'clamp', a: [0.1, 0.2], b: 1, c: [0.2, 0.3] }, 'c'],
    [{ op: 'subtract', a: [0, 1, 2], b: 1 }, 'b'],
    [{ op: 'divide', a: 1, b: [1, 2] }, 'b'],
    [{ op: 'length', a: 1 }, 'a'],
    [{ op: 'reflect', a: [0.2, 0.8], b: [0.7, 0.3, 0.1] }, 'b'],
    [{ op: 'dot', a: 0.5, b: 0.3 }, 'a'],
    [{ op: 'cross', a: [1, 2], b: [0.4, 0.5] }, 'a'],
    [{ op: 'vec2', components: [[1, 2]] }, 'components'],
    [
      {
        op: 'vec3',
        components: [
          [1, 2],
          [3, 4],
        ],
      },
      'components',
    ],
    [{ op: 'vec4', components: [1, 2, 3] }, 'components'],
    [{ op: 'sin', a: { input: 'uv', channels: 'zw' } }, 'a/channels'],
    [{ op: 'sin', a: { input: 'view', channels: 'execute' } }, 'a/channels'],
    [{ fn: 'discMask', inputs: { uv: [1, 2] }, parameters: { radius: -0.2 } }, 'parameters/radius'],
    [{ fn: 'boxMask', inputs: { uv: [1, 2] }, parameters: { extent: [0.2, -1] } }, 'parameters/extent/1'],
    [
      { fn: 'depthFade', inputs: { background: 1, surface: 0.2 }, parameters: { distance: 0 } },
      'parameters/distance',
    ],
    [{ fn: 'luminance', inputs: { color: [0.1, 0.2] } }, 'inputs/color'],
    [{ fn: 'flipbookUV', inputs: { uv: [0, 0] } }, 'inputs/frame'],
    [
      { fn: 'flipbookUV', inputs: { uv: [0, 0], frame: 0 }, parameters: { columns: 2.5 } },
      'parameters/columns',
    ],
    [
      { fn: 'flipbookUV', inputs: { uv: [0, 0], frame: 0 }, parameters: { columns: 0 } },
      'parameters/columns',
    ],
    [{ fn: 'flipbookUV', inputs: { uv: [0, 0], frame: 0 }, parameters: { rows: 65 } }, 'parameters/rows'],
    [
      { fn: 'flipbookUV', inputs: { uv: [0, 0], frame: 0 }, parameters: { inset: [0, 0.51] } },
      'parameters/inset/1',
    ],
    [{ fn: 'arcMask', inputs: { uv: [0, 0] }, parameters: { sweep: 1.01 } }, 'parameters/sweep'],
    [{ fn: 'arcMask', inputs: { uv: [0, 0] }, parameters: { endFeather: -0.1 } }, 'parameters/endFeather'],
    [{ fn: 'heightBlend', inputs: { base: 0.3, layer: 0.5, weight: [0, 1] } }, 'inputs/weight'],
    [
      { fn: 'heightBlend', inputs: { base: 0.3, layer: 0.5, weight: 1 }, parameters: { width: 1.1 } },
      'parameters/width',
    ],
  ]
  for (const [entry, field] of cases) {
    const doc = scalar(entry)
    assert.throws(() => inspect(doc), { path: '/nodes/root/' + field }, JSON.stringify(entry))
    assert(!materialCompositionSchema.safeParse(doc).success)
  }
})

test('Varying, parameter and derivative visibility survive imported functions and shared subexpressions', () => {
  const asset = {
    format: COMPOSITION_ASSET_FORMAT,
    kind: 'function',
    inputs: { x: 'float' },
    nodes: { slope: { op: 'fwidth', a: { arg: 'x' } } },
    output: { node: 'slope' },
  }
  const source = scalar({ call: 'profile', inputs: { x: { param: 'amount' } } })
  source.imports = { profile: { kind: 'function', asset: 'Pulse' } }
  source.parameters = { amount: { type: 'float', unit: 'ratio', min: 0, max: 1, default: 0.25 } }
  const options = { assets: { Pulse: asset } }
  const fragment = inspect(source, options)
  assert.equal(fragment.spec.parameters.amount.stage, 'fragment')
  assert(fragment.spec.requirements.usesFragmentDerivatives)
  source.vertex = { displacement: { space: 'normal', limit: 0.1, value: { node: 'root' } } }
  assert.throws(() => inspect(source, options), { path: '/assets/Pulse/nodes/slope/op' })
  asset.nodes.slope = { fn: 'stripeMask', inputs: { phase: { arg: 'x' } } }
  assert.throws(() => inspect(source, options), { path: '/assets/Pulse/nodes/slope/parameters/footprint' })
  asset.nodes.slope.parameters = { footprint: 0.1 }
  const both = inspect(source, options)
  assert.equal(both.spec.parameters.amount.stage, 'both')
  assert(!both.spec.requirements.usesFragmentDerivatives)
  assert.equal(both.vertexInstructions.length, 1)
  assert.equal(both.instructions.length, 1)
  source.layers[0].mask = 1
  const vertex = inspect(source, options)
  assert.equal(vertex.spec.parameters.amount.stage, 'vertex')
  assert.equal(vertex.instructions.length, 0)
  assert.equal(vertex.vertexInstructions.length, 1)
  assert.notEqual(vertex.spec.variant, both.spec.variant)
  source.vertex.displacement.value = { input: 'sceneDepth' }
  assert.throws(() => inspect(source, options), { path: '/vertex/displacement/value/input' })
})

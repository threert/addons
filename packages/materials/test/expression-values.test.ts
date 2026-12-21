import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluateExpressionValues, type ExpressionValues } from '@threert/materials/cpu'
import { inspectCompositionProgram, type MaterialComposition } from '@threert/materials/authoring'

const base = {
  format: 'threert.material-composition/1',
  model: 'unlit',
  layers: [{ id: 'finish', surface: 'paint' }],
} as const

test('vertex and fragment reads validate the original stream and varying widths before swizzling', () => {
  const source = {
    ...base,
    streams: [{ attribute: 'pigment', type: 'vec4', stage: 'vertex' }],
    vertex: { varyings: { dye: { value: { stream: 'pigment', channels: 'rgb' } } } },
    surfaces: { paint: { opacity: { varying: 'dye', channels: 'r' } } },
  } satisfies MaterialComposition
  const p = inspectCompositionProgram(source)
  const input = p.vertex!.varyings.dye.value
  const field = p.layers[0].fields.opacity!
  const vertex = (pigment: readonly number[]) =>
    evaluateExpressionValues(p.vertexInstructions!, { streams: { pigment } })(input)
  const fragment = (dye: readonly number[]) =>
    evaluateExpressionValues(p.instructions, { varyings: { dye } })(field)
  assert.deepEqual(vertex([0.4, 0.3, 0.2, 1]), [0.4, 0.3, 0.2])
  assert.equal(fragment([0.8, 0.3, 0.2]), 0.8)
  assert.throws(() => vertex([0.4, 0.3, 0.2]), { path: '/streams/pigment' })
  assert.throws(() => vertex([0.4, 0.3, 0.2, NaN]), { path: '/streams/pigment' })
  assert.throws(() => fragment([0.8, 0.3]), { path: '/varyings/dye' })
  assert.throws(() => fragment([0.8, 0.3, 1e39]), { path: '/varyings/dye' })
  assert.throws(() => evaluateExpressionValues(p.instructions, {})(field), { path: '/varyings/dye' })
})

const scene = {
  ...base,
  nodes: {
    backdrop: { scene: 'color' },
    center: { scene: 'depth' },
    displaced: { scene: 'depth', uv: [0.1, 0.7] },
    gap: { op: 'subtract', a: { node: 'displaced' }, b: { node: 'center' } },
  },
  surfaces: {
    paint: {
      color: { node: 'backdrop', channels: 'rgb' },
      opacity: { node: 'gap' },
    },
  },
} as const satisfies MaterialComposition

test('center depth uses the supplied value first and explicit coordinates always sample', () => {
  const p = inspectCompositionProgram(scene)
  const coords: (readonly number[])[] = []
  const values: ExpressionValues = {
    inputs: { screenUV: [0.3, 0.2], sceneDepth: 1.5 },
    sceneColor(uv) {
      assert.deepEqual(uv, this.inputs?.screenUV)
      return [2, 0.75, 0.5, 0.25]
    },
    sampleSceneDepth(uv) {
      coords.push(uv)
      return uv[0] === 0.1 ? 2 : 1.25
    },
  }
  const fields = p.layers[0].fields
  const withDepth = evaluateExpressionValues(p.instructions, values)
  assert.deepEqual(withDepth(fields.color!), [2, 0.75, 0.5])
  assert.equal(withDepth(fields.opacity!), 0.5)
  assert.deepEqual(coords, [[0.1, 0.7]])
  const sampled = evaluateExpressionValues(p.instructions, { ...values, inputs: { screenUV: [0.3, 0.2] } })
  assert.equal(sampled(fields.opacity!), 0.75)
  assert.deepEqual(coords.slice(1).sort(), [
    [0.1, 0.7],
    [0.3, 0.2],
  ])
  assert.throws(() => evaluateExpressionValues(p.instructions, { ...values, sampleSceneDepth: undefined }), {
    path: '/sampleSceneDepth',
  })
})

test('the center depth fallback is shared and validates input and output shapes', () => {
  const p = inspectCompositionProgram({
    ...base,
    nodes: { depth: { scene: 'depth' } },
    surfaces: { paint: { opacity: { node: 'depth' } } },
  })
  const field = p.layers[0].fields.opacity!
  const inputs = { screenUV: [0.1, 0.2] }
  let calls = 0
  const sampleSceneDepth = () => {
    calls++
    return 0.7
  }
  const read = evaluateExpressionValues(p.instructions, { inputs, sampleSceneDepth })
  assert.equal(read(field), 0.7)
  assert.equal(read(field), 0.7)
  assert.equal(calls, 1)
  const opacity = (v: ExpressionValues) => evaluateExpressionValues(p.instructions, v)(field)
  assert.equal(opacity({ inputs: { sceneDepth: 0 } }), 0)
  assert.throws(() => opacity({ sampleSceneDepth }), { path: '/inputs/screenUV' })
  assert.throws(() => opacity({ inputs, sampleSceneDepth: () => Infinity }), { path: '/sampleSceneDepth' })
  assert.throws(() => opacity({ inputs: { ...inputs, sceneDepth: NaN }, sampleSceneDepth }), {
    path: '/inputs/sceneDepth',
  })
  assert.equal(calls, 1)
})

test('scene color validates RGBA and uses explicit UVs without requiring screen coordinates', () => {
  const p = inspectCompositionProgram({
    ...base,
    nodes: { color: { scene: 'color', uv: [0.9, 0.8] } },
    surfaces: { paint: { opacity: { node: 'color', channels: 'a' } } },
  })
  const opacity = (v: ExpressionValues) =>
    evaluateExpressionValues(p.instructions, v)(p.layers[0].fields.opacity!)
  assert.equal(
    opacity({
      sceneColor: uv => {
        assert.deepEqual(uv, [0.9, 0.8])
        return [0.2, 0.1, 0.3, 0.8]
      },
    }),
    0.8,
  )
  assert.throws(() => opacity({}), { path: '/sceneColor' })
  assert.throws(() => opacity({ sceneColor: () => [0, 0, 1, NaN] }), { path: '/sceneColor' })
  // @ts-expect-error RGBA is required even when the graph reads a single channel.
  assert.throws(() => opacity({ sceneColor: () => [1, 1, 1] }), { path: '/sceneColor' })
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { float, vec2, vec3, vec4 } from 'three/tsl'
import { DataTexture, PlaneGeometry } from 'three/webgpu'
import { COMPOSITION_FORMAT, inspectCompositionProgram as inspect } from '@threert/materials/authoring'
import {
  createCompositionMeshMaterial,
  createCompositionProgram,
  sceneInputs,
} from '@threert/materials/programs'
import { type MaterialContext } from '@threert/materials'
import { graph } from './expressions/graph.ts'

const base = {
  format: COMPOSITION_FORMAT,
  model: 'unlit',
  surfaces: { base: { color: [1, 1, 1] } },
  layers: [{ id: 'main', surface: 'base' }],
} as const
const context = (): MaterialContext => ({
  inputs: {},
  time: float(0),
  depth: float(1),
  position: vec3(0),
  uv: vec2(0),
  tint: vec4(1),
  normal: vec3(0, 0, 1),
  view: vec3(0, 0, 1),
})

test('the mesh host accepts lazy scene inputs without invoking arbitrary option accessors', () => {
  const map = new DataTexture(new Uint8Array([64, 0, 0, 255]), 1, 1)
  const geometry = new PlaneGeometry()
  try {
    const program = createCompositionProgram({
      ...base,
      nodes: { eye: { scene: 'depth' } },
      layers: [{ ...base.layers[0], mask: { node: 'eye' } }],
    })
    const scene = sceneInputs({ depth: { projection: 'linear', texture: map } })
    createCompositionMeshMaterial(program, geometry, scene).dispose()
    assert.throws(
      () =>
        createCompositionMeshMaterial(program, geometry, {
          get sceneDepth(): never {
            throw new Error('Unexpected accessor invocation.')
          },
        }),
      { path: '/options/sceneDepth' },
    )
  } finally {
    geometry.dispose()
    map.dispose()
  }
})

test('one source node is lowered once per stage with inferred types', () => {
  const plan = inspect(graph, { maxInterpolators: 3 })
  const { vertex, fragment, interpolation } = plan.expressions
  assert.deepEqual(vertex.nodes, { texel: 'vec4', reverse: 'vec2' })
  assert.equal(fragment.nodes.texel, 'vec4')
  assert.equal(fragment.nodes.rgb, 'vec3')
  assert.equal(fragment.nodes.here, 'float')
  assert.deepEqual(vertex.streams, ['gradient'])
  assert.deepEqual(fragment.inputs, ['sceneDepth', 'screenUV', 'uv'])
  assert.deepEqual(vertex.textures, { height: 1 })
  assert.deepEqual(fragment.textures, { height: 1 })
  assert.equal(vertex.instructions, plan.vertexInstructions!.length)
  assert.equal(fragment.instructions, plan.instructions.length)
  assert.deepEqual(plan.spec.requirements.sampling, { vertex: 1, fragment: 1, sceneColor: 1, sceneDepth: 2 })
  assert.deepEqual(interpolation, { locations: 3, components: 4, streams: 0, varyings: 3 })
  assert.equal(plan.vertex?.varyings.mirror.type, 'vec2')
  assert.equal(plan.vertex?.varyings.height.type, 'float')
  assert.equal(plan.vertex?.varyings.mirror.interpolation, 'perspective')
  assert.equal(plan.vertex?.varyings.slope.interpolation, 'linear')
  assert.equal(plan.vertex?.varyings.height.interpolation, 'flat')
  assert(Object.isFrozen(fragment.nodes))
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan)
  const explicit = {
    ...graph,
    vertex: { varyings: { ...graph.vertex.varyings, mirror: { type: 'vec2', value: { node: 'reverse' } } } },
  }
  assert.equal(inspect(explicit).spec.variant, plan.spec.variant)
  assert.equal(inspect(graph).spec.variant, plan.spec.variant)
})

test('a varying can supply the distortion offset and share a parameter across stages', () => {
  const plan = inspect({
    ...base,
    domain: 'distortion',
    parameters: { amount: { type: 'float', unit: 'ratio', min: 0, max: 1, default: 0.25 } },
    vertex: { varyings: { warp: { value: { node: 'warp' } } } },
    nodes: { warp: { op: 'multiply', a: { input: 'uv' }, b: { param: 'amount' } } },
    offset: { varying: 'warp' },
    layers: [{ ...base.layers[0], mask: { param: 'amount' } }],
  })
  assert.equal(plan.spec.parameters.amount.stage, 'both')
  assert.deepEqual(plan.expressions.vertex.parameters, ['amount'])
  assert.deepEqual(plan.expressions.fragment.parameters, ['amount'])
  assert.deepEqual(plan.spec.requirements.sampling, { vertex: 0, fragment: 0, sceneColor: 1, sceneDepth: 2 })
  assert.equal(plan.vertex?.varyings.warp.type, 'vec2')
})

test('varying type assertions and stage restrictions report the source field', () => {
  const at = '/vertex/varyings/mirror/value'
  for (const [value, path] of [
    [{ input: 'screenUV' }, at + '/input'],
    [{ varying: 'mirror' }, at + '/varying'],
    [{ node: 'here' }, '/nodes/here/scene'],
    [{ node: 'backdrop' }, '/nodes/backdrop/scene'],
  ] as const) {
    const input = { ...graph, vertex: { varyings: { ...graph.vertex.varyings, mirror: { value } } } }
    assert.throws(() => inspect(input), { path })
  }
  assert.throws(
    () =>
      inspect({
        ...graph,
        vertex: {
          varyings: { ...graph.vertex.varyings, mirror: { value: { node: 'reverse' }, type: 'vec3' } },
        },
      }),
    { path: at },
  )
  assert.throws(
    () => inspect({ ...graph, nodes: { ...graph.nodes, reverse: { op: 'fwidth', a: { input: 'uv' } } } }),
    { path: '/nodes/reverse/op' },
  )
  assert.throws(
    () => inspect({ ...graph, nodes: { ...graph.nodes, texel: { sample: 'height', uv: { input: 'uv' } } } }),
    { path: '/nodes/texel/level' },
  )
  assert.throws(() => inspect({ ...graph, nodes: { ...graph.nodes, there: { scene: 'depth', uv: 0 } } }), {
    path: '/nodes/there/uv',
  })
})

test('interpolation budgets combine fragment streams and authored vertex outputs', () => {
  const source = {
    ...graph,
    streams: [...graph.streams, { attribute: 'color', type: 'vec4', stage: 'fragment' }],
    layers: [{ ...graph.layers[0], mask: { stream: 'color', channels: 'a' } }],
  }
  const plan = inspect(source, { maxInterpolators: 4 })
  assert.deepEqual(plan.expressions.interpolation, { locations: 4, components: 8, streams: 1, varyings: 3 })
  assert.equal(plan.spec.requirements.customVaryings, 3)
  assert.throws(() => inspect(source, { maxInterpolators: 0 }), { path: '/streams/1/stage' })
  assert.throws(() => inspect(source, { maxInterpolators: 3 }), { path: '/vertex/varyings/slope' })
  for (const maxInterpolators of [-1, 1.5])
    assert.throws(() => inspect(base, { maxInterpolators }), { path: '/options/maxInterpolators' })
  assert.equal(inspect(base, { maxInterpolators: 0 }).expressions.interpolation.locations, 0)
})

test('center depth shares one read across expressions and distortion while offset taps remain distinct', () => {
  const program = createCompositionProgram({
    ...base,
    domain: 'distortion',
    offset: [0.1, 0],
    nodes: {
      here: { scene: 'depth' },
      offset: { scene: 'depth', uv: [0.7, 0.5] },
      sum: { op: 'add', a: { node: 'here' }, b: { input: 'sceneDepth' } },
    },
    layers: [{ ...base.layers[0], mask: { node: 'sum' }, strength: { node: 'offset' } }],
  })
  assert.deepEqual(program.spec.requirements.sampling, {
    vertex: 0,
    fragment: 0,
    sceneColor: 1,
    sceneDepth: 3,
  })
  let colors = 0,
    depths = 0
  const material = program.create({
    ...context(),
    sceneColor: () => {
      colors++
      return vec4(1)
    },
    sampleSceneDepth: () => {
      depths++
      return float(0.4)
    },
  })
  material.dispose()
  assert.equal(colors, 1)
  assert.equal(depths, 3)
  const center = createCompositionProgram({
    ...base,
    nodes: { here: { scene: 'depth' } },
    layers: [{ ...base.layers[0], mask: { node: 'here' } }],
  })
  center.create({ ...context(), sceneDepth: float(0.5) }).dispose()
  const offset = createCompositionProgram({
    ...base,
    nodes: { here: { scene: 'depth', uv: [0.25, 0.25] } },
    layers: [{ ...base.layers[0], mask: { node: 'here' } }],
  })
  assert.throws(() => offset.create({ ...context(), sceneDepth: float(0.5) }), {
    path: '/context/sampleSceneDepth',
  })
})

test('scene sampling includes projected depth once and counts each distinct texture lookup', () => {
  const screen = inspect({
    ...base,
    domain: 'screen',
    surfaces: { base: { color: { input: 'position' }, opacity: { input: 'sceneDepth' } } },
  })
  assert.equal(screen.spec.requirements.sampling?.sceneDepth, 1)
  assert.equal(inspect({ ...base, domain: 'screen' }).spec.requirements.sampling?.sceneDepth, 0)
  assert.equal(inspect({ ...base, domain: 'decal' }).spec.requirements.sampling?.sceneDepth, 1)
  const extra = inspect({
    ...graph,
    nodes: { ...graph.nodes, extra: { sample: 'height', uv: [0, 0] } },
    layers: [{ ...graph.layers[0], mask: { node: 'extra', channels: 'r' } }],
  })
  assert.deepEqual(extra.expressions.fragment.textures, { height: 2 })
  assert.deepEqual(extra.spec.requirements.sampling, { vertex: 1, fragment: 2, sceneColor: 1, sceneDepth: 2 })
})

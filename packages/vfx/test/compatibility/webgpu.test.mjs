import test from 'node:test'
import assert from 'node:assert/strict'
import {
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  MeshBasicNodeMaterial,
  PlaneGeometry,
} from 'three/webgpu'
import { float, vec4 } from 'three/tsl'
import { compileEffect, materialOutputs, materialRenderState } from '../../src/index.ts'
import { createMaterialPool } from '@threert/vfx/webgpu/runtime'
import { createProgramResources, createRenderer } from '@threert/vfx/webgpu'
import { definition } from '../bindings/fixture.ts'
import { definition as beam } from '../spline/fixture.ts'
import { trailDefinition } from '../spline/program.ts'

const sprite = { shape: { kind: 'sprite' }, material: 'Plain' }
const mesh = { shape: { kind: 'mesh', mesh: 'Panel' }, material: 'Surface' }
function factory(id, requirements = {}, capture = () => {}) {
  return {
    spec: {
      id,
      family: 'Probe',
      variant: id,
      parameters: {},
      ports: [],
      requirements: { outputs: materialOutputs, semantics: [], attributes: ['position'], ...requirements },
      render: materialRenderState({ queue: 2345 }),
    },
    create(ctx) {
      capture(ctx)
      const mat = new MeshBasicNodeMaterial()
      mat.fragmentNode = vec4(1)
      return mat
    },
  }
}

test('registration requires a vertex callback for every writable vertex or both-stage port', async () => {
  const program = factory('Lift', {}, () => assert.fail('registration must not evaluate the material'))
  const lift = { type: 'float', unit: 'm', animatable: true, default: 0, stage: 'vertex', mode: 'absolute' }
  program.spec.parameters = { lift }
  program.spec.ports = ['lift']
  for (const stage of ['vertex', 'both']) {
    lift.stage = stage
    assert.throws(() => createProgramResources([factory('Other'), program]), {
      pointer: '/programs/1/vertex',
      expected: /Lift.*vertex.*lift/,
    })
    await assert.rejects(createMaterialPool(null, { program, capacity: 8 }), {
      pointer: '/programs/0/vertex',
    })
    createProgramResources([{ ...program, vertex: ctx => ctx.position }]).dispose()
  }
  lift.stage = 'fragment'
  createProgramResources([program]).dispose()
  lift.stage = 'vertex'
  lift.animatable = false
  program.spec.ports = []
  createProgramResources([program]).dispose()
})

test('renderer checks all borrowed mesh streams before running the first factory', t => {
  const panel = new PlaneGeometry()
  let created = 0
  const capture = () => created++
  const assets = createProgramResources(
    [factory('Plain', {}, capture), factory('Surface', { semantics: ['meshUV', 'worldNormal'] }, capture)],
    new Map([['Panel', panel]]),
  )
  t.after(() => {
    assets.dispose()
    panel.dispose()
  })
  const source = definition(1, sprite, { detail: mesh })
  const effect = compileEffect(source, assets.resources)
  const setup = () => createRenderer(assets, [effect])
  const reject = expected => {
    assert.throws(setup, { pointer: '/layers/unit/settings/outputs/detail/material', expected })
    assert.equal(created, 0)
  }
  for (const key of ['normal', 'uv']) {
    const a = panel.getAttribute(key)
    panel.deleteAttribute(key)
    reject(new RegExp(key))
    panel.setAttribute(key, new Float32BufferAttribute([0, 0, 0], 3))
    reject(new RegExp(key))
    panel.setAttribute(key, a)
  }
  const normal = panel.getAttribute('normal')
  normal.setXYZ(0, 0, 0, 0)
  reject(/invalid normal/)
  normal.setXYZ(0, 0, 0, 1)
  const uv = panel.getAttribute('uv')
  panel.setAttribute('uv', new InstancedBufferAttribute(new Float32Array(8), 2))
  reject(/uv/)
  panel.setAttribute('uv', uv)
  uv.setX(0, NaN)
  reject(/invalid uv/)
  uv.setX(0, 0)
  const indices = panel.getIndex()
  panel.setIndex(null)
  reject(/indexed triangles/)
  panel.setIndex([0, 1, 20])
  reject(/indexed triangles/)
  panel.setIndex(indices)
  const data = new InterleavedBuffer(new Float32Array([1, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1]), 3)
  panel.setAttribute('uv', new InterleavedBufferAttribute(data, 2, 1))
  const fx = setup()
  assert.equal(created, 2)
  const { batch } = [...fx.particles.groups.values()].find(g => g.batch.program.spec.id === 'Surface')
  panel.deleteAttribute('uv')
  data.array.fill(42)
  batch.resize(batch.capacity + 1)
  assert.deepEqual([...batch.mesh.geometry.getAttribute('uv').array], [0, 0, 1, 0, 0, 1, 1, 1])
  assert.throws(setup, { pointer: '/layers/unit/settings/outputs/detail/material', expected: /uv/ })
  fx.dispose()
})

test('a position-only material accepts an indexed mesh without fabricating UVs or normals', t => {
  const panel = new PlaneGeometry()
  panel.deleteAttribute('normal')
  panel.deleteAttribute('uv')
  const assets = createProgramResources([factory('Surface')], new Map([['Panel', panel]]))
  t.after(() => {
    assets.dispose()
    panel.dispose()
  })
  const effect = compileEffect(definition(1, mesh), assets.resources)
  const fx = createRenderer(assets, [effect])
  t.after(() => fx.dispose())
  const [{ batch }] = fx.particles.groups.values()
  assert.equal(batch.mesh.renderOrder, 2345)
  assert(batch.mesh.geometry.hasAttribute('position'))
  assert(!batch.mesh.geometry.hasAttribute('normal'))
  assert(!batch.mesh.geometry.hasAttribute('uv'))
})

test('real beam and trail streams provide world normals and strip UV without using the asset quad', t => {
  const seen = []
  const assets = createProgramResources([
    factory(
      'Strip',
      { outputs: ['trail', 'ribbon'], attributes: ['position', 'uv'], semantics: ['worldNormal', 'stripUV'] },
      ctx => seen.push(ctx),
    ),
  ])
  t.after(() => assets.dispose())
  assets.quad.deleteAttribute('uv')
  const trail = trailDefinition(),
    settings = trail.layers.unit.settings
  delete settings.outputs
  delete settings.output.bindings
  settings.output.material = 'Strip'
  const programs = [trail, beam(undefined, { material: 'Strip' })].map(source =>
    compileEffect(source, assets.resources),
  )
  const fx = createRenderer(assets, programs)
  t.after(() => fx.dispose())
  assert.equal(seen.length, 2)
  assert(seen.every(ctx => ctx.normal.isNode && ctx.uv.isNode))
  for (const pass of [fx.trails, fx.ribbons]) {
    pass.reserve(8)
    const [mesh] = pass.meshes.values()
    assert.equal(mesh.renderOrder, 2345)
    assert.equal(mesh.geometry.getAttribute('uv').itemSize, 2)
    assert(!mesh.geometry.hasAttribute('normal'))
  }
})

test('scene inputs are validated at the consuming output and bound only to declaring variants', t => {
  const seen = []
  const capture = ctx => {
    seen.push(ctx)
    ctx.sceneColor?.(ctx.screenUV)
  }
  const assets = createProgramResources([
    factory('Plain', {}, capture),
    factory(
      'Screen',
      {
        semantics: ['screenUV', 'eyeDepth'],
        sceneColor: true,
        sceneDepth: true,
      },
      capture,
    ),
  ])
  t.after(() => assets.dispose())
  const first = compileEffect(definition(1, sprite), assets.resources)
  const second = compileEffect(beam(undefined, { material: 'Screen' }), assets.resources)
  const setup = options => createRenderer(assets, [first, second], options)
  const pointer = '/layers/beam/settings/material'
  const sceneColor = () => vec4(1)
  assert.throws(() => setup(), { pointer, expected: /sceneColor/ })
  assert.throws(() => setup({ sceneColor, sampleSceneDepth: false }), { pointer, expected: /sceneDepth/ })
  assert.equal(seen.length, 0)
  let samples = 0
  const fx = setup({
    sceneColor,
    sampleSceneDepth() {
      samples++
      return float(3)
    },
  })
  assert.equal(samples, 1)
  assert.equal(seen.length, 2)
  for (const key of ['screenUV', 'sceneColor', 'sceneDepth', 'sampleSceneDepth'])
    assert.equal(seen[0][key], undefined)
  assert(seen[1].screenUV.isNode && seen[1].sceneDepth.isNode)
  assert(seen[1].sceneColor(seen[1].screenUV).isNode)
  assert(seen[1].sampleSceneDepth(seen[1].screenUV).isNode)
  assert.equal(samples, 2)
  fx.dispose()
  const builtin = setup({ sceneColor })
  assert(seen.at(-1).sceneDepth.isNode)
  builtin.dispose()
  assert.throws(() => setup({ sceneColor, sampleSceneDepth: () => undefined }), {
    pointer: '/materials/Screen/requirements/sceneDepth',
    expected: /TSL node/,
  })
  assert.throws(() => setup({ sceneColor, sampleSceneDepth: () => vec4(0) }), {
    pointer: '/materials/Screen/requirements/sceneDepth',
    expected: /float node/,
  })
  assert.throws(() => setup({ sceneColor: () => float(1) }), {
    pointer: '/materials/Screen/requirements/sceneColor',
    expected: /vec4 node/,
  })
})

test('resident pools reject incompatible sprite contracts before accessing a GPU device', async () => {
  for (const [requirements, options, expected] of [
    [{ outputs: ['mesh'] }, {}, /sprite/],
    [{ semantics: ['stripUV'] }, {}, /stripUV/],
    [{ attributes: ['tangent'] }, {}, /tangent/],
    [{ sceneColor: true }, {}, /sceneColor/],
    [{ sceneDepth: true }, { sampleSceneDepth: 0 }, /sceneDepth/],
  ]) {
    const program = factory('Pool', requirements, () => assert.fail('unexpected factory call'))
    await assert.rejects(createMaterialPool(null, { program, capacity: 8, ...options }), {
      pointer: '/pool/program',
      expected,
    })
  }
  const program = factory('Pool', { semantics: ['spriteUV', 'worldNormal'], sceneDepth: true })
  await assert.rejects(createMaterialPool(null, { program, capacity: 8, bindings: { missing: 1 } }), {
    pointer: '/pool/bindings/missing',
  })
})

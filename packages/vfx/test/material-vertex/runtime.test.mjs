import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as T from 'three/webgpu'
import { float, vec2, vec3, vec4, varying } from 'three/tsl'
import {
  createCompositionProgram,
  createCompositionMeshMaterial,
  MaterialProgramCache,
} from '@threert/materials/programs'
import { createProgramResources } from '../../src/webgpu/program.ts'
import { geometry } from './geometry.ts'

const document = JSON.parse(readFileSync(new URL('Sail.library.json', import.meta.url), 'utf8'))
const source = document.materials.Sail.source
const program = createCompositionProgram(source, { id: 'Sail' })
const context = () => ({
  inputs: {},
  uv: vec2(0),
  position: vec3(0),
  normal: vec3(0, 0, 1),
  view: vec3(0, 0, 1),
  time: float(0),
  depth: float(2),
  tint: vec4(1),
  streams: { 'bend-axis': vec3(1, 0, 0), color: vec4(1), panel: float(0.25) },
  meshDirection: n => n,
  varyings: {},
})
const fragment = ctx => ({ ...ctx, streams: { weight: float(0.5) } })

test('vertex output validation runs before writes and supports a corrected retry', () => {
  const ctx = context()
  assert.throws(() => program.vertex({ ...ctx, streams: { ...ctx.streams, color: vec3(0) } }), {
    code: 'INVALID_NODE',
    path: '/context/streams/color',
  })
  assert.throws(() => program.vertex({ ...ctx, varyings: Object.freeze({}) }), { code: 'INVALID_VARYINGS' })
  assert.throws(() => program.vertex({ ...ctx, meshDirection: undefined }), {
    code: 'MISSING_MESH_DIRECTION',
  })
  assert.throws(() => program.vertex({ ...ctx, meshDirection: () => vec2(1) }), { code: 'INVALID_NODE' })
  assert.deepEqual(ctx.varyings, {})
  assert(program.vertex(ctx).isNode)
  assert.deepEqual(Object.keys(ctx.varyings).sort(), ['coverage', 'panel-id', 'pigment'])
  assert.equal(ctx.varyings.coverage.interpolationType, 'linear')
  assert.equal(ctx.varyings.pigment.interpolationType, 'perspective')
  assert.equal(ctx.varyings['panel-id'].interpolationType, 'flat')
  assert.throws(() => program.vertex(ctx), { code: 'DUPLICATE_VARYING' })
  assert.throws(() => program.create(ctx), { code: 'INVALID_NODE', path: '/context/streams/weight' })
  program.create(fragment(ctx)).dispose()
})

test('cached fragment bindings reject fabricated, mixed and stale interpolation data', () => {
  const x = context(),
    y = context()
  program.vertex(x)
  program.vertex(y)
  const ctx = fragment(x),
    cache = new MaterialProgramCache()
  const a = cache.acquire(program, ctx),
    b = cache.acquire(program, ctx)
  const another = cache.acquire(program, { ...ctx, varyings: y.varyings })
  assert.equal(a.material === b.material, true)
  assert.equal(a.material === another.material, false)
  for (const coverage of [undefined, varying(float(1)).setInterpolation('linear'), y.varyings.coverage]) {
    assert.throws(() => cache.acquire(program, { ...ctx, varyings: { ...ctx.varyings, coverage } }), {
      code: 'INVALID_VARYING',
      path: coverage === y.varyings.coverage ? '/context/varyings/panel-id' : '/context/varyings/coverage',
    })
  }
  const altered = structuredClone(source)
  altered.parameters.gain.default = 0.9
  const other = createCompositionProgram(altered, { id: 'Sail' })
  assert.equal(other.spec.variant, program.spec.variant)
  assert.throws(() => other.create(ctx), { code: 'INVALID_VARYING' })
  altered.vertex.displacement.limit = 0.1
  assert.throws(() => createCompositionProgram(altered).create(ctx), { code: 'INVALID_VARYING' })
  ctx.varyings.coverage.setInterpolation('linear', 'centroid')
  assert.throws(() => cache.acquire(program, ctx), { code: 'INVALID_VARYING' })
  ctx.varyings.coverage.setInterpolation('perspective')
  assert.throws(() => cache.acquire(program, ctx), { code: 'INVALID_VARYING' })
  assert.deepEqual(cache.stats, { entries: 2, references: 3, hits: 1, misses: 2, disposed: false })
  a.release()
  b.release()
  another.release()
  cache.dispose()
  assert.equal(cache.stats.entries, 0)
})

test('native mesh adapter and VFX resource view preserve borrowed attributes and ownership', () => {
  const g = geometry()
  let disposed = 0
  g.addEventListener('dispose', () => disposed++)
  const attributes = { ...g.attributes }
  const m = createCompositionMeshMaterial(program, g)
  const assets = createProgramResources([program], new Map([['CanvasMesh', g]]))
  assert(m.positionNode?.isNode && m.colorNode?.isNode)
  assert.equal(assets.programs.get('Sail').spec.requirements.customVaryings, 3)
  assert.equal(assets.programs.get('Sail').spec.render.displacement, 0.25)
  assets.dispose()
  m.dispose()
  assert.equal(disposed, 0)
  assert.deepEqual(Object.keys(g.attributes), Object.keys(attributes))
  for (const [key, a] of Object.entries(attributes)) assert(g.getAttribute(key) === a)
  assert(g.getAttribute('color').normalized)
  assert(g.getAttribute('panel').data === g.getAttribute('weight').data)
  assert.throws(() => createCompositionMeshMaterial(program, g, { extraneous: 0 }), { code: 'UNKNOWN_FIELD' })
  assert.throws(() => createCompositionMeshMaterial(program, g, { inputs: { gain: vec4(1) } }), {
    code: 'INVALID_NODE',
  })
  assert.throws(() => createCompositionMeshMaterial(program, null), { code: 'INVALID_GEOMETRY' })
  g.deleteAttribute('color')
  assert.throws(() => createCompositionMeshMaterial(program, g), {
    code: 'MISSING_ATTRIBUTE',
    path: '/geometry/attributes/color',
  })
  for (const attribute of [
    new T.Float32BufferAttribute(new Float32Array(12), 3),
    new T.Float32BufferAttribute(new Float32Array(12), 4),
    new T.InstancedBufferAttribute(new Float32Array(16), 4),
  ]) {
    g.setAttribute('color', attribute)
    assert.throws(() => createCompositionMeshMaterial(program, g), { code: 'INVALID_ATTRIBUTE' })
  }
  g.dispose()
  assert.equal(disposed, 1)
})

test('invalid native layouts, bad indices, non-finite data and degenerate normals fail before drawing', () => {
  for (const [edit, path] of [
    [g => g.setIndex([0, 1, 4]), '/geometry/index'],
    [g => (g.getAttribute('panel').offset = 2), '/geometry/attributes/panel'],
    [g => (g.getAttribute('panel').data.stride = 1), '/geometry/attributes/panel'],
    [g => g.getAttribute('weight').setX(2, NaN), '/geometry/attributes/weight/2'],
    [g => g.getAttribute('position').setY(1, Infinity), '/geometry/attributes/position/1'],
    [
      g => g.setAttribute('weight', new T.Uint8BufferAttribute([0, 0, 0, 0], 1, true)),
      '/geometry/attributes/weight',
    ],
    [
      g => g.setAttribute('weight', new T.BufferAttribute(new Float64Array(4), 1)),
      '/geometry/attributes/weight',
    ],
  ]) {
    const g = geometry()
    edit(g)
    assert.throws(() => createCompositionMeshMaterial(program, g), { path })
    g.dispose()
  }
  const norm = createCompositionProgram({
    format: source.format,
    model: 'unlit',
    vertex: { displacement: { space: 'normal', value: 0.25, limit: 1 } },
    surfaces: { solid: { color: [1, 1, 1] } },
    layers: [{ id: 'base', surface: 'solid' }],
  })
  const g = geometry()
  g.getAttribute('normal').setXYZ(3, 0, 0, 0)
  assert.throws(() => createCompositionMeshMaterial(norm, g), { path: '/geometry/attributes/normal/3' })
  const generic = createCompositionProgram({
    format: source.format,
    model: 'unlit',
    surfaces: { solid: { color: { input: 'normal' } } },
    layers: [{ id: 'base', surface: 'solid' }],
  })
  g.deleteAttribute('normal')
  assert.throws(() => createCompositionMeshMaterial(generic, g), { path: '/geometry/attributes/normal' })
  g.dispose()
})

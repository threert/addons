import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DataTexture, MeshBasicNodeMaterial, MeshPhysicalNodeMaterial } from 'three/webgpu'
import { float, vec2, vec3, vec4 } from 'three/tsl'
import {
  createCompositionProgram,
  createCompositionPreview as preview,
  MaterialProgramCache,
} from '@threert/materials/programs'
import { MaterialTextures } from '@threert/materials'
import { MaterialError } from '@threert/materials/catalog'
import { materialProgramSchema } from '@threert/authoring'
import { assets, physical, source, stages } from './cases.ts'

const context = () => ({
  time: float(0.2),
  inputs: {},
  position: vec3(0),
  normal: vec3(0, 0, 1),
  view: vec3(0, 0, 1),
  depth: float(1),
  uv: vec2(0.1, 0.4),
  tint: vec4(0.6),
})
function failure(run, path) {
  assert.throws(run, error => {
    assert(error instanceof MaterialError, error)
    assert.equal(error.path, path)
    assert(error.hint.length > 0)
    return true
  })
}

test('Only the selected layer reaches lighting. Raw fields and masks stay independent from that layer', () => {
  const original = structuredClone(physical)
  const solo = preview(physical, { layer: 'film' })
  const normal = preview(physical, { layer: 'film', field: 'normal' })
  const mask = preview(physical, { mask: 'film' })
  const program = createCompositionProgram(physical)
  assert.deepEqual(
    solo.layers.map(row => row.id),
    ['film'],
  )
  assert.equal(program.layers.length, 2)
  assert.deepEqual(solo.source, physical)
  assert.deepEqual(physical, original)
  assert(!Object.isFrozen(physical))
  assert(Object.isFrozen(solo.layers[0].fields))
  assert.equal(solo.spec.requirements.lighting, 'lit')
  assert.equal(normal.spec.requirements.lighting, 'unlit')
  assert.equal(mask.spec.requirements.lighting, 'unlit')
  assert.equal(new Set([program, solo, normal, mask].map(p => p.spec.variant)).size, 4)
  for (const [candidate, expected] of [
    [solo, MeshPhysicalNodeMaterial],
    [normal, MeshBasicNodeMaterial],
    [mask, MeshBasicNodeMaterial],
  ]) {
    assert.deepEqual(materialProgramSchema.parse(candidate.spec), candidate.spec)
    const material = candidate.create(context())
    assert(material instanceof expected)
    material.dispose()
  }
})

test('A layer cleared by a later surface regains its own transmission and UV requirements', () => {
  const doc = {
    ...physical,
    surfaces: { base: { transmission: 0.6, anisotropy: 0.3 }, coat: { transmission: 0, anisotropy: 0 } },
    layers: [
      { id: 'glass', surface: 'base' },
      { id: 'top', surface: 'coat' },
    ],
  }
  assert.equal(createCompositionProgram(doc).spec.requirements.lighting, 'lit')
  const solo = preview(doc, { layer: 'glass' })
  assert.equal(solo.spec.requirements.lighting, 'transmission')
  assert(solo.spec.requirements.attributes.includes('uv'))
  assert(solo.spec.render.resources.some(item => item.kind === 'opaque-backdrop'))
  failure(
    () => preview(doc, { layer: 'glass' }, { attributes: ['normal', 'position'] }),
    '/geometry/attributes',
  )
  const field = preview(doc, { layer: 'glass', field: 'transmission' })
  assert.equal(field.spec.requirements.lighting, 'unlit')
  assert.equal(field.spec.render.resources.length, 0)
})

test('Shared asset errors and unused invalid branches keep their original JSON pointers', () => {
  const options = { assets }
  const bad = structuredClone(source)
  bad.nodes.ink.b = [1, 2]
  failure(() => preview(bad, { node: 'coord' }, options), '/nodes/ink/b')
  bad.nodes.ink = source.nodes.ink
  bad.nodes.dead = { op: 'floor', a: 0.4 }
  failure(() => preview(bad, { node: 'dead' }, options), '/nodes/dead')
  const broken = structuredClone(assets)
  broken.Edge.nodes.boost.a = { arg: 'unknown' }
  failure(() => preview(source, { layer: 'base' }, { assets: broken }), '/assets/Edge/nodes/boost/a/arg')
  const absent = structuredClone(assets)
  absent.Stamp.imports.inner.asset = 'Missing'
  failure(() => preview(source, { mask: 'print' }, { assets: absent }), '/assets/Stamp/imports/inner/asset')
  failure(() => preview(source, { node: 'ink' }), '/imports/badge/asset')
  failure(() => preview(source, { layer: 'base' }, options), '/textures/image/resource')
})

test('Reject ambiguous selectors, missing fields, invalid stages and non-representable ranges', () => {
  for (const [target, field] of [
    [{ node: 'absent' }, 'node'],
    [{ node: 'sample', mask: 'base' }, 'mask'],
    [{ node: 'sample', stage: 'vertex' }, 'stage'],
    [{ node: 'amount', channels: 'x' }, 'channels'],
    [{ node: 'coord', channels: 'z' }, 'channels'],
    [{ node: 'sample', range: [0, 0] }, 'range'],
    [{ node: 'sample', range: [1, 1 + 1e-10] }, 'range'],
    [{ node: 'sample', range: [0.9, 0.1] }, 'range'],
    [{ node: 'sample', range: [-3e38, 3e38] }, 'range'],
    [{ node: 'sample', range: [0, Infinity] }, 'range/1'],
    [{ node: 'sample', range: [0, 1, 2] }, 'range'],
    [{ layer: 'print', field: 'emissive' }, 'field'],
    [{ layer: 'print', range: [0, 1] }, 'range'],
    [{ mask: 'print', field: 'color' }, 'field'],
    [{ mask: 'missing' }, 'mask'],
    [{ layer: 'marking' }, 'layer'],
  ])
    failure(() => preview(source, target, { assets }), '/preview/' + field)
  let calls = 0
  failure(
    () =>
      preview(
        source,
        {
          get node() {
            calls++
            return 'amount'
          },
        },
        { assets },
      ),
    '/preview/node',
  )
  assert.equal(calls, 0)
  failure(
    () => preview(stages, { node: 'curve' }, { render: { colorWrite: false } }),
    '/options/render/colorWrite',
  )
})

test('Vertex-only and shared node outputs are interpolated without changing authored varyings', () => {
  const original = createCompositionProgram(stages)
  const fragment = preview(stages, { node: 'curve' })
  const vertex = preview(stages, { node: 'curve', stage: 'vertex' })
  const only = preview(stages, { node: 'lift', range: [-0.5, 0.5] })
  assert.equal(original.spec.requirements.customVaryings, 1)
  assert.equal(fragment.spec.requirements.customVaryings, 1)
  assert.equal(vertex.spec.requirements.customVaryings, 2)
  assert.equal(only.spec.requirements.customVaryings, 2)
  assert.notEqual(vertex.spec.variant, fragment.spec.variant)
  failure(() => preview(stages, { node: 'lift', stage: 'fragment' }), '/preview/stage')
  const draw = { ...context(), varyings: {} }
  vertex.vertex(draw)
  const material = vertex.create(draw)
  failure(() => original.create(draw), '/context/varyings/original')
  material.dispose()
})

test('Cache keys distinguish projected lanes and ranges, while disposal returns all borrowed bindings', () => {
  const image = new DataTexture(),
    table = new MaterialTextures({ Swatch: image })
  let disposed = 0
  image.addEventListener('dispose', () => disposed++)
  const cache = new MaterialProgramCache(),
    ctx = context()
  const program = createCompositionProgram(source, { assets }, table)
  const select = target => preview(source, target, { assets }, table)
  const selected = select({ node: 'sample', channels: 'a' })
  const first = cache.acquire(program, ctx)
  const alpha = cache.acquire(selected, ctx)
  const same = cache.acquire(select({ node: 'sample', channels: 'w' }), ctx)
  const color = cache.acquire(select({ node: 'sample', channels: 'r' }), ctx)
  const scale = cache.acquire(select({ node: 'sample', channels: 'a', range: [0, 2] }), ctx)
  assert.equal(alpha.material, same.material)
  assert.equal(new Set([first, alpha, color, scale].map(item => item.material)).size, 4)
  assert.equal(table.stats.references, 4)
  assert.deepEqual(selected.dependencies, ['Edge', 'Ink', 'Stamp'])
  assert.deepEqual(selected.source, source)
  failure(() => cache.acquire(selected, { ...ctx, inputs: { drive: vec3(0) } }), '/inputs/drive')
  assert.equal(table.stats.references, 4)
  alpha.release()
  same.release()
  color.release()
  scale.release()
  assert.equal(table.stats.references, 1)
  first.release()
  first.release()
  cache.dispose()
  table.dispose()
  assert.equal(table.stats.references, 0)
  assert.equal(disposed, 0)
  image.dispose()
})

test('A sampler failure after texture acquisition unwinds the new preview lease', () => {
  const image = new DataTexture(),
    table = new MaterialTextures({ Swatch: image })
  const doc = structuredClone(source)
  doc.nodes.scene = { scene: 'color', uv: { input: 'uv' } }
  doc.surfaces.ground.color = { node: 'scene', channels: 'rgb' }
  const program = preview(doc, { node: 'sample' }, { assets }, table)
  failure(() => program.create({ ...context(), sceneColor: () => float(0) }), '/context/sceneColor')
  assert.equal(table.stats.references, 0)
  const material = program.create({ ...context(), sceneColor: () => vec4(1) })
  assert.equal(table.stats.references, 1)
  material.dispose()
  material.dispose()
  assert.equal(table.stats.references, 0)
  table.dispose()
  image.dispose()
})

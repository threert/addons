import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  librarySchema,
  materialCompositionSchema,
  materialAssetSchema,
  materialProgramSchema,
} from '@threert/authoring'
import { link } from '@threert/authoring/link'
import {
  COMPOSITION_FORMAT,
  COMPOSITION_ASSET_FORMAT,
  inspectCompositionProgram as inspect,
  validateCompositionAssets,
} from '@threert/materials/authoring'
import { materialCompatibility, snapshotSpec } from '../../src/index.ts'

const library = JSON.parse(readFileSync(new URL('Foliage.library.json', import.meta.url), 'utf8'))
const resources = { materials: new Map(), meshes: new Set(['BentLeaf']) }
const source = fields => ({
  format: COMPOSITION_FORMAT,
  model: 'physical',
  surfaces: { skin: fields },
  layers: [{ id: 'shell', surface: 'skin' }],
})

test('Saved leaf links a reusable thin layer and four live ports without adding a scene copy', () => {
  const parsed = librarySchema.parse(library)
  assert.deepEqual(parsed, library)
  const { plans } = link(parsed, resources)
  const plan = plans.get('Leaf')
  const { spec } = plan
  assert.deepEqual(materialProgramSchema.parse(spec), spec)
  assert.deepEqual(snapshotSpec(spec), spec)
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan)
  assert.deepEqual(plan.dependencies, ['ThinSheet'])
  assert(materialCompatibility(spec, { output: 'mesh', attributes: ['position', 'normal', 'uv'] }).ok)
  assert.equal(spec.render.side, 'double')
  assert.equal(spec.render.blend, 'opaque')
  assert(spec.render.depthWrite)
  assert.equal(spec.requirements.lighting, 'lit')
  assert.equal(spec.requirements.sceneColor, undefined)
  assert.deepEqual(spec.render.resources, [])
  const ports = Object.entries(spec.parameters)
  assert(ports.every(([, p]) => p.animatable && p.stage === 'fragment'))
  assert.deepEqual(Object.fromEntries(ports.map(([k, p]) => [k, p.unit])), {
    amount: 'ratio',
    filter: 'linear-srgb',
    mask: 'ratio',
    mm: 'mm',
  })
  const changed = structuredClone(library)
  changed.materials.Leaf.source.parameters.mm.default = 1.6
  assert.equal(link(changed, resources).plans.get('Leaf').spec.variant, spec.variant)
})

test('A constant thin sheet needs only normals. Refraction retains its independent backdrop contract', () => {
  const thin = { thinTransmission: 0.8, thinMask: 0.75, thinThickness: 0.42, thinColor: [1, 0.3, 0.08] }
  const { spec } = inspect(source(thin))
  assert.deepEqual(spec.requirements.attributes, ['position', 'normal'])
  assert.deepEqual(spec.render.resources, [])
  const both = inspect(source({ ...thin, transmission: 0.37, thickness: 0.3, attenuationDistance: 0.9 })).spec
  assert.equal(both.requirements.lighting, 'transmission')
  assert.deepEqual(
    both.render.resources.map(r => [r.kind, r.owner]),
    [['opaque-backdrop', 'renderer']],
  )
  assert.notEqual(both.variant, spec.variant)
  const changed = inspect(source({ ...thin, thinMask: 0.2 })).spec
  assert.notEqual(changed.variant, spec.variant)
})

test('Check bounds, physical-only use and RGB widths on both documents and saved layer assets', () => {
  for (const [key, value, component = ''] of [
    ['thinTransmission', -0.01],
    ['thinTransmission', 1.01],
    ['thinMask', -1],
    ['thinMask', 2],
    ['thinThickness', -0.4],
    ['thinThickness', 1_000_001],
    ['thinColor', [-1, 0, 0], '/0'],
    ['thinColor', [0.1, 0.5, 1.1], '/2'],
    ['thinColor', [1, 0.8]],
    ['thinColor', 1],
    ['thinThickness', [1, 2, 3]],
  ]) {
    const fields = { [key]: value },
      s = source(fields)
    const a = { format: COMPOSITION_ASSET_FORMAT, kind: 'layer', inputs: {}, nodes: {}, output: fields }
    assert.throws(() => inspect(s), { path: '/surfaces/skin/' + key + component })
    assert.throws(() => validateCompositionAssets({ Paper: a }), {
      path: '/assets/Paper/output/' + key + component,
    })
    assert(!materialCompositionSchema.safeParse(s).success)
    assert(!materialAssetSchema.safeParse(a).success)
    assert.throws(() => inspect({ ...s, model: 'unlit' }), { path: '/surfaces/skin/' + key })
  }
  const s = source({ thinTransmission: 1, thinMask: 0, thinColor: [0, 0.2, 1], thinThickness: 0 })
  assert.deepEqual(materialCompositionSchema.parse(s), s)
})

test('Trace wrong units through layer imports, and separate transmittance from packed data', () => {
  for (const [name, field, unit] of [
    ['mm', 'thinThickness', 'localUnits'],
    ['amount', 'thinTransmission', 'mm'],
    ['mask', 'thinMask', 'worldUnits'],
  ]) {
    const copy = structuredClone(library)
    const s = copy.materials.Leaf.source
    s.parameters[name].unit = unit
    assert.throws(() => inspect(s, { assets: copy.materialAssets }), {
      path: '/assets/ThinSheet/output/' + field,
    })
    assert(!librarySchema.safeParse(copy).success)
  }
  const sampled = (field, channels, colorSpace) => ({
    ...source({ [field]: { node: 'packed', channels } }),
    textures: { img: { type: 'texture2d', colorSpace, stage: 'fragment', resource: 'Leaf' } },
    nodes: { packed: { sample: 'img', uv: { input: 'uv' } } },
  })
  for (const [field, ch] of [
    ['thinTransmission', 'r'],
    ['thinMask', 'g'],
    ['thinThickness', 'b'],
  ]) {
    assert.throws(() => inspect(sampled(field, ch, 'srgb')), { path: '/surfaces/skin/' + field })
    assert.doesNotThrow(() => inspect(sampled(field, ch, 'none')))
    assert.doesNotThrow(() => inspect(sampled(field, 'a', 'srgb')))
  }
  assert.throws(() => inspect(sampled('thinColor', 'rgb', 'none')), { path: '/surfaces/skin/thinColor' })
  for (const space of ['linear-srgb', 'srgb'])
    assert.doesNotThrow(() => inspect(sampled('thinColor', 'rgb', space)))
})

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

const library = JSON.parse(readFileSync(new URL('Arsenal.library.json', import.meta.url), 'utf8'))
const resources = { materials: new Map(), meshes: new Set(['CrystalShield', 'Bearing']) }
const source = (fields, layer = {}) => ({
  format: COMPOSITION_FORMAT,
  model: 'physical',
  surfaces: { body: fields },
  layers: [{ id: 'shell', surface: 'body', ...layer }],
})
const parameter = (unit = 'ratio') => ({ type: 'float', unit, min: 0, max: 2, default: 0 })
const asset = output => ({ format: COMPOSITION_ASSET_FORMAT, kind: 'layer', output, inputs: {}, nodes: {} })

test('A reusable crystal layer and brushed metal link to typed, serializable VFX programs', () => {
  const parsed = librarySchema.parse(library)
  assert.deepEqual(parsed, library)
  const { plans } = link(parsed, resources)
  const ward = plans.get('PrismWard'),
    disc = plans.get('BrushedSteel')
  for (const plan of [ward, disc]) {
    const { spec } = plan
    assert.deepEqual(materialProgramSchema.parse(spec), spec)
    assert.deepEqual(snapshotSpec(spec), spec)
    assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan)
    assert.equal(
      materialCompatibility(spec, { output: 'mesh', attributes: ['position', 'normal', 'uv'] }).ok,
      true,
    )
    for (const output of ['trail', 'ribbon']) assert(!materialCompatibility(spec, { output }).ok)
    assert(Object.values(spec.parameters).every(p => p.animatable && p.stage === 'fragment'))
  }
  assert.deepEqual(ward.dependencies, ['CrystalVolume'])
  assert.equal(ward.spec.parameters.thickness.unit, 'localUnits')
  assert.equal(ward.spec.parameters.attenuationDistance.unit, 'worldUnits')
  assert.equal(ward.spec.parameters.attenuationColor.unit, 'linear-srgb')
  assert.equal(ward.spec.requirements.lighting, 'transmission')
  assert.equal(ward.spec.requirements.sceneColor, undefined)
  assert.equal(ward.spec.render.blend, 'opaque')
  assert.deepEqual(
    ward.spec.render.resources.map(r => [r.kind, r.owner]),
    [['opaque-backdrop', 'renderer']],
  )
  assert.equal(disc.spec.parameters.anisotropyRotation.unit, 'radians')
  assert.equal(disc.spec.requirements.lighting, 'lit')
  assert.deepEqual(disc.spec.render.resources, [])
  const edited = structuredClone(library)
  edited.materials.PrismWard.source.parameters.thickness.default = 0.92
  assert.equal(link(edited, resources).plans.get('PrismWard').spec.variant, ward.spec.variant)
})

test('Active transmission and anisotropy alone require a backdrop and UV derivatives', () => {
  const both = { transmission: 0.73, anisotropy: 0.54 }
  const dormant = source({
    thickness: 1.4,
    dispersion: 0.6,
    attenuationColor: [1, 0, 0.5],
    attenuationDistance: 2,
    anisotropyRotation: -22,
  })
  const disabled = source(both)
  disabled.surfaces.zero = { transmission: 0, anisotropy: 0 }
  disabled.layers.push({ id: 'reset', surface: 'zero' })
  for (const s of [dormant, disabled, source(both, { mask: 0 }), source(both, { strength: 0 })]) {
    const { spec } = inspect(s)
    assert.equal(spec.requirements.lighting, 'lit')
    assert(!spec.requirements.attributes.includes('uv'))
    assert.deepEqual(spec.render.resources, [])
  }
  const active = source({ transmission: { param: 'live' }, anisotropy: { param: 'live' } })
  active.parameters = { live: parameter() }
  const { spec } = inspect(active)
  assert.equal(spec.requirements.lighting, 'transmission')
  assert.deepEqual(spec.requirements.attributes, ['position', 'uv', 'normal'])
  assert(!materialCompatibility(spec, { output: 'mesh', attributes: ['position', 'normal'] }).ok)
  assert.throws(() => inspect(active, { attributes: ['position', 'normal'] }), {
    path: '/geometry/attributes',
  })
  assert.doesNotThrow(() => inspect(source({ transmission: 1 }), { attributes: ['position', 'normal'] }))
})

test('Range, width and physical-only checks hold for direct graphs and lexical assets', () => {
  for (const [field, value, suffix = ''] of [
    ['transmission', 1.1],
    ['thickness', -0.01],
    ['thickness', 1000001],
    ['attenuationColor', [1, -0.1, 0], '/1'],
    ['attenuationColor', [0.1, 0.2, 1.1], '/2'],
    ['attenuationColor', [0.1, 0.2]],
    ['attenuationDistance', -0.1],
    ['ior', 0.99],
    ['ior', 2.51],
    ['dispersion', 1.1],
    ['anisotropy', -0.6],
    ['anisotropyRotation', [0, 1]],
  ]) {
    const fields = { [field]: value },
      s = source(fields),
      a = asset(fields)
    const path = '/surfaces/body/' + field + suffix
    assert.throws(() => inspect(s), { path })
    assert.throws(() => validateCompositionAssets({ Layer: a }), {
      path: '/assets/Layer/output/' + field + suffix,
    })
    assert(!materialCompositionSchema.safeParse(s).success)
    assert(!materialAssetSchema.safeParse(a).success)
    const imports = { crystal: { kind: 'layer', asset: 'Film' } }
    assert(!materialCompositionSchema.safeParse({ ...s, imports }).success)
    assert(!materialAssetSchema.safeParse({ ...a, imports }).success)
    const unlit = { ...s, model: 'unlit' }
    assert.throws(() => inspect(unlit), { path: '/surfaces/body/' + field })
  }
  const inputs = {
    transmission: 1,
    thickness: 0,
    attenuationColor: [0, 0, 0],
    attenuationDistance: 0,
    ior: 1,
    dispersion: 0,
    anisotropy: 1,
    anisotropyRotation: -Math.PI * 4,
  }
  assert.deepEqual(materialCompositionSchema.parse(source(inputs)), source(inputs))
})

test('Reject mistaken units and gamma-encoded data before building TSL, even across imports', () => {
  for (const [field, unit] of [
    ['thickness', 'worldUnits'],
    ['attenuationDistance', 'localUnits'],
    ['ior', 'degrees'],
    ['anisotropyRotation', 'degrees'],
    ['transmission', 'mm'],
    ['dispersion', 'm'],
  ]) {
    const s = source({ [field]: { param: 'knob' } })
    s.parameters = { knob: parameter(unit) }
    assert.throws(() => inspect(s), { path: '/surfaces/body/' + field })
    assert(!materialCompositionSchema.safeParse(s).success)
  }
  const wrong = structuredClone(library)
  wrong.materials.PrismWard.source.parameters.thickness.unit = 'worldUnits'
  assert.throws(() => inspect(wrong.materials.PrismWard.source, { assets: wrong.materialAssets }), {
    path: '/assets/CrystalVolume/output/thickness',
  })
  assert(!librarySchema.safeParse(wrong).success)
  const sample = (field, channels, colorSpace) => ({
    ...source({ [field]: { node: 'packed', channels } }),
    textures: { map: { type: 'texture2d', stage: 'fragment', colorSpace, resource: 'Image' } },
    nodes: { packed: { sample: 'map', uv: { input: 'uv' } } },
  })
  for (const [field, channel] of [
    ['transmission', 'r'],
    ['thickness', 'g'],
    ['anisotropy', 'b'],
  ]) {
    assert.throws(() => inspect(sample(field, channel, 'srgb')), { path: '/surfaces/body/' + field })
    assert.doesNotThrow(() => inspect(sample(field, channel, 'none')))
    assert.doesNotThrow(() => inspect(sample(field, 'a', 'srgb')))
  }
  assert.throws(() => inspect(sample('attenuationColor', 'rgb', 'none')), {
    path: '/surfaces/body/attenuationColor',
  })
  for (const space of ['linear-srgb', 'srgb'])
    assert.doesNotThrow(() => inspect(sample('attenuationColor', 'rgb', space)))
})

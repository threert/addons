import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { inspectBsdfProgram as inspect } from '@threert/materials/authoring'

const doc = JSON.parse(readFileSync(new URL('Crystal.library.json', import.meta.url), 'utf8'))
const source = doc.materials.Crystal.source
const smooth = { color: [0.93, 0.97, 1], metalness: 0, roughness: 0.16 }
const volume = {
  transmission: 0.92,
  thickness: 0.35,
  attenuationColor: [0.25, 0.51, 0.9],
  attenuationDistance: 0.72,
  dispersion: 0.25,
}
const base = (fields, layers = []) => ({ format: source.format, base: { ...smooth, ...fields }, layers })
const mix = { kind: 'mix', coverage: 1, id: 'metal', surface: { ...smooth, metalness: 1 } }
const ratio = value => ({ type: 'float', unit: 'ratio', min: 0, max: 1, default: value })

test('One glass path survives every reflective budget with both mask channels and every port', () => {
  const variants = new Set()
  for (const maxLobes of [3, 2, 1]) {
    const raw = structuredClone(source)
    const plan = inspect(raw, { maxLobes })
    const { spec } = plan
    assert.equal(plan.lobeCount, maxLobes)
    assert.equal(plan.baseId, 'base')
    assert.deepEqual([...plan.merged, ...plan.layers], source.layers)
    assert.equal(plan.merged.length, 3 - maxLobes)
    assert.equal(plan.layers.length, maxLobes - 1)
    assert.deepEqual(plan.skipped, [])
    assert.deepEqual(spec.textures, source.textures)
    assert.deepEqual(spec.ports, Object.keys(source.parameters).sort())
    for (const [key, value] of Object.entries(source.parameters)) {
      assert.deepEqual(spec.parameters[key].default, value.default)
      assert.equal(spec.parameters[key].unit, value.unit ?? 'linear-srgb')
      assert(spec.parameters[key].animatable)
    }
    assert.equal(spec.requirements.lighting, 'transmission')
    assert.equal(spec.requirements.sceneColor, undefined)
    assert.deepEqual(spec.requirements.attributes, ['position', 'normal', 'uv'])
    assert.deepEqual(spec.requirements.semantics, ['tint', 'worldNormal', 'worldPosition', 'viewDirection'])
    assert.deepEqual(
      spec.render.resources.map(v => [v.kind, v.owner]),
      [['opaque-backdrop', 'renderer']],
    )
    assert.equal(spec.render.blend, 'opaque')
    assert.equal(spec.render.coverage, 'solid')
    raw.parameters.attenuationColor.default[0] = 1
    raw.base.transmission.param = 'changed'
    assert.deepEqual(plan.source, source)
    assert(Object.isFrozen(plan.base.transmission))
    assert(Object.isFrozen(spec.render.resources[0]))
    assert.deepEqual(inspect({ ...source, maxLobes }, { maxLobes: 8 }).spec, spec)
    variants.add(spec.variant)
  }
  assert.equal(variants.size, 3)
  assert.throws(() => inspect(source, { maxLobes: 1, attributes: ['position', 'normal'] }), {
    path: '/geometry/attributes',
  })
})

test('Literal zero, a pure conductor and a complete opaque mix avoid the background and extra semantics', () => {
  const { transmission, ...dormant } = volume
  const opaque = inspect(base({})).spec
  for (const fields of [{ transmission: 0 }, dormant, { ...dormant, transmission: 0 }]) {
    const plan = inspect(base(fields))
    assert.deepEqual(plan.spec, opaque)
    assert.deepEqual(plan.base, { ...smooth, ...fields })
  }
  assert.deepEqual(inspect(base({ ...volume, metalness: 1 })).spec, inspect(base({ metalness: 1 })).spec)
  const hidden = inspect(base(volume, [mix]))
  assert.deepEqual(hidden.spec, inspect(base(mix.surface)).spec)
  assert.deepEqual(hidden.skipped, [{ id: 'base', reason: 'occluded' }])
  assert.equal(hidden.baseId, 'metal')
  assert.equal(hidden.spec.requirements.lighting, 'lit')
  assert.deepEqual(hidden.spec.render.resources, [])
  assert.equal(inspect(base(volume, [{ ...mix, coverage: 0 }])).spec.requirements.lighting, 'transmission')
  const masked = { ...mix, mask: { texture: 'pattern', channel: 'r' } }
  const live = inspect({ ...base(volume, [masked]), textures: source.textures }, { maxLobes: 1 })
  assert.equal(live.spec.requirements.lighting, 'transmission')
  assert.equal(live.merged[0].mask.channel, 'r')
  assert.equal(inspect(base({ transmission })).spec.requirements.lighting, 'transmission')
  assert.equal(inspect(base({ ...volume, ior: 2.5 })).base.ior, 2.5)
  assert.equal(inspect(base({ ior: 3 })).base.ior, 3)
})

test('Live zero transmission, full coverage and pure metal retain one stable shader variant', () => {
  const dynamic = (through, metal, cover) => ({
    ...base({ ...volume, transmission: { param: 'through' }, metalness: { param: 'metal' } }, [
      { ...mix, coverage: { param: 'cover' } },
    ]),
    parameters: { through: ratio(through), metal: ratio(metal), cover: ratio(cover) },
  })
  for (const maxLobes of [1, 2]) {
    const cold = inspect(dynamic(0, 1, 1), { maxLobes })
    const hot = inspect(dynamic(1, 0, 0), { maxLobes })
    assert.equal(cold.spec.requirements.lighting, 'transmission')
    assert.equal(cold.spec.variant, hot.spec.variant)
    assert.deepEqual(cold.spec.ports, ['cover', 'metal', 'through'])
    assert.deepEqual(cold.spec.render, hot.spec.render)
  }
})

test('Unit, range, shape and single-medium violations are diagnosed before any culling', () => {
  const hidden = base(volume, [mix])
  for (const [key, value, path = key] of [
    ['transmission', -1],
    ['transmission', 1.00001],
    ['thickness', 1e6 + 1],
    ['thickness', -0.0001],
    ['attenuationColor', [1, 1]],
    ['attenuationColor', [1, -1, 1], 'attenuationColor/1'],
    ['attenuationDistance', -1],
    ['attenuationDistance', 1e6 + 1],
    ['dispersion', -0.1],
    ['dispersion', 2],
    ['ior', 0.99],
    ['ior', 2.51],
    ['absorptionPerMm', [0, 0, 0]],
    ['thicknessMm', 1],
  ]) {
    const invalid = { ...hidden, base: { ...hidden.base, [key]: value } }
    assert.throws(() => inspect(invalid, { maxLobes: 1 }), { path: '/base/' + path })
  }
  for (const [key, change] of [
    ['transmission', { min: -0.01 }],
    ['thickness', { unit: 'mm' }],
    ['attenuationDistance', { unit: 'localUnits' }],
    ['attenuationColor', { type: 'vec3', unit: '1/mm', min: 0, max: 1 }],
    ['ior', { max: 3 }],
    ['dispersion', { max: 1.01 }],
  ]) {
    const data = structuredClone(source)
    Object.assign(data.parameters[key], change)
    assert.throws(() => inspect(data), { code: 'INVALID_BSDF', path: '/base/' + key + '/param' })
  }
  for (const key of Object.keys(volume)) {
    for (const i of [0, 1]) {
      const data = structuredClone(source)
      data.layers[i].coverage = 0
      const target = i === 0 ? data.layers[0].surface : data.layers[1]
      target[key] = volume[key]
      const path = (i === 0 ? '/layers/0/surface/' : '/layers/1/') + key
      assert.throws(() => inspect(data, { maxLobes: 1 }), { code: 'INVALID_BSDF', path })
    }
  }
})
test('a single varying carries physical instance size only for nonzero or dynamic volume thickness', () => {
  for (const n of [1, 2, 3]) {
    assert.equal(inspect(source, { maxLobes: n }).spec.requirements.customVaryings, 1)
    assert.equal(inspect(base(volume), { maxLobes: n }).spec.requirements.customVaryings, 1)
  }
  for (const fields of [
    {},
    { transmission: 0.86 },
    { ...volume, thickness: 0 },
    { ...volume, transmission: 0 },
    { ...volume, metalness: 1 },
  ]) {
    assert.equal(inspect(base(fields)).spec.requirements.customVaryings, undefined)
  }
})

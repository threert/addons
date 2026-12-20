import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import Ajv2020 from 'ajv/dist/2020.js'
import { materialBsdfSchema, materialProgramSchema } from '@threert/authoring'
import { link, report } from '@threert/authoring/link'

const document = JSON.parse(
  readFileSync(new URL('../../vfx/test/bsdf-glass-plan/Crystal.library.json', import.meta.url), 'utf8'),
)
const source = document.materials.Crystal.source
const resources = () => ({ materials: new Map(), meshes: new Set(['Pendant']) })
const validate = new Ajv2020({ strict: true }).compile(
  JSON.parse(readFileSync(new URL('../schemas/material-bsdf.schema.json', import.meta.url), 'utf8')),
)

test('Layered glass JSON Schema and Zod constrain the transmitting IOR, distance, color and layer types', () => {
  const basic = {
    format: source.format,
    layers: [],
    base: { color: [1, 1, 1], roughness: 0.25, metalness: 0 },
  }
  const glass = fields => ({ ...basic, base: { ...basic.base, ...fields } })
  for (const data of [
    source,
    glass({ ior: 3 }),
    glass({ transmission: 0, ior: 3 }),
    glass({
      transmission: 1,
      thickness: 1e6,
      attenuationDistance: 1e6,
      attenuationColor: [0, 0.4, 1],
      ior: 2.5,
      dispersion: 1,
    }),
    glass({ transmission: 0.1, thickness: 0, attenuationDistance: 0, ior: 1, dispersion: 0 }),
  ]) {
    assert(validate(data), JSON.stringify(validate.errors))
    assert.deepEqual(materialBsdfSchema.parse(data), data)
  }
  const rejected = [
    { transmission: 1.01 },
    { transmission: -0.01 },
    { transmission: 1, ior: 2.501 },
    { transmission: { param: 'transmission' }, ior: 3 },
    { thickness: 1e6 + 1 },
    { thickness: -0.1 },
    { attenuationDistance: 1e6 + 1 },
    { attenuationDistance: -0.1 },
    { attenuationColor: [1, 2, 1] },
    { attenuationColor: 1 },
    { dispersion: 1.01 },
    { dispersion: -0.1 },
    { thicknessMm: 0.4 },
  ]
  for (const bad of rejected) {
    const data = { ...source, base: { ...source.base, ...bad } }
    assert(!validate(data), JSON.stringify(bad))
    assert(!materialBsdfSchema.safeParse(data).success, JSON.stringify(bad))
  }
  for (const key of ['transmission', 'thickness', 'attenuationColor', 'attenuationDistance', 'dispersion']) {
    for (const position of ['mix', 'coat']) {
      const data = structuredClone(source)
      const target = position === 'mix' ? data.layers[0].surface : data.layers[1]
      target[key] = source.base[key]
      assert(!validate(data))
      const result = materialBsdfSchema.safeParse(data)
      assert(!result.success)
      assert.equal(
        result.error.issues[0].path.join('/'),
        (position === 'mix' ? 'layers/0/surface/' : 'layers/1/') + key,
      )
    }
  }
})

test('A saved crystal effect keeps eight live inputs, both masks and the renderer backdrop at every tier', () => {
  const linked = link(JSON.parse(JSON.stringify(document)), resources())
  assert.deepEqual(linked.document, document)
  const { spec } = linked.plans.get('Crystal')
  assert.deepEqual(materialProgramSchema.parse(spec), spec)
  const variants = new Set()
  for (const lobes of [3, 2, 1]) {
    const plan = report(linked, { device: { materialBudget: { each: { lobes } } } })
    const material = plan.materials.Crystal
    assert.equal(material.requirements.lighting, 'transmission')
    assert.deepEqual(
      material.render.resources.map(r => [r.owner, r.kind]),
      [['renderer', 'opaque-backdrop']],
    )
    assert.equal(material.textures.pattern.resource, 'InlayMask')
    assert.deepEqual(material.scattering, {
      lobes,
      base: 'base',
      merged: ['brass', 'varnish'].slice(0, 3 - lobes),
      layers: ['brass', 'varnish'].slice(3 - lobes),
    })
    const { params, bindings } = plan.effects.Amulet
    assert.deepEqual(bindings.map(b => b.input).sort(), Object.keys(source.parameters).sort())
    for (const { input, type, unit, stage, source: origin } of bindings) {
      const port = spec.parameters[input]
      assert.equal(params[input].read, 'live')
      assert.deepEqual([type, unit, stage, origin], [port.type, port.unit, 'fragment', 'param'])
      assert.equal(material.origins[input], '/parameters/' + input + '/default')
    }
    variants.add(material.variant)
  }
  assert.equal(variants.size, 3)
  assert.equal(linked.plans.get('Crystal').lobeCount, 3)
})

test('Authored parameters and VFX bindings distinguish local units, world units and linear RGB', () => {
  for (const [key, wrong] of [
    ['thickness', 'attenuationDistance'],
    ['attenuationDistance', 'thickness'],
    ['attenuationColor', 'ior'],
    ['transmission', 'thickness'],
    ['dispersion', 'attenuationColor'],
  ]) {
    const data = structuredClone(source)
    data.base[key].param = wrong
    const result = materialBsdfSchema.safeParse(data)
    assert(!result.success)
    assert.equal(result.error.issues[0].path.join('/'), 'base/' + key + '/param')
    const doc = structuredClone(document)
    doc.effects[0].layers.body.settings.output.bindings[key].param = wrong
    assert.throws(() => link(doc, resources()), {
      pointer: '/effects/0/layers/body/settings/output/bindings/' + key + '/param',
    })
  }
})

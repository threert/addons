import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as contracts from '@threert/authoring'
import { z } from 'zod'
import Ajv2020 from 'ajv/dist/2020.js'
import { catalog, inspectMaterialProgram } from '@threert/materials/catalog'
import { snapshotSpec } from '@threert/vfx'
import { link, report } from '@threert/authoring/link'
import {
  bindingsFor,
  librarySchema,
  materialProgramSchema,
  portSchema,
  scalarUnits,
} from '@threert/authoring'

const read = relative => JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8'))
import source from '../../../examples/foundry/library.ts'
const compiler = () => new Ajv2020({ strict: true })
function checked(s) {
  const validate = compiler().compile(z.toJSONSchema(s, { io: 'input', reused: 'ref' }))
  return (input, expected = true) => {
    const parsed = s.safeParse(input),
      result = validate(input)
    assert.equal(parsed.success, expected, JSON.stringify(input))
    assert.equal(result, expected, JSON.stringify({ input, errors: validate.errors?.slice(0, 1) }))
  }
}

test('an inherited material, an effect module and a shared program survive one document round trip', () => {
  const d = JSON.parse(JSON.stringify(source))
  const linked = link(d),
    result = report(linked)
  assert.deepEqual(linked.document, d)
  assert.deepEqual(d, source)
  assert.equal(linked.plans.get('basalt').spec.parameters.crackWidth.default, 0.15)
  assert.equal(linked.plans.get('basalt').origins.crackWidth, 'forge')
  assert.equal(result.effects.HeatedPair.bindings.length, 2)
  assert.equal(result.effects.CoolingStone.bindings[0].source, 'curve')
  assert.deepEqual(result.effects.HeatedPair.resources.fields, ['furnace'])
  assert.deepEqual(result.effects.HeatedPair.resources.materials, ['plasma'])
  assert(compiler().compile(z.toJSONSchema(contracts.librarySchema, { io: 'input', reused: 'ref' }))(d))
  assert(!librarySchema.safeParse({ ...d, effects: [...d.effects, d.effects[0]] }).success)
  d.effects[0].layers.cores.settings.output.material = 'different'
  assert.equal(linked.effects.get('HeatedPair').definition.layers.cores.settings.output.material, 'plasma')
})
test('all catalog ports and real game descriptors share the generated contract', () => {
  const program = compiler().compile(
    z.toJSONSchema(contracts.materialProgramSchema, { io: 'input', reused: 'ref' }),
  )
  const specs = Object.values(read('../../vfx/test/fixtures/samples/resources.json').materials)
  let ports = 0
  for (const { id } of catalog) {
    const { spec } = inspectMaterialProgram({ type: id, inputs: {} })
    specs.push(spec)
    ports += spec.ports.length
    const check = compiler().compile(z.toJSONSchema(bindingsFor(spec), { io: 'input', reused: 'ref' }))
    const defaults = Object.fromEntries(spec.ports.map(k => [k, spec.parameters[k].default]))
    assert(check(defaults), JSON.stringify(check.errors))
    assert(
      !check({ [Object.keys(spec.parameters).find(k => !spec.parameters[k].animatable) ?? 'missing']: 1 }),
    )
    assert.deepEqual(bindingsFor(spec).parse(defaults), defaults)
  }
  for (const spec of specs) {
    assert.equal(program(spec), true, spec.id)
    assert.deepEqual(materialProgramSchema.parse(spec), spec)
    assert.deepEqual(snapshotSpec(spec), spec)
    for (const port of Object.values(spec.parameters)) {
      assert(portSchema.safeParse(port).success)
      if (port.type === 'float') assert(scalarUnits.includes(port.unit), port.unit)
    }
  }
  assert.equal(ports, 34) // 26 scalar ports, seven linear colors and one field drift vector
  assert.equal(specs.length, 35)
})
test('binding hints are specific to the selected variant, parameter table and renderer', () => {
  const { plans } = link(source)
  const spec = plans.get('plasma').spec
  const params = source.effects[0].params
  const check = checked(bindingsFor(spec, { params }))
  check({ rimPower: { param: 'falloff' }, gain: { attribute: 'heat' } })
  check({
    gain: {
      curve: [
        [0, 0.6],
        [1, 0],
      ],
      sample: 'stepStart',
    },
  })
  check({ gain: { particle: 'phase' } })
  check({ gain: 4 })
  check({ tint: [1, 1, 1], flowDirection: [-0.5, 0, 0.3] })
  for (const bad of [
    { rimPower: { particle: 'phase' } },
    { gain: { param: 'falloff' } },
    { gain: { particle: 'position' } },
    { gain: { particle: 'delta' } },
    { gain: { param: 'missing' } },
    { gain: 4.01 },
    { gain: [1, 1, 1] },
    { gain: { curve: [[0, 5]] } },
    { gain: { curve: [[0, 1]], param: 'falloff' } },
    { rimPower: 0 },
    { tint: [1, 1, 1.1] },
    { seed: 1 },
    { unknown: 0 },
  ])
    check(bad, false)
  for (const output of ['trail', 'ribbon']) {
    const strip = checked(bindingsFor(spec, { output, params }))
    strip({ gain: { particle: 'phase' }, rimPower: { param: 'falloff' } })
    strip({ gain: { curve: [[0, 1]], sample: 'stepStart' } }, false)
    strip({ gain: { attribute: 'heat' } }, false)
  }
  const gpu = checked(bindingsFor(spec, { output: 'pool' }))
  gpu({ gain: { field: 'fuel', at: [0, 0, 0] } })
  gpu({ gain: { table: 'palette', column: 'fuel' } }, false)
  gpu({ gain: { channel: 'bus', column: 'fuel', fallback: 0 } }, false)
  const table = { mul: [{ table: 'palette', column: 'fuel' }, 2] }
  check({ gain: table })
  gpu({ gain: table }, false)
  gpu({ gain: { field: 'heat', at: { channel: 'bus', column: 'x', fallback: [1, 0, 0] } } }, false)
  check({ gain: { add: [{ param: 'falloff' }, 1] } }, false)
  check({ gain: { mul: [{ particle: 'delta' }, 7] } }, false)
})
test('semantic diagnostics point back to the actual array index and binding', () => {
  const path = '/effects/0/layers/cores/settings/output/bindings/'
  for (const [name, value, pointer] of [
    ['gain', { attribute: 'unbound' }, 'gain/attribute'],
    ['lost', 1, 'lost'],
    ['gain', { particle: 'position' }, 'gain'],
    ['gain', { param: 'falloff' }, 'gain/param'],
    ['gain', { field: 'notSet' }, 'gain/field'],
    [
      'gain',
      {
        curve: [
          [0, 1],
          [1, 5],
        ],
      },
      'gain/curve/1/1',
    ],
  ]) {
    const d = structuredClone(source)
    d.effects[0].layers.cores.settings.output.bindings[name] = value
    assert.throws(() => link(d), { pointer: path + pointer })
  }
  for (const [binding, tail] of [
    [{ curve: [[0, 0], [0.2]] }, 'curve/1'],
    [{ particle: 'notAnInput' }, 'particle'],
    [{ add: [0] }, 'add'],
    [{ add: [1, [1, 2, 3]] }, 'add'],
  ]) {
    const draft = structuredClone(source)
    draft.effects[0].layers.cores.settings.output.bindings.gain = binding
    assert.throws(() => link(draft), { pointer: path + 'gain/' + tail })
  }
  const d = structuredClone(source)
  d.effects[1].layers.crust.settings.output.bindings.seed = 34
  assert.throws(() => link(d), { pointer: '/effects/1/layers/crust/settings/output/bindings/seed' })
})
test('material examples use the same library format, including fabric and temperature curves', () => {
  for (const name of ['satin-finish', 'cooling-rock']) {
    const doc = read('./fixtures/' + name + '.library.json')
    const output = report(link(doc))
    assert(compiler().compile(z.toJSONSchema(contracts.librarySchema, { io: 'input', reused: 'ref' }))(doc))
    const { bindings } = Object.values(output.effects)[0]
    assert.equal(bindings.length, name === 'satin-finish' ? 3 : 1)
    assert(bindings.every(b => b.source === 'curve'))
  }
})
test('standalone runtime metadata checks reject the same malformed material descriptions as Zod', () => {
  const spec = link(source).plans.get('plasma').spec
  assert(Object.isFrozen(scalarUnits))
  for (const [edit, path] of [
    [d => (d.render.colorSpace = 'srgb'), 'render/colorSpace'],
    [d => (d.render.queue = 5001), 'render/queue'],
    [d => (d.render.displacement = -1), 'render/displacement'],
    [d => (d.render.depthTest = 'yes'), 'render/depthTest'],
    [d => (d.render.blend = 'sum'), 'render/blend'],
    [d => (d.render.coveragePresets = [false]), 'render/coveragePresets/0'],
    [
      d => (d.render.resources = [{ id: 'heat', kind: 'texture', owner: 'host', description: 'source' }]),
      'render/resources/0/owner',
    ],
    [d => (d.requirements.usesFragmentDerivatives = 1), 'requirements/usesFragmentDerivatives'],
    [d => (d.requirements.lighting = 'none'), 'requirements/lighting'],
    [d => (d.requirements.sceneColour = true), 'requirements/sceneColour'],
    [d => (d.parameters.gain.descr = 'typo'), 'parameters/gain/descr'],
    [d => (d.parameters.gain.description = 15), 'parameters/gain/description'],
    [d => (d.queue = d.render.queue), 'queue'],
    [d => (d.displacement = d.render.displacement), 'displacement'],
    [d => (d.alpha = 'native'), 'alpha'],
    [d => (d.dynamic = []), 'dynamic'],
  ]) {
    const copy = structuredClone(spec)
    edit(copy)
    assert.equal(materialProgramSchema.safeParse(copy).success, false, path)
    assert.throws(() => snapshotSpec(copy), { pointer: '/material/' + path })
  }
})

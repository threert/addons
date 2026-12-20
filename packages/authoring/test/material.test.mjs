import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import Ajv2020 from 'ajv/dist/2020.js'
import { z } from 'zod'
import { materialPresetSchema, materialInstanceSchema } from '../src/material.ts'
import {
  catalog,
  inspectMaterialProgram,
  INSTANCE_FORMAT,
  presetSchema,
  resolveInstance,
  validatePreset,
} from '@threert/materials/catalog'

const ajv = new Ajv2020({ strict: true })
const project = schema => z.toJSONSchema(schema, { io: 'input' })
const presetDocument = project(materialPresetSchema)
const instanceDocument = project(materialInstanceSchema)
const acceptsPreset = ajv.compile(presetDocument)
const acceptsInstance = ajv.compile(instanceDocument)
const document = (base, inputs = {}) => ({
  format: INSTANCE_FORMAT,
  base,
  layers: [{ id: 'local', inputs }],
})

function preset(raw, valid) {
  const parsed = materialPresetSchema.safeParse(raw)
  assert.equal(parsed.success, valid, 'Zod preset ' + JSON.stringify(raw))
  assert.equal(acceptsPreset(raw), valid, 'JSON Schema preset ' + JSON.stringify(raw))
  if (valid) {
    assert.deepEqual(parsed.data, raw)
    const source = validatePreset(raw)
    assert.deepEqual(validatePreset(parsed.data), source)
    assert.deepEqual(inspectMaterialProgram(parsed.data).preset, source)
  } else {
    assert.throws(() => validatePreset(raw))
    assert.throws(() => inspectMaterialProgram(raw))
  }
}

function instance(raw, valid) {
  const parsed = materialInstanceSchema.safeParse(raw)
  assert.equal(parsed.success, valid, 'Zod instance ' + JSON.stringify(raw))
  assert.equal(acceptsInstance(raw), valid, 'JSON Schema instance ' + JSON.stringify(raw))
  if (valid) {
    const source = resolveInstance(raw)
    assert.deepEqual(parsed.data, source.document)
    const plan = inspectMaterialProgram(parsed.data)
    assert.deepEqual(plan.preset, source.preset)
    assert.deepEqual(plan.origins, source.origins)
  } else {
    assert.throws(() => resolveInstance(raw))
    assert.throws(() => inspectMaterialProgram(raw))
  }
}

test('2020-12 projections are strict and the independent catalog ships the exact generated preset schema', () => {
  for (const d of [presetDocument, instanceDocument]) {
    assert.equal(d.$schema, 'https://json-schema.org/draft/2020-12/schema')
    assert.deepEqual(JSON.parse(JSON.stringify(d)), d)
  }
  assert.deepEqual(presetSchema(), presetDocument)
  const first = presetSchema()
  first.oneOf[0].title = 'changed'
  assert.deepEqual(presetSchema(), presetDocument)
  assert.throws(() => presetSchema('UnknownMaterial@1'), { code: 'UNKNOWN_MATERIAL' })
  execFileSync(process.execPath, [
    fileURLToPath(new URL('../tools/material.mjs', import.meta.url)),
    '--check',
  ])
})

test('authoring can run without Three.js and the standalone runtime catalog loads neither Three.js nor Zod', () => {
  const authoring = new URL('../src/material.ts', import.meta.url).href
  const runtime = import.meta.resolve('@threert/materials/catalog')
  const script = `
    import { registerHooks } from 'node:module'
    let checkingRuntime = true
    registerHooks({ resolve(id, context, next) {
      if (/^three(?:\\/|$)/.test(id) || checkingRuntime && /^zod(?:\\/|$)/.test(id)) throw Error(id)
      return next(id, context)
    } })
    const m = await import(${JSON.stringify(runtime)})
    if (m.presetSchema().oneOf.length !== m.catalog.length) throw Error('schema drift')
    checkingRuntime = false
    const a = await import(${JSON.stringify(authoring)})
    a.materialPresetSchema.parse({type:'RockMaterial@1',inputs:{}})
  `
  execFileSync(process.execPath, ['--input-type=module', '-e', script])
})

function limits(p) {
  if (p.type === 'vec3')
    return {
      good: [[p.min, 0, p.max], p.default, [p.max, p.min, p.min]],
      bad: [p.min, [0, 0], [0, 1, 2, 3], [p.min - 0.1, 0, 0], [0, 0, p.max + 0.1], [0, '1', 0]],
    }
  if (p.type === 'color')
    return {
      good: [
        [0, 0, 0],
        [1, 0.5, 0],
        [1, 1, 1],
      ],
      bad: ['#456789', [1, 0], [1, 0, 0, 1], [1, -0.1, 0.2], [1.1, 0, 0], ['1', 0, 0]],
    }
  if (p.type === 'enum') return { good: Object.keys(p.variants), bad: ['unknown', 'constructor', 1] }
  return {
    good: [p.min, p.default, p.max],
    bad: [
      p.min - 1,
      p.max + 1,
      String(p.default),
      false,
      null,
      ...(p.type === 'integer' ? [p.min + 0.5] : []),
    ],
  }
}

for (const { id: type, parameters } of catalog) {
  test(
    type + ' sparse and full presets, all boundaries, enums, inherited and invalid layer overrides',
    () => {
      const base = { type, inputs: {} }
      const selected = presetSchema(type)
      assert.equal(selected.oneOf.length, 1)
      const branch = selected.oneOf[0]
      assert.equal(branch.properties.type.const, type)
      assert.equal(branch.additionalProperties, false)
      const shape = branch.properties.inputs
      assert.equal(shape.additionalProperties, false)
      assert.deepEqual(Object.keys(shape.properties), Object.keys(parameters))
      assert(ajv.compile(selected)(base))
      preset(base, true)
      preset(validatePreset(base), true)
      instance({ format: INSTANCE_FORMAT, base, layers: [] }, true)
      for (const [name, p] of Object.entries(parameters)) {
        assert.deepEqual(shape.properties[name].default, p.default)
        assert(shape.properties[name].description.includes(p.unit))
        const { good, bad } = limits(p)
        for (const value of good) {
          const inputs = { [name]: value }
          preset({ type, inputs }, true)
          instance(document(base, inputs), true)
        }
        for (const value of bad) {
          const inputs = { [name]: value }
          preset({ type, inputs }, false)
          instance(document(base, inputs), false)
          // A valid later value cannot hide an invalid parent.
          instance(document({ type, inputs }, { [name]: p.default }), false)
        }
      }
    },
  )
}

const lava = { type: 'LavaMaterial@1', inputs: {} }
const example = document(lava)
test('strict wire data rejects unrelated, malformed and cross-family fields', () => {
  for (const raw of [
    null,
    false,
    {},
    [],
    { type: lava.type },
    { type: 'LavaMaterial@2', inputs: {} },
    { ...lava, inputs: [] },
    { ...lava, extra: true },
    { ...lava, inputs: { gain: 0.4 } },
    { ...lava, inputs: { ['__proto__']: 3 } },
    { ...lava, inputs: { constructor: 0 } },
  ])
    preset(raw, false)
  for (const raw of [
    null,
    {},
    [],
    { ...example, top: true },
    { ...example, format: 'old' },
    { format: INSTANCE_FORMAT, base: lava },
    { ...example, base: { ...lava, other: true } },
    { ...example, layers: [{ id: 'one', inputs: {}, unknown: 0 }] },
    { ...example, layers: [{ id: 'one' }] },
    document(lava, { oilStrength: 0.6 }),
    { ...example, source: {} },
    { ...example, source: { asset: 'x', parameters: [], textures: {} } },
    ...['', ' x', 'x ', 'a\n', 'base', 'default', '  '].map(id => ({
      ...example,
      layers: [{ id, inputs: {} }],
    })),
    { ...example, layers: [example.layers[0], example.layers[0]] },
  ])
    instance(raw, false)
  assert.equal(materialPresetSchema.safeParse({ ...lava, inputs: { temperature: undefined } }).success, false)
  for (const number of [NaN, Infinity, -Infinity]) preset({ ...lava, inputs: { temperature: number } }, false)
})

test('source metadata is inert and preserved, including unusual JSON keys and unknown texture slots', () => {
  const source = {
    asset: 'denim',
    parent: 'base-fabric',
    parameters: { BaseColor: [0.9, 0.6, 0.1], Roughness: 42, extra: [{ nested: null }], ['__proto__']: 1 },
    textures: { normal: 'asset/silk', other: { ['__proto__']: { x: [1, true, 0] } } },
    extra: 'retained',
    ['__proto__']: 'inert',
    '~__proto__': 'separate',
    '~~': true,
  }
  const raw = {
    format: INSTANCE_FORMAT,
    base: { type: 'FabricMaterial@1', inputs: { preset: 'denim', fiberSheen: 0.27 } },
    layers: [
      { id: 'outer', inputs: { preset: 'satin' } },
      { id: 'Stitch № 1', inputs: { weaveAngle: 22 } },
    ],
    source,
  }
  instance(raw, true)
  const compiled = inspectMaterialProgram(materialInstanceSchema.parse(raw))
  assert.equal(compiled.preset.inputs.fiberSheen, 0.27)
  assert.equal(compiled.preset.inputs.surfaceRoughness, 0.26)
  assert.deepEqual(compiled.origins, resolveInstance(raw).origins)
  for (const invalid of [
    { asset: '' },
    { asset: '  ' },
    { parent: false },
    { parent: '   ' },
    { parameters: null },
    { textures: [] },
  ]) {
    instance({ ...raw, source: { ...source, ...invalid } }, false)
  }
})

test('non-JSON source data fails without invoking getters or walking a circular object', () => {
  let reads = 0
  const accessor = {
    asset: 'a',
    get parameters() {
      reads++
      return {}
    },
  }
  const cycle = { asset: 'a', parameters: {} }
  cycle.parameters.follow = cycle
  for (const source of [accessor, cycle, { asset: 'a', parameters: { unsupported: undefined } }]) {
    const value = { ...example, source }
    assert.equal(materialInstanceSchema.safeParse(value).success, false)
    assert.throws(() => resolveInstance(value), { code: 'INVALID_JSON' })
  }
  assert.equal(reads, 0)
})

test('duplicate IDs with different payloads require semantic validation after JSON Schema', () => {
  const raw = {
    ...example,
    layers: [
      { id: 'x', inputs: { seed: 1 } },
      { id: 'x', inputs: { seed: 2 } },
    ],
  }
  assert.equal(acceptsInstance(raw), true)
  assert.throws(() => resolveInstance(raw), { code: 'INVALID_LAYER_ID', path: '/layers/1/id' })
  const parsed = materialInstanceSchema.safeParse(raw)
  assert.equal(parsed.success, false)
  assert.deepEqual(parsed.error.issues[0].path, ['layers', 1, 'id'])
})

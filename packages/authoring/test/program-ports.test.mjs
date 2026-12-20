import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import Ajv2020 from 'ajv/dist/2020.js'
import {
  beamBindingSchema,
  bindingsFor,
  materialBindingSchema,
  materialProgramSchema,
  materialRenderState,
  materialStreamSchema,
  outputSchema,
} from '@threert/authoring'
import { snapshotSpec, compileDataRead } from '@threert/vfx'
import { linkMaterialInputs } from '@threert/vfx/authoring'

const ajv = new Ajv2020({ strict: true })
const validate = name =>
  ajv.compile(JSON.parse(readFileSync(new URL('../schemas/' + name + '.schema.json', import.meta.url))))
const accepts = validate('material-program'),
  binding = validate('binding')
const scalar = {
  type: 'float',
  default: 0,
  unit: 'ratio',
  animatable: true,
  mode: 'absolute',
  stage: 'fragment',
}
const vector = { ...scalar, type: 'vec3', default: [0, 0, 0] }
const color = { ...vector, type: 'color', unit: 'linear-srgb' }
const variant = { ...scalar, type: 'enum', choices: ['low', 'high'], default: 'low', animatable: false }
function program(p) {
  return {
    id: 'Dust',
    family: 'Smoke',
    variant: 'soft',
    parameters: { value: p },
    ports: p.animatable ? ['value'] : [],
    requirements: { outputs: ['sprite', 'ribbon'], semantics: [], attributes: [] },
    render: materialRenderState(),
  }
}
function invalidPort(p, key) {
  const spec = program(p),
    result = materialProgramSchema.safeParse(spec)
  assert(!result.success)
  assert(result.error.issues.some(issue => issue.path.join('/') === 'parameters/value/' + key))
  assert.throws(() => snapshotSpec(spec), { pointer: '/material/parameters/value/' + key })
}
function checkBindings(p) {
  const spec = program(p)
  assert(accepts(spec))
  assert.deepEqual(materialProgramSchema.parse(spec), snapshotSpec(spec))
  const hints = bindingsFor(spec, { output: 'ribbon' })
  const validate = ajv.compile(z.toJSONSchema(hints, { io: 'input' }))
  return (value, valid) => {
    assert.equal(hints.safeParse({ value }).success, valid)
    assert.equal(validate({ value }), valid)
    const link = () => linkMaterialInputs(spec, { value }, {}, '/output', false)
    if (valid) assert.equal(link().bindings.length, 1)
    else assert.throws(link, /bindings\/value/)
  }
}

test('standalone mesh streams and program streams enforce the same names, widths and error paths', () => {
  const validate = ajv.compile(z.toJSONSchema(materialStreamSchema, { io: 'input' }))
  const spec = program(scalar)
  spec.requirements.outputs = ['mesh']
  for (const [attribute, type, field] of [
    ['position', 'vec3'],
    ['normal', 'vec3'],
    ['color', 'vec4'],
    ['tangent', 'vec4'],
    ['uv', 'vec2'],
    ['uv1', 'vec3'],
    ['uv7', 'vec4'],
    ['rank', 'float'],
    ['position', 'vec4', 'type'],
    ['normal', 'vec2', 'type'],
    ['color', 'vec3', 'type'],
    ['tangent', 'float', 'type'],
    ['uv', 'float', 'type'],
    ['uv7', 'float', 'type'],
    ['uv0', 'vec2', 'attribute'],
    ['uv8', 'vec4', 'attribute'],
    ['uv01', 'vec2', 'attribute'],
    ['fxCenter', 'vec4', 'attribute'],
    ['fxVertex12', 'float', 'attribute'],
    ['fxMaterial0', 'vec4', 'attribute'],
    ['fxRawUV', 'vec4', 'attribute'],
  ]) {
    const stream = { attribute, type, stage: 'fragment' }
    spec.requirements.streams = [stream]
    const one = materialStreamSchema.safeParse(stream),
      whole = materialProgramSchema.safeParse(spec)
    assert.equal(validate(stream), !field, attribute)
    assert.equal(one.success, !field, attribute)
    assert.equal(whole.success, !field, attribute)
    if (field) {
      assert.deepEqual(
        one.error.issues.map(i => i.path),
        [[field]],
      )
      assert.deepEqual(
        whole.error.issues.map(i => i.path),
        [['requirements', 'streams', 0, field]],
      )
      assert.throws(() => snapshotSpec(spec), { pointer: '/material/requirements/streams/0/' + field })
    } else assert.deepEqual(snapshotSpec(spec), spec)
  }
  spec.requirements.streams = ['vertex', 'fragment'].map(stage => ({
    attribute: 'rank',
    type: 'float',
    stage,
  }))
  assert.deepEqual(materialProgramSchema.safeParse(spec).error.issues[0].path, [
    'requirements',
    'streams',
    1,
    'attribute',
  ])
})

test('output expressions exclude update-only delta and nested play parameters, including packed lanes', () => {
  const validators = [materialBindingSchema, outputSchema].map(schema => {
    const validate = ajv.compile(z.toJSONSchema(schema, { io: 'input', reused: 'ref' }))
    return (value, valid) => {
      const input =
        schema === outputSchema ? { material: 'Dust', shape: { kind: 'sprite' }, bindings: { value } } : value
      assert.equal(schema.safeParse(input).success, valid, JSON.stringify(input))
      assert.equal(validate(input), valid, JSON.stringify(input))
    }
  })
  function check(value, valid) {
    for (const validate of validators) validate(value, valid)
  }
  const param = { param: 'amount' },
    delta = { particle: 'delta' },
    age = { particle: 'age' }
  for (const value of [
    param,
    { particle: 'phase' },
    age,
    { mul: [age, 0.5] },
    { particle: 'normal' },
    { add: [{ particle: 'position' }, [0, 1, 0]] },
    { components: [param, age, { particle: 'index' }, 1] },
  ])
    check(value, true)
  for (const [value, pointer] of [
    [delta, '/particle'],
    [{ mul: [age, delta] }, '/mul/1/particle'],
    [{ add: [param, 1] }, '/add/0/param'],
    [{ if: [{ gt: [age, param] }, 1, 0] }, '/if/0/gt/1/param'],
  ]) {
    check(value, false)
    check({ components: [0, 1, value, 1] }, false)
    assert.throws(() => compileDataRead(value, 'float'), { pointer: '/read' + pointer })
  }
})

test('bounds are ordered even when the default comes from a static enum', () => {
  for (const p of [variant, { ...scalar, type: 'integer', animatable: false }, scalar, color, vector])
    invalidPort({ ...p, min: 2, max: 1 }, 'max')
  for (const p of [variant, { ...variant, min: 1, max: 1 }, { ...variant, min: -1, max: 2 }]) {
    const spec = program(p)
    assert.deepEqual(materialProgramSchema.parse(spec), snapshotSpec(spec))
  }
  invalidPort({ ...variant, default: 'other' }, 'default')
})

test('explicit linear color bounds preserve HDR defaults and bindings', () => {
  const standard = checkBindings(color)
  standard([0, 0.5, 1], true)
  standard([0, 0.5, 2], false)
  const hdr = checkBindings({ ...color, max: 8, default: [1, 2, 8] })
  hdr([0, 3, 8], true)
  hdr([0, 3, 8.01], false)
  hdr([-0.1, 3, 8], false)
  checkBindings({ ...color, min: -1, max: 8 })([-1, 3, 8], true)
})

test('unbounded numeric ports still require finite float32 literals and curve values', () => {
  const max = 3.4028234663852886e38
  const number = checkBindings(scalar),
    triple = checkBindings(vector)
  for (const sign of [-1, 1])
    for (const [magnitude, valid] of [
      [max, true],
      [3.4028235e38, false],
      [1e39, false],
    ]) {
      const v = sign * magnitude,
        point = [v, 0, 0],
        curve = { curve: [[0, v]] }
      number(v, valid)
      number(curve, valid)
      triple(point, valid)
      for (const value of [v, curve, point]) {
        assert.equal(binding(value), valid)
        assert.equal(materialBindingSchema.safeParse(value).success, valid)
        assert.equal(beamBindingSchema.safeParse(value).success, valid)
      }
      if (!valid) invalidPort({ ...scalar, default: v }, 'default')
    }
  assert(!materialBindingSchema.safeParse({ curve: [[0, 1]], sample: undefined }).success)
})

test('a reserved dictionary key cannot silently remove a static parameter', () => {
  const spec = program(variant)
  spec.parameters = { ['__proto__']: variant }
  assert.equal(accepts(spec), false)
  const parsed = materialProgramSchema.safeParse(spec)
  assert(!parsed.success)
  assert.deepEqual(parsed.error.issues[0].path, ['parameters', '__proto__'])
  assert.throws(() => snapshotSpec(spec), { pointer: '/material/parameters/__proto__' })
  spec.parameters = Object.create({ value: variant })
  assert(!materialProgramSchema.safeParse(spec).success)
  assert.throws(() => snapshotSpec(spec), { pointer: '/material/parameters' })
})

test('play parameter ranges must fit the full float32 range of a port without explicit bounds', () => {
  const spec = program(scalar),
    values = { value: { param: 'gain' } }
  for (const [max, valid] of [
    [3.4028234663852886e38, true],
    [3.4028235e38, false],
  ]) {
    const params = { gain: { type: 'float', unit: 'ratio', read: 'live', range: [0, max], default: 1 } }
    const schema = () => bindingsFor(spec, { params, output: 'ribbon' })
    if (valid) assert.equal(schema().safeParse(values).success, true)
    else assert.throws(schema, e => e.issues?.some(i => i.path.join('/') === 'params/gain/range/1'))
    const link = () => linkMaterialInputs(spec, values, params, '/output', false)
    if (valid) assert.equal(link().bindings[0].source, 'param')
    else assert.throws(link, { pointer: '/output/bindings/value/param' })
  }
})

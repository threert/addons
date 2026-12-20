import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { dataConditionSchema, dataReadSchema, dataSchema } from '../src/data.ts'

const draft = { target: 'draft-2020-12', io: 'input' }
function contract(schema) {
  // Round-trip through JSON to exercise the same representation an editor loads.
  const document = JSON.parse(JSON.stringify(z.toJSONSchema(schema, draft)))
  assert.equal(document.$schema, 'https://json-schema.org/draft/2020-12/schema')
  const check = new Ajv2020({ strict: true }).compile(document)
  return (value, valid = true) => {
    const result = schema.safeParse(value)
    assert.equal(result.success, valid, 'Zod ' + JSON.stringify(value))
    assert.equal(check(value), valid, 'JSON Schema ' + JSON.stringify(value))
    if (valid) assert.deepEqual(result.data, value)
  }
}
const read = contract(dataReadSchema)
const condition = contract(dataConditionSchema)
const data = contract(dataSchema)
const attr = { attribute: 'dose' }
const latch = { and: [{ gte: [attr, { param: 'limit' }] }, { not: { eq: [{ particle: 'index' }, 0] } }] }
const update = {
  if: [latch, attr, { add: [attr, { mul: [{ particle: 'delta' }, { field: 'wind/heat' }] }] }],
}
const channel = {
  fields: { energy: 'float', position: 'vec3' },
  lifetime: 0.1,
  capacity: 4,
  overflow: 'drop-oldest',
}
const module = {
  parameters: { rate: 'float', limit: { type: 'float', default: 1 } },
  attributes: {
    dose: { type: 'float', init: { param: 'rate' }, update },
    position: {
      type: 'vec3',
      init: { particle: 'position' },
      update: { if: [latch, { attribute: 'position' }, { particle: 'position' }] },
    },
  },
}

test('strict schemas accept parameterized repeated modules, publications, fields and retained messages', () => {
  data({
    fields: { 'wind/heat': 'float', 'vortex A': 'vec3' },
    tables: { start: { rate: 'float', color: 'vec3', bucket: 'uint' } },
    channels: { impact: channel },
    modules: { memory: module },
    emitters: {
      spark: {
        use: [
          {
            module: 'memory',
            args: { rate: { table: 'start', column: 'rate', row: 'particle' } },
            prefix: 'red_',
          },
          { module: 'memory', args: { rate: 0.25, limit: 3 }, prefix: 'blue_', map: { dose: 'cool' } },
        ],
        attributes: { serial: { type: 'uint', init: { particle: 'index' } } },
        updateMode: 'fixed',
        outputs: {
          gain: { max: [{ attribute: 'cool' }, { attribute: 'red_dose' }] },
          tint: { table: 'start', column: 'color', row: 'batch' },
          offset: { sub: [{ attribute: 'red_position' }, { particle: 'position' }] },
          size: { channel: 'impact', column: 'energy', source: 'spark', fallback: 1 },
        },
        publish: {
          on: 'birth',
          channel: 'impact',
          data: { energy: { attribute: 'cool' }, position: { particle: 'position' } },
        },
      },
    },
  })
  for (const overflow of ['error', 'drop-oldest', 'drop-newest']) {
    for (const on of ['birth', 'contact', 'death']) {
      data({
        channels: { impact: { ...channel, overflow } },
        emitters: {
          spark: {
            updateMode: 'frame',
            publish: { on, channel: 'impact', data: { position: { particle: 'position' }, energy: 1 } },
          },
        },
      })
    }
  }
  data({
    modules: {
      m: {
        parameters: { n: { type: 'uint', default: 4294967295 }, c: { type: 'vec3', default: [0, 0, 1] } },
        attributes: { n: { type: 'uint', init: { param: 'n' } }, c: { type: 'vec3', init: { param: 'c' } } },
      },
    },
    emitters: { spark: { use: [{ module: 'm' }] } },
  })
})

test('numeric and conditional expression roots keep their recursive references when nested', () => {
  read(0)
  read([0, 1, 2])
  for (const particle of [
    'index',
    'age',
    'lifetime',
    'delta',
    'time',
    'position',
    'velocity',
    'normal',
    'tint',
    'gain',
  ])
    read({ particle })
  for (const row of [0, 5, 'batch', 'particle']) read({ table: 'source', column: 'tag', row })
  read({ channel: 'bus', column: 'color', source: 'part/key', fallback: [0, 1, 0] })
  for (const op of ['add', 'sub', 'mul', 'div', 'min', 'max']) read({ [op]: [1, { param: 'x' }] })
  for (const op of ['clamp', 'mix', 'smoothstep', 'vec3']) read({ [op]: [0, 1, { particle: 'age' }] })
  read({ dot: [{ normalize: { particle: 'velocity' } }, { particle: 'normal' }] })
  read({ component: [{ vec3: [0, { length: [1, 2, 3] }, 2] }, 2] })
  read({ field: 'heat', at: [1, 2, 3] })
  read({
    field: 'heat',
    at: { add: [{ particle: 'position' }, { field: 'wind', at: { particle: 'position' } }] },
  })
  for (const op of ['lt', 'lte', 'gt', 'gte', 'eq', 'ne']) condition({ [op]: [0, 1] })
  condition({ or: [latch, { ne: [{ if: [latch, 1, 0] }, 0] }] })
  read(update)
  let deep = { particle: 'age' }
  for (let i = 0; i < 32; i++) deep = { add: [deep, 1] }
  read(deep)
  const wrapper = contract(
    z.strictObject({ data: dataSchema, read: dataReadSchema, condition: dataConditionSchema }),
  )
  wrapper({ data: { modules: { memory: module } }, read: update, condition: latch })
  wrapper({ data: {}, read: { if: [latch, 0, { other: true }] }, condition: latch }, false)
})

test('read and predicate objects each select exactly one legal operator and the prescribed arity', () => {
  for (const bad of [
    null,
    'age',
    true,
    [],
    [0, 1],
    [0, 1, 1e39],
    [1, 2, 3, 4],
    1e39,
    { unknown: 1 },
    { particle: 'phase' },
    { particle: 'invalid' },
    { field: 'heat', at: 1 },
    { field: 'heat', at: [0, 0] },
    { field: 'heat', at: { particle: 'time' } },
    { field: 'heat', at: { length: [1, 0, 0] } },
    { field: 'heat', at: { field: 'wind', at: 0 } },
    { attribute: '' },
    { param: 'has space' },
    { field: ' bad' },
    { field: 'bad ' },
    { particle: 'time', extra: 1 },
    { table: 't', column: 'c', row: -1 },
    { table: 't', column: 'c', row: 1.5 },
    { table: 't', column: 'c', row: 'frame' },
    { channel: 'x', column: 'c' },
    { channel: 'x', column: 'c', source: '', fallback: 1 },
    { channel: 'x', column: 'c', fallback: attr },
    { add: [1, 2], sub: [2, 1] },
    { sub: [1] },
    { mul: [1, 2, 3] },
    { div: [1, null] },
    { min: 2 },
    { dot: [null, 0] },
    { mix: [0, 1] },
    { smoothstep: [1, 0, 1, 0] },
    { length: { bad: 'x' } },
    { component: [[0, 0, 0], 3] },
    { length: 1 },
    { component: [1, 0] },
    { dot: [[1, 2, 3], 1] },
    { normalize: 0 },
    { normalize: { particle: 'speed' } },
    { vec3: [1, 2] },
    { lt: [1, 2] },
    { if: [true, 1, 2] },
    { if: [latch, 0] },
    { if: [latch, 1, { add: [2, { if: [{ eq: [0] }, 3, 4] }] }] },
  ])
    read(bad, false)
  for (const bad of [
    false,
    1,
    { particle: 'index' },
    { lt: [0] },
    { gt: [0, 1], eq: [1, 2] },
    { and: [latch] },
    { or: [latch, 1] },
    { not: { add: [1, 2] } },
    { eq: [{ missing: 'x' }, 0] },
  ])
    condition(bad, false)
})

test('malformed declarations and string module references are rejected before linking', () => {
  const valid = { type: 'float', init: 1 }
  const invalid = [
    { other: {} },
    { fields: { wind: 'uint' } },
    { fields: { ' wind': 'vec3' } },
    { tables: { t: {} } },
    { tables: { '1a': { f: 'vec3' } } },
    { tables: { t: { v: 'int' } } },
    { channels: { c: { ...channel, fields: {} } } },
    { channels: { c: { ...channel, lifetime: 0 } } },
    { channels: { c: { ...channel, lifetime: 1e-7 } } },
    { channels: { c: { ...channel, capacity: 2.5 } } },
    { channels: { c: { ...channel, capacity: 0 } } },
    { channels: { c: { ...channel, overflow: 'ignore' } } },
    { channels: { c: { ...channel, other: 1 } } },
  ]
  for (const bad of invalid) data(bad, false)
  for (const bad of [
    null,
    { attributes: {} },
    { attributes: { a: { type: 'float' } } },
    { attributes: { a: { ...valid, other: 1 } } },
    { attributes: { a: { type: 'color', init: 0 } } },
    { ...module, extra: true },
  ])
    data({ modules: { m: bad } }, false)
  for (const bad of [
    'color',
    { type: 'float' },
    { type: 'uint', default: -1 },
    { type: 'uint', default: 4294967296 },
    { type: 'float', default: [1, 2, 3] },
    { type: 'vec3', default: 1 },
    { type: 'float', default: attr },
  ]) {
    data({ modules: { m: { parameters: { v: bad }, attributes: { a: valid } } } }, false)
  }
  for (const bad of [
    'memory',
    { name: 'memory' },
    { module: 'memory', prefix: '' },
    { module: 'memory', prefix: '1_bad' },
    { module: 'memory', args: { rate: { mul: [1] } } },
    { module: 'memory', map: { dose: 'a.b' } },
    { module: 'memory', other: 1 },
  ]) {
    data({ emitters: { spark: { use: [bad] } } }, false)
  }
  for (const bad of [
    { use: {} },
    { updateMode: 'sometimes' },
    { outputs: { alpha: 1 } },
    { outputs: { size: { attribute: '1' } } },
    { attributes: { v: { ...valid, update: { missing: 1 } } } },
    { publish: { channel: 'a', data: {} } },
    { publish: { on: 'tick', channel: 'a', data: { v: 1 } } },
    { publish: { on: 'death', channel: 'a', data: { v: 1 }, other: 1 } },
  ])
    data({ emitters: { spark: bad } }, false)
})

test('authoring bounds recursive trees before parsing deeply nested field points or conditional branches', () => {
  let nested = [0, 0, 0]
  for (let i = 0; i < 63; i++) nested = { field: 'wind', at: nested }
  read(nested)
  assert.equal(dataReadSchema.safeParse({ field: 'wind', at: nested }).success, false)
  const cycle = { field: 'wind' }
  cycle.at = cycle
  assert.equal(dataReadSchema.safeParse(cycle).success, false)
  let gate = { eq: [1, 2] }
  for (let i = 0; i < 1024; i++) gate = { not: gate }
  assert.equal(dataConditionSchema.safeParse(gate).success, false)
  let wide = { field: 'wind' }
  for (let i = 0; i < 12; i++) wide = { add: [wide, wide] }
  const result = dataSchema.safeParse({ emitters: { spark: { outputs: { offset: wide } } } })
  assert.equal(result.success, false)
  assert.deepEqual(result.error.issues[0].path, ['emitters', 'spark', 'outputs', 'offset'])
  assert.match(result.error.issues[0].message, /4096/)
})
test('static result types agree with VFX for numeric literals, operators and all vector overloads', async () => {
  const { compileDataRead } = await import('@threert/vfx')
  const inputs = [1, 0.25, [1, 2, 3]]
  const examples = [...inputs]
  for (const a of inputs) {
    for (const key of ['normalize', 'length']) examples.push({ [key]: a })
    examples.push({ component: [a, 2] })
    for (const b of inputs) {
      for (const key of ['add', 'sub', 'mul', 'div', 'min', 'max', 'dot']) examples.push({ [key]: [a, b] })
      examples.push({ if: [{ lt: [0, 1] }, a, b] })
      for (const c of inputs)
        for (const key of ['mix', 'clamp', 'smoothstep', 'vec3']) examples.push({ [key]: [a, b, c] })
    }
  }
  assert.equal(examples.length, 192)
  for (const value of examples)
    for (const type of ['float', 'vec3', 'uint']) {
      let accepted = true
      try {
        compileDataRead(value, type)
      } catch {
        accepted = false
      }
      const doc = { emitters: { unit: { attributes: { test: { type, init: value } } } } }
      assert.equal(dataSchema.safeParse(doc).success, accepted, JSON.stringify({ value, type }))
    }
  assert(!dataConditionSchema.safeParse({ lt: [[0, 0, 0], 1] }).success)
  assert(!dataReadSchema.safeParse({ field: 'wind', at: { add: [1, 2] } }).success)
  let chain = { particle: 'position' }
  for (let i = 0; i < 62; i++) chain = { mul: [0.95, chain] }
  assert(dataReadSchema.safeParse(chain).success)
})

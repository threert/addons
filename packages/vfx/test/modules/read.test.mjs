import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileDataRead, compileEmitterData, createFields } from '../../src/data/index.ts'

const read = (expression, type = 'float') => compileDataRead(expression, type).evaluate({})
const vector = expression => read(expression, 'vec3')
const at = pointer => error => error.name === 'EffectError' && error.pointer === pointer
const near = (a, b) => assert(Math.abs(a - b) < 1e-12, `${a} differs from ${b}`)

test('scalars and vectors support the same arithmetic, with explicit lane and broadcast rules', () => {
  assert.equal(read({ sub: [3, 8] }), -5)
  assert.equal(read({ div: [3, 4] }), 0.75)
  assert.equal(read({ min: [{ add: [2, 3] }, 4] }), 4)
  assert.equal(read({ max: [-10, { mul: [-1, 2] }] }), -2)
  assert.equal(read({ clamp: [7, 2, 5] }), 5)
  assert.equal(read({ clamp: [3, 6, 2] }), 2)
  assert.equal(read({ mix: [2, 4, 1.5] }), 5)
  assert.deepEqual(
    vector({
      add: [
        [1, 3, 5],
        [3, -1, -2],
      ],
    }),
    [4, 2, 3],
  )
  assert.deepEqual(
    vector({
      sub: [
        [1, 3, 5],
        [3, -1, -2],
      ],
    }),
    [-2, 4, 7],
  )
  assert.deepEqual(
    vector({
      min: [
        [1, 3, 5],
        [3, -1, -2],
      ],
    }),
    [1, -1, -2],
  )
  assert.deepEqual(
    vector({
      max: [
        [1, 3, 5],
        [3, -1, -2],
      ],
    }),
    [3, 3, 5],
  )
  assert.deepEqual(vector({ mul: [2, [1, 2, 3]] }), [2, 4, 6])
  assert.deepEqual(vector({ mul: [[1, 2, 3], -2] }), [-2, -4, -6])
  assert.deepEqual(
    vector({
      mul: [
        [1, 2, 3],
        [1, 2, 3],
      ],
    }),
    [1, 4, 9],
  )
  assert.deepEqual(vector({ div: [[1, 2, 3], 2] }), [0.5, 1, 1.5])
  assert.deepEqual(vector({ div: [6, [2, 3, -2]] }), [3, 2, -3])
  assert.deepEqual(vector({ clamp: [[-2, 0.5, 2], 0, 1] }), [0, 0.5, 1])
  assert.deepEqual(
    vector({
      clamp: [
        [-2, 0.5, 2],
        [0, 1, 2],
        [1, 2, 3],
      ],
    }),
    [0, 1, 2],
  )
  assert.deepEqual(vector({ mix: [[0, 0, 1], [1, 1, 0], 0.25] }), [0.25, 0.25, 0.75])
  assert.deepEqual(
    vector({
      mix: [
        [0, 0, 1],
        [1, 1, 0],
        [1, 0, 0.5],
      ],
    }),
    [1, 0, 0.5],
  )
})

test('zero divisors, zero vectors and coincident or reversed smoothstep edges are defined', () => {
  assert.equal(read({ div: [5, 0] }), 0)
  assert.deepEqual(
    vector({
      div: [
        [7, 1, 0],
        [0, 2, 0],
      ],
    }),
    [0, 0.5, 0],
  )
  assert.deepEqual(vector({ normalize: [0, 0, 0] }), [0, 0, 0])
  assert.equal(read({ smoothstep: [1, 1, 0.5] }), 0)
  assert.equal(read({ smoothstep: [1, 1, 1] }), 1)
  assert.equal(read({ smoothstep: [1, 0, 0.25] }), 0.84375)
  assert.deepEqual(vector({ smoothstep: [0, 1, [-0.5, 0.25, 2]] }), [0, 0.15625, 1])
  assert.deepEqual(
    vector({
      smoothstep: [
        [0, 1, 2],
        [2, 1, 0],
        [1, 1, 1],
      ],
    }),
    [0.5, 1, 0.5],
  )
})

test('vectors can be assembled and decomposed without untyped reads', () => {
  assert.equal(
    read({
      dot: [
        [1, -2, 3],
        [2, 4, 8],
      ],
    }),
    18,
  )
  assert.equal(read({ length: [0, 3, 4] }), 5)
  assert.deepEqual(vector({ normalize: [0, 3, 4] }), [0, 0.6, 0.8])
  near(read({ dot: [{ normalize: [1, 2, 3] }, { normalize: [1, 2, 3] }] }), 1)
  const v = vector({
    vec3: [
      { length: [3, 4, 0] },
      { component: [[1, 2, 3], 1] },
      {
        dot: [
          [1, 1, 1],
          [1, 2, 3],
        ],
      },
    ],
  })
  assert.deepEqual(v, [5, 2, 6])
  assert(Object.isFrozen(v))
})

test('comparisons and logical conditions type-check both branches, then execute only the selected one', () => {
  for (const [op, a, b] of [
    ['eq', 2, 2],
    ['ne', 2, 1],
    ['lt', 1, 2],
    ['lte', 2, 2],
    ['gt', 2, 1],
    ['gte', 2, 2],
  ]) {
    assert.equal(read({ if: [{ [op]: [a, b] }, 3, 4] }), 3)
    assert.equal(read({ if: [{ not: { [op]: [a, b] } }, 3, 4] }), 4)
  }
  const overflow = { mul: [2e38, 2] }
  const skipped = { gt: [overflow, 0] }
  assert.equal(read({ if: [{ or: [{ eq: [1, 1] }, skipped] }, 4, overflow] }), 4)
  assert.equal(read({ if: [{ and: [{ ne: [1, 1] }, skipped] }, overflow, 8] }), 8)
  assert.deepEqual(vector({ if: [{ lt: [1, 2] }, [1, 2, 3], [0, 0, 0]] }), [1, 2, 3])
  assert.throws(() => read({ if: [{ eq: [1, 1] }, 4, { attribute: 'missing' }] }), at('/read/if/2/attribute'))
})

test('overflow is reported at the offending arithmetic operation, even before a masking min', () => {
  for (const number of [Infinity, -Infinity, NaN, Number.MAX_VALUE])
    assert.throws(() => read(number), { name: 'EffectError' })
  assert.throws(() => read({ min: [{ mul: [2e38, 2] }, 0] }), at('/read/min/0/mul'))
  assert.throws(() => vector({ div: [[1, 2, 3], 1e-40] }), at('/read/div/0'))
  assert.throws(() => read({ add: [4294967295, 1] }, 'uint'), at('/read/add'))
  assert.throws(() => read({ sub: [2, 1] }, 'uint'), at('/read'))
})

test('standalone contexts validate the accessed inputs, including dynamic values hidden by a clamp or condition', () => {
  const scope = { attributes: { value: 'float' }, tables: { profile: { strength: 'float' } } }
  const p = compileDataRead({ clamp: [{ attribute: 'value' }, 0, 1] }, 'float', scope)
  assert.throws(() => p.evaluate({ attributes: { value: Infinity } }), at('/read/clamp/0'))
  const branch = compileDataRead({ if: [{ gt: [{ particle: 'time' }, 0] }, 0, 1] }, 'float')
  assert.throws(() => branch.evaluate({ time: NaN }), at('/read/if/0/gt/0'))
  assert.throws(() => compileDataRead({ mul: [Infinity, 2] }, 'float', {}, 'init', '/x'), at('/x/mul/0'))
  const table = compileDataRead({ table: 'profile', column: 'strength', row: 1 }, 'float', scope)
  assert.throws(() => table.evaluate({ tables: { profile: [{ strength: 1 }] } }), at('/read/row'))
  const recursive = {}
  recursive.add = [recursive, 0]
  assert.throws(() => compileDataRead(recursive, 'float'), at('/read/add/0'))
})

test('wrong shapes and stage-invalid references fail at source pointers before evaluation', () => {
  for (const [expr, suffix] of [
    [{ div: [1] }, '/div'],
    [{ length: 1 }, '/length'],
    [{ normalize: 1 }, '/normalize'],
    [{ max: [1, [1, 1, 1]] }, '/max'],
    [{ mix: [1, 2, [1, 2, 3]] }, '/mix'],
    [{ dot: [0, 1] }, '/dot/0'],
    [{ component: [[1, 2, 3], 3] }, '/component/1'],
    [{ smoothstep: [1, [0, 1, 2], 2] }, '/smoothstep'],
    [{ clamp: [1, 0, [1, 2, 3]] }, '/clamp'],
    [{ if: [{ lt: [[1, 2, 3], 2] }, 1, 2] }, '/if/0/lt'],
    [{ if: [true, 1, 0] }, '/if/0'],
    [{ if: [{ lt: [1, 2] }, [1, 1, 1], 2] }, '/if'],
    [{ if: [{ missing: [1, 2] }, 0, 1] }, '/if/0'],
    [{ if: [{ lt: [1, 2], gt: [1, 2] }, 0, 1] }, '/if/0/gt'],
    [{ vec3: [1, [1, 2, 3], 2] }, '/vec3/1'],
    [{ param: 'none' }, '/param'],
    [{ particle: 'delta' }, '/particle'],
    [{ add: [1, 2], bad: true }, '/bad'],
  ])
    assert.throws(() => compileDataRead(expr, 'float'), at('/read' + suffix))
})

test('standalone compilation exposes frozen, JSON-safe IR and read metadata for external execution', () => {
  const scope = {
    attributes: { amount: 'float' },
    fields: { heat: 'float' },
    tables: { rows: { a: 'float' } },
    channels: { bus: { fields: { w: 'float' }, lifetime: 1, capacity: 4, overflow: 'drop-oldest' } },
  }
  const lookup = { table: 'rows', column: 'a', row: 'particle' }
  const source = {
    if: [
      { lt: [{ particle: 'index' }, 3] },
      { add: [{ attribute: 'amount' }, { mul: [{ field: 'heat' }, lookup] }] },
      { channel: 'bus', column: 'w', source: 'a', fallback: 1 },
    ],
  }
  const plan = compileDataRead(source, 'float', scope, 'output', '/test')
  assert.deepEqual(
    plan.accesses.map(a => a.kind),
    ['particle', 'attribute', 'field', 'table', 'channel'],
  )
  assert.equal(plan.accesses[3].pointer, '/test/if/1/add/1/mul/1/table')
  assert.deepEqual(JSON.parse(JSON.stringify(plan.ir)), plan.ir)
  assert.equal(plan.ir.args[0].type, 'bool')
  assert.equal(plan.ir.args[2].source, 'a')
  assert.throws(() => {
    plan.ir.args[1].args[0].name = 'other'
  }, TypeError)
  lookup.column = 'lost'
  const state = {
    index: 1,
    attributes: { amount: 2 },
    fields: { sample: () => 3 },
    tables: { rows: [{ a: 4 }, { a: 5 }] },
    channels: { bus: [] },
  }
  assert.equal(plan.evaluate(state), 17)
  state.index = 5
  assert.equal(plan.evaluate(state), 1)
  state.channels.bus.push({ source: 'a', data: { w: 3 } }, { source: 'b', data: { w: 9 } })
  assert.equal(plan.evaluate(state), 3)
  assert.equal(compileDataRead({ particle: 'index' }, 'float').ir.op, 'float')
  assert.equal(compileDataRead({ particle: 'delta' }, 'float', {}, 'update').evaluate({ delta: 0.25 }), 0.25)
})

test('explicit sample points are independent even inside another field expression', () => {
  const scope = { fields: { heat: 'float', wind: 'vec3' } }
  const fields = createFields(scope.fields, [
    { id: 'air', field: 'wind', position: [0, 0, 0], radius: 1, value: [1, 0, 0] },
    { id: 'lamp', field: 'heat', position: [1, 0, 0], radius: 0.25, value: 3 },
  ]).at(0)
  const state = { fields, position: [0, 0, 0] }
  const probe = { field: 'heat', at: { add: [{ particle: 'position' }, { field: 'wind' }] } }
  const shifted = compileDataRead(probe, 'float', scope)
  assert.equal(compileDataRead({ field: 'heat' }, 'float', scope).evaluate(state), 0)
  assert.equal(shifted.evaluate(state), 3)
  assert.equal(compileDataRead({ field: 'heat', at: [1, 0, 0] }, 'float', scope).evaluate(state), 3)
  assert.equal(
    compileDataRead({ field: 'heat', at: { field: 'wind', at: [2, 0, 0] } }, 'float', scope).evaluate(state),
    0,
  )
  assert.deepEqual(state.position, [0, 0, 0])
  assert.deepEqual(
    shifted.accesses.map(a => a.pointer),
    ['/read/field', '/read/at/add/0/particle', '/read/at/add/1/field'],
  )
  assert.equal(shifted.ir.at.op, 'add')
  assert.equal(shifted.ir.at.args[1].name, 'wind')
  assert(Object.isFrozen(shifted.ir.at.args))
  const emitter = at =>
    compileEmitterData({ attributes: { level: { type: 'float', init: { field: 'heat', at } } } }, scope)
  assert.equal(emitter([1, 0, 0]).needsPose, false)
  assert.equal(emitter({ field: 'wind' }).needsPose, true)
  assert.equal(emitter({ particle: 'position' }).needsPose, true)
  const sorted = compileEmitterData(
    {
      attributes: {
        level: { type: 'float', init: { field: 'heat', at: { attribute: 'place' } } },
        place: { type: 'vec3', init: [1, 0, 0] },
      },
    },
    scope,
  )
  assert.deepEqual(
    sorted.init.map(a => a.name),
    ['place', 'level'],
  )
  for (const point of [1, { field: 'heat' }, { particle: 'age' }, [0, 0]]) {
    assert.throws(() => compileDataRead({ field: 'heat', at: point }, 'float', scope), at('/read/at'))
  }
  assert.throws(
    () => compileDataRead({ field: 'heat', at: { field: 'missing' } }, 'float', scope),
    at('/read/at/field'),
  )
  assert.throws(
    () => emitter({ vec3: [1, 2, { particle: 'delta' }] }),
    at('/emitter/attributes/level/init/at/vec3/2/particle'),
  )
})

test('depth and cost limits are shared by nested points, predicates and expanded module arguments', () => {
  const scope = { fields: { wind: 'vec3' } }
  let point = [0, 0, 0]
  for (let n = 0; n < 63; n++) point = { field: 'wind', at: point }
  assert.equal(compileDataRead(point, 'vec3', scope).ir.op, 'field')
  assert.throws(() => compileDataRead({ field: 'wind', at: point }, 'vec3', scope), /exceeds 64 levels/)
  let gate = { lt: [1, 2] }
  for (let n = 0; n < 62; n++) gate = { not: gate }
  assert.throws(() => compileDataRead({ if: [gate, 1, 2] }, 'float'), /exceeds 64 levels/)
  let wide = { field: 'wind' }
  for (let n = 0; n < 11; n++) wide = { add: [wide, wide] }
  assert.equal(compileDataRead({ field: 'wind', at: wide }, 'vec3', scope).ir.op, 'field')
  assert.throws(() => compileDataRead({ add: [wide, [0, 0, 0]] }, 'vec3', scope), /exceeds 4096 nodes/)
  const formula = {
    parameters: { x: 'vec3' },
    attributes: { v: { type: 'vec3', init: { add: [{ param: 'x' }, { param: 'x' }] } } },
  }
  assert.throws(
    () =>
      compileEmitterData(
        { use: [{ module: 'formula', args: { x: wide } }] },
        { ...scope, modules: { formula } },
      ),
    /exceeds 4096 nodes/,
  )
})

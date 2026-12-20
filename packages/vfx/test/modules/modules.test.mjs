import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileData, compileEmitterData, createData } from '../../src/data/index.ts'

const at = pointer => error => error.name === 'EffectError' && error.pointer === pointer
const emitter = () => ({
  type: 'emitter',
  settings: { output: { material: 'Ink' }, outputs: { glow: { material: 'Ink' } } },
})
const burst = (layer = 'spark') => ({
  id: layer,
  layer,
  index: 0,
  start: 0,
  lifetime: 3,
  end: 3,
  count: 2,
  position: [0, 0, 0],
  gain: 1,
  tint: [1, 1, 1],
})
const channel = { fields: { energy: 'float', color: 'vec3' }, capacity: 16, lifetime: 2, overflow: 'error' }
const energy = { attribute: 'energy' }
const charge = () => ({
  parameters: {
    start: 'float',
    rate: 'float',
    tone: { type: 'vec3', default: [1, 0.5, 0.25] },
    stop: { type: 'float', default: 1 },
  },
  attributes: {
    previous: { type: 'float', init: energy, update: energy },
    color: {
      type: 'vec3',
      init: { mul: [energy, { param: 'tone' }] },
      update: { mul: [energy, { param: 'tone' }] },
    },
    energy: {
      type: 'float',
      init: { param: 'start' },
      update: {
        if: [
          { lt: [{ particle: 'age' }, { param: 'stop' }] },
          { add: [energy, { mul: [{ particle: 'delta' }, { param: 'rate' }] }] },
          energy,
        ],
      },
    },
  },
})
const use = () => ({ module: 'charge', prefix: 'hot_', args: { start: energy, rate: 2 } })
const definition = () => ({
  id: 'Spark',
  layers: { spark: emitter(), ember: emitter() },
  data: {
    modules: { charge: charge() },
    channels: { bus: channel },
    emitters: {
      spark: {
        use: [
          use(),
          {
            module: 'charge',
            prefix: 'cold_',
            map: { energy: 'ice' },
            args: {
              start: 3,
              rate: 1,
              tone: [0, 1, 0],
              stop: 0.5,
            },
          },
        ],
        attributes: { energy: { type: 'float', init: { add: [1, { particle: 'index' }] } } },
        outputs: { gain: { attribute: 'hot_energy' }, tint: { attribute: 'cold_color' } },
        publish: {
          channel: 'bus',
          data: { energy: { attribute: 'hot_energy' }, color: { attribute: 'hot_color' } },
        },
      },
      ember: { use: [{ module: 'charge', args: { start: 8, rate: 4 } }] },
    },
  },
})
const bind = (type, read) => ({ type, read })
function open(t, definition, bindings) {
  const data = compileData(definition, {}, bindings)
  const runtime = createData({ definition, data, parts: {} })
  t.after(() => runtime.dispose())
  return { data, runtime }
}
test('two uses and two emitters own independent attributes and receive caller-scoped arguments', t => {
  const source = definition(),
    { data, runtime } = open(t, source)
  const spark = burst(),
    ember = burst('ember')
  const start = runtime.advance(0, [spark, ember])
  const plan = data.emitters.spark
  assert(Object.isFrozen(plan.init))
  assert(Object.isFrozen(plan.update[0].read.ir))
  const names = plan.init.map(a => a.name)
  assert(names.indexOf('energy') < names.indexOf('hot_energy'))
  assert(names.indexOf('hot_energy') < names.indexOf('hot_color'))
  assert(names.indexOf('ice') < names.indexOf('cold_previous'))
  assert(!JSON.stringify(plan.update.map(a => a.read.ir)).includes('"param"'))
  assert(
    plan.accesses.some(
      a => a.pointer === '/data/emitters/spark/use/0/args/start/attribute' && a.name === 'energy',
    ),
  )
  assert(
    plan.accesses.some(
      a => a.pointer === '/data/modules/charge/attributes/previous/init/attribute' && a.name === 'ice',
    ),
  )
  assert.deepEqual(
    runtime.read('bus').map(r => [r.data.energy, r.data.color]),
    [
      [1, [1, 0.5, 0.25]],
      [2, [2, 1, 0.5]],
    ],
  )
  source.data.modules.charge.parameters.tone.default[0] = 999
  source.data.emitters.spark.use[0].args.rate = 999
  const quarter = runtime.advance(0.25, [spark, ember])
  const a = quarter.particle(spark, 0)
  assert.equal(a.attributes.energy, 1)
  assert.equal(a.gain, 1.5)
  assert.equal(a.attributes.hot_previous, 1)
  assert.equal(a.attributes.ice, 3.25)
  assert.deepEqual(a.attributes.hot_color, [1, 0.5, 0.25])
  assert.deepEqual(a.tint, [0, 3, 0])
  assert.equal(quarter.particle(spark, 1).attributes.hot_energy, 2.5)
  assert.equal(quarter.particle(ember, 0).attributes.energy, 9)
  const half = runtime.advance(0.5, [spark, ember]).particle(spark, 0)
  assert.equal(half.gain, 2)
  assert.equal(half.attributes.ice, 3.25)
  assert.equal(half.attributes.hot_previous, 1.5)
  assert.deepEqual(half.tint, [0, 3.25, 0])
  const stable = runtime.advance(1, [spark, ember])
  assert.equal(stable.particle(spark, 0).gain, 2)
  assert.equal(runtime.advance(1, [spark, ember]).particle(spark, 0).gain, 2)
  assert.equal(runtime.stats.published, 2)
  assert.equal(runtime.stats.attributes, 20)
  runtime.dispose()
  assert.equal(runtime.stats.attributes, 0)
  assert.equal(start.particle(spark, 0).gain, 1)
  assert.equal(quarter.particle(spark, 0).gain, 1.5)
  assert.throws(() => {
    a.attributes.hot_color[2] = 0
  }, TypeError)
})

test('standalone emitter compiler preserves dependency order, external reads and previous-row updates', () => {
  const scope = { modules: { charge: charge() }, attributes: { energy: 'float' } }
  const plan = compileEmitterData({ use: [use()] }, scope)
  assert.equal(plan.init[0].name, 'hot_energy')
  assert.equal(plan.init[0].read({ attributes: { energy: 7 } }), 7)
  const row = { attributes: { hot_energy: 4 }, delta: 0.25, time: 0.5, burst: { start: 0 } }
  const updated = Object.fromEntries(plan.update.map(a => [a.name, a.read(row)]))
  assert.deepEqual(updated, { hot_energy: 4.5, hot_previous: 4, hot_color: [4, 2, 1] })
  assert.equal(row.attributes.hot_energy, 4)
  assert.equal(plan.update.find(a => a.name === 'hot_energy').read.ir.op, 'if')
  const simple = { modules: { trail: { attributes: { count: { type: 'uint', init: 0 } } } } }
  assert.equal(compileEmitterData({ use: [{ module: 'trail' }] }, simple).init[0].name, 'count')
  assert.throws(() => compileEmitterData({ use: ['trail'] }, simple), at('/emitter/use/0'))
  assert.throws(
    () => compileEmitterData({ attributes: { energy: { type: 'float', init: 1 } } }, scope),
    at('/emitter/attributes/energy'),
  )
})

test('module errors locate a bad declaration, a use-site argument, or a renamed cycle', () => {
  const base = '/data/emitters/spark/use/0',
    mod = '/data/modules/charge'
  for (const [change, pointer] of [
    [
      (_m, u) => {
        u.module = 'missing'
      },
      base + '/module',
    ],
    [
      (_m, u) => {
        u.prefix = '1bad'
      },
      base + '/prefix',
    ],
    [
      (_m, u) => {
        u.prefix = ''
      },
      base + '/prefix',
    ],
    [
      (_m, u) => {
        u.prefix = 'x'.repeat(48)
      },
      base + '/prefix',
    ],
    [
      (_m, u) => {
        u.map = { other: 'custom' }
      },
      base + '/map/other',
    ],
    [
      (_m, u) => {
        u.map = { previous: 'hot_energy' }
      },
      base,
    ],
    [
      (_m, u) => {
        u.map = { energy: 'hot_previous' }
      },
      base + '/map/energy',
    ],
    [
      (_m, u) => {
        u.map = { energy: '1abc' }
      },
      base + '/map/energy',
    ],
    [
      (_m, u) => {
        u.args.rate = [1, 2, 3]
      },
      base + '/args/rate',
    ],
    [
      (_m, u) => {
        u.args.extra = 0
      },
      base + '/args/extra',
    ],
    [
      (_m, u) => {
        delete u.args.rate
      },
      base + '/args/rate',
    ],
    [
      (_m, u) => {
        u.args.rate = { param: 'stop' }
      },
      base + '/args/rate/param',
    ],
    [
      (_m, u) => {
        u.args.start = { particle: 'delta' }
      },
      base + '/args/start/particle',
    ],
    [
      (_m, u) => {
        u.args.start = { attribute: 'hot_energy' }
      },
      base + '/args/start/attribute',
    ],
    [
      m => {
        m.parameters.tone.default = 1
      },
      mod + '/parameters/tone/default',
    ],
    [
      m => {
        delete m.parameters.tone.default
      },
      mod + '/parameters/tone/default',
    ],
    [
      m => {
        m.parameters.start = 'bool'
      },
      mod + '/parameters/start',
    ],
    [
      m => {
        m.parameters.unknown = { type: 'float', default: 1 }
      },
      mod + '/parameters/unknown',
    ],
    [
      m => {
        m.attributes.energy.init = { param: 'absent' }
      },
      mod + '/attributes/energy/init/param',
    ],
    [
      m => {
        m.attributes.energy.init = { attribute: 'missing' }
      },
      mod + '/attributes/energy/init/attribute',
    ],
  ]) {
    const d = definition()
    change(d.data.modules.charge, d.data.emitters.spark.use[0])
    assert.throws(() => compileData(d, {}), at(pointer), pointer)
  }
})

test('expanded argument reads retain stage restrictions and pose requirements', () => {
  const d = definition(),
    spark = d.data.emitters.spark
  spark.use[0].args.rate = { channel: 'bus', column: 'energy', fallback: 1 }
  assert.equal(compileData(d, {}).emitters.spark.needsPose, false)
  spark.updateMode = 'fixed'
  assert.throws(() => compileData(d, {}), at('/data/emitters/spark/use/0/args/rate/channel'))
  delete spark.updateMode
  d.data.fields = { heat: 'float' }
  spark.use[0].args.rate = { field: 'heat' }
  const plan = compileData(d, {}).emitters.spark
  assert.equal(plan.needsPose, true)
  assert.equal(plan.birthFields, false)
  spark.use[0].args.start = { field: 'heat' }
  assert.equal(compileData(d, {}).emitters.spark.birthFields, true)
})

test('material-only readers do not need data declarations or allocate attributes', t => {
  const d = { id: 'Spark', layers: { spark: emitter() } }
  assert.equal(compileData(d, {}, {}), undefined)
  assert.equal(compileData(d, {}, { spark: { main: {} } }), undefined)
  const { data, runtime } = open(t, d, {
    spark: {
      main: { mask: bind('float', { div: [{ particle: 'index' }, 2] }) },
      glow: { color: bind('vec3', { vec3: [1, { particle: 'index' }, 0] }) },
    },
  })
  assert.equal(data.emitters.spark.needsPose, false)
  assert.equal(data.emitters.spark.materials.main.mask.ir.op, 'div')
  const b = burst(),
    frame = runtime.advance(0.25, [b])
  assert.equal(frame.particle(b, 0).materials.main.mask, 0)
  const ports = frame.particle(b, 1).materials
  assert.equal(ports.main.mask, 0.5)
  assert.deepEqual(ports.glow.color, [1, 1, 0])
  assert.throws(() => {
    ports.main.mask = 42
  }, TypeError)
  assert.throws(() => {
    ports.glow.color[0] = 4
  }, TypeError)
  assert.equal(runtime.stats.attributes, 0)
  assert.equal(
    compileData(d, {}, { spark: { main: { world: bind('vec3', { particle: 'position' }) } } }).emitters.spark
      .needsPose,
    true,
  )
  const field = compileData(
    d,
    { fields: [{ id: 'heat', type: 'float' }] },
    { spark: { main: { f: bind('float', { field: 'heat' }) } } },
  )
  assert.equal(field.emitters.spark.needsPose, true)
  assert.throws(
    () => compileData(d, {}, { spark: { main: { value: bind('float', [0, 0, 0]) } } }),
    at('/layers/spark/settings/output/bindings/value'),
  )
  assert.throws(
    () => compileData(d, {}, { spark: { glow: { edge: bind('float', { attribute: 'unknown' }) } } }),
    at('/layers/spark/settings/outputs/glow/bindings/edge/attribute'),
  )
})

test('different material outputs use the same particle state, including this frame’s published channel', t => {
  const bindings = {
    spark: {
      main: { light: bind('float', { clamp: [{ attribute: 'hot_energy' }, 0, 2] }) },
      glow: {
        tint: bind('vec3', { attribute: 'hot_color' }),
        pulse: bind('float', { channel: 'bus', column: 'energy', fallback: 0 }),
      },
    },
  }
  const { runtime } = open(t, definition(), bindings)
  const b = burst(),
    frame = runtime.advance(0.25, [b])
  const first = frame.particle(b, 0),
    second = frame.particle(b, 1)
  assert.equal(first.materials.main.light, 1.5)
  assert.equal(second.materials.main.light, 2)
  assert.deepEqual(first.materials.glow.tint, [1, 0.5, 0.25])
  assert.deepEqual(second.materials.glow.tint, [2, 1, 0.5])
  assert.equal(first.materials.glow.pulse, 2)
  assert.equal(runtime.stats.attributes, 14)
})

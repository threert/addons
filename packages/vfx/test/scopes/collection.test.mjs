import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { environment, spark, source } from './fixture.ts'
import {
  ParameterCollection,
  CollectionError,
  compileEffect,
  VfxPlayer,
  runPlayback,
  comparePlayback,
} from '../../src/index.ts'
import {
  ParameterCollection as Shared,
  parameterCollectionSchema,
  librarySchema,
  bindingsFor,
} from '@threert/authoring'
import { link } from '@threert/authoring/link'
import { createGlobalInputs, ParameterCollection as MaterialCollection } from '@threert/materials/programs'
import { prepareLibrary } from '../../../../examples/foundry/host.ts'

const doc = (...effects) => ({
  globals: structuredClone(environment),
  materials: { Ember: { source } },
  effects: effects.length ? effects : [spark()],
})
const fx = () => link(doc()).effects.get('Spark')
const rejects = (fn, pointer) => assert.throws(fn, { pointer })
const rows = h => h.frame.parameters
test('copy-on-write snapshots and atomic publication are identical in all three projections', () => {
  for (const Factory of [Shared, MaterialCollection, ParameterCollection]) {
    const defs = structuredClone(environment)
    const table = new Factory(defs)
    const first = table.snapshot()
    assert(Object.isFrozen(table) && Object.isFrozen(first.values) && Object.isFrozen(first.values.sky))
    defs.heat.range[1] = 10
    defs.wind.default[0] = 0.3
    assert(Object.isFrozen(table.definitions.heat.range))
    assert.equal(table.get('wind')[0], 0)
    assert.equal(table.version, 0)
    const incoming = [0, -1, 0.2]
    const newer = table.update({ heat: 0.7, wind: incoming })
    assert.equal(newer.version, 1)
    incoming[0] = 1
    assert.deepEqual(table.get('wind'), [0, -1, 0.2])
    assert.equal(first.values.heat, 0.5)
    assert.equal(table.update({ heat: 0.7, wind: [0, -1, 0.2] }), newer)
    rejects(() => table.update({ heat: 0.2, wind: [1, -2, 0] }), '/values/wind/1')
    rejects(() => table.update({ heat: 3 }), '/values/heat')
    rejects(() => table.set('sky', [0, 1, Number.MAX_VALUE]), '/values/sky/2')
    rejects(() => table.get('toString'), '/values/toString')
    rejects(() => table.update({ heat: 1, 'odd/~': 1 }), '/values/odd~1~0')
    rejects(() => table.update({ wind: Array(1).concat(0, 1) }), '/values/wind')
    let reads = 0
    rejects(
      () =>
        table.update({
          get heat() {
            reads++
            return 1
          },
        }),
      '/values/heat',
    )
    assert.equal(reads, 0)
    assert.equal(table.snapshot(), newer)
    assert.equal(table.reset('heat').values.heat, 0.5)
    assert.equal(table.get('wind')[1], -1)
    assert.deepEqual(table.reset().values, first.values)
    assert.equal(table.version, 3)
    assert.equal(table.reset().version, 3)
  }
})
test('Zod and runtime reject the same malformed global declarations', () => {
  for (const defs of [
    {},
    { constructor: environment.sky },
    { 'bad~name': environment.wind },
    { v: { ...environment.wind, range: [1, 0] } },
    { v: { ...environment.wind, default: [0, 1, 2] } },
    { v: { ...environment.sky, default: [-1, 0, 0] } },
    { v: { ...environment.sky, space: 'srgb' } },
    { v: { ...environment.heat, unit: 'degrees2' } },
    { v: { ...environment.sky, unit: 'ratio' } },
    { v: { ...environment.heat, default: Number.MAX_VALUE } },
    { v: { ...environment.heat, global: 'heat' } },
  ]) {
    assert.equal(parameterCollectionSchema.safeParse(defs).success, false)
    assert.throws(() => new ParameterCollection(defs), CollectionError)
    assert.throws(
      () => new MaterialCollection(defs),
      e => e.name === 'CollectionError' && e.pointer.startsWith('/globals'),
    )
  }
})
test('live, captured and overridden values survive pause, reset, re-entry and shared-world playback', t => {
  const a = spark(),
    b = spark('Locked')
  b.params.heat.read = 'once'
  b.params.wind.read = 'once'
  const data = link(doc(a, b))
  const globals = new MaterialCollection(environment)
  const player = new VfxPlayer({ globals }),
    world = new VfxPlayer({ globals })
  t.after(() => {
    player.dispose()
    world.dispose()
  })
  const h = player.play(data.effects.get('Spark')),
    locked = player.play(data.effects.get('Locked'))
  const local = world.play(data.effects.get('Spark'), { parameters: { heat: 0, wind: [-0.75, 0, 1] } })
  player.update(0.1)
  world.update(0.15)
  assert.equal(rows(h).heat, 0.5)
  assert.deepEqual(rows(local).wind, [-0.75, 0, 1])
  const old = rows(h)
  globals.update({ heat: 0.8, sky: [0.6, 1, 2], wind: [0.1, 0.2, 0.3] })
  player.update(0)
  world.update(0)
  assert.deepEqual(rows(h), { heat: 0.8, sky: [0.6, 1, 2], wind: [0.1, 0.2, 0.3], edge: 2 })
  assert.equal(rows(locked).heat, 0.5)
  assert.deepEqual(rows(locked).wind, environment.wind.default)
  assert.deepEqual(rows(locked).sky, [0.6, 1, 2])
  assert.equal(rows(local).heat, 0)
  assert.equal(old.heat, 0.5)
  rejects(() => locked.resetParameter('wind'), '/parameters/wind')
  rejects(() => locked.setParameter('heat', 0.5), '/parameters/heat')
  rejects(() => h.setParameter('heat', 2), '/parameters/heat')
  rejects(() => h.setParameter('wind', [2, 1, 0]), '/parameters/wind/0')
  rejects(() => h.resetParameter('other'), '/parameters/other')
  h.setParameter('heat', 0)
  h.setParameter('edge', 4)
  local.resetParameter('wind')
  globals.set('heat', 0.9)
  player.update(0)
  world.update(0)
  assert.equal(rows(h).edge, 4)
  assert.equal(rows(h).heat, 0)
  assert.deepEqual(rows(local).wind, [0.1, 0.2, 0.3])
  h.resetParameter('heat')
  h.resetParameter('edge')
  globals.set('heat', 0.8)
  player.update(0)
  assert.equal(rows(h).heat, 0.8)
  assert.equal(rows(h).edge, 2)
  assert.equal(h.time, 0.1)
  h.dispose()
  rejects(() => h.resetParameter('heat'), '/state')
  assert.equal(globals.get('heat'), 0.8)
})
test('one snapshot spans callbacks, delayed children, captured values and forwarded vectors', t => {
  const sub = spark('Sub'),
    top = spark('Parent')
  sub.params.sky.read = 'once'
  top.parts = { mist: { effect: 'Sub', start: 0.2, parameters: { wind: { param: 'wind' } } } }
  const { effects } = link(doc(top, sub))
  const globals = new Shared(environment),
    player = new VfxPlayer({ globals })
  t.after(() => player.dispose())
  const edit = () => globals.update({ heat: 1, sky: [0.2, 0.8, 0.7] })
  const a = player.play(effects.get('Parent'), { createOutput: () => ({ update: edit, dispose() {} }) })
  const b = player.play(effects.get('Parent'), { parameters: { wind: [0.5, 0, 0] } })
  player.update(0.2)
  const child = () => b.frame.parts[0].frame.parameters
  assert.equal(rows(a).heat, 0.5)
  assert.equal(rows(b).heat, 0.5)
  assert.deepEqual(child().sky, environment.sky.default)
  assert.deepEqual(child().wind, [0.5, 0, 0])
  b.resetParameter('wind')
  player.update(0)
  assert.deepEqual(child().sky, environment.sky.default)
  assert.deepEqual(rows(b).sky, [0.2, 0.8, 0.7])
  assert.equal(child().heat, 1)
  assert.deepEqual(child().wind, environment.wind.default)
})
test('reject missing and incompatible global sources before admitting plays or parts', () => {
  const d = doc()
  const a = fx()
  rejects(() => new VfxPlayer().play(a, { parameters: { heat: 1 } }), '/params/heat/global')
  for (const decl of [
    environment.sky,
    { ...environment.wind, unit: 'm' },
    { ...environment.wind, range: [-2, 1] },
  ]) {
    d.globals.wind = decl
    const validation = librarySchema.safeParse(d)
    assert.equal(validation.success, false)
    assert.deepEqual(validation.error.issues.at(-1).path, ['effects', 0, 'params', 'wind', 'global'])
    const player = new VfxPlayer({ globals: new ParameterCollection(d.globals) })
    rejects(() => player.play(a), '/params/wind/global')
    assert.equal(player.activeCount, 0)
    player.dispose()
  }
  const { effects } = link(doc({ id: 'Root', parts: { sub: { effect: 'Spark', start: 20 } } }, spark()))
  rejects(() => new VfxPlayer().play(effects.get('Root')), '/effects/Spark/params/heat/global')
})
test('material host, authoring choices and VFX agree on type, bounds and unit', () => {
  const {
    programs: [program],
    globals,
  } = prepareLibrary(librarySchema.parse(doc()))
  const { spec } = program
  const host = createGlobalInputs(spec, globals, { gain: 'heat', flowDirection: 'wind', tint: 'sky' })
  const { gain, flowDirection, tint } = host.inputs
  assert.equal(gain.value, 0.5)
  assert.deepEqual(flowDirection.value.toArray(), environment.wind.default)
  globals.update({ heat: 0.3, wind: [0.8, 0, 0.25], sky: [1.2, 0.3, 0.5] })
  assert.equal(host.sync(), globals.snapshot())
  assert.equal(gain.value, 0.3)
  assert.deepEqual(flowDirection.value.toArray(), [0.8, 0, 0.25])
  assert.deepEqual(tint.value.toArray(), [1, 0.3, 0.5])
  assert.equal(host.inputs.gain, gain)
  for (const [port, ref] of [
    ['seed', 'heat'],
    ['gain', 'sky'],
    ['rimPower', 'heat'],
    ['tint', 'wind'],
    ['flowDirection', 'sky'],
    ['gain', 'missing'],
  ]) {
    assert.throws(() => createGlobalInputs(spec, globals, { [port]: ref }), { path: '/bindings/' + port })
  }
  assert.throws(
    () =>
      createGlobalInputs(spec, new ParameterCollection({ heat: { ...environment.heat, range: [0, 9] } }), {
        gain: 'heat',
      }),
    { code: 'GLOBAL_RANGE_MISMATCH' },
  )
  const schema = bindingsFor(spec, { params: spark().params, output: 'sprite' })
  for (const [p, key] of [
    ['gain', 'heat'],
    ['tint', 'sky'],
    ['flowDirection', 'wind'],
  ]) {
    assert(schema.safeParse({ [p]: { param: key } }).success)
    for (const wrong of ['heat', 'sky', 'wind'].filter(k => k !== key)) {
      assert.equal(schema.safeParse({ [p]: { param: wrong } }).success, false)
      const target = spark()
      target.layers.unit.settings.output.bindings[p] = { param: wrong }
      rejects(
        () => compileEffect(target, link(doc()).resources),
        '/layers/unit/settings/output/bindings/' + p + '/param',
      )
    }
  }
})
test('portable scripts replay global updates and clearing a live override at exact command pointers', () => {
  const program = fx(),
    update = values => ({ op: 'globals', values })
  const script = {
    globals: environment,
    frames: [
      { dt: 0.1 },
      { dt: 0, commands: [update({ heat: 0.8 }), { op: 'parameter', name: 'heat', value: 0.1 }] },
      { dt: 0, commands: [{ op: 'resetParameter', name: 'heat' }] },
      { dt: 0, commands: [update({ wind: [0.3, -0.1, 0.2] })] },
    ],
  }
  const report = runPlayback(program, script)
  assert.deepEqual(
    report.frames.map(f => f.play.frame.parameters.heat),
    [0.5, 0.1, 0.8, 0.8],
  )
  assert.deepEqual(report.frames.at(-1).play.frame.parameters.wind, [0.3, -0.1, 0.2])
  assert(comparePlayback(program, JSON.parse(JSON.stringify(report))).equal)
  const changed = structuredClone(report)
  changed.script.frames[1].commands[0].values.heat = 0.9
  assert.equal(comparePlayback(program, changed).equal, false)
  for (const [cmd, path] of [
    [update({ wind: [1, 0, 2] }), 'values/wind/2'],
    [update({ bad: 1 }), 'values/bad'],
    [{ op: 'resetParameter', name: 'bad' }, 'name'],
  ]) {
    rejects(
      () => runPlayback(program, { globals: environment, frames: [{ dt: 0, commands: [cmd] }] }),
      '/frames/0/commands/0/' + path,
    )
  }
  rejects(
    () =>
      runPlayback(program, { globals: { wind: { ...environment.wind, unit: 'u' } }, frames: [{ dt: 0 }] }),
    '/globals/wind/unit',
  )
})
test('a range mismatch in a forwarded vector is rejected at the parent edge', () => {
  const direct = spark()
  const parent = {
    id: 'Parent',
    params: { wind: { ...direct.params.wind, range: [-1, 2] } },
    parts: { one: { effect: 'Spark', parameters: { wind: { param: 'wind' } } } },
  }
  rejects(() => link(doc(parent, direct)), '/effects/0/parts/one/parameters/wind')
})
test('a double-sided mesh material can override the default culling mode', () => {
  const load = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'))
  const library = load('../fixtures/samples/resources.json'),
    document = load('Forge.library.json')
  const { plans } = link(document, { materials: new Map(), meshes: new Set(Object.keys(library.meshes)) })
  assert.equal(plans.get('Alloy').spec.render.side, 'double')
  const local = structuredClone(document)
  delete local.materials.Alloy.render
  assert.equal(
    link(local, { materials: new Map(), meshes: new Set(Object.keys(library.meshes)) }).plans.get('Alloy')
      .spec.render.side,
    'front',
  )
})
test('a bad host publication changes neither uniforms nor active plays and the following update recovers', t => {
  const {
    programs: [program],
    globals,
  } = prepareLibrary(librarySchema.parse(doc()))
  const data = structuredClone(globals.snapshot())
  const adapter = { definitions: structuredClone(environment), snapshot: () => data }
  const host = createGlobalInputs(program.spec, adapter, { gain: 'heat', flowDirection: 'wind', tint: 'sky' })
  const player = new VfxPlayer({ globals: adapter })
  t.after(() => player.dispose())
  const a = fx(),
    plays = [player.play(a), player.play(a)]
  player.update(0.01)
  const first = host.sync(),
    old = plays.map(h => h.frame)
  adapter.definitions.wind.range[1] = 9
  data.values.heat = 0.9
  data.version++
  delete data.values.wind
  const invalid = path => {
    rejects(() => host.sync(), path)
    rejects(() => player.update(0.1), path)
    assert.equal(host.inputs.gain.value, 0.5)
    assert.deepEqual(
      plays.map(h => h.frame),
      old,
    )
    assert.equal(player.activeCount, 2)
  }
  invalid('/values/wind')
  data.values.wind = [0, 2, 0]
  invalid('/values/wind/1')
  data.values.wind = [0, 1, 0]
  data.values.extra = 1
  invalid('/values/extra')
  delete data.values.extra
  data.version = -1
  invalid('/globals')
  data.version = 1
  const next = host.sync()
  assert.equal(host.inputs.gain.value, 0.9)
  assert.deepEqual(host.inputs.flowDirection.value.toArray(), [0, 1, 0])
  player.update(0.1)
  for (const h of plays) assert.equal(rows(h).heat, 0.9)
  data.values.wind[1] = -0.2
  assert.deepEqual(next.values.wind, [0, 1, 0])
  assert.equal(first.values.heat, 0.5)
  assert.deepEqual(rows(plays[0]).wind, [0, 1, 0])
})

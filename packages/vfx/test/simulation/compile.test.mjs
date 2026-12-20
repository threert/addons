import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, createSimulation, EffectError } from '../../src/index.ts'
import { resources, schema, emit, definition, scene, burst, open } from './fixture.mjs'

const pointer = path => error => error instanceof EffectError && error.pointer === path
const floor = (response, rest = {}) => ({ surface: 'floor', response, ...rest })

test('ordinary emitters allocate no simulation, named blocks are validated and immutable', () => {
  const ordinary = emit()
  delete ordinary.simulation
  const program = compileEffect(definition(ordinary), resources)
  assert.equal(program.simulation, undefined)
  assert.equal(createSimulation(program), undefined)
  const blocks = {
    weather: [
      { kind: 'gravity', value: [0, -10, 0] },
      { kind: 'field', field: 'wind', scale: 0.5 },
    ],
    slow: { kind: 'drag', rate: 0.7 },
  }
  const def = definition(
    emit({
      behaviors: ['weather', 'slow'],
      onBirth: 'born',
      onDeath: 'expired',
      contact: floor('rest', { signal: 'land' }),
    }),
    { ...scene, behaviors: blocks, data: { fields: { wind: 'vec3' } } },
  )
  const plan = compileEffect(def, resources)
  blocks.weather[0].value[1] = 5
  assert.equal(plan.simulation.layers.spark.behaviors[0].value[1], -10)
  assert(Object.isFrozen(plan.simulation.layers.spark.behaviors[0].value))
  assert.deepEqual(plan.simulation.signals, ['born', 'expired', 'land'])
  assert.deepEqual(plan.resources.fields, ['wind'])
  assert.equal(plan.simulation.layers.spark.hz, 120)
})

test('invalid authoring data fails with source-relative pointers before playback', () => {
  const prefix = '/layers/spark/simulation'
  for (const [simulation, field] of [
    [{ hz: 0 }, '/hz'],
    [{ hz: 3.2 }, '/hz'],
    [{ hz: 1001 }, '/hz'],
    [{ unknown: 0 }, '/unknown'],
    [{ behaviors: ['unresolved'] }, '/behaviors/0'],
    [{ behaviors: [{ kind: 'force', value: [1, 2] }] }, '/behaviors/0/value'],
    [{ behaviors: [{ kind: 'unknown' }] }, '/behaviors/0/kind'],
    [{ behaviors: [{ kind: 'drag', rate: -0.1 }] }, '/behaviors/0/rate'],
    [{ behaviors: [{ kind: 'field', field: 'density' }] }, '/behaviors/0/field'],
    [
      { behaviors: [{ kind: 'attract', target: { binding: 'target' }, strength: 4 }] },
      '/behaviors/0/target/binding',
    ],
    [{ contact: floor('bounce', { restitution: 1.1 }) }, '/contact/restitution'],
    [{ contact: floor('bounce', { once: 1 }) }, '/contact/once'],
    [{ contact: floor('sink') }, '/contact/response'],
    [{ onDeath: 'absent' }, '/onDeath'],
    [{ spawn: { surface: 'absent' } }, '/spawn/surface'],
    [{ path: { id: 'trail', mode: 'wind' } }, '/path/mode'],
    [{ path: { id: 'trail', to: 2 } }, '/path/to'],
    [{ path: { id: 'trail' }, spawn: { surface: 'floor' } }, '/spawn'],
  ]) {
    const source = definition(emit(simulation), {
      ...scene,
      data: { fields: { density: 'float' } },
      paths: { trail: { kind: 'line', from: [0, 0, 0], to: [1, 0, 0] } },
    })
    assert.throws(() => compileEffect(source, resources), pointer(prefix + field))
  }
  const bad = s => definition(emit({ onBirth: 'born' }), s)
  assert.throws(
    () => compileEffect(bad({ signals: { born: { ...schema, extra: 'ratio' } } }), resources),
    pointer(prefix + '/onBirth'),
  )
  const cyclic = bad(scene)
  cyclic.timeline.launch.on = 'born'
  assert.throws(() => compileEffect(cyclic, resources), pointer('/timeline/launch/on'))
  delete cyclic.timeline.launch.on
  Object.assign(cyclic.timeline.launch, { every: 0.5, until: 'born' })
  assert.throws(() => compileEffect(cyclic, resources), pointer('/timeline/launch/until'))
  assert.throws(
    () => compileEffect(definition(emit(), { behaviors: { unused: { kind: 'force' } } }), resources),
    pointer('/behaviors/unused/value'),
  )
})

test('replay clocks, disposal, stale lookups and the independent simulation pool are checked', t => {
  const b = burst(),
    { run, simulation } = open(t, definition(emit({ behaviors: [{ kind: 'drag', rate: 1 }] })))
  const frame = run(0.3, b)
  assert.throws(() => frame.particle({ ...b }, 0), pointer('/layers/spark/simulation'))
  assert.throws(() => frame.particle(b, 1), pointer('/layers/spark/simulation'))
  assert.throws(() => run(0.1, b), pointer('/time'))
  assert.throws(() => run(0.31, { ...b, count: 2 ** 20 + 1 }), pointer('/layers/spark/simulation'))
  assert.equal(frame.stats.particles, 1)
  simulation.dispose()
  simulation.dispose()
  assert.equal(simulation.stats.disposed, true)
  assert.equal(simulation.stats.particles, 0)
  assert.equal(frame.particle(b, 0).age, 0.3)
  assert.throws(() => run(0.4, b), pointer('/simulation'))
})

test('invalid playback transforms and whole-generation limits fail before allocating particle slots', () => {
  const program = compileEffect(definition(), resources)
  for (const [opts, key] of [
    [{ seed: -1 }, 'seed'],
    [{ scale: 0 }, 'scale'],
    [{ quaternion: [0, 0, 0, 0] }, 'quaternion'],
  ]) {
    assert.throws(() => createSimulation(program, opts), pointer('/' + key))
  }
  const sim = createSimulation(program)
  const b = burst({ count: 1 << 20 })
  assert.throws(() => sim.advance(0, [b, burst({ id: 'extra' })]), pointer('/layers/spark/simulation'))
  assert.equal(sim.stats.particles, 0)
  assert.equal(sim.advance(0, [burst()]).stats.spawned, 1)
  sim.dispose()
})

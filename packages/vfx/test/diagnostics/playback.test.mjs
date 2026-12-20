import test from 'node:test'
import assert from 'node:assert/strict'
import {
  compileEffect,
  EffectError,
  comparePlayback,
  compareSnapshots,
  runPlayback,
  snapshotPlay,
  VfxPlayer,
} from '../../src/index.ts'
import { definition, emit, resources, schema } from '../simulation/fixture.mjs'

function fails(fn, pointer) {
  assert.throws(fn, e => e instanceof EffectError && e.pointer === pointer)
}
const roundtrip = v => JSON.parse(JSON.stringify(v))
const spark = () => definition(emit({ behaviors: [{ kind: 'gravity', value: [0, -2, 0] }] }))

test('ordered playback replays real commands, typed rows, moving bindings and disposal', () => {
  const fx = spark()
  fx.bindings = { tip: { type: 'point3', space: 'world', missing: 'freeze' } }
  fx.layers.spark.settings.space = 'local'
  fx.layers.spark.inputs = { position: { binding: 'tip' }, gain: { param: 'power' } }
  fx.params = { power: { type: 'float', unit: 'ratio', read: 'live', default: 0.2, range: [0, 1] } }
  fx.signals = { launch: {} }
  fx.timeline.launch.on = 'launch'
  fx.data = {
    channels: { energy: { capacity: 2, lifetime: 1, overflow: 'drop-newest', fields: { value: 'float' } } },
    emitters: { spark: { attributes: { meter: { type: 'float', init: 0.2 } } } },
  }
  const p = compileEffect(fx, resources)
  const event = { op: 'event', name: 'launch', info: { id: 'one' } }
  const channel = {
    op: 'channel',
    name: 'energy',
    message: { source: 'host', id: 'one', data: { value: 0.5 } },
  }
  const input = {
    play: { seed: 7, bindings: { tip: [0, 0, 0] } },
    frames: [
      { dt: 0, commands: [event, event, channel, channel] },
      { dt: 0.125, bindings: { tip: [1, 2, 3] }, commands: [{ op: 'parameter', name: 'power', value: 0.9 }] },
      { dt: 0.125, bindings: { tip: null } },
      { dt: 0, commands: [{ op: 'stop', mode: 'drain', maxTail: 0.1 }] },
      { dt: 0.2 },
      { dt: 0, commands: [{ op: 'dispose' }] },
    ],
  }
  const result = runPlayback(p, input)
  assert.deepEqual(result, roundtrip(result))
  assert.deepEqual(result.frames[0].accepted, [true, false, true, false])
  assert.equal(result.frames[0].play.dataStats.duplicates, 1)
  const observed = result.frames[1].play.frame
  assert.equal(observed.bursts[0].gain, 0.9)
  assert.equal(observed.particles[0].data.attributes.meter, 0.2)
  assert(observed.particles[0].pose.velocity[1] < 0)
  assert.deepEqual(result.frames[2].play.frame.bursts[0].position, [1, 2, 3])
  assert.deepEqual(
    result.frames.slice(3).map(f => f.play.state),
    ['draining', 'stopped', 'disposed'],
  )
  input.frames[1].bindings.tip[0] = 9
  assert(comparePlayback(p, roundtrip(result)).equal)
  const changed = roundtrip(result)
  changed.frames[1].play.frame.particles[0].pose.velocity[1] += 1
  const diff = comparePlayback(p, changed)
  assert.equal(diff.count, 1)
  assert.equal(diff.differences[0].pointer, '/frames/1/play/frame/particles/0/pose/velocity/1')
  assert.equal(diff.differences[0].field, 'velocity[1]')
  assert(Object.isFrozen(result.frames[0].play.frame.particles))
})

test('replay rejects malformed commands and nested settings at the source', () => {
  const d = spark()
  d.signals = { start: { amount: 'ratio' } }
  d.timeline.launch.on = 'start'
  const p = compileEffect(d, resources)
  const command = c => runPlayback(p, { frames: [{ dt: 0, commands: [c] }] })
  fails(() => command({ op: 'bad' }), '/frames/0/commands/0/op')
  fails(
    () => command({ op: 'event', name: 'start', info: { id: 'a', data: { amount: 'wrong' } } }),
    '/frames/0/commands/0/info/data/amount',
  )
  fails(() => command({ op: 'parameter', name: 'absent', value: 0.2 }), '/frames/0/commands/0/name')
  fails(() => command({ op: 'stop', mode: 'kill', maxTail: 1 }), '/frames/0/commands/0/maxTail')
  fails(() => command({ op: 'dispose', typo: 2 }), '/frames/0/commands/0/typo')
  fails(() => runPlayback(p, { frames: [{ dt: -1 }] }), '/frames/0/dt')
  fails(
    () => runPlayback(p, { frames: [{ dt: 0, bindings: { missing: null } }] }),
    '/frames/0/bindings/missing',
  )
  fails(() => runPlayback(p, { frames: [{ dt: 0 }], play: { seed: -1 } }), '/play/seed')
  fails(() => runPlayback(p, { frames: [{ dt: 0 }], play: { createOutput() {} } }), '/play/createOutput')
  fails(() => runPlayback(p, { frames: [{ dt: 0 }], samples: -1 }), '/samples')
  fails(() => runPlayback(p, { frames: [{ dt: 0 }], eventLimit: -1 }), '/eventLimit')
})

test('surface edits are validated at their script step even if this step stops playback', () => {
  const d = spark()
  d.surfaces = { floor: { kind: 'host', dynamic: true }, wall: { kind: 'host' } }
  const p = compileEffect(d, resources),
    plane = { kind: 'plane' }
  const play = { surfaces: { floor: plane, wall: plane } }
  function update(surfaces) {
    return runPlayback(p, {
      play,
      frames: [{ dt: 0.1 }, { dt: 0.1, surfaces, commands: [{ op: 'stop', mode: 'kill' }] }],
    })
  }
  assert.equal(update({ floor: { ...plane, origin: [0, 3, 0] } }).frames[1].play.state, 'stopped')
  fails(() => update({ floor: { kind: 'host' } }), '/frames/1/surfaces/floor/kind')
  fails(() => update({ floor: { ...plane, normal: [0, 0, 0] } }), '/frames/1/surfaces/floor/normal')
  fails(() => update({ wall: plane }), '/frames/1/surfaces/wall')
})

test('event payloads are bounded independently of particle rows and total event counts', () => {
  const d = definition(emit({ onBirth: 'born' }), { signals: { born: schema } })
  d.timeline.launch.count = 12
  const p = compileEffect(d, resources)
  for (const limit of [0, 2, 12, 20]) {
    const report = runPlayback(p, { frames: [{ dt: 0.1 }], eventLimit: limit, samples: 1 })
    const { eventCount, events, eventsTruncated, particles } = report.frames[0].play.frame
    assert.equal(eventCount, 12)
    assert.equal(events.length, Math.min(12, limit))
    assert.equal(eventsTruncated, limit < 12)
    assert.equal(particles.length, 1)
    assert(comparePlayback(p, roundtrip(report)).equal)
  }
})

test('field diff is deterministic across key order, escaped names, truncation, overflow and missing values', () => {
  const a = { array: [2], prop: null, 'key/a~b': 1, z: 1 }
  const b = { z: 1.000001, 'key/a~b': 3, array: [2, 8] }
  const diff = compareSnapshots(a, b, { absolute: 1e-4, limit: 2 })
  assert.equal(diff.count, 3)
  assert.equal(diff.truncated, true)
  assert.deepEqual(
    diff.differences.map(d => [d.change, d.pointer]),
    [
      ['added', '/array/1'],
      ['changed', '/key~1a~0b'],
    ],
  )
  assert.equal(compareSnapshots({ a: 1, b: 4 }, { b: 4, a: 1 }).equal, true)
  assert.equal(compareSnapshots(1, 1.01, { relative: 0.02 }).equal, true)
  assert.equal(compareSnapshots({ a: null }, {}).differences[0].change, 'removed')
  const large = compareSnapshots(Number.MAX_VALUE, -Number.MAX_VALUE)
  assert.equal(large.differences[0].relative, 2)
  assert.deepEqual(large, roundtrip(large))
  fails(() => compareSnapshots({ n: Infinity }, {}), '/expected/n')
  fails(() => compareSnapshots({}, [], { limit: 0 }), '/compare/limit')
  fails(() => compareSnapshots({}, [], { ignore: [] }), '/compare/ignore')
})

test('analytic bursts do not exhaust the row limit before simulated emitters or child effects', () => {
  const d = definition()
  delete d.layers.spark.simulation
  d.layers.physics = emit()
  d.timeline.second = { kind: 'burst', layer: 'physics', count: 8 }
  d.timeline.launch.count = 16
  const root = { id: 'Root', parts: { a: { effect: d.id }, b: { effect: d.id } } }
  const p = compileEffect(root, { ...resources, effects: new Map([[d.id, d]]) })
  const { parts } = runPlayback(p, { samples: 1, frames: [{ dt: 0.1 }] }).frames[0].play.frame
  assert.equal(parts[0].frame.particles[0].layer, 'physics')
  assert.equal(parts[1].frame.particles.length, 0)
})

test('disabled samples avoid host row evaluation and a bounded snapshot survives disposal', () => {
  const d = spark()
  d.timeline.launch.count = 12
  const p = compileEffect(d, resources),
    player = new VfxPlayer(),
    h = player.play(p)
  player.update(0.2)
  const none = snapshotPlay(h)
  const some = snapshotPlay(h, { samples: 3 })
  player.dispose()
  assert.equal(none.frame.particles.length, 0)
  assert.equal(some.frame.particles.length, 3)
  assert.equal(some.frame.simulation.particles, 12)
  assert.equal(some.state, 'playing')
  assert.deepEqual(some, roundtrip(some))
})

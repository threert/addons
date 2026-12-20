import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { resources, scene, emit, definition } from './fixture.mjs'

function effect(t, doc, options = {}) {
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  const handle = player.play(compileEffect(doc, resources), options)
  return {
    handle,
    step(dt) {
      player.update(dt)
      return handle.frame
    },
    player,
  }
}
function impact(count = 1) {
  const spark = emit(
    { contact: { surface: 'floor', response: 'kill', signal: 'land' } },
    { speed: [5, 5] },
    { lifetime: 0.7 },
  )
  spark.inputs = { position: [0, 2, 0], direction: [0, -1, 0] }
  const glow = emit({}, {}, { lifetime: 1 })
  delete glow.simulation
  glow.inputs = { position: { event: 'point' }, direction: { event: 'normal' } }
  return {
    ...scene,
    id: 'Impact',
    finish: 'idle',
    layers: { spark, glow },
    timeline: {
      launch: { kind: 'burst', layer: 'spark', count },
      ember: { kind: 'burst', layer: 'glow', count: 2, on: 'land' },
    },
  }
}

test('full player preserves contact signals when a single update skips an entire parent burst', t => {
  const { step, handle, player } = effect(t, impact())
  const frame = step(0.95)
  assert.equal(frame.bursts.length, 1)
  const [ember] = frame.bursts
  assert.equal(ember.layer, 'glow')
  assert.equal(ember.start, 0.4)
  assert.equal(ember.count, 2)
  assert(Math.hypot(...ember.position) < 1e-10)
  assert.deepEqual(ember.direction, [0, 1, 0])
  const [event] = frame.simulation.events
  const source = event.burst
  assert.equal(frame.simulation.particle(source, 0), undefined)
  const launch = frame.simulation.birth(source, 0)
  assert.equal(launch.age, 0)
  assert.equal(launch.id, event.particleId)
  assert.equal(launch.position[1], 2)
  assert.equal(frame.simulation.stats.spawned, 1)
  assert.equal(frame.simulation.stats.killed, 1)
  assert.equal(handle.subEmissions.admitted, 1)
  assert.equal(step(0).simulation.events.length, 0)
  step(0.45)
  assert.equal(handle.state, 'stopped')
  assert.equal(player.activeCount, 0)
  assert.equal(handle.subEmissions.active, 0)
  assert.equal(frame.simulation.birth(source, 0), launch)
})

test('budget limits follow-up emissions independently of simulated particles and their contacts during drain', t => {
  const { step, handle } = effect(t, impact(3), { maxSubEmissions: 1 })
  const initial = step(0.05)
  assert.equal(initial.simulation.stats.particles, 3)
  handle.stop('drain')
  const frame = step(0.5)
  assert.equal(frame.simulation.events.length, 3)
  assert.equal(frame.simulation.stats.killed, 3)
  assert.deepEqual(handle.subEmissions, { capacity: 1, active: 1, admitted: 1, dropped: 2, peak: 1 })
  assert.equal(frame.bursts.filter(x => x.layer === 'glow').length, 1)
  assert.equal(step(0).simulation.events.length, 0)
  step(1)
  assert.equal(handle.state, 'stopped')
  assert.equal(handle.subEmissions.active, 0)
  assert.equal(initial.simulation.particle(initial.bursts[0], 1).age, 0.05)
})

test('dynamic surface birth samples once at the nominal birth time and persists through provider changes', t => {
  const layer = emit({ spawn: { surface: 'carrier', offset: 0.2, normalSpeed: 2 } })
  const doc = definition(layer, {
    surfaces: { carrier: { kind: 'host', dynamic: true } },
    timeline: { launch: { kind: 'burst', layer: 'spark', count: 32, start: 0.25 } },
  })
  const calls = []
  const { step } = effect(t, doc, {
    surfaces: {
      carrier: time => {
        calls.push(time)
        return { kind: 'plane', origin: [0, time * 10, 0] }
      },
    },
  })
  const frame = step(0.75)
  const b = frame.bursts[0]
  assert.equal(calls.filter(x => x === 0.25).length, 1)
  assert.equal(frame.simulation.birth(b, 31).position[1], 2.7)
  assert.equal(frame.simulation.particle(b, 31).position[1], 3.7)
  const paused = step(0)
  assert.equal(paused.simulation.birth(paused.bursts[0], 1), undefined)
  assert.equal(paused.simulation.particle(paused.bursts[0], 1).position[1], 3.7)
  assert.equal(calls.filter(x => x === 0.25).length, 1)
})

test('recycled event names receive fresh launch states and unique identities', t => {
  const doc = definition(
    emit({ onBirth: 'born', onDeath: 'expired' }, { speed: [2, 2] }, { lifetime: 0.2 }),
    {
      ...scene,
      signals: { ...scene.signals, go: {} },
      timeline: { launch: { kind: 'burst', layer: 'spark', count: 1, on: 'go' } },
    },
  )
  const { step, handle } = effect(t, doc, { eventHistory: 0 })
  handle.sendEvent('go', { id: 'repeat' })
  const first = step(0)
  const end = step(0.21)
  assert.deepEqual(
    end.simulation.events.map(e => e.kind),
    ['death'],
  )
  handle.sendEvent('go', { id: 'repeat' })
  const next = step(0)
  assert.notEqual(first.simulation.events[0].particleId, next.simulation.events[0].particleId)
  assert.equal(first.simulation.events[0].burst.id, next.simulation.events[0].burst.id)
  assert.equal(next.simulation.particle(next.bursts[0], 0).age, 0)
  handle.stop('kill')
  assert.equal(handle.frame.simulation, undefined)
})

test('post-motion data reads real velocity, birth state and contact normals for live heads only', t => {
  for (const response of ['rest', 'kill']) {
    const doc = impact()
    doc.layers.spark.simulation.contact.response = response
    const read = particle => ({ particle })
    doc.data = {
      emitters: {
        spark: {
          attributes: {
            launch: { type: 'vec3', init: read('velocity') },
            origin: { type: 'vec3', init: read('position') },
            current: { type: 'vec3', init: read('position'), update: read('position') },
            speed: { type: 'vec3', init: read('velocity'), update: read('velocity') },
            normal: { type: 'vec3', init: read('normal'), update: read('normal') },
          },
          outputs: { offset: read('velocity') },
        },
      },
    }
    const { step } = effect(t, doc)
    const moving = step(0.25)
    const b = moving.bursts[0]
    const pose = moving.simulation.particle(b, 0),
      values = moving.data.particle(b, 0)
    assert.equal(pose.id, values.id)
    assert.deepEqual(values.attributes.current, pose.position)
    assert.deepEqual(values.attributes.origin, [0, 2, 0])
    assert.deepEqual(values.offset, pose.velocity)
    assert.deepEqual(values.attributes.speed, pose.velocity)
    assert.deepEqual(values.attributes.normal, [0, 0, 0])
    const final = step(0.25)
    const landed = final.data.particle(final.bursts[0], 0)
    if (response === 'rest') {
      assert.deepEqual(landed.attributes.launch, values.attributes.launch)
      assert.deepEqual(landed.attributes.normal, [0, 1, 0])
      assert.deepEqual(landed.attributes.speed, [0, 0, 0])
      assert.deepEqual(landed.offset, [0, 0, 0])
    } else assert.equal(landed, undefined)
  }
})

test('a day-long jump skips unobservable dead batches for auto-selected motion data', t => {
  const layer = emit({}, { speed: [1, 1] }, { lifetime: 0.25 })
  delete layer.simulation
  const doc = definition(layer, {
    timeline: { launch: { kind: 'burst', layer: 'spark', count: 1, every: 0.1 } },
    data: {
      emitters: {
        spark: {
          attributes: {
            moved: { type: 'vec3', init: { particle: 'position' }, update: { particle: 'position' } },
          },
        },
      },
    },
  })
  const { step } = effect(t, doc)
  const frame = step(86401.125)
  assert.equal(frame.bursts.length, 3)
  assert.equal(frame.simulation.stats.spawned, 3)
  for (const b of frame.bursts) {
    const pose = frame.simulation.particle(b, 0)
    assert.deepEqual(frame.data.particle(b, 0).attributes.moved, pose.position)
  }
})

test('live wake samples use the delayed host position even when motion data requests CPU pose access', t => {
  const layer = emit({}, { sweep: { kind: 'wake', wobble: 0 }, speed: [2, 2] }, { space: 'local' })
  delete layer.simulation
  layer.inputs = { position: { binding: 'tip' } }
  const doc = definition(layer, {
    bindings: { tip: { type: 'point3', space: 'world', missing: 'freeze' } },
    data: {
      emitters: {
        spark: {
          attributes: {
            current: { type: 'vec3', init: { particle: 'position' }, update: { particle: 'position' } },
          },
        },
      },
    },
  })
  const tip = [1, 2, 3]
  const { step } = effect(t, doc, { bindings: { tip } })
  step(0)
  tip[0] = 9
  const frame = step(0.5),
    b = frame.bursts[0]
  assert.equal(b.history.points.length, 32)
  const current = frame.simulation.particle(b, 0)
  assert.deepEqual(current.position, [1, 2, 2])
  assert.deepEqual(current.velocity, [0, 0, -2])
  assert.deepEqual(frame.data.particle(b, 0).attributes.current, current.position)
})

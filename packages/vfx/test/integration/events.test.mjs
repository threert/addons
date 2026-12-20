import { spec as surface } from '../spec.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { particle } from '../execution/fixture.ts'

const dust = 'dust'
const near = (a, b) => assert(Math.hypot(...a.map((v, i) => v - b[i])) < 1e-10, a + ' vs ' + b)
const resources = { materials: new Map([[dust, surface(dust, [])]]), meshes: new Set() }
function emitter(lifetime) {
  const s = particle()
  s.lifetime = lifetime
  s.output = { material: dust, shape: { kind: 'sprite' } }
  return { type: 'emitter', settings: s }
}
function scene(on) {
  const read = particle => ({ particle })
  const drop = emitter(0.15)
  drop.inputs = { position: [0, 1, 0], direction: [0, -1, 0] }
  drop.settings.motion.speed = [100, 100]
  drop.simulation = { contact: { surface: 'floor', response: 'kill', signal: 'land' } }
  const layer = emitter(1)
  const output = column => ({
    channel: 'hits',
    column,
    source: 'drop',
    fallback: column === 'amount' ? 0 : [1, 2, 3],
  })
  return {
    id: 'ImpactFeed',
    finish: 'manual',
    surfaces: { floor: { kind: 'plane' } },
    signals: { land: { point: 'point3', normal: 'direction3' } },
    layers: { drop, glow: layer, ring: { type: 'mesh' } },
    timeline: {
      fire: { kind: 'burst', layer: 'drop', count: 256 },
      consumer: { kind: 'burst', layer: 'glow', count: 1 },
      stamp: { kind: 'window', layer: 'ring', duration: 0.5, on: 'land' },
    },
    data: {
      fields: { pulse: 'float' },
      channels: {
        hits: {
          fields: {
            point: 'vec3',
            normal: 'vec3',
            incoming: 'vec3',
            index: 'uint',
            life: 'float',
            age: 'float',
            amount: 'float',
          },
          capacity: 7,
          lifetime: 0.5,
          overflow: 'drop-oldest',
        },
      },
      emitters: {
        drop: {
          publish: {
            on,
            channel: 'hits',
            data: {
              point: read('position'),
              normal: read('normal'),
              incoming: read('velocity'),
              index: read('index'),
              life: read('lifetime'),
              age: read('age'),
              amount: { field: 'pulse' },
            },
          },
        },
        glow: { outputs: { gain: output('amount'), offset: output('point') } },
      },
    },
  }
}
function open(t, d) {
  const p = new VfxPlayer()
  t.after(() => p.dispose())
  const h = p.play(compileEffect(d, resources), {
    maxSubEmissions: 0,
    data: {
      fields: [
        { id: 'spark', field: 'pulse', position: [0, 0, 0], radius: 0.1, start: 0.009, end: 0.011, value: 4 },
      ],
    },
  })
  return { p, h }
}
test('a shared consumer reads contacts in the same update regardless of sub-emission budget or host cadence', t => {
  let expected
  for (const dt of [[0.2], [0, 0.01, 0.04, 0.15], [0.004, 0.004, 0.019, 0.173]]) {
    const { p, h } = open(t, scene('contact'))
    for (const time of dt) p.update(time)
    assert.equal(h.subEmissions.dropped, 256)
    assert.equal(h.frame.meshes.length, 0)
    assert.equal(h.data.stats.dropped, 249)
    assert.equal(h.data.stats.particles, 1)
    assert.deepEqual(
      h.frame.bursts.map(b => b.layer),
      ['glow'],
    )
    const rows = h.data.read('hits')
    assert.equal(rows.length, 7)
    if (expected) assert.deepEqual(rows, expected)
    else expected = rows
    for (const { time, source, id, data } of rows) {
      assert.equal(time, 0.01)
      assert.equal(source, 'drop')
      assert(id.includes(':contact/1'))
      near(data.incoming, [0, -100, 0])
      assert.deepEqual(data.normal, [0, 1, 0])
      near(data.point, [0, 0, 0])
      assert.equal(data.life, 0.15)
      assert(Math.abs(data.age - 0.01) < 1e-9)
      assert(Math.abs(data.amount - 4) < 1e-10)
    }
    const result = h.frame.data.particle(
      h.frame.bursts.find(b => b.layer === 'glow'),
      0,
    )
    assert(Math.abs(result.gain - 4) < 1e-10)
    near(result.offset, [0, 0, 0])
    p.update(0)
    assert.equal(h.data.stats.duplicates, 0)
    assert.deepEqual(h.data.read('hits'), rows)
    p.update(0.31)
    assert.equal(h.data.read('hits').length, 0)
    assert(Math.abs(result.gain - 4) < 1e-10)
  }
})
test('death messages include natural expiration even if the whole launch was skipped and no signal is connected', t => {
  const d = scene('death')
  delete d.layers.drop.simulation
  const { p, h } = open(t, d)
  p.update(0.2)
  assert.equal(h.program.simulation.layers.drop.hz, 120)
  assert.equal(h.frame.simulation.events.length, 256)
  assert.equal(h.data.read('hits').length, 7)
  for (const m of h.data.read('hits')) {
    assert.equal(m.time, 0.15)
    assert.equal(m.data.age, 0.15)
    assert.equal(m.data.life, 0.15)
    near(m.data.point, [0, -14, 0])
    near(m.data.normal, [0, -1, 0])
  }
  p.update(0.025)
  assert.equal(h.frame.simulation.events.length, 0)
  assert.equal(h.data.stats.duplicates, 0)
})
test('death and contact are distinct publications for a kill and only the requested phase publishes', t => {
  const { p, h } = open(t, scene('death'))
  p.update(0.1)
  assert.equal(h.data.stats.particles, 1)
  assert.deepEqual(
    h.frame.bursts.map(b => b.layer),
    ['glow'],
  )
  assert.equal(h.frame.simulation.events.length, 512)
  assert(h.data.read('hits').every(m => m.id.endsWith(':death') && m.time === 0.01))
  assert.equal(h.data.stats.dropped, 249)
})
test('event publication rejects unsupported phases and ambiguous host-frame attributes during compilation', () => {
  const d = scene('contact'),
    prefix = '/data/emitters/drop/publish'
  const reject = path =>
    assert.throws(
      () => compileEffect(d, resources),
      e => e.pointer === prefix + path,
    )
  const sender = d.data.emitters.drop
  sender.publish.on = 'frame'
  reject('/on')
  sender.publish.on = 'contact'
  delete d.layers.drop.simulation
  reject('/on')
  sender.publish.on = 'death'
  sender.attributes = { charge: { type: 'float', init: 1 } }
  sender.publish.data.amount = { attribute: 'charge' }
  reject('/data/amount/attribute')
})

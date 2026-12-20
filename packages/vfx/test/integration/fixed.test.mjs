import { spec as surface } from '../spec.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { particle } from '../execution/fixture.ts'

const resources = { materials: new Map([['dust', surface('dust', [])]]), meshes: new Set() }
const fields = [{ field: 'heat', id: 'hot', position: [0.5, 0, 0], radius: 0.25, value: 1 }]
const near = (a, b, tolerance = 1e-9) => assert(Math.abs(a - b) < tolerance, a + ' vs ' + b)
const read = particle => ({ particle })
const integrated = expression => ({
  type: 'float',
  init: 0,
  update: { add: [{ attribute: 'energy' }, { mul: [expression, read('delta')] }] },
})
function effect() {
  const settings = particle()
  settings.output = { shape: { kind: 'sprite' }, material: 'dust' }
  settings.motion.velocity = {
    linear: [1, 0, 0],
    orbital: [0, 0, 0],
    center: [0, 0, 0],
    radial: 0,
    multiplier: 1,
  }
  return {
    id: 'Calorimeter',
    layers: { grains: { type: 'emitter', settings } },
    timeline: { grow: { layer: 'grains', kind: 'burst', count: 3, start: 0.013 } },
    data: {
      fields: { heat: 'float' },
      modules: {
        heatResponse: {
          attributes: {
            energy: integrated({ field: 'heat' }),
            position: { type: 'vec3', init: read('position'), update: read('position') },
            stepCount: { type: 'uint', init: 0, update: { add: [{ attribute: 'stepCount' }, 1] } },
            previous: { type: 'float', init: 0, update: { attribute: 'energy' } },
          },
        },
      },
      emitters: {
        grains: {
          use: [{ module: 'heatResponse' }],
          updateMode: 'fixed',
          outputs: { gain: { attribute: 'energy' } },
        },
      },
    },
  }
}
function trial(t, d = effect(), data = { fields }) {
  const p = compileEffect(d, resources)
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  const h = player.play(p, { data })
  function tick(time) {
    player.update(time - h.time)
    const f = h.frame,
      b = f.bursts[0]
    const row = f.data.particle(b, 0)
    assert.equal(row.gain, row.attributes.energy)
    assert.deepEqual(row.attributes.position, f.simulation.particle(b, 0).position)
    assert.deepEqual(f.data.particle(b, 2).attributes, row.attributes)
    return row.attributes
  }
  return { p, h, tick }
}

test('fixed attribute updates observe the path even when both frame endpoints miss the whole field', t => {
  for (const hz of [0, 30, 60, 100, 144]) {
    const { p, tick } = trial(t)
    assert.equal(p.simulation.layers.grains.hz, 120)
    if (hz) for (let i = 1; i < hz; i++) tick(0.013 + i / hz)
    const row = tick(1.013)
    near(row.energy, 0.25)
    assert.equal(row.stepCount, 120)
    assert.deepEqual(row, tick(1.013))
  }
})

test('partial time is previewed independently of committed rows and holds at pause', t => {
  const d = effect()
  d.layers.grains.simulation = { hz: 10 }
  const { tick } = trial(t, d, { fields: [{ ...fields[0], position: [0, 0, 0], radius: 1 }] })
  const a = tick(0.013),
    b = tick(0.063),
    c = tick(0.083),
    e = tick(0.113),
    f = tick(0.183)
  assert.deepEqual(
    [a, b, c, e, f].map(r => r.stepCount),
    [0, 1, 1, 1, 2],
  )
  assert.equal(a.energy, 0)
  near(b.energy, 0.05 * 0.95)
  near(c.energy, 0.07 * 0.93)
  near(e.energy, 0.1 * 0.9)
  near(e.previous, 0)
  near(f.previous, 0.1 * 0.9)
  near(f.energy, 0.1 * 0.9 + 0.07 * 0.83)
  assert.deepEqual(f, tick(0.183))
  assert.deepEqual(
    tick(1.038),
    trial(t, d, { fields: [{ ...fields[0], position: [0, 0, 0], radius: 1 }] }).tick(1.038),
  )
})

test('resting particles keep their clock and data publishes the launch state exactly once', t => {
  const d = effect()
  d.surfaces = { floor: { kind: 'plane' } }
  d.layers.grains.simulation = { hz: 20, contact: { surface: 'floor', response: 'rest' } }
  d.layers.grains.inputs = { position: [0, 0.25, 0] }
  d.layers.grains.settings.motion.velocity.linear = [0, -1, 0]
  d.data.channels = {
    log: { fields: { at: 'vec3', value: 'float' }, capacity: 4, lifetime: 3, overflow: 'error' },
  }
  d.data.emitters.grains.publish = {
    channel: 'log',
    data: { at: { attribute: 'position' }, value: { attribute: 'energy' } },
  }
  const opts = { fields: [{ ...fields[0], position: [0, 0, 0] }] }
  const a = trial(t, d, opts),
    b = trial(t, d, opts)
  for (let i = 1; i < 80; i++) a.tick(0.013 + i / 80)
  const row = a.tick(1.013)
  assert.equal(row.stepCount, 20)
  near(row.energy, 0.9)
  assert.deepEqual(row, b.tick(1.013))
  assert.deepEqual(row, b.tick(1.013))
  for (const play of [a.h, b.h]) {
    const log = play.data.read('log')
    assert.equal(log.length, 3)
    assert.equal(play.data.stats.duplicates, 0)
    assert.deepEqual(log[0].data.at, [0, 0.25, 0])
    assert.equal(log[0].data.value, 0)
  }
})

test('fixed update rejects unresolved clocks, missing work, and post-publication channel reads', () => {
  const fails = (d, path) =>
    assert.throws(
      () => compileEffect(d, resources),
      e => e.pointer === path,
    )
  const d = effect(),
    p = '/data/emitters/grains'
  d.data.emitters.grains.updateMode = 'sometimes'
  fails(d, p + '/updateMode')
  d.data.emitters.grains.updateMode = 'fixed'
  d.data.channels = {
    temp: { fields: { amount: 'float' }, capacity: 2, lifetime: 2, overflow: 'drop-newest' },
  }
  const attrs = d.data.modules.heatResponse.attributes
  attrs.energy.update = { channel: 'temp', column: 'amount', fallback: 0 }
  fails(d, '/data/modules/heatResponse/attributes/energy/update/channel')
  for (const attr of Object.values(attrs)) delete attr.update
  fails(d, p + '/updateMode')
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import effect from '../fixtures/samples/sparks/ImpactBloom.vfx.json' with { type: 'json' }
import { resources } from '../fixtures/samples/resources.mjs'
import { expected, left, right, wallShift, capacity, hz } from './control.ts'

const program = compileEffect(effect, resources)
for (const [name, origin, seed, shift, batches] of [
  ['single volley', left, 101, 0, 1],
  ['overdrive against an advancing wall', right, 201, wallShift, 2],
])
  test('ImpactBloom CPU plane reference • ' + name, t => {
    const player = new VfxPlayer()
    t.after(() => player.dispose())
    const control = expected(origin, shift, batches)
    const wall = time => ({ kind: 'plane', origin: [0, 0, time >= 0.3 ? shift : 0], normal: [0, 0, 1] })
    const handle = player.play(program, { origin, seed, surfaces: { wall }, maxSubEmissions: capacity })
    if (batches === 2) assert(handle.sendEvent('overdrive', { id: 'surge', time: 0 }))
    player.update((control.tick - 1) / hz)
    assert.equal(handle.frame.simulation.stats.particles, control.contacts)
    assert.equal(handle.frame.simulation.events.length, 0)
    player.update(1 / hz)
    const {
      simulation: { stats, events },
      bursts,
    } = handle.frame
    assert.equal(stats.contacts, control.contacts)
    assert.equal(stats.killed, control.contacts)
    assert.equal(events.length, control.contacts)
    assert.equal(new Set(events.map(e => e.particleId)).size, control.contacts)
    for (const event of events) {
      assert.equal(event.kind, 'contact')
      assert.equal(event.signal, 'impact')
      assert(Math.abs(event.time - control.time) < 1e-6)
      assert(Math.abs(event.position[2] - shift) < 1e-6)
      assert.deepEqual(event.normal, [0, 0, 1])
      assert(Math.abs(event.velocity[2] + 2) < 1e-6)
    }
    assert.equal(handle.subEmissions.admitted, control.retained)
    assert.equal(handle.subEmissions.dropped, control.overflow)
    assert.equal(stats.spawned, control.children)
    assert.equal(bursts.length, control.retained)
    assert.equal(
      bursts.reduce((n, b) => n + b.count, 0),
      control.children,
    )
    for (const b of bursts) {
      assert.equal(b.layer, 'embers')
      assert.equal(b.count, 3)
      assert.deepEqual(b.direction, [0, 0, 1])
      assert(Math.abs(b.start - control.time) < 1e-6)
      assert(Math.abs(b.position[2] - shift) < 1e-6)
    }
    player.update(0)
    assert.equal(handle.frame.simulation.events.length, 0)
    assert.equal(handle.frame.simulation.stats.spawned, 0)
    assert.equal(handle.frame.simulation.stats.particles, control.children)
  })

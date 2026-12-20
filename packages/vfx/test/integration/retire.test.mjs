import { spec as surface } from '../spec.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { particle } from '../execution/fixture.ts'

const material = 'dust',
  schema = { point: 'point3', normal: 'direction3' }
const resources = { materials: new Map([[material, surface(material, [])]]), meshes: new Set() }
function emitter(life, simulation) {
  const settings = particle()
  settings.output = { material, shape: { kind: 'sprite' } }
  settings.lifetime = life
  return { type: 'emitter', settings, simulation }
}
function fixture() {
  const seed = emitter(0.05, { onBirth: 'go' })
  const rain = emitter(10, { contact: { surface: 'floor', response: 'kill' } })
  rain.inputs = { position: [0, 1, 0], direction: [0, -1, 0] }
  rain.settings.motion.speed = [100, 100]
  return {
    id: 'Overlap',
    finish: 'idle',
    surfaces: { floor: { kind: 'plane' } },
    signals: { go: schema },
    layers: { seed, rain },
    timeline: {
      fire: { kind: 'burst', layer: 'seed', count: 1, every: 0.2, duration: 0.3 },
      drops: { kind: 'burst', layer: 'rain', count: 3, on: 'go' },
    },
  }
}
function run(t, d, capacity = 1) {
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  const h = player.play(compileEffect(d, resources), { maxSubEmissions: capacity })
  const observed = []
  function advance(time) {
    player.update(time - h.time)
    for (const event of h.frame.simulation?.events ?? []) if (event.kind === 'contact') observed.push(event)
    return h.subEmissions
  }
  return { h, player, advance, observed }
}

test('killed sub-emissions return their quota before the next hit, even in a single long frame', t => {
  for (const times of [[0.205], [0.005, 0.015, 0.205], [0, 0.05, 0.15, 0.2, 0.205]]) {
    const { h, player, advance } = run(t, fixture())
    for (const time of times) {
      const stats = advance(time)
      if (time >= 0.01 && time < 0.2) assert.equal(stats.active, 0)
      if (time < 0.01) assert.equal(stats.active, 1)
    }
    assert.deepEqual(h.subEmissions, { active: 1, capacity: 1, peak: 1, admitted: 2, dropped: 0 })
    assert.equal(h.frame.simulation.stats.particles, 4)
    assert.deepEqual(
      h.frame.bursts.filter(b => b.layer === 'rain').map(b => b.start),
      [0.2],
    )
    assert.equal(advance(0.22).active, 0)
    assert(!h.frame.bursts.some(b => b.layer === 'rain'))
    advance(0.27)
    assert.equal(h.state, 'stopped')
    assert.equal(player.activeCount, 0)
  }
})

test('nonoverlap is evaluated at the actual event time, including already expired reactions', t => {
  for (const end of [0.12, 0.2, 0.27])
    for (const gap of [false, true]) {
      const d = fixture()
      delete d.layers.rain
      d.layers.mark = { type: 'mesh' }
      d.timeline.drops = { kind: 'window', layer: 'mark', on: 'go', duration: end }
      const { h, advance } = run(t, d)
      if (gap) advance(0.1)
      const stats = advance(0.7)
      assert.equal(stats.admitted, end > 0.2 ? 1 : 2)
      assert.equal(stats.dropped, end > 0.2 ? 1 : 0)
      assert.equal(stats.active, 0)
      assert.equal(h.state, 'stopped')
    }
})

test('newly generated branches are delivered chronologically before later events of earlier generations', t => {
  // A schedules C at 0.05. Root B arrives at 0.2. A finishes before C.
  const d = fixture()
  d.timeline.drops.count = 1
  d.layers.rain.settings.lifetime = 0.05
  d.layers.rain.simulation = { onDeath: 'echo' }
  d.layers.lamp = { type: 'mesh', inputs: { position: { event: 'point' } } }
  d.signals.echo = schema
  d.timeline.light = { kind: 'window', on: 'echo', duration: 0.5, layer: 'lamp' }
  for (const schedule of [[0.32], [0, 0.05, 0.1, 0.2, 0.32]]) {
    const { h, advance } = run(t, d)
    for (const time of schedule) advance(time)
    assert.equal(h.subEmissions.admitted, 2)
    assert.equal(h.subEmissions.dropped, 1)
    assert.equal(h.frame.meshes.length, 1)
    assert.equal(h.frame.meshes[0].start, 0.05)
  }
})

test('a repeated kill track neither resurrects previous batches nor relinquishes future births', t => {
  const d = fixture()
  delete d.timeline.fire.every
  delete d.timeline.fire.duration
  Object.assign(d.timeline.drops, { every: 0.1, duration: 0.31 })
  d.layers.wait = { type: 'mesh' }
  d.timeline.keep = { kind: 'window', layer: 'wait', duration: 1 }
  const { h, advance, observed } = run(t, d)
  for (let i = 0; i <= 50; i++) {
    const now = i / 100
    const stats = advance(now)
    assert.equal(stats.active, Number(i < 31))
    assert.equal(h.frame.simulation.stats.spawned, i === 0 ? 4 : i % 10 === 0 && i <= 30 ? 3 : 0)
    advance(now)
    assert.equal(h.frame.simulation.events.length, 0)
  }
  assert.equal(observed.length, 12)
  assert.equal(new Set(observed.map(e => e.particleId)).size, 12)
})

test('a sibling job or independent strip holds the original occurrence through its own release', t => {
  for (const owner of ['trail', 'sibling', 'linked']) {
    const d = fixture()
    if (owner === 'sibling') {
      d.layers.mark = { type: 'mesh' }
      d.timeline.panel = { kind: 'window', layer: 'mark', duration: 0.3, on: 'go' }
    } else
      d.layers.rain.settings.outputs = {
        strip: {
          material,
          shape: {
            kind: 'trail',
            space: 'world',
            lifetime: 0.03,
            minVertexDistance: 0,
            dieWithParticles: owner === 'linked',
            sizeAffectsWidth: true,
            inheritParticleColor: true,
            width: [
              [0, 1],
              [1, 0],
            ],
          },
        },
      }
    const { h, advance } = run(t, d)
    assert.equal(advance(0.025).active, owner === 'linked' ? 0 : 1)
    assert.equal(
      h.frame.bursts.some(b => b.layer === 'rain'),
      owner === 'trail',
    )
    assert.equal(advance(0.1).active, owner === 'linked' ? 0 : 1)
    assert.equal(
      h.frame.bursts.some(b => b.layer === 'rain'),
      owner === 'trail',
    )
    assert.equal(advance(0.2).dropped, owner === 'linked' ? 0 : 1)
    if (owner === 'trail') assert.equal(advance(0.305).active, 1)
    assert.equal(advance(0.32).active, 0)
    assert.equal(h.state, 'stopped')
  }
})
test('irregular sub-emission admission matches a time-interval model for overlapping contacts, windows and tails', t => {
  let random = 1747
  const pick = max => (random = (Math.imul(random, 1664525) + 1013904223) >>> 0) % max
  for (let k = 0; k < 18; k++) {
    // All times below are integer milliseconds. Exact ties should release an
    // older activation before the next one begins.
    const gap = 35 + pick(96),
      flight = 20 + pick(240),
      tail = k % 3 ? 0 : 80,
      window = k % 2 ? 0 : gap * 2,
      cap = 1 + pick(4)
    const d = fixture()
    d.timeline.fire.every = gap / 1000
    d.timeline.fire.duration = (20 * gap) / 1000
    d.layers.rain.settings.motion.speed = [1000 / flight, 1000 / flight]
    d.layers.rain.settings.lifetime = 1
    if (tail)
      d.layers.rain.settings.outputs = {
        strip: {
          material,
          shape: {
            kind: 'trail',
            space: 'world',
            lifetime: tail / 1000,
            minVertexDistance: 0,
            dieWithParticles: false,
            sizeAffectsWidth: true,
            inheritParticleColor: true,
            width: [
              [0, 1],
              [1, 0],
            ],
          },
        },
      }
    if (window) {
      d.layers.mark = { type: 'mesh' }
      d.timeline.panel = { kind: 'window', layer: 'mark', duration: window / 1000, on: 'go' }
    }
    const finish = 20 * gap + 500
    let deadlines = [],
      total = 0,
      peak = 0
    for (let n = 0; n < 20; n++) {
      const at = n * gap
      deadlines = deadlines.filter(end => end > at)
      if (deadlines.length === cap) continue
      deadlines.push(at + Math.max(flight + tail, window))
      peak = Math.max(peak, deadlines.length)
      total++
    }
    const expected = { capacity: cap, active: 0, peak, admitted: total, dropped: 20 - total }
    for (const jitter of [true, false]) {
      const { h, advance } = run(t, d, cap)
      if (jitter)
        for (let at = 1; at < finish; at += pick(174) + 1) if (h.state === 'playing') advance(at / 1000)
      if (h.state === 'playing') advance(finish / 1000)
      assert.equal(h.state, 'stopped')
      assert.deepEqual(h.subEmissions, expected, JSON.stringify({ gap, flight, tail, window, cap, jitter }))
    }
  }
})
test('particle-triggered parts hold one slot until their own last job, with local time and delay', t => {
  for (const mode of ['idle', 'deadline', 'collision']) {
    const d = fixture()
    delete d.layers.rain
    delete d.timeline.drops
    const child = {
      id: 'Reply',
      finish: 'idle',
      layers: { flash: { type: 'mesh' } },
      timeline: {
        flash: { kind: 'window', layer: 'flash', duration: 0.08 },
      },
    }
    if (mode === 'deadline') {
      child.duration = 0.07
      child.timeline.flash.duration = 0.9
    } else if (mode === 'collision') {
      child.layers.rain = fixture().layers.rain
      child.timeline.drops = { kind: 'burst', layer: 'rain', count: 4 }
      child.surfaces = d.surfaces
    }
    d.parts = { echo: { effect: 'Reply', on: 'go', start: 0.015 } }
    for (const times of [[0.32], [0.02, 0.05, 0.13, 0.22, 0.32], [0.025, 0.32]]) {
      const p = new VfxPlayer()
      t.after(() => p.dispose())
      const h = p.play(compileEffect(d, { ...resources, effects: new Map([[child.id, child]]) }), {
        maxSubEmissions: 1,
      })
      for (const time of times) if (h.state === 'playing') p.update(time - h.time)
      assert.deepEqual(
        h.subEmissions,
        { admitted: 2, dropped: 0, capacity: 1, peak: 1, active: 0 },
        mode + times,
      )
      assert.equal(h.state, 'stopped')
    }
  }
})
test('out-of-order early deaths leave only live batches, even with large gaps in host sampling', t => {
  const d = fixture()
  d.finish = 'manual'
  d.timeline.fire = { kind: 'burst', layer: 'seed', count: 1 }
  Object.assign(d.timeline.drops, { count: 1, every: 0.005, duration: 0.5 })
  d.layers.rain.settings.motion.speed = [3, 120]
  const replay = times => {
    const { advance, h, observed } = run(t, d)
    let launches = 0
    const deaths = new Map()
    for (const time of times) {
      advance(time)
      const { simulation, bursts } = h.frame
      launches += simulation.stats.spawned
      for (const event of simulation.events)
        if (event.kind === 'contact') {
          assert(!deaths.has(event.burst.index))
          deaths.set(event.burst.index, event.time)
        }
      const born = Math.min(100, Math.round((time * 1000) / 5) + 1)
      const expected = Array.from({ length: born }, (_, i) => i).filter(i => !deaths.has(i))
      assert.deepEqual(
        bursts.filter(b => b.layer === 'rain').map(b => b.index),
        expected,
      )
      assert.equal(h.subEmissions.active, Number(deaths.size < 100))
    }
    assert.equal(launches, 101)
    assert.equal(deaths.size, 100)
    assert(observed.some((e, i) => i && e.burst.index < observed[i - 1].burst.index))
    return [...deaths].sort(([i], [j]) => i - j)
  }
  const reference = replay(Array.from({ length: 181 }, (_, i) => i / 200))
  assert.deepEqual(replay([0, 0.035, 0.035, 0.27, 0.365, 0.51, 0.9]), reference)
  assert.deepEqual(replay([0.9]), reference)
})

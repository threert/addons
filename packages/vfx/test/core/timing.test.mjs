import { resources } from '../fixtures/samples/resources.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { compileEffect, EffectError, VfxPlayer } from '../../src/index.ts'
import { arc } from '../fixtures/samples/arc.ts'

const json = path => JSON.parse(readFileSync(new URL('../../' + path, import.meta.url), 'utf8'))
const template = json('test/fixtures/samples/sword/impact.vfx.json').layers.Ring
const binding = { type: 'point3', space: 'world', missing: 'freeze' }
const failure = path => err => err instanceof EffectError && err.pointer === path
const fresh = t => {
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  return player
}
const bound = space => ({
  type: 'emitter',
  settings: { ...template.settings, space },
  inputs: { position: { binding: 'focus' } },
})
const tiny = duration => ({
  id: 'budget',
  duration,
  bindings: { focus: binding },
  layers: { beam: bound('local') },
  timeline: { beam: { kind: 'burst', count: 1, every: 0.000001, layer: 'beam' } },
})

test('hard deadline precedes any binding, catch-up allocation or delivery, also while draining', t => {
  const player = fresh(t),
    p = compileEffect(tiny(0.001), resources),
    calls = []
  assert.equal(p.bounds.beam.batches, 1000)
  for (const mode of ['exact', 'jump', 'drain']) {
    let reads = 0,
      deliveries = 0,
      disposals = 0
    const h = player.play(p, {
      bindings: {
        focus() {
          reads++
          assert.equal(reads, 1)
          return [1, 2, 3]
        },
      },
      createOutput: () => ({
        update() {
          deliveries++
        },
        dispose() {
          disposals++
        },
      }),
    })
    if (mode === 'jump') {
      player.update(1)
      assert.equal(reads, 0)
      assert.equal(deliveries, 0)
    } else {
      player.update(0.000999)
      assert.equal(h.frame.bursts.length, 1000)
      assert.equal(reads, 1)
      if (mode === 'drain') h.stop('drain')
      const before = deliveries
      player.update(0.000001)
      assert.equal(deliveries, before)
    }
    assert.equal(h.frame.bursts.length, 0)
    assert.equal(h.time, 0.001)
    assert.equal(h.state, 'stopped')
    assert.equal(disposals, 1)
    assert.equal(player.activeCount, 0)
    h.dispose()
    assert.equal(disposals, 1)
    calls.push(reads)
  }
  assert.deepEqual(calls, [1, 0, 1])
  assert.equal(compileEffect(tiny(0.01), resources).bounds.beam.batches, 10_000)
  assert.throws(() => compileEffect(tiny(0.010001), resources), failure('/timeline/beam/every'))
})

test('world batches hold their first observed origin, local batches follow their binding', t => {
  const player = fresh(t)
  const p = compileEffect(
    {
      id: 'anchors',
      bindings: { focus: binding },
      layers: { local: bound('local'), world: bound('world') },
      timeline: {
        a: { kind: 'burst', layer: 'local', count: 2, every: 0.1 },
        b: { kind: 'burst', layer: 'world', count: 2, every: 0.1 },
      },
    },
    resources,
  )
  const point = { x: 5, y: 2, z: 0 }
  const h = player.play(p, { bindings: { focus: point } })
  player.update(0)
  point.x = 9
  player.update(0.1)
  assert.deepEqual(
    h.frame.bursts.map(b => b.position[0]),
    [9, 9, 5, 9],
  )
  point.x = -2
  player.update(0.22)
  assert.deepEqual(
    h.frame.bursts.map(b => b.position[0]),
    [-2, -2, -2, 9, -2, -2],
  )
  h.stop('drain')
  point.x = 7
  player.update(0.05)
  assert.deepEqual(
    h.frame.bursts.map(b => b.position[0]),
    [-2, -2, -2, 9, -2, -2],
  )
  player.update(0.4)
  assert.equal(h.state, 'stopped')
})

test('sub-microsecond deltas accumulate, with exact exclusive boundaries for releases and tails', t => {
  const player = fresh(t)
  const p = compileEffect({
    id: 'short',
    layers: { a: { type: 'mesh' } },
    timeline: { a: { kind: 'window', layer: 'a', start: 1e-6, duration: 2e-6, tail: 1e-6 } },
  })
  const h = player.play(p)
  const frames = []
  for (let i = 0; i < 20; i++) {
    player.update(2e-7)
    if (i % 5 === 4) frames.push([h.time, h.frame.meshes[0]?.phase])
  }
  assert.deepEqual(frames, [
    [1e-6, 'live'],
    [2e-6, 'live'],
    [3e-6, 'tail'],
    [4e-6, undefined],
  ])
  assert.equal(h.hasWork, false)
  assert.equal(h.state, 'playing')
  h.stop()
  assert.equal(player.activeCount, 0)
})

test('invalid event times cannot consume IDs or close a guide before the whole span is checked', t => {
  const player = fresh(t),
    d = structuredClone(arc)
  d.timeline.flash.duration = 10
  const h = player.play(compileEffect(d), { bindings: { aim: [0, 1, 2] } })
  const info = { id: 'bolt', data: { point: [0, 1, 2] } }
  for (const time of [9007199254, NaN, Infinity, -1, null, 1n, '1']) {
    assert.throws(() => h.sendEvent('fire', { ...info, time }), failure('/events/fire/time'))
  }
  player.update(0.1)
  assert.equal(h.frame.meshes.length, 1)
  assert(h.sendEvent('fire', info))
  player.update(0)
  assert.equal(h.frame.arcs.length, 1)
  assert.equal(h.frame.meshes.length, 0)
  const release = player.play(
    compileEffect({
      id: 'off',
      signals: { off: {} },
      layers: { m: { type: 'mesh' } },
      timeline: { m: { kind: 'window', layer: 'm', until: 'off', tail: 1 } },
    }),
  )
  assert.throws(() => release.sendEvent('off', { id: 'stop', time: 9007199254 }), failure('/events/off/time'))
  assert(release.sendEvent('off', { id: 'stop', time: 0.5 }))
  const stream = player.play(
    compileEffect(
      {
        id: 'train',
        signals: { go: {} },
        layers: { ring: { type: 'emitter', settings: template.settings } },
        timeline: { ring: { kind: 'burst', layer: 'ring', on: 'go', count: 1, every: 0.2, duration: 0.65 } },
      },
      resources,
    ),
  )
  assert.throws(() => stream.sendEvent('go', { id: 'fire', time: 9007199254 }), failure('/events/go/time'))
  assert(stream.sendEvent('go', { id: 'fire', time: 0.01 }))
})

test('a failed output does not advance twice or interrupt peers, and teardown is idempotent', t => {
  const player = fresh(t),
    p = compileEffect({
      id: 'life',
      layers: { m: { type: 'mesh' } },
      timeline: { m: { layer: 'm', kind: 'window' } },
    })
  let child,
    disposed = 0
  const bad = player.play(p, {
    createOutput: () => ({
      update() {
        child = player.play(p)
        player.update(0.4)
      },
      dispose() {
        disposed++
      },
    }),
  })
  const other = player.play(p)
  assert.throws(() => player.update(0.01), failure('/player'))
  assert.equal(other.time, 0.01)
  assert.equal(child.time, 0)
  assert.equal(bad.state, 'disposed')
  assert.equal(disposed, 1)
  player.update(0.1)
  assert.equal(child.time, 0.1)
  assert.equal(other.time, 0.11)
  bad.stop('kill')
  bad.dispose()
  player.dispose()
  player.dispose()
  assert.equal(disposed, 1)
  assert.equal(player.activeCount, 0)
})

test('sparse bindings and overflowing scalar interpolation never leak into the output', t => {
  const player = fresh(t)
  const sparse = new Array(3)
  assert.throws(
    () => player.play(compileEffect(arc), { bindings: { aim: sparse } }),
    failure('/bindings/aim'),
  )
  const p = compileEffect({
    id: 'huge',
    layers: {
      m: {
        type: 'mesh',
        inputs: {
          focus: {
            linear: [
              [0, -1e308],
              [1, 1e308],
            ],
          },
        },
      },
    },
    timeline: { w: { kind: 'window', layer: 'm' } },
  })
  const h = player.play(p)
  player.update(0.5)
  assert.equal(h.frame.meshes[0].focus, 0)
})
test('skipping frames matches direct enumeration for 128 deterministic overlapping timelines', t => {
  const player = fresh(t)
  let state = 627
  const pick = n => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) % n
  const seconds = ticks => ticks / 1e6
  const tick = seconds => Math.round(seconds * 1e6)
  for (let trial = 0; trial < 128; trial++) {
    const period = 1000 + pick(25000),
      delay = pick(30000),
      life = 100 + pick(100000),
      tail = pick(30000)
    const settings = { ...template.settings, lifetime: seconds(life) }
    const p = compileEffect(
      {
        id: 'overlap',
        signals: { open: {}, close: {} },
        layers: { source: { type: 'emitter', settings }, marker: { type: 'mesh' } },
        timeline: {
          pulse: {
            kind: 'burst',
            layer: 'source',
            count: 3,
            on: 'open',
            start: seconds(delay),
            every: seconds(period),
            until: 'close',
          },
          view: {
            kind: 'window',
            layer: 'marker',
            on: 'open',
            start: seconds(delay),
            until: 'close',
            tail: seconds(tail),
          },
        },
      },
      resources,
    )
    const instance = player.play(p)
    const births = [],
      windows = [],
      checkpoints = new Set([0, 600000])
    for (let i = 0; i < 3; i++) {
      const id = 'open' + i,
        open = pick(40000),
        start = open + delay,
        close = i === 0 ? start + period * 3 : open + pick(125000)
      instance.sendEvent('open', { id, time: seconds(open) })
      instance.sendEvent('close', { id: 'close' + i, sourceEventId: id, time: seconds(close) })
      if (start < close) windows.push({ id, start, close, end: close + tail })
      let count = 0
      for (let at = start; at < close; at += period) births.push({ id, index: count++, at, end: at + life })
      for (const v of [start, close, close + tail, start + life, start + period, close + life, pick(300000)])
        for (const dt of [-1, 0, 1]) if (v + dt >= 0) checkpoints.add(v + dt)
    }
    let prev = 0
    for (const at of [...checkpoints].sort((a, b) => a - b)) {
      player.update(seconds(at - prev))
      prev = at
      const { bursts, meshes } = instance.frame
      assert.deepEqual(
        bursts.map(b => ({ id: b.eventId, index: b.index, at: tick(b.start), end: tick(b.end) })),
        births.filter(b => b.at <= at && at < b.end),
        'burst ' + trial + ' / ' + at,
      )
      assert.deepEqual(
        meshes.map(b => [b.eventId, b.phase, tick(b.end)]),
        windows
          .filter(w => w.start <= at && at < w.end)
          .map(w => [w.id, at < w.close ? 'live' : 'tail', w.end]),
        'window ' + trial + ' / ' + at,
      )
      assert(bursts.length <= 3 * p.bounds.pulse.batches)
    }
    assert.equal(instance.hasWork, false)
    instance.dispose()
  }
})

test('combined active budget applies to the instance and isolates another play', t => {
  const player = fresh(t)
  const source = tiny(0.008)
  source.signals = { hit: {} }
  source.timeline.beam.on = 'hit'
  const p = compileEffect(source, resources)
  const h = player.play(p, { bindings: { focus: [0, 1, 0] } })
  const peer = player.play(p, { bindings: { focus: [0, 1, 0] } })
  h.sendEvent('hit', { id: 'a' })
  h.sendEvent('hit', { id: 'b' })
  player.update(0.004999)
  assert.equal(h.frame.bursts.length, 10_000)
  assert.throws(() => player.update(0.000001), failure('/timeline/beam'))
  assert.equal(h.state, 'disposed')
  assert.equal(peer.time, 0.005)
  assert.equal(peer.state, 'playing')
  assert.equal(player.activeCount, 1)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { emit, definition, scene, burst, open } from './fixture.mjs'

const close = (x, y, eps = 1e-8) => assert(Math.abs(x - y) <= eps, JSON.stringify({ x, y, eps }))
const vector = (a, b, eps) => b.forEach((v, i) => close(a[i], v, eps))
const floor = (response, rest = {}) => ({ surface: 'floor', response, ...rest })

test('long seeks and 30/60/100/144 Hz schedules agree on fixed steps and contact times', t => {
  const doc = definition(
    emit(
      {
        hz: 120,
        behaviors: ['weather'],
        contact: floor('bounce', { restitution: 0.67, friction: 0.2, once: false }),
      },
      { speed: [1, 2], position: [0, 1, 0] },
    ),
    {
      ...scene,
      behaviors: {
        weather: [
          { kind: 'gravity', value: [0, -12, 0] },
          { kind: 'force', value: [2, 0, 0] },
          { kind: 'drag', rate: 0.8 },
        ],
      },
    },
  )
  const b = burst({ count: 4, start: 0.017, end: 2.017 })
  function replay(rate) {
    const { run } = open(t, doc, { seed: 100 })
    const events = []
    let steps = 0
    for (let i = 1; i < rate; i++) {
      const time = i / rate
      if (time < b.start) continue
      const frame = run(time, b)
      events.push(...frame.events)
      steps += frame.stats.steps
    }
    const frame = run(1, b)
    steps += frame.stats.steps
    assert.equal(steps, Math.ceil((1 - b.start) * 120) * b.count)
    events.push(...frame.events)
    return { events, poses: Array.from({ length: b.count }, (_, i) => frame.particle(b, i)) }
  }
  const expected = replay(1)
  assert(expected.events.length > b.count)
  for (const rate of [30, 60, 100, 144]) assert.deepEqual(replay(rate), expected)
})

test('a high-speed crossing is held until its substep, then kills and fires exactly once', t => {
  const doc = definition(
    emit(
      { hz: 10, onBirth: 'born', onDeath: 'expired', contact: floor('kill', { signal: 'land' }) },
      { speed: [1000, 1000] },
    ),
    scene,
  )
  const b = burst({ position: [0, 1, 0], direction: [0, -1, 0] })
  const { run } = open(t, doc)
  const initial = run(0, b)
  assert.deepEqual(
    initial.events.map(e => e.kind),
    ['birth'],
  )
  const before = run(0.0005, b)
  assert.equal(before.stats.steps, 1)
  close(before.particle(b, 0).position[1], 0.5)
  assert.equal(before.events.length, 0)
  const now = run(0.001, b)
  assert.equal(now.particle(b, 0), undefined)
  assert.deepEqual(
    now.events.map(e => e.kind),
    ['contact', 'death'],
  )
  const event = now.events[0]
  close(event.time, 0.001)
  vector(event.position, [0, 0, 0])
  vector(event.normal, [0, 1, 0])
  vector(event.velocity, [0, -1000, 0])
  assert.equal(event.signal, 'land')
  assert.equal(now.stats.steps, 0)
  assert.equal(now.stats.killed, 1)
  assert.equal(run(0.001, b).events.length, 0)
  assert.equal(run(2.2, b).events.length, 0)
  assert.equal(initial.particle(b, 0).age, 0)
})

test('bounce, slide, rest and one-shot latching work across a sloped floor', t => {
  const b = burst({ position: [0, 1, 0], direction: [0, -1, 0] })
  const surfaces = { floor: { kind: 'plane', normal: [-1, 1, 0] } }
  for (const [response, v] of [
    ['rest', [0, 0, 0]],
    ['bounce', [-2, 0, 0]],
    ['slide', [-1, -1, 0]],
  ]) {
    const doc = definition(
      emit({ hz: 20, contact: floor(response, { restitution: 1 }) }, { speed: [2, 2] }),
      { surfaces },
    )
    const { run } = open(t, doc)
    const f = run(0.6, b),
      pose = f.particle(b, 0)
    assert.equal(f.events.length, 1)
    close(f.events[0].time, 0.5)
    vector(pose.velocity, v)
    vector(
      pose.position,
      v.map(x => x * 0.1),
      2e-7,
    )
    assert.equal(pose.resting, response === 'rest')
    assert.equal(run(1.6, b).events.length, 0)
  }
  const doc = definition(
    emit({ contact: floor('slide', { once: false }), behaviors: [{ kind: 'gravity', value: [0, -12, 0] }] }),
    scene,
  )
  const { run } = open(t, doc)
  assert.equal(run(1, b).events.length, 1)
})

test('jumps through a whole lifespan preserve unseen birth, contact and death in chronological order', t => {
  const doc = definition(
    emit(
      { onBirth: 'born', onDeath: 'expired', contact: floor('rest', { signal: 'land' }) },
      { speed: [1, 1] },
    ),
    scene,
  )
  const b = burst({ position: [0, 1, 0], direction: [0, -1, 0] })
  const { run, simulation } = open(t, doc)
  const frame = run(35, b)
  assert.deepEqual(
    frame.events.map(e => e.kind),
    ['birth', 'contact', 'death'],
  )
  frame.events.forEach((e, i) => close(e.time, i))
  assert.equal(frame.stats.particles, 0)
  assert.equal(run(35, b).events.length, 0)
  assert.equal(simulation.advance(36, []).stats.batches, 0)
  assert.equal(Object.isFrozen(frame.events), true)
})

test('bounce settles into sliding instead of publishing a contact on every gravity step', t => {
  const b = burst({ position: [0, 1, 0] })
  const doc = definition(
    emit({ contact: floor('bounce', { once: false }), behaviors: [{ kind: 'gravity', value: [0, -10, 0] }] }),
    scene,
  )
  const { run } = open(t, doc)
  const early = run(1.4, b)
  assert(early.events.length > 1 && early.events.length < 10)
  const late = run(1.95, b)
  assert.equal(late.events.length, 0)
  close(late.particle(b, 0).position[1], 0, 2e-8)
  close(late.particle(b, 0).velocity[1], 0)
})

test('exact endpoint contacts survive round-off at the final lifetime boundary', t => {
  const b = burst({ position: [0, 2, 0], direction: [0, -1, 0], lifetime: 0.4, end: 0.4 })
  for (const hz of [5, 60, 100, 120, 144, 1000]) {
    const layer = emit(
      { hz, onDeath: 'expired', contact: floor('kill', { signal: 'land' }) },
      { speed: [5, 5] },
      { lifetime: 0.4 },
    )
    const { run } = open(t, definition(layer, scene))
    assert.equal(run(0.399999, b).events.length, 0)
    const final = run(0.4, b)
    assert.deepEqual(
      final.events.map(e => e.kind),
      ['contact', 'death'],
    )
    assert.equal(final.events[0].time, 0.4)
    assert.equal(final.stats.killed, 1)
  }
})

test('one interval resolves multiple mesh bounces and bounds a corner trap at the fourth hit', t => {
  const strip = x => [
    [x, -5, -5],
    [x, 5, -5],
    [x, 0, 5],
  ]
  const surfaces = { floor: { kind: 'mesh', positions: [...strip(0), ...strip(1)] } }
  const contact = floor('bounce', { once: false, restitution: 1 })
  const b = burst({ position: [0.5, 0, 0], direction: [1, 0, 0] })
  const { run } = open(t, definition(emit({ hz: 2, contact }, { speed: [10, 10] }), { surfaces }))
  const a = run(0.31, b)
  assert.equal(a.events.length, 3)
  vector(a.particle(b, 0).velocity, [-10, 0, 0])
  close(a.particle(b, 0).position[0], 0.4, 1e-7)
  const e = run(0.5, b)
  assert.equal(e.events.length, 1)
  assert.equal(e.particle(b, 0).resting, true)
  close(e.particle(b, 0).position[0], 0)
  assert.equal(run(1, b).events.length, 0)
})

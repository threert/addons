import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, compileSurfaces, createSurfaces } from '../../src/index.ts'
import { emit, definition, burst, open, resources } from './fixture.mjs'

const close = (x, y, tolerance = 1e-7) =>
  assert(Math.abs(x - y) <= tolerance, JSON.stringify({ x, y, tolerance }))
const vector = (value, want, tolerance) => want.forEach((v, i) => close(value[i], v, tolerance))
const surfaces = { target: { kind: 'host', dynamic: true } }
const doc = (response, options = {}, motion = {}, hz = 10) =>
  definition(emit({ hz, contact: { surface: 'target', continuous: true, response, ...options } }, motion), {
    surfaces,
  })
const openWith = (t, provider, ...args) => open(t, doc(...args), { surfaces: { target: provider } })
const plane = time => ({ kind: 'plane', origin: [3 * time, 20 * time - 1, 0] })
const deviceShape = (kind, t) =>
  kind === 'plane'
    ? plane(t)
    : {
        kind: 'sdf',
        shape: kind,
        center: [0, 20 * t - 1.25, 0],
        ...(kind === 'sphere' ? { radius: 0.25 } : { halfSize: [0.5, 0.25, 1] }),
      }

test('a translating receiver crosses a stationary head, preserving the world event and relative bounce', t => {
  for (const shape of ['plane', 'sphere', 'box']) {
    const b = burst()
    const { run } = openWith(t, time => deviceShape(shape, time), 'bounce', { restitution: 0.5, friction: 0 })
    assert.equal(run(0.049999, b).events.length, 0)
    const frame = run(0.05, b)
    assert.equal(frame.events.length, 1)
    const hit = frame.events[0]
    close(hit.time, 0.05)
    vector(hit.position, [0, 0, 0])
    vector(hit.velocity, [0, 0, 0])
    vector(hit.surfaceVelocity, [shape === 'plane' ? 3 : 0, 20, 0])
    vector(hit.normal, [0, 1, 0])
    const end = run(0.1, b)
    vector(end.particle(b, 0).position, [0, 1.5, 0])
    vector(end.particle(b, 0).velocity, [0, 30, 0])
    assert.equal(end.events.length, 0)
  }
})

test('matching motion avoids a false hit and snapshot contact stays opt-in', t => {
  const b = burst({ direction: [0, -1, 0] })
  const provider = time => ({ kind: 'plane', origin: [0, -1 - 20 * time, 0] })
  const { run } = openWith(t, provider, 'kill', {}, { speed: [20, 20] })
  const frame = run(0.1, b)
  assert.equal(frame.events.length, 0)
  vector(frame.particle(b, 0).position, [0, -2, 0])
  const snapshot = openWith(t, provider, 'kill', { continuous: false }, { speed: [20, 20] }).run(0.1, b)
  close(snapshot.events[0].time, 0.05)
  assert.equal(snapshot.particle(b, 0), undefined)
})

test('slide friction transfers tangential platform motion, rest tracks it through short updates', t => {
  for (const [response, friction, vx] of [
    ['slide', 0.5, 1.5],
    ['slide', 1, 3],
    ['rest', 0, 3],
  ]) {
    const b = burst()
    const { run } = openWith(t, plane, response, { friction })
    const pose = run(0.075, b).particle(b, 0)
    close(pose.position[0], vx * 0.025)
    close(pose.position[1], 0.5)
    vector(pose.velocity, [vx, 20, 0])
    assert.equal(pose.resting, response === 'rest')
    const next = run(0.356, b)
    vector(next.particle(b, 0).position, [vx * 0.306, 6.12, 0])
    assert.equal(next.events.length, 0)
  }
})

test('large seeks and fractional previews share held impacts, snapshots and exact death times', t => {
  const b = burst({ count: 8, start: 0.017, end: 2.017 })
  function replay(times) {
    let calls = 0
    const { run } = openWith(
      t,
      time => {
        calls++
        return plane(time)
      },
      'kill',
    )
    const events = times.flatMap(time => run(time, b).events)
    assert.equal(calls, 2)
    assert.equal(events.length, b.count)
    for (const x of events) close(x.time, 0.05)
    return events
  }
  assert.deepEqual(replay([0.017, 0.021, 0.049, 0.049999, 0.05, 0.05, 0.1, 0.2]), replay([0.2]))
})

test('a discontinuity releases a resting head without an impulse or a swept ghost contact', t => {
  const jump = t => ({ kind: 'plane', origin: [0, t <= 0.1 ? -1 + 20 * t : 500, 0] })
  const b = burst()
  const { run } = openWith(t, jump, 'rest', { maxSurfaceSpeed: 20 })
  const before = run(0.1, b).particle(b, 0)
  assert.equal(before.resting, true)
  vector(before.position, [0, 1, 0])
  const after = run(0.3, b)
  assert.equal(after.particle(b, 0).resting, false)
  vector(after.particle(b, 0).position, [0, 1, 0])
  vector(after.particle(b, 0).velocity, [0, 0, 0])
  assert.equal(after.events.length, 0)
  const skipped = openWith(t, jump, 'kill', { maxSurfaceSpeed: 19 }).run(0.3, b)
  assert.equal(skipped.events.length, 0)
})

const mesh = t => ({
  kind: 'mesh',
  indices: [0, 1, 2, 2, 1, 3],
  positions: [
    [-2, 10 * t - 1, -2],
    [-2, 10 * t - 1, 2],
    [2, 30 * t - 1, -2],
    [2, 30 * t - 1, 2],
  ],
})
test('an indexed moving seam chooses the first face and a resting head follows its changing material point', t => {
  const b = burst()
  const { run, inputs } = openWith(t, mesh, 'rest')
  const interval = inputs.surfaces.interval('target', 0, 0.1)
  const hit = interval.sweep([0, 0, 0], [0, 0, 0])
  close(hit.fraction, 0.5)
  assert.equal(hit.triangle, 0)
  vector(hit.weights, [0, 0.5, 0.5])
  vector(hit.surfaceVelocity, [0, 20, 0])
  vector(interval.follow(hit, hit.fraction).position, [0, 1, 0])
  const frame = run(0.43, b)
  assert.equal(frame.events.length, 1)
  close(frame.events[0].time, 0.05)
  const p = frame.particle(b, 0)
  assert.equal(p.resting, true)
  vector(p.position, [0, 7.6, 0])
  vector(p.velocity, [0, 20, 0])
  vector(p.normal, [-2.15 / Math.hypot(2.15, 1), 1 / Math.hypot(2.15, 1), 0])
  const committed = run(0.5, b).particle(b, 0)
  vector(committed.normal, [-2.5 / Math.hypot(2.5, 1), 1 / Math.hypot(2.5, 1), 0])
})

test('the cubic cast isolates both crossings on a rotating face even with equal endpoint signs', t => {
  const { inputs } = openWith(
    t,
    t => ({
      kind: 'mesh',
      positions: [
        [0, 0, 0],
        [1, t, 0],
        [0, 0, 1],
      ],
    }),
    'rest',
  )
  const interval = inputs.surfaces.interval('target', 0, 1)
  const to = [0.5, 0.425, 0.2]
  const hit = interval.sweep([0.1, -0.075, 0.2], to)
  close(hit.fraction, 0.25)
  vector(hit.weights, [0.6, 0.2, 0.2])
  vector(hit.surfaceVelocity, [0, 0.2, 0])
  const second = interval.sweep([0.3, 0.175, 0.2], to, 0.5)
  close(second.fraction, 0.5)
  vector(second.weights, [0.4, 0.4, 0.2])
  assert(Math.sign(hit.normal[1]) !== Math.sign(second.normal[1]))
  assert.equal(interval.sweep([1.1, -0.075, 0.2], [1.5, 0.425, 0.2]), undefined)
})

test('a swept hierarchy finds the same triangle at all three roots of its cubic crossing', t => {
  // E=(1,t,0), F=(0,1,t). The scalar triple product with the query ray is
  // 0.2(t-0.2)(t-0.5)(t-0.8), and all three contacts are inside the face.
  const geometry = time => ({
    kind: 'mesh',
    positions: Array.from({ length: 32 }, (_, i) => {
      const x = 4 * (i - 19)
      return [
        [x, 0, 0],
        [x + 1, time, 0],
        [x, 1, time],
      ]
    }).flat(),
  })
  const { inputs } = openWith(t, geometry, 'rest')
  const receiver = inputs.surfaces.interval('target', 0, 1)
  const point = t => [0.1 + 0.2 * t, 0.1 + 0.4 * t, -0.016 + 0.232 * t]
  for (const [start, want] of [
    [0, 0.2],
    [0.3, 0.5],
    [0.6, 0.8],
  ]) {
    const hit = receiver.sweep(point(start), point(1), start)
    assert.equal(hit.triangle, 19)
    close(start + (1 - start) * hit.fraction, want)
    vector(hit.position, point(want))
    const carried = receiver.follow(hit, want, 0.9)
    vector(
      carried.position,
      hit.position.map((x, i) => x + (0.9 - want) * hit.surfaceVelocity[i]),
    )
  }
  assert.equal(receiver.sweep(point(0.9), point(1), 0.9), undefined)
})

test('speed guards use snapshot timestamps at nonintegral microsecond steps and long play times', () => {
  const runtime = createSurfaces(compileSurfaces(surfaces), {
    target: time => ({ kind: 'plane', origin: [0, 3 * time, 0] }),
  })
  try {
    for (const tick of [0, 1, 2, 1000, 50123, 20874312]) {
      const a = tick / 120,
        b = (tick + 1) / 120
      assert.equal(runtime.interval('target', a, b, 3).discontinuous, false)
      assert.equal(runtime.interval('target', a, b, 2.99).discontinuous, true)
    }
  } finally {
    runtime.dispose()
  }
})

test('continuous inputs reject invalid limits, receiver changes and unsafe topology at the source path', () => {
  const errorAt = pointer => error => error.pointer === pointer
  for (const data of [
    { maxSurfaceSpeed: 0 },
    { maxSurfaceSpeed: 3, continuous: false },
    { maxSurfaceSpeed: Infinity },
  ]) {
    assert.throws(
      () => compileEffect(doc('rest', data), resources),
      errorAt('/layers/spark/simulation/contact/maxSurfaceSpeed'),
    )
  }
  for (const target of [{ kind: 'plane' }, { kind: 'host' }]) {
    assert.throws(
      () => compileEffect({ ...doc('rest'), surfaces: { target } }, resources),
      errorAt('/layers/spark/simulation/contact/surface'),
    )
  }
  for (const [target, key] of [
    [time => ({ ...mesh(time), indices: time ? [0, 2, 1, 2, 1, 3] : mesh(time).indices }), 'indices'],
    [time => ({ ...plane(time), normal: [time, 1, 0] }), 'normal'],
    [time => ({ ...deviceShape('sphere', time), radius: 1 + time }), 'radius'],
    [time => (time ? mesh(time) : plane(time)), 'kind'],
  ]) {
    const runtime = createSurfaces(compileSurfaces(surfaces), { target })
    assert.throws(() => runtime.interval('target', 0, 1), errorAt('/surfaces/target/' + key))
    assert.throws(() => runtime.interval('target', 1, 1), errorAt('/end'))
    assert.throws(() => runtime.interval('target', 0, 1, -1), errorAt('/maxSurfaceSpeed'))
    runtime.dispose()
    assert.throws(() => runtime.interval('target', 0, 1), errorAt('/surfaces'))
  }
})

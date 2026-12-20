import test from 'node:test'
import assert from 'node:assert/strict'
import { planExecution, compileEffect, VfxPlayer, EffectError } from '../../src/index.ts'
import { capturePolicy } from '../../src/execution/pool.ts'
import { hostPlan } from '../../src/execution/host.ts'
import { eventSchedule, eventTiming } from '../../src/execution/event-schedule.ts'
import { eventRoutes, readEventSchedule } from '../../src/webgpu/events/index.ts'
import { planGraph } from '../../src/webgpu/events/plan.ts'
import { surface, playback, reference } from '../events/lineage.ts'
import { chain } from '../lifecycle/effect.ts'
import { impact, late, scheduled, overflow } from './fixture.ts'

const resources = { materials: new Map([['frost', surface]]), meshes: new Set() }
const compile = doc => compileEffect(doc, resources)
const options = {
  maxPlays: 1,
  capabilities: { compute: true },
  pool: { mode: 'required', eventCapacity: 32, eventScheduleCapacity: 24 },
}
const failure = p => e => e instanceof EffectError && e.pointer === p
const cost = plan => Object.values(plan).reduce((n, { pool }) => n + pool.storageBytes, 0)

test('timeline duration excludes its release instant and queued descendants extend the source tail', () => {
  const doc = scheduled(),
    program = compile(doc)
  const { ignition, halo, spray } = program.tracks
  assert.deepEqual(eventTiming(program, ignition), {
    track: 'ignition',
    startUs: 12345,
    periodUs: 33333,
    occurrences: 4,
    lastUs: 112344,
  })
  assert.equal(eventTiming(program, halo).occurrences, 2)
  assert.equal(eventTiming(program, halo).lastUs, 25121)
  assert.equal(eventTiming(program, spray).occurrences, 1)
  const plan = hostPlan(program, new Set(Object.keys(program.layers)), new Set())
  assert.equal(plan.tails.get('rocket'), 112344 + 25121 + 720000)
  const routes = eventRoutes(program, () => {
    throw Error('Launch values must resolve at submission')
  })
  assert.deepEqual(
    routes.map(r => r[eventSchedule]?.track),
    ['ignition', 'spray', 'halo'],
  )
  assert.ok(routes.every(r => Object.isFrozen(r[eventSchedule])))
  const raw = late(),
    a = compile(raw)
  assert.equal(eventTiming(a, a.tracks.first).lastUs, 2123466)
  assert.ok(!eventRoutes(a, () => {})[1][eventSchedule])
})

test('exact reservations include retained activations, transient delivery, scan, clock uploads and fanout', () => {
  const program = compile(scheduled())
  const plan = planExecution(program, options)
  const first = plan.flash.pool,
    second = plan.echo.pool
  assert.deepEqual(first.eventSchedule, {
    capacity: 24,
    routes: 1,
    ready: 48,
    storageBytes: 64 + 72 * 19 * 4,
  })
  assert.equal(second.eventSchedule.storageBytes, 64 + 72 * 18 * 4)
  assert.equal(first.capacity, 2 * 4 * (8 + 48))
  assert.equal(first.commandCapacity, 4 * 8 + 1)
  assert.equal(first.routeWorkgroups, 2 + first.workgroups + 3)
  assert.equal(second.capacity, 2 * 2 * (8 + 48))
  assert.equal(
    second.uploadBytes,
    second.commandCapacity * second.commandBytes + 64 + second.outputs.main.uploadedBytes + 16,
  )
  const size = cost(plan)
  const policy = maxBytes => ({ ...options, pool: { ...options.pool, maxBytes } })
  assert.equal(cost(planExecution(program, policy(size))), size)
  assert.throws(() => planExecution(program, policy(size - 1)), /budget|Bytes/)
  const multi = planExecution(program, { ...options, maxPlays: 3 })
  assert.equal(cost(multi), 3 * size)
  const defaults = planExecution(program, { ...options, pool: { mode: 'required', eventCapacity: 7 } })
  assert.equal(defaults.echo.pool.eventSchedule.capacity, 7)
  assert.equal(defaults.rocket.pool.eventSchedule, undefined)
})

test('invalid clocks and limits are rejected before preparation, auto fallback keeps the whole graph together', async () => {
  await assert.rejects(readEventSchedule({}), failure('/events/read'))
  for (const value of [0, -1, 1.5, 65537, Infinity, null]) {
    assert.throws(
      () => capturePolicy({ mode: 'auto', eventScheduleCapacity: value }),
      failure('/pool/eventScheduleCapacity'),
    )
    assert.throws(() => planGraph(new Map(), [], value), failure('/events/eventScheduleCapacity'))
  }
  const doc = scheduled()
  for (const track of [{ every: 0.1 }, { every: 0.001, duration: 4.097 }, { start: 50_000_000 }]) {
    doc.timeline.ignition = { kind: 'burst', layer: 'flash', count: 2, on: 'born', ...track }
    const program = compile(doc)
    const at = track.start ? '/timeline/ignition/start' : '/timeline/ignition/every'
    assert.throws(() => planExecution(program, options), failure(at))
    const auto = planExecution(program, { ...options, pool: { mode: 'auto' } })
    assert.ok(Object.values(auto).every(plan => plan.pool.path === 'standard' && plan.pool.pointer === at))
  }
  const ordinary = compile(scheduled())
  for (const weak of [{ maxUniformBufferBindingSize: 63 }, { maxComputeWorkgroupStorageSize: 1024 }]) {
    assert.throws(
      () => planExecution(ordinary, { ...options, capabilities: { compute: true, ...weak } }),
      failure('/pool/device'),
    )
  }
  const plan = planExecution(ordinary, { ...options, pool: { mode: 'auto', eventCapacity: 65537 } })
  assert.ok(Object.values(plan).every(v => v.pool.path === 'standard'))
  const finite = scheduled()
  finite.duration = 0.25
  delete finite.timeline.ignition.duration
  const known = compile(finite)
  assert.equal(eventTiming(known, known.tracks.ignition).occurrences, 8)
  assert.equal(planExecution(known, options).flash.pool.path, 'pool')
})

test('host and device plans agree on sub-frame release, long updates and idle playback lifetime', () => {
  for (const doc of [impact(), scheduled()]) {
    const a = reference(doc),
      p = a.program,
      frames = new WeakMap()
    const host = hostPlan(p, new Set(Object.keys(p.layers)), new Set())
    const owner = new VfxPlayer({ execution: { plans: new Map([[p, host]]), frames } })
    const handle = owner.play(p, playback)
    let t = 0
    for (const end of [1337, 13681, 13682, 13682, 67611, 72610, 82608, 113681, 250000, 957000]) {
      const dt = (end - t) / 1e6
      owner.update(dt)
      a.player.update(dt)
      t = end
      if (doc.id === 'DelayedReaction') {
        assert.equal(handle.state, a.handle.state)
        if (end === 13681) assert.equal(a.rows('flash').length, 0)
        if (end === 13682) assert.equal(a.rows('flash').length, 4)
        if (end === 250000)
          assert.deepEqual(
            ['flash', 'echo', 'embers'].map(k => a.rows(k).length),
            [16, 64, 6],
          )
      }
      if (doc.id === 'Impact' && end === 82608)
        assert.deepEqual(
          a.handle.frame.bursts.map(b => Math.round(b.start * 1e6)),
          [67611, 72610, 77609, 82608],
        )
      assert.ok(handle.frame.bursts.every(b => b.layer === (doc.id === 'Impact' ? 'parent' : 'rocket')))
      assert.equal(handle.frame.simulation, undefined)
    }
    assert.equal(handle.state, 'stopped')
    owner.dispose()
    a.player.dispose()
  }
})

test('drain closes earlier streams, preserves future death responses and releases a cancelled lease', () => {
  for (const [at, limit, expected] of [
    [0.012, undefined, 0.834337],
    [0.016, undefined, 0.834337],
    [0.016, 0.06, 0.076],
    [0.001337, 0, 0.001337],
  ]) {
    const a = reference(scheduled()),
      p = a.program,
      frames = new WeakMap()
    const host = hostPlan(p, new Set(Object.keys(p.layers)), new Set())
    const owner = new VfxPlayer({ execution: { plans: new Map([[p, host]]), frames } })
    const h = owner.play(p, playback)
    owner.update(at)
    a.player.update(at)
    h.stop('drain', limit)
    a.handle.stop('drain', limit)
    if (limit !== 0) {
      assert.equal(frames.get(h.frame).eventStopUs, Math.round(at * 1e6))
      owner.update(expected - at - 0.000001)
      a.player.update(expected - at - 0.000001)
      assert.equal(a.handle.state, 'draining')
      assert.equal(h.state, 'draining')
      owner.update(0.000001)
      a.player.update(0.000001)
    }
    assert.equal(h.state, 'stopped')
    assert.equal(a.handle.state, 'stopped')
    owner.dispose()
    a.player.dispose()
  }
})

test('immediate listeners keep the unqueued path, tail release and legacy reservation', () => {
  const a = reference(chain()),
    p = a.program
  const host = hostPlan(p, new Set(Object.keys(p.layers)), new Set())
  const owner = new VfxPlayer({ execution: { plans: new Map([[p, host]]), frames: new WeakMap() } })
  const h = owner.play(p, playback)
  assert.equal(host.scheduledOrder, undefined)
  assert.equal(host.tails.get('rocket'), 400000)
  const plans = planExecution(p, options)
  assert.equal(plans.embers.pool.eventSchedule, undefined)
  assert.equal(
    cost(plans),
    cost(planExecution(p, { ...options, pool: { ...options.pool, eventScheduleCapacity: 65536 } })),
  )
  for (const dt of [0, 0.399999, 0.000001]) {
    owner.update(dt)
    a.player.update(dt)
    assert.equal(h.state, a.handle.state)
  }
  assert.equal(h.state, 'stopped')
  owner.dispose()
  a.player.dispose()
})

test('a delayed cycle cannot bypass local feedback validation', () => {
  const doc = scheduled()
  doc.layers.echo.simulation.onBirth = 'born'
  assert.throws(
    () => compile(doc),
    e => e instanceof EffectError && /cycl/i.test(e.message),
  )
  const paired = scheduled()
  paired.signals.end = {}
  paired.timeline.ignition.until = 'end'
  delete paired.timeline.ignition.duration
  assert.throws(() => compile(paired), failure('/timeline/ignition/until'))
})

test('host-triggered jobs do not consume the pending GPU capacity', () => {
  const doc = overflow()
  const { player, handle } = reference(doc)
  player.update(0.052)
  assert.equal(handle.frame.bursts.length, 900)
  assert.equal(new Set(handle.frame.bursts.map(b => b.id)).size, 900)
  assert.equal(handle.subEmissions.admitted, 300)
  assert.equal(handle.subEmissions.dropped, 0)
  player.dispose()
})

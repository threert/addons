import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect } from '../../src/compiler.ts'
import { EffectError } from '../../src/error.ts'
import { checkedCapabilities } from '../../src/execution/index.ts'
import { planPools } from '../../src/execution/pool.ts'
import { VfxPlayer } from '../../src/player.ts'
import { captureBurstService, planBurstService } from '../../src/burst-service/index.ts'
import { Occupancy } from '../../src/burst-service/occupancy.ts'
import { BurstService } from '../../src/webgpu/burst-service/index.ts'
import { spec } from '../spec.ts'
import { impact, hit, profile } from './fixture.ts'

const at = pointer => error => error instanceof EffectError && error.pointer === pointer
const compile = d => compileEffect(d, { materials: new Map([['frost', spec('frost')]]), meshes: new Set() })
const programs = new Map(['Hit', 'Step'].map(id => [id, compile(impact(id))]))

// Use the real player, event log, compiled plans and scheduler. Only the
// renderer is substituted here. The native tests repeat this end to end.
function setup(changes = {}, maxPlays = 4, maxActivations = 8) {
  const player = new VfxPlayer(),
    tracks = new Map()
  const plans = planPools([...programs.values()], {
    pool: { mode: 'required', maxActivations },
    maxPlays,
    capabilities: checkedCapabilities({ compute: true }),
  })
  let n = 0
  const runtime = {
    maxPlays,
    generation: 1,
    graphics: { lifecycle: { plans } },
    time: 0,
    get activeCount() {
      return player.activeCount
    },
    program: key => programs.get(key),
    play(key, { priority, ...options } = {}) {
      const id = 'play' + ++n
      const handle = player.play(programs.get(key), {
        ...options,
        createOutput: () => ({
          update() {},
          dispose() {
            tracks.delete(id)
          },
        }),
      })
      tracks.set(id, handle)
      return handle
    },
    playId(handle) {
      return [...tracks].find(([, value]) => value === handle)?.[0]
    },
    update(dt, frame) {
      player.update(dt)
      this.time += dt
      const rows = []
      for (const [id, handle] of tracks)
        for (const b of handle.frame.bursts) {
          if (frame.visible?.(id, b.layer) !== false) rows.push(b)
        }
      return { rows }
    },
  }
  const service = new BurstService(runtime, profile(changes))
  return { runtime, service, tracks }
}
const effects = (maxActivations = 1) => ({ Hit: { signal: 'hit', maxActivations } })

test('immutable profiles and real selected capacities before allocating a receiver', () => {
  const input = profile(),
    copy = captureBurstService(input)
  input.effects.Hit.signal = 'other'
  assert.equal(copy.effects.Hit.signal, 'hit')
  assert.ok(Object.isFrozen(copy.effects.Hit))
  for (const [changes, path] of [
    [{ cellSize: 0 }, '/cellSize'],
    [{ maxCells: 0 }, '/maxCells'],
    [{ maxPending: 65537 }, '/maxPending'],
    [{ idleSeconds: -1 }, '/idleSeconds'],
    [{ eventHistory: 1.5 }, '/eventHistory'],
    [{ effects: {} }, '/effects'],
    [{ effects: { constructor: { signal: 'hit' } } }, '/effects/constructor'],
    [{ effects: effects(4097) }, '/effects/Hit/maxActivations'],
    [{ effects: { Hit: { signal: 'hit', seed: 2 ** 32 } } }, '/effects/Hit/seed'],
    [{ effects: { Hit: { signal: 'hit', priority: NaN } } }, '/effects/Hit/priority'],
    [{ unknown: true }, '/unknown'],
  ])
    assert.throws(() => captureBurstService(profile(changes)), at(path))
  assert.throws(() => setup({ maxCells: 5 }), at('/maxCells'))
  assert.throws(() => setup({}, 4, 7), at('/effects/Hit/maxActivations'))
  const { service } = setup({ effects: { Hit: { signal: 'hit' } } }, 4, 5)
  const plan = service.plan.effects.Hit
  assert.deepEqual(
    [plan.reservedActivations, plan.maxActivations, plan.commands, plan.particles, plan.tailUs],
    [5, 5, 2, 5, 250000],
  )
  const { runtime } = setup()
  const program = programs.get('Hit'),
    held = runtime.graphics.lifecycle.plans
  const bad = { ...held.get(program), spark: { ...held.get(program).spark, path: 'standard' } }
  assert.throws(
    () => planBurstService(copy, programs, { plans: new Map([[program, bad]]) }),
    at('/effects/Hit/layers/spark'),
  )
  assert.equal(runtime.activeCount, 0)
})

test('a finite owner, auto-launch, streams and shared mutable state cannot masquerade as hits', () => {
  for (const [edit, path] of [
    [d => (d.finish = 'idle'), 'finish'],
    [d => (d.duration = 1), 'duration'],
    [d => delete d.layers.spark.inputs.position, 'layers/spark/inputs/position'],
    [d => (d.layers.spark.settings.space = 'local'), 'layers/spark/settings/space'],
    [d => (d.layers.spark.simulation = { onDeath: 'expired' }), 'layers/spark/simulation/onDeath'],
    [d => Object.assign(d.timeline.debris, { every: 0.1, duration: 0.4 }), 'timeline/debris/every'],
    [
      d => {
        d.layers.auto = { type: 'mesh' }
        d.timeline.auto = { kind: 'window', layer: 'auto', duration: 1 }
      },
      'timeline/auto',
    ],
  ]) {
    const def = impact()
    def.signals.expired = { point: 'point3', normal: 'direction3' }
    edit(def)
    const library = new Map([['Hit', compile(def)]])
    assert.throws(() => planBurstService(profile(), library), at('/effects/Hit/' + path))
  }
  assert.throws(
    () => planBurstService(profile({ effects: { Hit: { signal: 'hit', position: 'normal' } } }), programs),
    at('/effects/Hit/position'),
  )
})

test('multiple listeners on one layer charge all command, row and host batch ceilings', () => {
  const def = impact()
  def.timeline.echo = { kind: 'burst', on: 'hit', layer: 'spark', count: 2, start: 0.2 }
  const p = compile(def),
    library = new Map([['Hit', p]])
  const limits = {
    pool: { mode: 'required', maxActivations: 7 },
    maxPlays: 4,
    capabilities: checkedCapabilities({ compute: true }),
  }
  const plans = planPools([p], limits)
  const prepared = plans.get(p)
  const input = profile({ effects: { Hit: { signal: 'hit' } } })
  const read = () => planBurstService(input, library, { plans }).effects.Hit
  const plan = read()
  assert.deepEqual([plan.maxActivations, plan.particles, plan.commands, plan.tailUs], [7, 7, 3, 450000])
  assert.equal(prepared.spark.commandCapacity, 14)
  assert.equal(prepared.spark.capacity, 42)
  plans.set(p, { ...prepared, spark: { ...prepared.spark, commandCapacity: 9 } })
  assert.equal(read().maxActivations, 4)
  plans.set(p, { ...prepared, spark: { ...prepared.spark, capacity: 17 } })
  assert.equal(read().maxActivations, 2)
  plans.set(p, { ...prepared, spark: { ...prepared.spark, slots: 3 } })
  assert.throws(read, at('/effects/Hit/layers/spark'))
  const host = planBurstService(input, library, { maxActivations: 10000 })
  assert.equal(host.effects.Hit.maxActivations, 3333)
})

test('capture world points, preserve IDs across signed boundaries and reject malformed hits atomically', () => {
  const { service: s } = setup()
  assert.equal(s.cellAt('Hit', [-2, 2, -0.01]), 'Hit:-1,1,-1')
  assert.equal(s.cellAt('Hit', { x: -2.01, y: -0, z: 0 }), 'Hit:-2,0,0')
  const h = hit('stable', 0.25)
  assert.equal(s.emit('Hit', h), true)
  h.data.point[0] = -1
  assert.throws(() => s.emit('Hit', h), at('/hit/id'))
  assert.equal(s.emit('Hit', hit('stable', 0.25)), false)
  for (const [data, path] of [
    [{ point: [1, 2, NaN] }, 'point/2'],
    [{ point: [1, 2, 1e45] }, 'point'],
    [{ normal: [0, 0, 0] }, 'normal'],
    [{ gain: -1 }, 'gain'],
    [{ tint: [-1, 0, 0] }, 'tint/0'],
    [{ extra: 1 }, 'extra'],
  ])
    assert.throws(() => s.emit('Hit', { id: 'try', data: { ...h.data, ...data } }), at('/hit/data/' + path))
  assert.throws(() => s.update(-1), at('/deltaSeconds'))
  assert.throws(() => s.update(0.2, { budgets: { particles: -1 } }), at('/frame/budgets/particles'))
  assert.equal(s.stats.pending, 1)
  const f = s.update(0)
  assert.deepEqual(f.draw.rows[0].position, [0.25, 0.2, 0])
  assert.equal(f.draw.rows[0].eventId, 'stable')
  assert.equal(s.emit('Hit', hit('stable', 0.25)), false)
  s.update(0.3)
  assert.equal(s.emit('Hit', hit('stable', 0.25)), false)
  assert.equal(s.stats.duplicates, 3)
  assert.equal(s.stats.cells, 0)
  assert.throws(() => s.emit('Hit', hit('past', 1, 0.2, 0.1)), at('/hit/time'))
})

test('queue displacement and admission priority do not reorder equal-time launches', () => {
  const { service: s } = setup({ maxPending: 4, maxCells: 1, effects: effects(2) })
  assert.ok(s.emit('Hit', hit('low', 1, 0.2, 0, 0)))
  assert.ok(s.emit('Hit', hit('distant', 9, 0.2, 0, 1)))
  assert.ok(s.emit('Hit', hit('middle', 1, 0.2, 0, 3)))
  assert.ok(s.emit('Hit', hit('loser', 1, 0.2, 0, 1)))
  assert.equal(s.emit('Hit', hit('tooLate', 1, 0.2, 0, 0)), false)
  assert.equal(s.lastQueueDrop.id, 'tooLate')
  assert.ok(s.emit('Hit', hit('highest', 1, 0.2, 0, 8)))
  assert.equal(s.lastQueueDrop.id, 'low')
  const frame = s.update(0)
  assert.deepEqual(
    frame.accepted.map(r => r.id),
    ['middle', 'highest'],
  )
  assert.deepEqual(
    frame.dropped.map(r => [r.id, r.reason]),
    [
      ['loser', 'capacity'],
      ['distant', 'cells'],
    ],
  )
  assert.deepEqual(frame.stats.rejected, { queue: 2, cells: 1, capacity: 1, runtime: 0 })
  assert.equal(frame.stats.submitted, frame.stats.dropped + frame.stats.accepted)
  assert.equal(frame.stats.batches, 1)
  assert.equal(frame.cells[0].active, 2)
  assert.equal(s.update(0.03, { visibleCell: () => false }).draw.rows.length, 0)
  assert.equal(s.update(0).draw.rows.length, 4)
  assert.equal(s.emit('Hit', hit('urgent', 8, 0.2, undefined, 100)), true)
  assert.equal(s.update(0).dropped[0].reason, 'cells')
  assert.equal(s.stats.active, 2)
})

test('subframe admission reserves true overlap, with delayed tails, pauses and grid release', () => {
  const { service: s } = setup({ effects: effects() })
  s.emit('Hit', hit('later', 1, 0.2, 0.25, 3))
  s.emit('Hit', hit('first', 1, 0.2, 0, 1))
  s.emit('Hit', hit('overlap', 1, 0.2, 0.249999, 2))
  s.emit('Hit', hit('future', 1, 0.2, 0.6))
  const f = s.update(0.25)
  assert.deepEqual(
    f.accepted.map(r => r.id),
    ['first', 'later'],
  )
  assert.deepEqual(
    f.dropped.map(r => r.id),
    ['overlap'],
  )
  assert.deepEqual(
    f.draw.rows.map(r => r.eventId),
    ['later'],
  )
  assert.equal(f.stats.pending, 1)
  assert.equal(s.update(0).stats.active, 1)
  s.update(0.3)
  assert.equal(s.stats.cells, 0)
  assert.equal(s.update(0.05).accepted[0].id, 'future')
  assert.equal(s.stats.created, 2)
  const { service: other } = setup({ effects: effects() })
  other.emit('Hit', hit('a', 0, 0, 0.000001))
  other.emit('Hit', hit('b', 0, 0, 0.250001))
  assert.equal(other.update(0.250001).dropped[0].reason, 'capacity')
  other.update(0.008332)
  assert.equal(other.stats.active, 0)
})

test('bounded identity history even for a receiver kept alive indefinitely', () => {
  const { service: s, tracks } = setup({ idleSeconds: 1, eventHistory: 7 })
  for (let i = 0; i < 500; i++) {
    assert.ok(s.emit('Hit', hit('h' + i, 1)))
    const { stats } = s.update(0.125)
    assert.ok(stats.active <= 2 && stats.history <= 7)
    assert.equal([...tracks.values()][0].eventStats.retained, 0)
  }
  assert.equal(s.stats.created, 1)
  assert.equal(s.stats.reused, 499)
  assert.equal(s.emit('Hit', hit('h497', 1)), false)
  assert.equal(s.emit('Hit', hit('h0', 1)), true)
  s.dispose()
  assert.equal(s.stats.cancelled, 1)
  assert.equal(s.stats.history + s.stats.active + s.stats.pending + s.stats.cells, 0)
})

test('idle reuse, unrelated runtime handles, host masks and failure isolation', () => {
  const { service: s, runtime: w } = setup({ idleSeconds: 0.5, maxCells: 2 }, 2)
  const other = w.play('Step')
  other.sendEvent('hit', { id: 'direct', data: hit('direct', 1).data })
  s.emit('Hit', hit('a', 1))
  s.emit('Hit', hit('b', 3))
  const f = s.update(0.03, { visibleCell: () => false })
  assert.deepEqual(
    f.draw.rows.map(b => b.eventId),
    ['direct', 'direct'],
  )
  assert.equal(f.dropped[0].reason, 'runtime')
  s.update(0.22)
  assert.equal(s.cells[0].active, 0)
  s.emit('Hit', hit('new', 3))
  const reuse = s.update(0)
  assert.deepEqual([reuse.stats.created, reuse.stats.retired, reuse.cells[0].serial], [2, 1, 2])
  assert.throws(
    () =>
      s.update(0.001, {
        visibleCell: () => {
          throw Error('provider')
        },
      }),
    /provider/,
  )
  assert.ok(s.disposed)
  assert.equal(w.activeCount, 1)
  assert.equal(other.state, 'playing')
  other.dispose()
  const changed = setup()
  changed.runtime.generation++
  assert.throws(() => changed.service.update(0), at('/runtime'))
  const moved = setup()
  moved.runtime.update(0.1, {})
  assert.throws(() => moved.service.update(0), at('/runtime/time'))
})

test('interval occupancy agrees with a direct sweep across arbitrary priority order', () => {
  let seed = 12
  const random = limit => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % limit
  for (let i = 0; i < 120; i++) {
    const cap = 1 + random(8),
      ends = Array.from({ length: random(cap) }, () => random(20))
    const starts = Array.from({ length: 80 }, () => random(50))
    const book = new Occupancy(cap, ends, starts)
    const active = ends.map(t => [0, t])
    for (const a of starts) {
      const b = a + 1 + random(9)
      let ok = true
      for (let t = a; t < b; t++) if (active.filter(([x, y]) => x <= t && t < y).length >= cap) ok = false
      assert.equal(book.reserve(a, b), ok)
      if (ok) active.push([a, b])
    }
  }
})

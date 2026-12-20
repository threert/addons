import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, EffectError, VfxPlayer } from '../../src/index.ts'
import { resources, burst, open } from './fixture.mjs'
import { chain } from './chain.mjs'

const pointer = p => e => e instanceof EffectError && e.pointer === p
const first = () => burst({ layer: 'seed', id: 'seed', end: 0.2, lifetime: 0.2 })

test('an acyclic graph can dispatch simulated descendants and rejects feedback at the closing edge', () => {
  const d = chain()
  assert.deepEqual(compileEffect(d, resources).simulation.signals, ['echo', 'fall', 'land'])
  d.timeline.start.on = 'echo'
  assert.throws(() => compileEffect(d, resources), pointer('/timeline/start/on'))
  delete d.timeline.start.on
  d.timeline.feedback = { kind: 'burst', layer: 'drop', count: 1, on: 'echo' }
  assert.throws(() => compileEffect(d, resources), pointer('/timeline/feedback/on'))
})

test('a skipped interval routes every generation once and keeps launch snapshots even for expired parents', t => {
  const { simulation, inputs } = open(t, chain())
  const all = [first()],
    names = []
  inputs.route = events => {
    assert(Object.isFrozen(events))
    assert.equal(events.length, 1)
    const [event] = events
    names.push(event.signal)
    if (event.signal === 'echo') return []
    const drop = event.signal === 'fall'
    const layer = drop ? 'drop' : 'ring',
      lifetime = drop ? 0.5 : 1
    const next = burst({
      layer,
      id: layer,
      eventId: event.id,
      start: event.time,
      end: event.time + lifetime,
      lifetime,
      position: event.position,
      direction: drop ? [0, -1, 0] : event.normal,
    })
    all.push(next)
    return [next]
  }
  const frame = simulation.advance(0.9, all.slice(), inputs)
  assert.deepEqual(names, ['fall', 'land', 'echo'])
  assert.deepEqual(
    frame.events.map(e => e.signal),
    names,
  )
  assert.equal(frame.stats.spawned, 3)
  assert.equal(frame.stats.particles, 1)
  assert.equal(frame.stats.killed, 1)
  for (const source of all) assert.equal(frame.birth(source, 0).age, 0)
  assert.equal(frame.particle(all[0], 0), undefined)
  assert.equal(frame.particle(all[1], 0), undefined)
  assert(Math.abs(frame.particle(all[2], 0).position[1] - 0.9) < 1e-8)
  const pause = simulation.advance(0.9, all, inputs)
  assert.deepEqual(pause.events, [])
  assert.deepEqual(names, ['fall', 'land', 'echo'])
  assert.equal(pause.stats.spawned, 0)
})

test('routers cannot re-enter an advance, replay a burst, return a promise or create unbounded generations', t => {
  const go = route => {
    const { simulation, inputs } = open(t, chain())
    const b = first()
    inputs.route = events => route(b, simulation, events)
    simulation.advance(0.9, [b], inputs)
  }
  assert.throws(() => go((b, s) => s.advance(0.9, [b])), pointer('/simulation'))
  assert.throws(() => go(b => [b]), pointer('/layers/seed/simulation'))
  assert.throws(() => go(() => Promise.resolve([])), pointer('/simulation/route'))
  let n = 0
  assert.throws(() => go(b => [{ ...b, id: 'repeat' + n++ }]), pointer('/simulation/route'))
})

test('a player advances death → falling drop → impact → live ring in one update and across smaller ticks', t => {
  function replay(deltas) {
    const player = new VfxPlayer()
    t.after(() => player.dispose())
    const handle = player.play(compileEffect(chain(), resources))
    const history = []
    for (const dt of deltas) {
      player.update(dt)
      history.push(...handle.frame.simulation.events)
      player.update(0)
      assert.equal(handle.frame.simulation.events.length, 0)
    }
    assert.deepEqual(
      history.map(e => e.signal),
      ['fall', 'land', 'echo'],
    )
    assert.deepEqual(
      history.map(e => e.time),
      [0.2, 0.45, 0.45],
    )
    assert.equal(handle.frame.bursts.length, 1)
    const [ring] = handle.frame.bursts
    assert.equal(ring.layer, 'ring')
    const pose = handle.frame.simulation.particle(ring, 0)
    assert(Math.abs(pose.position[1] - 0.9) < 1e-8)
    assert.equal(handle.subEmissions.admitted, 2)
    assert.equal(handle.subEmissions.dropped, 0)
    return { history, pose }
  }
  assert.deepEqual(replay([0.9]), replay([0.1, 0.1, 0.1, 0.15, 0.25, 0.2]))
})

test('a shared signal fans out in deterministic order, including earlier child events', t => {
  const d = chain()
  d.layers.seed.simulation.onBirth = 'fall'
  const right = structuredClone(d.layers.drop)
  right.settings.motion.speed = [8, 8]
  d.layers.right = right
  d.timeline.parallel = { kind: 'burst', layer: 'right', count: 1, on: 'fall' }
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  const handle = player.play(compileEffect(d, resources))
  player.update(0.9)
  const frame = handle.frame
  const times = frame.simulation.events.map(e => e.time)
  assert.deepEqual(
    times,
    times.toSorted((a, b) => a - b),
  )
  assert.equal(frame.simulation.events.filter(e => e.signal === 'echo').length, 4)
  assert.equal(frame.simulation.stats.spawned, 9)
  assert.equal(frame.simulation.stats.particles, 4)
  assert.equal(frame.bursts.length, 4)
  assert.equal(new Set(frame.bursts.map(b => b.id)).size, 4)
})

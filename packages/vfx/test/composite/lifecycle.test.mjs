import assert from 'node:assert/strict'
import test from 'node:test'
import { Group, Scene, PerspectiveCamera, Vector3 } from 'three/webgpu'
import { defineEffect, native, simulation, createEffectPlayer } from '@threert/vfx/webgpu'
import { mock } from '../audit-render/probe.mjs'
import { definition, program } from '../bindings/fixture.ts'

const component =
  (update, dispose = () => {}) =>
  () => ({ object: new Group(), update, dispose })
async function make(t, source, options = {}) {
  const player = await createEffectPlayer(defineEffect({ duration: 1, ...source }), {
    scene: new Scene(),
    ...options,
  })
  t.after(() => player.dispose())
  return player
}

test('the final update clips delta and delivers both late and exact-end cues before disposal', async t => {
  const trace = []
  const player = await make(t, {
    timeline: [
      { signal: 'late', at: 0.98 },
      { signal: 'done', at: 1 },
    ],
    create: component(
      ({ time, dt, since }) => {
        if (time === 1) trace.push([time, dt, since('late'), since('done')])
      },
      () => trace.push('disposed'),
    ),
  })
  const play = player.play()
  player.update(0.95)
  player.update(0.2)
  assert.deepEqual(trace, [[1, 1 - 0.95, 1 - 0.98, 0], 'disposed'])
  assert.equal(play.elapsed, 1)
  assert.equal(player.active, 0)
  assert.equal(play.root.parent, null)
})

test('each matching signal restarts its window and snapshots the latest per-play data', async t => {
  const trace = []
  const player = await make(
    t,
    {
      timeline: [{ layer: 'flash', on: 'hit', start: 0.125, duration: 0.25 }],
      layers: {
        flash: native({
          create: component(frame => {
            const data = frame.signalData('hit')
            trace.push([frame.seed, frame.time, data?.power, data?.point?.x, data?.aim?.[1]])
            if (data)
              assert.throws(() => {
                data.aim[0] = 9
              }, TypeError)
          }),
        }),
      },
    },
    { maxPlays: 2 },
  )
  const handle = player.play({ seed: 11 })
  player.play({ seed: 22 })
  const payload = { power: 1, point: new Vector3(2, 3, 4), aim: [5, 6, 7] }
  handle.signal('hit', payload)
  payload.power = 2
  payload.point.x = 12
  payload.aim[1] = 16
  player.update(0.125)
  player.update(0.25)
  assert.equal(handle.layer('flash').parent.visible, false)
  handle.signal('hit', payload)
  assert.throws(() => handle.signal('hit', { power: Infinity }), { pointer: '/signal/data/power' })
  player.update(0.125)
  handle.signal('hit')
  player.update(0.125)
  assert.deepEqual(trace, [
    [11, 0, 1, 2, 6],
    [11, 0, 2, 12, 16],
    [11, 0, undefined, undefined, undefined],
  ])
})

test('loop wraps the timeline and keeps native state, then drains once', async t => {
  const trace = []
  let built = 0,
    disposed = 0
  const player = await make(t, {
    loop: true,
    timeline: [{ signal: 'hit', at: 0.25 }],
    create() {
      built++
      return component(
        ({ time, elapsed, dt, since, release }) => trace.push([time, elapsed, dt, since('hit'), release]),
        () => disposed++,
      )()
    },
  })
  const handle = player.play()
  player.update(2.125)
  assert.deepEqual(trace, [
    [0, 0, 0, Infinity, 0],
    [1, 1, 1, 0.75, 0],
    [0, 1, 0, 0.75, 0],
    [1, 2, 1, 0.75, 0],
    [0, 2, 0, 0.75, 0],
    [0.125, 2.125, 0.125, 0.875, 0],
  ])
  assert.throws(() => handle.stop(-1), { pointer: '/stop' })
  handle.stop(0.5)
  player.update(0.25)
  handle.stop(2)
  player.update(0.75)
  assert.deepEqual(trace.slice(-2), [
    [0.375, 2.375, 0.25, 1.125, 0.5],
    [0.625, 2.625, 0.25, 1.375, 1],
  ])
  assert.equal(handle.disposed, true)
  assert.equal(built, 1)
  assert.equal(disposed, 1)
  player.play().stop()
  assert.equal(player.active, 0)
  assert.equal(disposed, 2)
})

test('a callback that fails on the terminal tick still releases its owned subtree', async t => {
  let freed = 0
  const player = await make(t, {
    create: component(
      ({ time }) => {
        if (time === 1) throw Error('last frame')
      },
      () => freed++,
    ),
  })
  player.play()
  assert.throws(() => player.update(1), /last frame/)
  assert.equal(freed, 1)
  assert.equal(player.active, 0)
  assert.equal(player.root.children.length, 0)
})

test('looping simulations restart finite launches or preserve a manually sustained emitter', async t => {
  for (const mode of ['idle', 'manual']) {
    const source = definition()
    source.finish = mode
    source.signals = { ignite: {} }
    source.timeline.shot.on = 'ignite'
    const player = await make(
      t,
      {
        duration: 0.5,
        loop: true,
        layers: {},
        timeline: [{ signal: 'ignite', at: 0 }],
        simulation: simulation({ definition: source, programs: [program()] }),
      },
      { renderer: { ...mock }, camera: new PerspectiveCamera() },
    )
    const handle = player.play()
    assert.equal(player.update(0.125).particles.submitted, 1)
    assert.equal(player.update(0.375).particles.submitted, mode === 'manual' ? 2 : 1)
    assert.equal(player.update(0.125).particles.submitted, mode === 'manual' ? 2 : 1)
    handle.stop(0.2)
    assert.equal(player.update(0.1).particles.submitted, mode === 'manual' ? 2 : 1)
    assert.equal(player.update(0.1).particles.submitted, 0)
    assert.equal(player.active, 0)
  }
})

test('decimal cycles reach the terminal cue without extra time-zero callbacks', async t => {
  let starts = 0,
    ends = 0
  const player = await make(t, {
    duration: 0.1,
    loop: true,
    timeline: [{ signal: 'done', at: 0.1 }],
    create: component(frame => {
      if (frame.time === 0) starts++
      if (frame.time === 0.1) {
        assert.equal(frame.since('done'), 0)
        ends++
      }
    }),
  })
  const handle = player.play()
  for (let i = 0; i < 600; i++) player.update(1 / 60)
  assert.equal(handle.elapsed, 10)
  assert.equal(starts, 101)
  assert.equal(ends, 100)
})

test('a staggered loop and a draining play retain separate clocks and cleanup', async t => {
  const values = {}
  const player = await make(
    t,
    {
      loop: true,
      create: component(({ seed, time, release }) => {
        values[seed] = [time, release]
      }),
    },
    { maxPlays: 2 },
  )
  const a = player.play({ seed: 1 })
  player.update(0.25)
  const b = player.play({ seed: 2 })
  a.stop(0.875)
  player.update(1.125)
  assert.equal(a.elapsed, 1.125)
  assert.equal(a.disposed, true)
  assert.equal(b.elapsed, 1.125)
  assert.equal(b.disposed, false)
  assert.deepEqual(values, { 1: [1.125, 1], 2: [0.125, 0] })
})

test('terminal callbacks deliver dependent signals before cleanup', async t => {
  const trace = []
  const player = await make(t, {
    timeline: [
      { signal: 'end', at: 1 },
      { layer: 'hit', on: 'impact', start: 0 },
    ],
    layers: {
      source: native({
        create: component(f => {
          if (f.since('end') === 0) f.emit('impact', { power: 7 })
        }),
      }),
      hit: native({
        dependsOn: ['source'],
        create: component(f => trace.push([f.time, f.signalData('impact')])),
      }),
    },
  })
  player.play()
  player.update(1.125)
  assert.deepEqual(trace, [[0, { power: 7 }]])
  assert.equal(player.active, 0)
})

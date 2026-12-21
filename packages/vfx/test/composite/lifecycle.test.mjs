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

test('shared particle simulations keep staggered anchors on the same clock', async t => {
  const seen = [[], []]
  const player = await make(
    t,
    {
      loop: true,
      layers: { point: native({ create: component(({ seed, time }) => seen[seed].push(time)) }) },
      simulation: simulation({ definition: definition(), programs: [program()] }),
    },
    { maxPlays: 2, renderer: { ...mock }, camera: new PerspectiveCamera() },
  )
  player.play()
  player.update(0.75)
  player.play({ seed: 1 })
  player.update(0.5)
  assert.deepEqual(seen, [
    [0, 0.75, 1, 0, 0.25],
    [0, 0.25, 0.5],
  ])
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

test('staggered native loops only visit their own boundaries', async t => {
  const count = 64
  const frames = Array.from({ length: count }, () => [])
  const player = await make(
    t,
    {
      loop: true,
      timeline: [{ signal: 'done', at: 1 }],
      create: component(frame => {
        if (frame.time === 1) assert.equal(frame.since('done'), 0)
        frames[frame.seed].push(frame)
      }),
    },
    { maxPlays: count },
  )
  for (let seed = 0; seed < count; seed++) {
    player.play({ seed })
    player.update(0.0001)
  }
  player.update(0.99)
  for (const list of frames) list.length = 0
  player.update(1 / 60)
  for (const [i, list] of frames.entries()) {
    assert.equal(list.length, 3)
    const [end, start, tail] = list
    assert.deepEqual([end.time, start.time, start.dt], [1, 0, 0])
    assert.ok(Math.abs(tail.time - ((count - i) * 0.0001 + 0.99 + 1 / 60 - 1)) < 1e-12)
    assert.ok(Math.abs(end.dt + tail.dt - 1 / 60) < 1e-12)
  }
  player.update(1 / 60)
  for (const list of frames) assert.equal(list.length, 4)
})

test('one loop crossing does not split a neighbor or its drain', async t => {
  const trace = [[], []]
  const player = await make(
    t,
    {
      loop: true,
      create: component(({ seed, time, dt }) => trace[seed].push([time, dt])),
    },
    { maxPlays: 2 },
  )
  player.play()
  player.update(0.875)
  const neighbor = player.play({ seed: 1 })
  neighbor.stop(0.375)
  player.update(0.25)
  assert.deepEqual(trace[1], [
    [0, 0],
    [0.25, 0.25],
  ])
  player.update(0.25)
  assert.equal(neighbor.disposed, true)
  assert.deepEqual(trace[0].slice(-4), [
    [1, 0.125],
    [0, 0],
    [0.125, 0.125],
    [0.375, 0.25],
  ])
})

test('an independent loop frees only the failed play at the end or restart', async t => {
  for (const failure of [1, 0]) {
    const player = await make(
      t,
      {
        loop: true,
        create: component(({ seed, elapsed, time }) => {
          if (seed === 1 && elapsed === 1 && time === failure) throw Error('boundary')
        }),
      },
      { maxPlays: 2 },
    )
    const play = player.play({ seed: 1 })
    const other = player.play()
    assert.throws(() => player.update(1.25), /boundary/)
    assert.equal(play.disposed, true)
    assert.equal(other.disposed, false)
    assert.equal(player.active, 1)
    player.update(0)
  }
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

test('a held timeline keeps its pose and live bindings until resumed once', async t => {
  const samples = []
  const player = await make(t, {
    holdAt: 0.25,
    inputs: { gain: 1 },
    timeline: [
      { at: 0.25, signal: 'start' },
      { at: 0.5, signal: 'mid' },
      { at: 1, signal: 'end' },
    ],
    create: component(({ time, dt, elapsed, inputs, since }) =>
      samples.push([time, dt, elapsed, inputs.gain, since('start'), since('mid'), since('end')]),
    ),
  })
  const p = player.play()
  player.update(2)
  assert.deepEqual(samples.at(-1), [0.25, 0.25, 2, 1, 1.75, Infinity, Infinity])
  p.setInput('gain', 4)
  player.update(30000)
  assert.deepEqual(samples.at(-1), [0.25, 0, 30002, 4, 30001.75, Infinity, Infinity])
  p.resume()
  player.update(0.125)
  assert.equal(samples.at(-1)[0], 0.375)
  p.resume()
  player.update(0.25)
  assert.equal(samples.at(-1)[5], 0.125)
  player.update(20)
  assert.equal(p.disposed, true)
  assert.deepEqual(samples.at(-1).slice(0, 4), [1, 0.375, 30002.75, 4])
  assert.deepEqual(samples.at(-1).slice(5), [0.5, 0])
  p.resume()
})
test('early resume skips to the hold point and clocks crossed cues at the transition', async t => {
  let latest
  const player = await make(t, {
    holdAt: 0.5,
    timeline: [
      { at: 0.4, signal: 'early' },
      { at: 0.625, signal: 'late' },
    ],
    create: component(({ time, dt, since }) => {
      latest = [time, dt, since('early'), since('late')]
    }),
  })
  const p = player.play()
  player.update(0.125)
  p.resume()
  player.update(0.25)
  assert.deepEqual(latest, [0.75, 0.25, 0.25, 0.125])
  player.update(1)
  assert.equal(p.elapsed, 0.625)
  assert.equal(player.active, 0)
})
test('interrupt freezes a held pose or the active continuation for the full tail', async t => {
  const samples = []
  const player = await make(
    t,
    {
      holdAt: 0.5,
      create: component(({ seed, time, release, dt }) => {
        samples[seed] = [time, release, dt]
      }),
    },
    { maxPlays: 3 },
  )
  const late = player.play({ seed: 0 })
  late.resume()
  player.update(0.375)
  const early = player.play({ seed: 1 })
  player.update(0.0625)
  early.stop(0.25)
  late.stop(0.25)
  early.resume()
  late.stop(1)
  player.update(0.125)
  assert.deepEqual(samples, [
    [0.9375, 0.5, 0],
    [0.0625, 0.5, 0],
  ])
  assert.equal(player.active, 2)
  player.update(0.125)
  assert.equal(player.active, 0)
  assert.deepEqual(samples, [
    [0.9375, 1, 0],
    [0.0625, 1, 0],
  ])
})
test('manual plays run once with no deadline and stop independently', async t => {
  const samples = []
  const player = await make(t, {
    duration: 'manual',
    timeline: [{ at: 9000, signal: 'late' }],
    create: component(({ time, release, since }) => samples.push([time, release, since('late')])),
  })
  const p = player.play()
  player.update(10000)
  assert.deepEqual(samples.at(-1), [10000, 0, 1000])
  p.stop(0.5)
  player.update(0.25)
  assert.deepEqual(samples.at(-1), [10000.25, 0.5, 1000.25])
  player.update(4)
  assert.deepEqual(samples.at(-1), [10000.5, 1, 1000.5])
  assert.equal(player.active, 0)
})
test('hold and manual timing reject invalid combinations', () => {
  for (const options of [
    { holdAt: 1 },
    { holdAt: -1 },
    { holdAt: NaN },
    { holdAt: 0, loop: true },
    { duration: 'manual', loop: true },
    { duration: 'manual', holdAt: 0.5 },
    { duration: Infinity },
  ]) {
    assert.throws(
      () => defineEffect({ duration: 1, ...options, create: component(() => {}) }),
      /holdAt|loop|duration/,
    )
  }
})

test('signal windows follow elapsed time while the pose waits and fades', async t => {
  const samples = []
  const player = await make(t, {
    holdAt: 0.25,
    timeline: [{ layer: 'flash', on: 'hit', start: 0.125, duration: 0.5 }],
    layers: {
      flash: native({
        create: component(({ time, dt }) => samples.push([time, dt])),
      }),
    },
  })
  const play = player.play()
  player.update(2)
  play.signal('hit')
  player.update(0.25)
  play.stop(0.5)
  player.update(0.125)
  assert.deepEqual(samples, [
    [0.125, 0.125],
    [0.25, 0.125],
  ])
})

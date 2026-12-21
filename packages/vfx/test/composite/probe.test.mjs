import assert from 'node:assert/strict'
import test from 'node:test'
import { Group, Scene, PerspectiveCamera } from 'three/webgpu'
import { createEffectPlayer, defineEffect, warmupEffect, profileEffect } from '@threert/vfx/webgpu'

function host() {
  const device = { features: new Set(), queue: { async onSubmittedWorkDone() {} } }
  const info = {
    autoReset: true,
    render: { drawCalls: 0, triangles: 0 },
    reset() {
      this.render.drawCalls = this.render.triangles = 0
    },
  }
  return {
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    renderer: {
      backend: { isWebGPUBackend: true, device },
      info,
      render() {
        info.render.drawCalls++
        info.render.triangles += 2
      },
    },
  }
}

test('probes reuse prepared resources, reach late cues and leave live playback at zero', async t => {
  let prepared = 0,
    disposed = 0,
    time = 0
  const seen = []
  const effect = defineEffect({
    duration: 1,
    holdAt: 0.25,
    prepare() {
      prepared++
      return { dispose() {} }
    },
    create() {
      return {
        object: new Group(),
        update(frame) {
          time = frame.time
        },
        dispose() {
          disposed++
        },
      }
    },
  })
  const player = await createEffectPlayer(effect, host())
  t.after(() => player.dispose())
  await player.warmup({
    times: [0, 0.5, 0.9],
    render() {
      seen.push(time)
    },
  })
  assert.deepEqual(seen, [0, 0.5, 0.9])
  const report = await player.profile()
  assert.equal(report.frames, 60)
  assert.equal(report.stages, undefined)
  assert.equal(report.gpuMs, null)
  assert.equal(report.draws.avg, 1)
  assert.equal(report.triangles.peak, 2)
  assert.ok(report.cpuMs.p95 >= 0)
  assert.equal(prepared, 1)
  assert.equal(disposed, 2)
  assert.equal(player.active, 0)
  assert.equal(player.root.children.length, 0)
  const play = player.play()
  assert.equal(time, 0)
  player.update(0.7)
  assert.equal(time, 0.25)
  await assert.rejects(player.warmup(), /idle/)
  await assert.rejects(player.profile(), /idle/)
  assert.equal(play.disposed, false)
})

test('failed or overlapping probes never own the next play', async t => {
  const setup = host()
  const player = await createEffectPlayer(
    defineEffect({ duration: 'manual', create: () => ({ object: new Group(), dispose() {} }) }),
    setup,
  )
  t.after(() => player.dispose())
  const pending = player.warmup()
  assert.throws(() => player.play(), /reentrant/)
  await pending
  await assert.rejects(
    player.profile({
      render() {
        throw Error('draw failed')
      },
    }),
    /draw failed/,
  )
  assert.equal(setup.renderer.info.autoReset, true)
  assert.equal(player.root.children.length, 0)
  assert.equal((await player.profile({ duration: 0.05 })).frames, 3)
  assert.equal(player.play().elapsed, 0)
})

test('custom effects use seconds, validate poses before drawing and count multiple submissions', async () => {
  const { renderer } = host()
  const steps = []
  const probe = {
    renderer,
    duration: 0.1,
    update: dt => steps.push(dt),
    render() {
      renderer.render()
      renderer.render()
    },
  }
  for (const times of [[], [-1], [0.1], [NaN], [0.05, 0.01]])
    await assert.rejects(warmupEffect(probe, times), /times/)
  assert.deepEqual(steps, [])
  await warmupEffect(probe)
  assert.equal(steps.length, 6)
  steps.length = 0
  const result = await profileEffect(probe)
  assert.deepEqual(steps, [0, 1 / 60, 1 / 60, 1 / 60, 1 / 60, 1 / 60])
  assert.equal(result.draws.peak, 2)
  assert.equal(result.triangles.p95, 4)
  assert.equal(renderer.info.autoReset, true)
})

test('each offline pose advances automatic Three frame caches and restores the host clock', async () => {
  const { renderer } = host()
  let frame = 0
  renderer.frameAutoUpdate = true
  renderer.updateFrame = function () {
    assert.equal(this.frameAutoUpdate, false)
    frame++
  }
  const seen = []
  const probe = { renderer, duration: 0.05, update() {}, render: () => seen.push(frame) }
  await warmupEffect(probe, [0, 0.01])
  assert.equal(renderer.frameAutoUpdate, true)
  await profileEffect(probe, { stages: true })
  assert.deepEqual(seen, [1, 2, 3, 4, 5])
  assert.equal(renderer.frameAutoUpdate, true)
  const broken = {
    ...probe,
    render() {
      throw Error('aborted')
    },
  }
  await assert.rejects(warmupEffect(broken), /aborted/)
  assert.equal(renderer.frameAutoUpdate, true)
  await assert.rejects(profileEffect(broken), /aborted/)
  assert.equal(renderer.frameAutoUpdate, true)
  renderer.frameAutoUpdate = false
  const last = frame
  await warmupEffect(probe)
  await profileEffect(probe)
  assert.equal(frame, last)
  assert.equal(renderer.frameAutoUpdate, false)
})

test('stage profiling preserves order, per-callback counters and peak frames without timestamps', async () => {
  const { renderer } = host()
  let frame = -1
  const events = []
  const probe = {
    renderer,
    duration: 0.05,
    update(dt) {
      frame++
      events.push(['update', dt])
    },
    compute(dt) {
      events.push(['compute', dt])
    },
    render(...args) {
      assert.deepEqual(args, [])
      events.push(['render'])
      renderer.render()
      if (frame === 1) renderer.render()
    },
    postprocess() {
      events.push(['postprocess'])
      renderer.render()
    },
  }
  const report = await profileEffect(probe, { stages: true })
  const { update, compute, render, postprocess } = report.stages
  assert.equal(report.frames, 3)
  assert.equal(update.draws.avg, 0)
  assert.equal(compute.gpuMs, null)
  assert.equal(render.gpuMs, null)
  assert.equal(render.draws.peakFrame, 1)
  assert.equal(render.triangles.peak, 4)
  assert.equal(postprocess.draws.avg, 1)
  assert.equal(report.draws.peak, 3)
  assert.equal(report.draws.peakFrame, 1)
  assert.equal(report.triangles.peak, 6)
  assert.ok(render.cpuMs.p95 >= 0)
  const expected = [0, 1 / 60, 1 / 60].flatMap(dt => [
    ['update', dt],
    ['compute', dt],
    ['render'],
    ['postprocess'],
  ])
  assert.deepEqual(events, expected)
  events.length = 0
  await warmupEffect(probe, [0, 1 / 60, 2 / 60])
  assert.deepEqual(events, expected)
})

test('player profiles only supplied stages and recovers when an optional pass fails', async t => {
  const setup = host()
  const player = await createEffectPlayer(
    defineEffect({
      duration: 0.05,
      create: () => ({ object: new Group(), dispose() {} }),
    }),
    setup,
  )
  t.after(() => player.dispose())
  await assert.rejects(
    player.profile({
      stages: true,
      postprocess() {
        throw Error('post failed')
      },
    }),
    /post failed/,
  )
  assert.equal(setup.renderer.info.autoReset, true)
  const report = await player.profile({ stages: true })
  assert.deepEqual(Object.keys(report.stages), ['update', 'render'])
  const all = await player.profile({
    stages: true,
    compute() {},
    postprocess() {
      setup.renderer.render()
    },
  })
  assert.deepEqual(Object.keys(all.stages), ['update', 'compute', 'render', 'postprocess'])
  assert.equal(all.draws.avg, 2)
  assert.equal(player.active, 0)
})

test('players sharing a renderer warm one temporary play at a time and advance every pose', async t => {
  const setup = host()
  const { renderer } = setup
  renderer.frameAutoUpdate = true
  let frame = 0
  renderer.updateFrame = () => frame++
  let active = 0
  const seen = []
  const make = () =>
    createEffectPlayer(
      defineEffect({
        duration: 0.05,
        create() {
          active++
          return {
            object: new Group(),
            dispose() {
              active--
            },
          }
        },
      }),
      setup,
    )
  const a = await make()
  const b = await make()
  t.after(async () => {
    await a.dispose()
    await b.dispose()
  })
  const options = name => ({
    times: [0, 0.01, 0.02],
    render: () => seen.push([name, frame, active]),
  })
  await Promise.all([a.warmup(options('a')), b.warmup(options('b'))])
  assert.deepEqual(seen, [
    ['a', 1, 1],
    ['a', 2, 1],
    ['a', 3, 1],
    ['b', 4, 1],
    ['b', 5, 1],
    ['b', 6, 1],
  ])
  assert.equal(active, 0)
  assert.equal(renderer.frameAutoUpdate, true)
})

test('custom and player probes share a queue and restore the renderer after failures', async t => {
  const setup = host()
  const { renderer } = setup
  let frame = 0
  renderer.frameAutoUpdate = true
  renderer.updateFrame = () => frame++
  const player = await createEffectPlayer(
    defineEffect({ duration: 0.05, create: () => ({ object: new Group(), dispose() {} }) }),
    setup,
  )
  t.after(() => player.dispose())
  const poses = []
  const probe = {
    renderer,
    duration: 0.05,
    update() {},
    render() {
      poses.push(frame)
      renderer.render()
    },
  }
  const [first, failed, last] = await Promise.allSettled([
    profileEffect({ ...probe, duration: 0.01 }),
    player.profile({
      render() {
        throw Error('failed pass')
      },
    }),
    profileEffect(probe, { stages: true }),
  ])
  assert.equal(first.status, 'fulfilled')
  assert.equal(failed.status, 'rejected')
  assert.match(failed.reason.message, /failed pass/)
  assert.equal(last.status, 'fulfilled')
  assert.equal(last.value.draws.avg, 1)
  assert.deepEqual(poses, [1, 3, 4, 5])
  assert.equal(renderer.info.autoReset, true)
  assert.equal(renderer.frameAutoUpdate, true)
  assert.equal(player.active, 0)
})

test('a pending renderer does not block another and preserves manual clocks and counters', async () => {
  const { renderer } = host()
  renderer.frameAutoUpdate = false
  renderer.info.autoReset = false
  renderer.updateFrame = () => assert.fail('manual clock advanced')
  let release
  const wait = new Promise(resolve => {
    release = resolve
  })
  renderer.backend.device.queue.onSubmittedWorkDone = () => wait
  const events = []
  const probe = { renderer, duration: 0.01, update() {}, render: () => events.push('profile') }
  const warm = warmupEffect({ ...probe, render: () => events.push('warm') }, [0])
  const pending = profileEffect(probe)
  try {
    await warmupEffect({ ...probe, renderer: host().renderer, render: () => events.push('other') }, [0])
    assert.deepEqual(events, ['warm', 'other'])
  } finally {
    release()
    await Promise.all([warm, pending])
  }
  assert.deepEqual(events, ['warm', 'other', 'profile'])
  assert.equal(renderer.frameAutoUpdate, false)
  assert.equal(renderer.info.autoReset, false)
})

test('a queued adapter sees the host clock mode during each update', async () => {
  for (const automatic of [true, false]) {
    const { renderer } = host()
    renderer.frameAutoUpdate = automatic
    let frame = 0
    renderer.updateFrame = () => frame++
    const poses = []
    const probe = {
      renderer,
      duration: 0.05,
      update() {
        if (!renderer.frameAutoUpdate) renderer.updateFrame()
      },
      render() {
        poses.push(frame)
      },
    }
    await Promise.all([profileEffect(probe), warmupEffect(probe, [0, 0.01, 0.02])])
    assert.deepEqual(poses, [1, 2, 3, 4, 5, 6])
    assert.equal(renderer.frameAutoUpdate, automatic)
  }
})

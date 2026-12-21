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

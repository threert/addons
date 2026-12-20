import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PerspectiveCamera } from 'three/webgpu'
import { DEFAULT_STEP, DEFAULT_SIMULATION_HZ } from '../../../src/index.ts'
import { VfxRuntime } from '../../../src/webgpu/runtime.ts'
import { resources } from '../../multi/fixture.ts'
import { mock } from '../../audit-render/probe.mjs'
import { plume } from './fixture.ts'

const batchSize = 257,
  start = 0.013,
  seed = 23
const schedules = [
  ...[30, 60, 144].map(hz => [hz + ' Hz', Array(hz / 2).fill(1 / hz)]),
  ['irregular', Array(5).fill([0.012, 0.018, 0.005, 0.027, 0.038]).flat()],
]
function sparks() {
  const file = new URL('../../fixtures/samples/charge/muzzle.vfx.json', import.meta.url)
  const p = JSON.parse(readFileSync(file, 'utf8')).layers.Sparks.settings
  p.lifetime = 0.6
  return p
}

// Run the real player, allocator, CPU draw stream, and resident dispatch
// scheduler. The in-memory device records submissions without executing WGSL.
async function pair(t, make, { count = batchSize, deviceMode = 'compute', pool } = {}) {
  const assets = resources(),
    renderer = { ...mock, jobs: [] }
  if (pool) {
    // A zero-byte policy must reject every pool allocation before touching storage.
    const unplanned = () => assert.fail('Unexpected device particle storage operation')
    renderer.backend = {
      ...renderer.backend,
      has: () => false,
      get: unplanned,
      createStorageAttribute: unplanned,
      createIndirectStorageAttribute: unplanned,
      destroyAttribute: unplanned,
    }
  }
  const settings = make()
  settings.output.material = 'Glass'
  const effect = {
    id: 'Timed',
    finish: 'idle',
    layers: { unit: { type: 'emitter', settings } },
    timeline: { flight: { kind: 'burst', layer: 'unit', count, start } },
  }
  const runtimes = ['cpu', deviceMode].map(
    mode => new VfxRuntime(renderer, { mode, maxParticles: count, pool }),
  )
  t.after(async () => {
    for (const runtime of runtimes) await runtime.dispose()
    assets.dispose()
  })
  for (const runtime of runtimes) await runtime.replace([effect], { assets, camera: new PerspectiveCamera() })
  const [cpu, gpu] = runtimes
  function rows(runtime = cpu) {
    const [group] = runtime.graphics.particles.groups.values()
    return group.batch.data.slice(0, 24 * group.count)
  }
  function play(step) {
    const handles = runtimes.map(runtime => runtime.play(effect.id, { seed }))
    function update(dt, options) {
      const results = runtimes.map(runtime => {
        if (step === undefined && options === undefined) return runtime.update(dt)
        return runtime.update(dt, { step, ...options })
      })
      assert.equal(handles[0].time, handles[1].time)
      assert.equal(results[0].submitted, results[1].submitted)
      if (results[1].submitted > 0 && results[1].submitted < count) {
        assert.equal(results[1].gpu.dispatches, 0)
        assert.ok(results[1].motionSamples > 0)
        same(rows(gpu), rows(), 'CPU fallback stream')
      }
      return results[1]
    }
    function stop() {
      for (const h of handles) h.stop('kill')
      assert.equal(update(0).gpu.residentBytes, 0)
    }
    return {
      update,
      stop,
      get time() {
        return handles[0].time
      },
    }
  }
  return { play, rows }
}

function same(a, b, label) {
  assert.equal(a.length, b.length, label)
  const i = a.findIndex((x, j) => !Object.is(x, b[j]))
  if (i >= 0) assert.fail(label + ' diverged at component ' + i + ' (' + a[i] + ' vs ' + b[i] + ')')
}

for (const make of [plume, sparks]) {
  test(
    make.name + ' holds one integration grid through real frame pacing, pauses and budget loss',
    async t => {
      const { play, rows } = await pair(t, make)
      let baseline
      for (const step of [1 / 60, undefined, 1 / 120]) {
        const hz = 1 / (step ?? DEFAULT_STEP)
        let reference
        for (const [name, frames] of schedules) {
          const run = play(step),
            label = name + ' step ' + (step ?? 'default')
          let done = 0,
            resets = 0
          for (const dt of frames) {
            const result = run.update(dt)
            if (run.time < start) {
              assert.equal(result.submitted, 0)
              continue
            }
            // The short birth interval ends on the next effect-clock tick.
            const ticks = Math.floor(run.time * hz + 1e-9) - Math.floor(start * hz)
            assert.equal(result.gpu.persistent, batchSize, label)
            assert.equal(result.gpu.stateSteps, ticks - done, label)
            assert.equal(result.motionSamples, 0, label)
            resets += result.gpu.stateResets
            done = ticks
          }
          assert.equal(run.time, 0.5, label)
          assert.equal(resets, 1, label)
          const full = rows()
          assert.equal(full.length, batchSize * 24)
          reference ??= full
          same(full, reference, label + ' replay')
          if (hz === DEFAULT_SIMULATION_HZ) {
            baseline ??= full
            same(full, baseline, label + ' default vs fixed 1/120')
          }
          const pause = run.update(0)
          assert.equal(pause.gpu.stateSteps, 0, label)
          assert.equal(pause.gpu.stateResets, 0, label)
          same(rows(), full, label + ' pause')

          const low = run.update(0, { budget: 31 })
          assert.equal(low.submitted, 31)
          assert.equal(low.gpu.residentBytes, 0)
          const partial = rows()
          const live = new Set(
            Array.from({ length: batchSize }, (_, i) => full.subarray(i * 24, i * 24 + 24).join(',')),
          )
          for (let i = 0; i < partial.length; i += 24)
            assert(live.has(partial.subarray(i, i + 24).join(',')), label + ' moved a retained particle')
          assert.equal(run.update(0, { budget: 0 }).submitted, 0)
          const restored = run.update(0)
          assert.equal(restored.gpu.stateResets, 1)
          assert.equal(restored.gpu.stateSteps, done)
          same(rows(), full, label + ' restore')
          run.stop()
        }
      }
    },
  )
}

test('explicit reference seek, grid changes and skipped frames stay reproducible', async t => {
  const { play, rows } = await pair(t, sparks)
  const run = play()
  assert.equal(DEFAULT_SIMULATION_HZ, 120)
  assert.equal(DEFAULT_STEP, 1 / 120)
  // A burst at .013 s begins in interval 1 at 120 Hz and interval 0 at 60 Hz.
  assert.equal(run.update(0.5).gpu.stateSteps, 59)
  const fixed = rows()
  const seek = run.update(0, { step: 0 })
  assert.equal(seek.gpu.stateResets, 1)
  assert.equal(seek.gpu.stateSteps, 17)
  const sought = rows()
  assert(sought.some((v, i) => v !== fixed[i]))
  assert.equal(run.update(0, { step: 0 }).gpu.stateSteps, 0)
  same(rows(), sought, 'repeated reference seek')
  assert.equal(run.update(0, { step: 1 / 60 }).gpu.stateSteps, 30)
  assert.equal(run.update(0).gpu.stateSteps, 59)
  same(rows(), fixed, 'resume default')
  run.stop()

  const interrupted = play()
  interrupted.update(0.1)
  interrupted.update(0.08, { budget: 31 })
  interrupted.update(0.2, { budget: 0 })
  const resumed = interrupted.update(0.12)
  assert.equal(resumed.gpu.stateResets, 1)
  assert.equal(resumed.gpu.stateSteps, 59)
  same(rows(), fixed, 'advance while hidden')
  interrupted.stop()
})

for (const [label, step, done] of [
  ['default', undefined, 28],
  ['60 Hz', 1 / 60, 14],
  ['120 Hz', 1 / 120, 28],
])
  test(
    label + ' auto preserves an interpolated pose between ticks and rebuilds only completed intervals',
    async t => {
      const { play, rows } = await pair(t, sparks, { count: 513, deviceMode: 'auto' })
      const run = play(step)
      const sample = run.update(0.245)
      assert.equal(sample.gpu.persistent, 513)
      assert.equal(sample.gpu.stateSteps, done)
      const first = rows()
      const pause = run.update(0)
      assert.equal(pause.gpu.stateResets, 0)
      assert.equal(pause.gpu.stateSteps, 0)
      same(rows(), first, 'interpolated pause')
      assert.equal(run.update(0, { budget: 31 }).submitted, 31)
      assert.equal(run.update(0).gpu.stateSteps, done)
      same(rows(), first, 'interpolated restore')
      assert.equal(run.update(0.002).gpu.stateSteps, 0)
      assert(rows().some((v, i) => i % 24 < 3 && v !== first[i]))
      assert.equal(run.update(0.003).gpu.stateSteps, 1)
      const boundary = rows()
      run.stop()
      const replay = play(step)
      assert.equal(replay.update(0.25).gpu.stateSteps, done + 1)
      same(rows(), boundary, 'replay after sub-tick updates')
      replay.stop()
    },
  )
test('ordinary fallback uses the configured pool frequency and respects a per-draw override', async t => {
  const { play, rows } = await pair(t, sparks, { pool: { mode: 'auto', hz: 60, maxBytes: 0 } })
  const run = play()
  assert.equal(run.update(0.5).gpu.stateSteps, 30)
  const full = rows()
  assert.equal(run.update(0, { step: 1 / 60 }).gpu.stateSteps, 0)
  same(rows(), full, 'explicit 60 Hz')
  assert.equal(run.update(0, { step: 1 / 120 }).gpu.stateSteps, 59)
  assert(rows().some((x, i) => x !== full[i]))
  assert.equal(run.update(0).gpu.stateSteps, 30)
  same(rows(), full, 'resume fallback cadence')
  run.stop()
})

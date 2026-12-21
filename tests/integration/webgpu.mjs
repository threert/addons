import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { link } from '@threert/authoring/link'
import { runBrowser } from '../../tools/browser.ts'
import source from '../../examples/foundry/library.ts'

test('WebGPU draws two particles and applies independent heat values', { timeout: 90000 }, async t => {
  const { document } = link(source)
  const { data: result } = await runBrowser(new URL('./render.ts', import.meta.url), {
    method: 'render',
    input: document,
  })
  t.diagnostic(JSON.stringify(result))
  for (const frame of [result.before, result.after]) {
    assert.equal(frame.calls, 1)
    assert.equal(frame.submitted, 2)
    assert.ok(frame.left > 100)
  }
  assert.equal(result.before.right, 0)
  assert.ok(result.after.right > 100)
})

test('Burning fluid feeds a scattering volume and an isosurface', { timeout: 120000 }, async t => {
  const { data } = await runBrowser(new URL('./volume-fluid.ts', import.meta.url), {
    viewport: { width: 32, height: 24 },
  })
  t.diagnostic(JSON.stringify(data))
})

test('Procedural motion drives a trail and a particle burst', { timeout: 120000 }, async t => {
  const { data } = await runBrowser(new URL('./orbit.ts', import.meta.url))
  t.diagnostic(JSON.stringify(data))
})

test('WebGPU preview measures the full playback separately from its still frames', {
  timeout: 90000,
}, async t => {
  const { data } = await runBrowser(new URL('../../tools/preview/entry.mjs', import.meta.url), {
    alias: { 'preview-source': fileURLToPath(new URL('../../examples/orbit/orbit.ts', import.meta.url)) },
    input: { layers: true },
  })
  t.diagnostic(JSON.stringify({ vendor: data.vendor, adapter: data.adapter, stats: data.stats }))
  const { stats } = data
  assert.equal(data.rows.length, 6)
  assert.equal(stats.frames, 120)
  assert.equal(stats.width, 1920)
  assert.equal(stats.height, 1080)
  assert.equal(stats.layers.find(l => l.name === 'sun').triangles.peak, 2)
  assert.equal(stats.layers.find(l => l.name === 'vanes').triangles.avg, 7 * 56 * 8 * 2)
  assert.ok(stats.layers.find(l => l.name === '@simulation').draws.peak > 0)
  for (const key of ['draws', 'triangles']) {
    const sum = stats.layers.reduce((v, l) => v + l[key].avg, 0)
    assert.ok(Math.abs(sum - stats[key].avg) < 1e-6)
  }
  for (const metric of [stats.updateMs, stats.renderMs, stats.gpuMs]) {
    if (metric === null) continue
    assert.ok(metric.avg >= 0 && metric.avg <= metric.peak && metric.p95 <= metric.peak)
  }
})

test('Managed layers sample scene color and depth after the opaque pass', { timeout: 90000 }, async t => {
  const { data } = await runBrowser(new URL('./scene.ts', import.meta.url))
  t.diagnostic(JSON.stringify(data))
})

test('All presets animate on WebGPU and release their scene roots', { timeout: 90000 }, async t => {
  const { data } = await runBrowser(new URL('./presets.ts', import.meta.url))
  assert.equal(new Set(data.ids).size, 20)
  t.diagnostic(JSON.stringify({ adapter: data.adapter, presets: data.ids.length }))
})

test('Explicit preset batches preserve pixels with moving inputs and multiple passes', {
  timeout: 120000,
}, async t => {
  const { data } = await runBrowser(new URL('../../tools/concurrency/browser.ts', import.meta.url), {
    input: { frames: 12, stress: true },
  })
  const raw = data.results.filter(row => row.mode === 'raw')
  assert.equal(raw.length, 5)
  for (const baseline of raw) {
    const native = data.results.find(row => row.id === baseline.id && row.mode === 'native')
    const shared = data.results.find(row => row.id === baseline.id && row.mode === 'batch')
    assert.equal(native.draws.peak, baseline.draws.peak)
    assert.ok(shared.draws.peak < baseline.draws.peak)
    for (const row of [native, shared]) {
      assert.deepEqual(row.triangles, baseline.triangles)
      assert.equal(row.changedPixels, 0, row.id + ' ' + row.mode)
    }
    t.diagnostic(
      JSON.stringify({
        id: baseline.id,
        draws: [baseline.draws.peak, native.draws.peak, shared.draws.peak],
        delta: shared.maxDelta,
      }),
    )
  }
})

test('Tidal Iris shares compute across views and samples live opaque color and depth', {
  timeout: 120000,
}, async t => {
  const { data } = await runBrowser(new URL('./iris.ts', import.meta.url))
  t.diagnostic(JSON.stringify(data))
})

test('offline profiles time Three.js compute, render and post passes separately from native work', {
  timeout: 30000,
}, async t => {
  const {
    data: { timestamps, report },
  } = await runBrowser(new URL('./stage-profile.ts', import.meta.url))
  assert.equal(report.frames, 3)
  assert.equal(report.stages.update.gpuMs, null)
  assert.equal(report.gpuMs !== null, timestamps)
  for (const key of ['compute', 'render', 'postprocess']) {
    const stage = report.stages[key]
    assert.ok(stage.cpuMs.p95 >= 0)
    assert.equal(stage.gpuMs !== null, timestamps, key)
    if (timestamps) assert.ok(stage.gpuMs.peakFrame >= 0 && stage.gpuMs.peakFrame < 3)
  }
  t.diagnostic(JSON.stringify({ timestamps, gpu: report.gpuMs }))
})

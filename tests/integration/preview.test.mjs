import assert from 'node:assert/strict'
import test from 'node:test'
import { distribution, summarize, formatPreview } from '../../tools/preview/report.ts'
import { measure } from '../../tools/preview/measure.ts'

test('preview reports the nearest-rank P95 and preserves the peak', () => {
  const values = Array.from({ length: 20 }, (_, i) => 20 - i)
  assert.deepEqual(distribution(values), { avg: 10.5, p95: 19, peak: 20 })
  assert.equal(values[0], 20)
  assert.deepEqual(distribution([2]), { avg: 2, p95: 2, peak: 2 })
  for (const bad of [[], [-1], [NaN], [Infinity]]) assert.throws(() => distribution(bad))
})

test('missing timestamps stay unavailable and zero counts remain valid', () => {
  const frame = { draws: 0, triangles: 0, updateMs: 0, renderMs: 0, gpuMs: 0 }
  const report = summarize([frame, { ...frame, gpuMs: null }])
  const text = formatPreview({ width: 1920, height: 1080, ...report })
  assert.equal(report.gpuMs, null)
  assert.match(text, /GPU passes \(ms\)\s+n\/a\s+n\/a\s+n\/a/)
  assert.match(text, /Triangles\s+0.00\s+0\s+0/)
  assert.equal(summarize([frame]).gpuMs.avg, 0)
})

test('preview excludes the background and post draws and only counts current compute passes', async () => {
  const render = { drawCalls: 0, triangles: 0 },
    compute = { frameCalls: 0 }
  let hook = null
  const renderer = {
    info: {
      render,
      compute,
      reset() {
        render.drawCalls = render.triangles = compute.frameCalls = 0
      },
    },
    backend: {
      isWebGPUBackend: true,
      beginTimer() {},
      async endTimer() {
        return { start: 0, delta: 1 + 2 * compute.frameCalls }
      },
      resolveTimestamps() {},
    },
    getRenderObjectFunction: () => hook,
    setRenderObjectFunction: fn => {
      hook = fn
    },
    renderObject() {
      render.drawCalls++
      render.triangles += 6
    },
  }
  const device = { features: new Set(['timestamp-query']), queue: { onSubmittedWorkDone: async () => {} } }
  renderer.backend.device = device
  const root = {},
    layers = new Map([['sparks', { draws: 0, triangles: 0 }]])
  const play = {
    roots: new Map([[root, 'sparks']]),
    update: async t => {
      if (t === 0) compute.frameCalls++
    },
  }
  const draw = () => {
    hook({})
    hook({ parent: root })
  }
  const stats = await measure(
    renderer,
    device,
    play,
    draw,
    () => hook({}),
    { draws: 1, triangles: 6 },
    2,
    layers,
  )
  assert.equal(hook, null)
  assert.equal(stats.draws.avg, 1)
  assert.equal(stats.triangles.peak, 6)
  assert.equal(stats.layers[0].triangles.avg, 6)
  assert.equal(stats.gpuMs.avg, 2)
  await assert.rejects(
    measure(
      renderer,
      device,
      play,
      () => {
        throw Error('failure')
      },
      () => {},
      { draws: 0, triangles: 0 },
      1,
      layers,
    ),
    /failure/,
  )
  assert.equal(hook, null)
})

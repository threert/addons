import { parseArgs } from 'node:util'
import { runBrowser } from '../browser.ts'

const { values } = parseArgs({
  options: {
    frames: { type: 'string' },
    only: { type: 'string' },
    json: { type: 'boolean' },
    stress: { type: 'boolean' },
    'high-performance': { type: 'boolean' },
  },
})
const frames = Number(values.frames ?? 60)
if (!Number.isInteger(frames) || frames < 6 || frames > 600)
  throw Error('Expected --frames between 6 and 600')
const { browser, data } = await runBrowser(new URL('./browser.ts', import.meta.url), {
  input: { frames, only: values.only, stress: values.stress },
})
if (values.json) {
  console.log(JSON.stringify({ browser, ...data }))
} else {
  const { vendor, adapter, three, width, height, results } = data
  console.log(
    `WebGPU ${vendor} ${adapter} / browser ${browser} / three r${three} / ${width}x${height} / P95 over ${frames} frames`,
  )
  console.table(
    results.map(row => ({
      preset: row.id,
      count: row.count,
      mode: row.mode,
      draws: row.draws.p95,
      triangles: row.triangles.p95,
      updateMs: row.updateMs.p95.toFixed(3),
      renderMs: row.renderMs.p95.toFixed(3),
      gpuMs: row.gpuMs?.p95.toFixed(3) ?? 'n/a',
      peakKiB: (row.peakBytes / 1024).toFixed(1),
      maxDelta: row.maxDelta,
      changedPixels: row.changedPixels,
    })),
  )
}

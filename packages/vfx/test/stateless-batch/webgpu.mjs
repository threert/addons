import assert from 'node:assert/strict'
import test from 'node:test'
import { runBrowser } from '../../../../tools/browser.ts'

test('Shared launches preserve pixels and separate transparent plays follow the camera', {
  timeout: 90000,
}, async t => {
  const { data: report } = await runBrowser(new URL('./browser.ts', import.meta.url), { failOnWarning: true })
  t.diagnostic(JSON.stringify(report))

  assert.equal(report.weighted.calls, 1)
  assert.deepEqual(report.linked, { calls: 1, separate: 2, reuploaded: 0, pixels: 12288 })
  assert.equal(report.transparent.calls, 2)
  const pixel = (sample, expected) =>
    assert.ok(
      sample.every((x, i) => Math.abs(x - expected[i]) <= 1),
      JSON.stringify(sample),
    )
  pixel(report.weighted.color, [128, 128, 0, 192])
  pixel(report.weighted.remaining, [0, 128, 0, 128])
  assert.equal(report.incompatible.calls, 4)
  pixel(report.incompatible.color, [128, 128, 0, 223])
  pixel(report.transparent.front, [128, 64, 0, 192])
  pixel(report.transparent.back, [64, 128, 0, 192])
  assert.deepEqual(report.widths, { separate: 4, shared: 2, saved: 2 })
})

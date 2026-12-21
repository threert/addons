import assert from 'node:assert/strict'
import test from 'node:test'
import { runBrowser } from '../../../../tools/browser.ts'

test('WebGPU fluid agrees with CPU reaction, vorticity and staggered particle coupling', {
  timeout: 90000,
}, async t => {
  const { data: result } = await runBrowser(new URL('./browser.ts', import.meta.url), { failOnWarning: true })
  t.diagnostic(JSON.stringify(result))

  for (const { peak, checked } of [result.baseline, result.combined]) {
    assert.equal(checked, 17)
    assert.ok(peak.state < 0.0001 && peak.divergence < 0.001 && peak.pressure < 0.0001)
  }
  assert.equal(result.combined.dispatches, result.baseline.dispatches + 1)
})

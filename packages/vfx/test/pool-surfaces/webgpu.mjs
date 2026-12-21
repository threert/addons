import assert from 'node:assert/strict'
import test from 'node:test'
import { runBrowser } from '../../../../tools/browser.ts'

test('authored moving surfaces retain CPU motion and normals across simultaneous WebGPU plays', {
  timeout: 90000,
}, async t => {
  const { data } = await runBrowser(new URL('./browser.ts', import.meta.url), { failOnWarning: true })
  assert.equal(data.checked, 324)
  assert(data.delta < 2e-5)
  assert(data.lit > 0)
  t.diagnostic(JSON.stringify(data))
})

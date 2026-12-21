import assert from 'node:assert/strict'
import test from 'node:test'
import { runBrowser } from '../../../../tools/browser.ts'
import { amplified, stacks } from './examples.mjs'

test('composed behavior graphs agree with CPU steering on WebGPU', { timeout: 90000 }, async t => {
  const { data: report } = await runBrowser(new URL('./browser.ts', import.meta.url), {
    input: [stacks(), amplified()],
  })

  assert.deepEqual(
    report.results.map(r => r.checked),
    [568, 284],
  )
  t.diagnostic(JSON.stringify(report))
})

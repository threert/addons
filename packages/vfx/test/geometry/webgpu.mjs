import assert from 'node:assert/strict'
import test from 'node:test'
import { runBrowser } from '../../../../tools/browser.ts'

test('a displaced mesh updates attributes and replaces plane geometry on WebGPU', {
  timeout: 90000,
}, async t => {
  const { data } = await runBrowser(new URL('./browser.ts', import.meta.url))
  assert.deepEqual(data.coverage, [512, 1024, 1536, 512])
  t.diagnostic(JSON.stringify(data))
})

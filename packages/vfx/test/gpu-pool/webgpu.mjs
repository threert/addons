import assert from 'node:assert/strict'
import test from 'node:test'
import { runBrowser } from '../../../../tools/browser.ts'

test('WebGPU pool simulates, compacts and renders directly from device buffers', {
  timeout: 90000,
}, async t => {
  const {
    data: { hardware, motion, large, audit, recovery },
  } = await runBrowser(new URL('./browser.ts', import.meta.url), { failOnWarning: true })

  assert.equal(motion.checked, 3501)
  assert.equal(large.capacity, 33013)
  assert.equal(audit.indirectDraws, 6)
  assert.equal(audit.stateBytes, 0)
  assert.equal(audit.productionMaps, 0)
  assert.equal(audit.created, audit.destroyed)
  assert.equal(recovery.remaining, 0)
  t.diagnostic(JSON.stringify({ hardware, checked: motion.checked, capacity: large.capacity, audit }))
})

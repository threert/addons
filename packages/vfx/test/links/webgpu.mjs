import assert from 'node:assert/strict'
import test from 'node:test'
import { runBrowser } from '../../../../tools/browser.ts'

test('procedural blade tip tapers in two views and cuts across teleports', { timeout: 90000 }, async t => {
  const { data } = await runBrowser(new URL('./browser.ts', import.meta.url), {
    failOnWarning: true,
    viewport: { width: 128, height: 96 },
  })
  t.diagnostic(JSON.stringify(data))
  for (const image of [data.front, data.side]) {
    assert(image.left > 40 && image.right > image.left * 2)
    assert(image.blue > 40 && image.red > 200)
  }
  assert.equal(data.cut.left + data.cut.right, 0)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { runBrowser } from '../../../../tools/browser.ts'

test('one compute pass publishes a buffer and texture to independent players', {
  timeout: 90000,
}, async t => {
  const { data } = await runBrowser(new URL('./browser.ts', import.meta.url), { failOnWarning: true })
  t.diagnostic(JSON.stringify(data))
  assert.equal(data.releases, 1)
  const expected = [
    [51, 102, 102, 153],
    [102, 153, 153, 204],
    [0, 0, 153, 204],
  ]
  assert.equal(data.frames.length, expected.length)
  for (const [i, frame] of expected.entries()) {
    for (const [channel, byte] of frame.entries()) {
      assert.ok(Math.abs(data.frames[i][channel] - byte) <= 1, 'Wrong consumer output in frame ' + i)
    }
  }
})

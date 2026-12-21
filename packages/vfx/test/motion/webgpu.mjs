import test from 'node:test'
import { runBrowser } from '../../../../tools/browser.ts'

test('Procedural vertex motion agrees with CPU instances and preserves the upstream vertex program', {
  timeout: 90000,
}, async t => {
  const result = await runBrowser(new URL('./browser.ts', import.meta.url), {
    viewport: { width: 128, height: 64 },
  })
  t.diagnostic(JSON.stringify(result))
})

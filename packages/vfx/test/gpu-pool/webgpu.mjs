import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

test('WebGPU pool simulates, compacts and renders directly from device buffers', {
  timeout: 90000,
}, async t => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('./browser.ts', import.meta.url))],
    platform: 'browser',
    target: 'es2023',
    format: 'iife',
    globalName: 'poolChecks',
    bundle: true,
    write: false,
  })
  const executablePath = process.env.WEBGPU_BROWSER_PATH
  const channel = process.env.WEBGPU_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chrome')
  const browser = await chromium.launch(executablePath ? { executablePath } : { channel })
  t.after(() => browser.close())

  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text())
  })
  // WebGPU requires a secure context. Fulfill the page in memory with networking disabled.
  const origin = 'https://localhost/'
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === origin) {
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Pool</title>' })
    }
    if (url === `${origin}favicon.ico`) return route.fulfill({ status: 204 })
    errors.push(`Unexpected request ${url}`)
    return route.abort()
  })
  await page.goto(origin)
  await page.addScriptTag({ content: outputFiles[0].text })
  const { hardware, motion, large, audit, recovery } = await page.evaluate(() => globalThis.poolChecks.run())
  assert.deepEqual(errors, [])
  assert.equal(motion.checked, 3501)
  assert.equal(large.capacity, 33013)
  assert.equal(audit.indirectDraws, 6)
  assert.equal(audit.stateBytes, 0)
  assert.equal(audit.productionMaps, 0)
  assert.equal(audit.created, audit.destroyed)
  assert.equal(recovery.remaining, 0)
  t.diagnostic(JSON.stringify({ hardware, checked: motion.checked, capacity: large.capacity, audit }))
})

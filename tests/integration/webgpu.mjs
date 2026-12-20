import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { link } from '@threert/authoring/link'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import source from '../../examples/foundry/foundry.library.json' with { type: 'json' }

test('WebGPU draws two particles and applies independent heat values', { timeout: 90000 }, async t => {
  const { document } = link(source)
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./render.ts', import.meta.url))],
    platform: 'browser',
    target: 'es2023',
    format: 'iife',
    globalName: 'foundry',
    bundle: true,
    write: false,
    metafile: true,
  })
  for (const file of Object.keys(bundle.metafile.inputs)) {
    assert.doesNotMatch(file.replaceAll('\\', '/'), /(?:^|\/)(?:packages\/authoring|node_modules\/zod)\//)
  }

  const executablePath = process.env.WEBGPU_BROWSER_PATH
  const channel = process.env.WEBGPU_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chrome')
  const browser = await chromium.launch(executablePath ? { executablePath } : { channel })
  t.after(() => browser.close())
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  // Supply a secure origin in memory. The bundle and library travel over the browser API.
  const origin = 'https://localhost/'
  await page.route('**/*', route => {
    if (route.request().url() === origin) {
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Foundry</title>' })
    }
    if (route.request().url() === `${origin}favicon.ico`) return route.fulfill({ status: 204 })
    errors.push(`Unexpected request ${route.request().url()}`)
    return route.abort()
  })
  await page.goto(origin)
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const result = await page.evaluate(data => globalThis.foundry.render(data), document)
  t.diagnostic(JSON.stringify(result))
  assert.deepEqual(errors, [])
  for (const frame of [result.before, result.after]) {
    assert.equal(frame.calls, 1)
    assert.equal(frame.submitted, 2)
    assert.ok(frame.left > 100)
  }
  assert.equal(result.before.right, 0)
  assert.ok(result.after.right > 100)
})

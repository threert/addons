import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

declare global {
  interface Window {
    materialsProbe: { run(): Promise<Record<string, unknown>> }
  }
}

const probes = [
  { name: 'Material programs', entry: './program-browser.ts', width: 256, height: 128 },
  { name: 'Texture slots', entry: './texture-slots/browser.ts', width: 128, height: 64 },
]
for (const { name, entry, width, height } of probes) {
  test(name, { timeout: 120000 }, async t => {
    const bundle = await build({
      entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
      write: false,
      bundle: true,
      format: 'iife',
      globalName: 'materialsProbe',
      platform: 'browser',
      target: 'es2023',
    })
    const executablePath = process.env.WEBGPU_BROWSER_PATH
    const channel = process.env.WEBGPU_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chrome')
    const browser = await chromium.launch({
      ...(executablePath ? { executablePath } : { channel }),
      args: process.argv.includes('--high-performance') ? ['--force-high-performance-gpu'] : [],
    })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: 'block' })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
      if (
        message.type() === 'error' ||
        (message.type() === 'warning' &&
          /GPUValidation|invalid shader|\[Invalid|WGSL|Compilation failed|Validation Error/i.test(
            message.text(),
          ))
      ) {
        errors.push(message.text())
      }
    })
    const origin = 'https://localhost/'
    await page.route('**/*', route => {
      const url = route.request().url()
      if (url === origin)
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Materials</title>' })
      if (url === origin + 'favicon.ico') return route.fulfill({ status: 204 })
      errors.push('Unexpected request ' + url)
      return route.abort()
    })
    await page.goto(origin)
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const { table, ...result } = await page.evaluate(() => window.materialsProbe.run())
    t.diagnostic(JSON.stringify({ browser: browser.version(), ...result }))
    if (table && process.argv.includes('--verbose')) t.diagnostic(JSON.stringify(table))
    assert.deepEqual(errors, [])
  })
}

import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

interface ProbeOptions {
  input?: unknown
  alias?: Record<string, string>
  viewport?: { width: number; height: number }
  method?: 'run' | 'render'
  failOnWarning?: boolean
}

declare global {
  interface Window {
    systemsProbe: Record<'run' | 'render', (input: unknown) => Promise<Record<string, unknown>>>
  }
}

/** Bundle the actual browser imports. All hardware probes use the same secure offline origin. */
export async function runBrowser(entry: URL, options: ProbeOptions = {}) {
  const bundle = await build({
    entryPoints: [fileURLToPath(entry)],
    platform: 'browser',
    alias: options.alias,
    target: 'es2023',
    format: 'iife',
    globalName: 'systemsProbe',
    bundle: true,
    write: false,
    metafile: true,
  })
  for (const file of Object.keys(bundle.metafile.inputs)) {
    assert.doesNotMatch(file.replaceAll('\\', '/'), /(?:^|\/)(?:packages\/authoring|node_modules\/zod)\//)
  }
  const executablePath = process.env.WEBGPU_BROWSER_PATH
  const channel = process.env.WEBGPU_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chrome')
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : { channel }),
    args: process.argv.includes('--high-performance') ? ['--force-high-performance-gpu'] : [],
  })
  try {
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block', viewport: options.viewport })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
      if (
        message.type() === 'error' ||
        (message.type() === 'warning' &&
          (options.failOnWarning ||
            /GPUValidation|invalid shader|\[Invalid|WGSL|Compilation failed|Validation Error/i.test(
              message.text(),
            )))
      )
        errors.push(message.text())
    })
    const origin = 'https://localhost/'
    await page.route('**/*', route => {
      const url = route.request().url()
      if (url === origin)
        return route.fulfill({
          contentType: 'text/html',
          headers: {
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
          },
          body: '<!doctype html><title>Hardware checks</title>',
        })
      if (url === origin + 'favicon.ico') return route.fulfill({ status: 204 })
      errors.push('Unexpected request ' + url)
      return route.abort()
    })
    await page.goto(origin)
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const data = await page.evaluate(({ method, input }) => window.systemsProbe[method](input), {
      method: options.method ?? 'run',
      input: options.input,
    })
    assert.deepEqual(errors, [])
    return { browser: browser.version(), data }
  } finally {
    await browser.close()
  }
}

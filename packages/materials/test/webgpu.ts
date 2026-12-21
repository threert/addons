import test from 'node:test'
import { runBrowser } from '../../../tools/browser.ts'

const probes = [
  { name: 'Custom material programs', entry: './custom/browser.ts', width: 32, height: 8 },
  { name: 'Expression stages', entry: './expressions/browser.ts', width: 64, height: 8 },
  { name: 'Layered optical media', entry: './media/browser.ts', width: 16, height: 16 },
  { name: 'Scattering volumes', entry: './volume/browser.ts', width: 32, height: 24 },
  { name: 'Isosurfaces', entry: './surfaces/browser.ts', width: 128, height: 128 },
  { name: 'Material programs', entry: './program-browser.ts', width: 256, height: 128 },
  { name: 'Texture slots', entry: './texture-slots/browser.ts', width: 128, height: 64 },
]
for (const { name, entry, width, height } of probes) {
  test(name, { timeout: 120000 }, async t => {
    const {
      browser,
      data: { table, ...result },
    } = await runBrowser(new URL(entry, import.meta.url), { viewport: { width, height } })
    t.diagnostic(JSON.stringify({ browser, ...result }))
    if (table && process.argv.includes('--verbose')) t.diagnostic(JSON.stringify(table))
  })
}

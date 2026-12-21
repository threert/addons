import { resolve } from 'node:path'
import { runBrowser } from './browser.ts'
import { formatPreview } from './preview/report.ts'

const [source, ...args] = process.argv.slice(2)
if (!source || source.startsWith('-'))
  throw Error('Usage: node tools/preview.mjs <effect.ts> [--layers] [--high-performance]')
const { data } = await runBrowser(new URL('./preview/entry.mjs', import.meta.url), {
  alias: {
    'preview-source': resolve(source),
    three: 'three',
    '@threert/vfx': '@threert/vfx',
    '@threert/materials': '@threert/materials',
  },
  viewport: { width: 1920, height: 1080 },
  input: { layers: args.includes('--layers') },
})
console.log(data.vendor, data.adapter)
console.log(formatPreview(data.stats))

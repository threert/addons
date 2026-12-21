import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { runBrowser } from './browser.ts'
import { formatPreview } from './preview/report.ts'

const [command, ...args] = process.argv.slice(2)
if (command === '--list') {
  const { presets } = await import('../examples/presets/index.ts')
  const query = args.join(' ').toLowerCase()
  const records = presets
    .filter(p => [p.id, ...p.tags].some(word => word.toLowerCase().includes(query)))
    .map(({ id, tags, params, duration, createBatch }) => ({
      id,
      tags,
      params,
      duration,
      batch: !!createBatch,
    }))
  console.log(JSON.stringify(records, null, 2))
  process.exit(0)
}
const preset = command === '--preset' ? args.shift() : undefined
const source = preset ? fileURLToPath(new URL('../examples/presets/index.ts', import.meta.url)) : command
if (!source || source.startsWith('-')) throw Error('Supply an effect.ts file, --list [tag] or --preset <id>')
const still = args.includes('--still') ? args[args.indexOf('--still') + 1] : undefined
if (args.includes('--still') && !still?.endsWith('.png')) throw Error('Supply a .png path for --still')
const { data } = await runBrowser(new URL('./preview/entry.mjs', import.meta.url), {
  alias: {
    'preview-source': resolve(source),
    three: 'three',
    '@threert/vfx': '@threert/vfx',
    '@threert/materials': '@threert/materials',
  },
  viewport: { width: 1920, height: 1080 },
  input: { layers: args.includes('--layers'), preset, still: !!still },
})
if (still) writeFileSync(still, Buffer.from(data.png.split(',')[1], 'base64'), { flag: 'wx' })
console.log(data.vendor, data.adapter)
console.log(formatPreview(data.stats))

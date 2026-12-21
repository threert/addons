import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runBrowser } from './browser.ts'
import { formatPreview } from './preview/report.ts'

const [source, ...args] = process.argv.slice(2)
if (!source || source.startsWith('-')) throw Error('Supply an effect.ts file')
const still = args.includes('--still') ? args[args.indexOf('--still') + 1] : undefined
if (args.includes('--still') && !still?.endsWith('.png')) throw Error('Supply a .png path for --still')
const copies = args.includes('--copies')
  ? (args[args.indexOf('--copies') + 1] ?? '').split(',').map(Number)
  : args.includes('--profile')
    ? [1, 10, 50]
    : [1]
if (!copies.every(n => Number.isSafeInteger(n) && n > 0))
  throw Error('Expected --copies 1,10,50 or another list of positive counts')
const { data } = await runBrowser(new URL('./preview/entry.mjs', import.meta.url), {
  alias: {
    'preview-source': resolve(source),
    three: 'three',
    '@threert/vfx': '@threert/vfx',
    '@threert/materials': '@threert/materials',
  },
  viewport: { width: 1920, height: 1080 },
  input: { layers: args.includes('--layers'), still: !!still, copies, side: args.includes('--side') },
})
if (still) writeFileSync(still, Buffer.from(data.png.split(',')[1], 'base64'), { flag: 'wx' })
const { vendor, adapter, profiles } = data
if (args.includes('--json')) console.log(JSON.stringify({ vendor, adapter, profiles }, null, 2))
else {
  console.log(vendor, adapter)
  for (const stats of profiles) {
    console.log('\nPlays', stats.copies)
    console.log(formatPreview(stats))
    console.log(
      'Player start',
      stats.startMs.toFixed(2),
      'ms   First completed frame',
      stats.firstFrameMs.toFixed(2),
      'ms',
    )
    console.log(
      'Peak extra bytes',
      stats.peakBytes,
      '  After disposal delta',
      stats.retainedBytes,
      '  Remaining roots',
      stats.remainingRoots,
    )
  }
}

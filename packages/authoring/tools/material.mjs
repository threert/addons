import { readFileSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import { materialPresetSchema } from '../src/material.ts'

const file = new URL('../../materials/src/preset-schema.generated.ts', import.meta.url)
const args = process.argv.slice(2)
if (args.length > 1 || (args.length && args[0] !== '--check'))
  throw Error('Usage: node tools/material.mjs [--check]')

// Inline each branch once. The independent runtime constructs a fresh plain
// object only when queried. No runtime dependency on Zod or the authoring tree.
const { oneOf, ...header } = z.toJSONSchema(materialPresetSchema, { io: 'input', target: 'draft-2020-12' })
if (!Array.isArray(oneOf) || !oneOf.length) throw Error('Expected versioned material families')
const rows = oneOf.map(branch => '      ' + JSON.stringify(branch) + ',').join('\n')
const fields = Object.entries(header)
  .map(([k, v]) => '    ' + JSON.stringify(k) + ': ' + JSON.stringify(v) + ',')
  .join('\n')
const output = `// Generated from materialPresetSchema by packages/authoring/tools/material.mjs.
export function generatedPresetSchema() {
  return {
${fields}
    oneOf: [
${rows}
    ],
  }
}
`
if (args[0] === '--check') {
  if (readFileSync(file, 'utf8').replaceAll('\r\n', '\n') !== output) {
    throw Error('Stale material schema. Run node tools/material.mjs in packages/authoring.')
  }
} else {
  writeFileSync(file, output)
}
console.log(
  'Material presets ' +
    oneOf.length +
    ' families, ' +
    Buffer.byteLength(output) +
    ' bytes, ' +
    (args.length ? 'current' : 'generated'),
)

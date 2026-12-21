import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

async function modules(entry) {
  const result = await build({
    stdin: { contents: entry, resolveDir: process.cwd(), loader: 'ts' },
    write: false,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    minify: true,
    external: ['three', 'three/*'],
    metafile: true,
  })
  const files = new Set()
  for (const output of Object.values(result.metafile.outputs)) {
    for (const [path, info] of Object.entries(output.inputs)) if (info.bytesInOutput > 0) files.add(path)
  }
  return [...files].join('\n')
}
test('native playback has no particle runtime, document tools or material catalog', async () => {
  const plain = await modules("export {defineEffect,createEffectPlayer} from '@threert/vfx/webgpu'")
  assert.match(plain, /composite\/player\.ts/)
  assert.doesNotMatch(
    plain,
    /webgpu\/(?:runtime\.ts|pool\/|composite\/simulation\.ts)|packages\/(?:materials|authoring)\/|node_modules\/zod/,
  )
  const mixed = await modules("export {simulation,createEffectPlayer} from '@threert/vfx/webgpu'")
  assert.match(mixed, /webgpu\/runtime\.ts/)
})
test('a custom shader does not load the preset library or the graph compiler', async () => {
  const files = await modules("export {defineMaterial} from '@threert/materials'")
  assert.match(files, /custom\/index\.ts/)
  assert.doesNotMatch(
    files,
    /catalog-data\.ts|composition\/graph\.ts|packages\/(?:vfx|authoring)\/|node_modules\/zod/,
  )
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { writeGallery } from '../../tools/gallery.mjs'

test('the published gallery does not bundle examples or test fixtures', async () => {
  const { metafile } = await build({
    entryPoints: ['tools/gallery/capture.ts'],
    bundle: true,
    write: false,
    metafile: true,
  })
  for (const input of Object.keys(metafile.inputs))
    assert.doesNotMatch(input.replaceAll('\\', '/'), /^(?:tests|examples)\//)
})

test('saved captures cannot republish technical examples as library effects', () => {
  for (const source of [
    'examples/orbit/orbit.ts',
    'tests/fixtures/presets/projectiles.ts',
    'library/vfx/../../examples/iris/iris.ts',
  ]) {
    assert.throws(() => writeGallery({ cards: [{ source }] }), /Gallery sources must be under library\/vfx/)
  }
})

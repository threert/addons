import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { link } from '@threert/authoring/link'
import { planLibraryExecution } from '../../src/index.ts'

export const here = fileURLToPath(new URL('.', import.meta.url))
export const authors = ['ink', 'frost', 'aurora']
const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
export function trial(author) {
  assert(authors.includes(author))
  const directory = join(here, author)
  const first = join(directory, 'First.library.json')
  const { document, effects, plans } = link(read(first))
  const { roots } = planLibraryExecution([...effects.values()], {
    capabilities: { webgpu: true, compute: true },
    pool: { mode: 'required' },
    maxPlays: 1,
  })
  const globals = [
    ...new Set(
      document.effects.flatMap(e =>
        Object.values(e.params ?? {})
          .filter(p => p.global && p.read === 'live')
          .map(p => p.global),
      ),
    ),
  ]
  assert(globals.length, author)
  const assets = [...new Set([...plans.values()].flatMap(s => s.spec.dependencies ?? []))]
  assert(assets.length, author)
  const bindings = [],
    emitters = []
  for (const doc of document.effects) {
    for (const [id, layer] of Object.entries(doc.layers)) {
      if (layer.type !== 'emitter') continue
      const program = effects.get(doc.id)
      assert.equal(roots.get(program)[id].pool.path, 'pool')
      emitters.push(id)
      for (const output of [layer.settings.output, ...Object.values(layer.settings.outputs ?? {})]) {
        for (const [port, value] of Object.entries(output.bindings ?? {})) {
          if (
            value &&
            typeof value === 'object' &&
            ('attribute' in value || 'particle' in value || 'curve' in value)
          )
            bindings.push([id, output.material, port])
        }
      }
    }
  }
  assert(emitters.length && bindings.length, author)
  return { author, document, globals, assets, emitters, bindings }
}

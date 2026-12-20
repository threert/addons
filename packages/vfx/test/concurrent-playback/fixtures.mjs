import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { groups } from '../project-library/cases.mjs'
import { compileLibrary, snapshotSpec } from '../../src/index.ts'
import { materialSpec } from '../fixtures/spec.mjs'
import { keys } from './settings.ts'

export const here = fileURLToPath(new URL('.', import.meta.url))
export function fixtures() {
  const group = groups().find(g => g.id === 'main')
  const docs = keys.map(id => group.docs.find(d => d.id === id))
  assert(docs.every(Boolean))

  const meshes = new Set(),
    materials = new Map(),
    surfaces = {}
  for (const lib of group.libs) {
    for (const key of Object.keys(lib.meshes)) meshes.add(key)
    for (const [id, look] of Object.entries(lib.materials)) {
      const path = '/materials/' + id
      materials.set(id, snapshotSpec(materialSpec(look, path), path))
      surfaces[id] = {
        queue: look.render.queue,
        blend:
          look.render.blend.color.srcFactor === 'one' && look.render.blend.color.dstFactor === 'one'
            ? 'add'
            : 'over',
      }
    }
  }
  const programs = compileLibrary(docs, { materials, meshes })
  const render = {}
  for (const doc of docs) {
    const entries = Object.entries(doc.layers).filter(([, l]) => l.type === 'emitter')
    render[doc.id] = Object.fromEntries(
      entries.map(([name, layer]) => {
        const material = layer.settings.output.material
        return [name, { material, ...surfaces[material] }]
      }),
    )
  }
  return { options: { docs, render }, programs }
}

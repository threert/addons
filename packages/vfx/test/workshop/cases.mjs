import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { link } from '@threert/authoring/link'
import { planLibraryExecution, prepareVariantBuild } from '../../src/index.ts'

export const here = fileURLToPath(new URL('.', import.meta.url))
export const names = ['crescent', 'core', 'rune', 'rift']
const json = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const { meshes } = json(join(here, '../fixtures/samples/resources.json'))
const meshTable = new Set(Object.keys(meshes))
export const settings = {
  capabilities: { webgpu: true, compute: true },
  pool: { mode: 'required', maxActivations: 1 },
  maxPlays: 1,
}

export function prepare(name) {
  return buildTrial(name)
}
export function reducedTrial(name) {
  return buildTrial(name, json(join(here, 'reduced.json'))[name])
}

function buildTrial(name, keep) {
  assert(names.includes(name))
  const { title, times, peak } = json(join(here, name, 'notes.json'))
  const source = json(join(here, name, 'Skill.library.json'))
  if (keep) {
    // An opt-in art direction for this scene. The original assets and full
    // detail version stay untouched. Prune dependencies before allocating.
    const [root] = source.effects
    assert.equal(source.effects.length, 1)
    const build = prepareVariantBuild(source.effects, {
      entries: [root.id],
      tiers: [{ id: 'Reduced', keepLayers: { [root.id]: keep } }],
    })
    source.effects = build.definitions
    for (const id of Object.keys(source.materials))
      if (!build.materials.includes(id)) delete source.materials[id]
  }
  const { document, effects } = link(source, { meshes: meshTable, materials: new Map() })
  const selected = planLibraryExecution([...effects.values()], settings)
  const layers = [...selected.pools.values()].flatMap(table => Object.values(table))
  assert(
    layers.length > 0 && layers.every(layer => layer.path === 'pool'),
    name + ' requires a host simulation',
  )
  if (keep) assert.equal(layers.length, keep.length)
  assert.equal(document.globals.power.default, 0.75)
  assert(times.includes(peak) && times.length === 4 && times.every((t, i) => t > (times[i - 1] ?? 0)))
  const textures = [
    ...new Set(
      Object.values(document.materials).flatMap(p =>
        Object.values(p.source.textures ?? {}).map(slot => slot.resource),
      ),
    ),
  ].sort()
  assert(textures.length > 0)
  return {
    name,
    title,
    times,
    peak,
    document,
    root: document.effects[0].id,
    materials: Object.keys(document.materials).length,
    emitters: layers.length,
    textures,
  }
}

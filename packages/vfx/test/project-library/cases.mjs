import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { compileLibrary, snapshotSpec, planLibraryExecution, planMaterialVariants } from '../../src/index.ts'
import { materialSpec } from '../fixtures/spec.mjs'
import { flockInk } from '../fixtures/samples/flock/material.ts'
import { reservedPoolBytes } from '../../src/execution/weapon-ribbons.ts'

export const here = fileURLToPath(new URL('.', import.meta.url))
const examples = join(here, '../fixtures/samples')
const read = f => JSON.parse(readFileSync(f, 'utf8'))
const files = readdirSync(examples, { recursive: true })
  .filter(f => f.endsWith('.vfx.json'))
  .map(f => f.replaceAll('\\', '/'))
  .sort()
const bases = { main: 'resources.json', team: 'team/library.json', wake: 'wake/assets/library.json' }
const group = file => (['team', 'wake'].includes(file.split('/')[0]) ? file.split('/')[0] : 'main')

// Shared names in the team and wake libraries have different intensities.
// Use separate generations, without renaming any authored ID.
export function groups() {
  return Object.entries(bases).map(([id, file]) => {
    const entries = files.filter(file => group(file) === id)
    const docs = entries.map(file => read(join(examples, file)))
    const libs = [read(join(examples, file))]
    const profile = { entries: docs.map(doc => doc.id) }
    return { id, libs, entries, profile, docs }
  })
}
export function measure(
  { id, entries, docs, libs },
  pool = { mode: 'auto', eventCapacity: 4096, maxActivations: 1 },
  variantBudget,
) {
  const meshes = new Set(),
    materials = new Map()
  for (const lib of libs) {
    for (const key of Object.keys(lib.meshes)) {
      assert(!meshes.has(key))
      meshes.add(key)
    }
    for (const [key, item] of Object.entries(lib.materials)) {
      assert(!materials.has(key))
      const path = '/materials/' + key
      materials.set(key, snapshotSpec(materialSpec(item, path), path))
    }
  }
  if (id === 'main') materials.set('FlockInk', snapshotSpec(flockInk.spec))
  const list = [...compileLibrary(docs, { materials, meshes }).values()]
  const options = {
    maxPlays: 1,
    capabilities: { webgpu: true, compute: true },
    pool,
    variantBudget,
    ...(id === 'main' && { depthSurfaces: ['wall'], gpuSurfaces: { floor: 'plane' } }),
  }
  const { roots, pools, ribbons } = planLibraryExecution(list, options)
  const variants = planMaterialVariants(list, variantBudget, pools)
  const unique = [...pools.values()].flatMap(row => Object.values(row))
  const results = list.map((program, i) => {
    const plans = Object.entries(roots.get(program))
    const fallback = plans.filter(([, v]) => v.pool.path === 'standard')
    return {
      id: program.definition.id,
      file: entries[i],
      emitters: plans.length,
      selected: plans.length - fallback.length,
      views: plans.reduce((n, [, v]) => n + Object.keys(v.outputs).length, 0),
      fallback: fallback.map(([key, { pool }]) => ({ key, pointer: pool.pointer, reason: pool.reason })),
    }
  })
  return {
    id,
    results,
    options,
    unique: unique.length,
    resident: unique.filter(v => v.path === 'pool').length,
    stateless: unique.filter(v => v.path === 'stateless').length,
    bytes: reservedPoolBytes(pools),
    ribbons,
    materials: variants.materials,
    shaders: variants.shaders,
    pipelines: variants.pipelines,
  }
}

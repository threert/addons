import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { link } from '@threert/authoring/link'
import { planLibraryExecution } from '../../src/index.ts'
import { planBurstService } from '../../src/burst-service/index.ts'
import { impactProfile, impactRuntimeOptions } from '../fixtures/samples/impact-field/profile.ts'
import { formation, recorded } from './formation.mjs'
import { encounter } from './contacts.ts'

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'))
export const here = fileURLToPath(new URL('.', import.meta.url))
export function prepare() {
  const source = read('../fixtures/samples/impact-field/ImpactField.library.json')
  const { document, effects } = link(source, { meshes: new Set(), materials: new Map() })
  const plan = planLibraryExecution([...effects.values()], {
    ...impactRuntimeOptions,
    capabilities: { webgpu: true, compute: true },
  })
  const service = planBurstService(impactProfile, effects, {
    maxPlays: impactRuntimeOptions.maxPlays,
    plans: plan.pools,
  })
  const layers = [...plan.pools.values()].flatMap(table => Object.values(table))
  assert.equal(layers.length, 4)
  assert(layers.every(layer => layer.path === 'pool'))
  const textures = [
    ...new Set(
      Object.values(document.materials).flatMap(p =>
        Object.values(p.source.textures).map(slot => slot.resource),
      ),
    ),
  ].sort()
  const targets = formation(),
    { frames, geo } = recorded()
  const simulator = encounter(geo, targets)
  const contacts = frames
    .flatMap((f, i) => simulator.sample(i, f))
    .map(({ point, normal, ...entry }) => ({ ...entry, point: point.toArray(), normal: normal.toArray() }))
  simulator.dispose()
  geo.dispose()
  return { document, textures, targets, contacts, service }
}

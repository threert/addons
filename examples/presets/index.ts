import { elements } from './elements.ts'
import { impacts } from './impacts.ts'
import { projectiles } from './projectiles.ts'
import { trails } from './trails.ts'
import { vortices } from './vortices.ts'
import type { Preset } from './types.ts'

export const families = { projectiles, trails, impacts, elements, vortices } as const
export const presets: readonly Preset[] = Object.values(families).flat()

export const workloads = [
  { id: 'fireball', count: 100 },
  { id: 'swordArc', count: 30 },
  { id: 'impact', count: 200 },
  { id: 'burning', count: 50 },
  { id: 'blackHole', count: 5 },
].map(({ id, count }) => {
  const preset = presets.find(item => item.id === id)
  if (!preset?.createBatch) throw Error('Missing batch implementation for ' + id)
  return { preset, count }
})

import { castControls } from '../../stage/cast.ts'
import type { Host, Skill } from '../../stage/cast.ts'
import { Cast } from '../../shared/cosmic/common.ts'
import { singularity } from './hole.ts'

export const parameters = [
  {
    id: 'horizonSize',
    label: 'Event horizon radius',
    min: 0.75,
    max: 1.15,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.9,
  },
  {
    id: 'diskGlow',
    label: 'Accretion disk glow',
    min: 0.2,
    max: 1.8,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.9,
  },
  {
    id: 'diskSpeed',
    label: 'Accretion disk spin',
    min: 0.15,
    max: 2,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.9,
  },
  {
    id: 'rockScale',
    label: 'Orbiting rock size',
    min: 0.25,
    max: 1.8,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.9,
  },
  {
    id: 'deflection',
    label: 'Gravitational lensing',
    min: 0,
    max: 1.4,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.9,
  },
  {
    id: 'novaSize',
    label: 'Collapse cloud radius',
    min: 0.65,
    max: 1.4,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 5.98,
  },
  {
    id: 'scarGlow',
    label: 'Spiral scar glow',
    min: 0,
    max: 1.8,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 5.98,
  },
  ...castControls,
]

export async function create(h: Host): Promise<Skill> {
  const cast = new Cast(h)
  try {
    const r = await fetch('frontier/' + h.id + '.json')
    if (!r.ok) throw Error('Missing source take ' + h.id)
    const take = await r.json()
    cast.offset = Number(take.offset ?? take.Offset ?? 0)
    if (!Number.isFinite(cast.offset)) throw Error('Invalid source time offset')
    await singularity(cast, take)
    return cast
  } catch (error) {
    cast.dispose()
    throw error
  }
}

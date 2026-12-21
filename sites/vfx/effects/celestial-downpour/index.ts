import { castControls } from '../../stage/cast.ts'
import type { Host, Skill } from '../../stage/cast.ts'
import { Cast } from '../../shared/cosmic/common.ts'
import { starfall } from './field.ts'

export const parameters = [
  {
    id: 'meteorHeat',
    label: 'Meteor heat',
    min: 0.25,
    max: 1.8,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 3.91,
  },
  {
    id: 'wakeLength',
    label: 'Plasma tail length',
    min: 0.5,
    max: 1.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 3.91,
  },
  {
    id: 'wakeGlow',
    label: 'Plasma glow',
    min: 0.2,
    max: 1.9,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 3.91,
  },
  {
    id: 'plumeSize',
    label: 'Impact plume radius',
    min: 0.65,
    max: 1.45,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 4.57,
  },
  {
    id: 'ejectaSpeed',
    label: 'Debris launch speed',
    min: 0.5,
    max: 1.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 4.57,
  },
  {
    id: 'craterSize',
    label: 'Crater radius',
    min: 0.75,
    max: 1.35,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 4.57,
  },
  {
    id: 'ashDensity',
    label: 'Suspended ash density',
    min: 0,
    max: 1.65,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 5.57,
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
    await starfall(cast, take)
    return cast
  } catch (error) {
    cast.dispose()
    throw error
  }
}

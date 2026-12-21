import type { Host, Skill } from '../contract.ts'
import { Cast } from './common.ts'
import { singularity } from './hole.ts'
import { starfall } from './field.ts'

export async function create(h: Host): Promise<Skill> {
  const cast = new Cast(h)
  try {
    const r = await fetch('frontier/' + h.id + '.json')
    if (!r.ok) throw Error('Missing source take ' + h.id)
    const take = await r.json()
    cast.offset = Number(take.offset ?? take.Offset ?? 0)
    if (!Number.isFinite(cast.offset)) throw Error('Invalid source time offset')
    if (h.id === 'hole') await singularity(cast, take)
    else if (h.id === 'field') await starfall(cast, take)
    else throw Error('Unknown cosmic effect ' + h.id)
    return cast
  } catch (error) {
    cast.dispose()
    throw error
  }
}

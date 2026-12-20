import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { link } from '@threert/authoring/link'

export const here = fileURLToPath(new URL('.', import.meta.url))
const read = f => JSON.parse(readFileSync(join(here, f + '.json'), 'utf8'))
export const ids = ['Brand', 'Pigment', 'Coverage']
export const source = read('Tempered.library')
export const device = read('device')
export const materialAssets = Object.fromEntries(ids.map(id => [id, read('assets/' + id)]))
export const meshes = ['SM_FX_TubeFlare', 'SM_FX_Plane']
export function compile(doc = { ...source, materialAssets }) {
  return link(doc, { meshes: new Set(meshes), materials: new Map() })
}
export const { document, plans, effects, resources } = compile()
export const specs = Object.fromEntries([...plans].map(([id, { spec }]) => [id, spec]))

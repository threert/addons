import { readFileSync } from 'node:fs'
import { allFeatures } from './probe.mjs'

const library = JSON.parse(
  readFileSync(new URL('../fixtures/samples/charge/assets/library.json', import.meta.url), 'utf8'),
)
export const looks = Object.values(library.materials)

export const full = allFeatures(library.materials.M_FX_Qigong_Shell)
export const names = [...new Set([...looks, full].flatMap(look => Object.values(look.textures)))]

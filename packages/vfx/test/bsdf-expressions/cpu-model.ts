import type * as T from 'three/webgpu'
import { valueNoise2D } from '@threert/materials/cpu'
import { smoothInterface } from '../bsdf-glass/energy.ts'
import { side } from '../bsdf-glass/studio.ts'
import type { Crystal } from './crystal.ts'

const linear = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)

function sample(map: T.DataTexture, u: number, v: number) {
  const { width, height, data } = map.image
  const i = 4 * (Math.floor(v * height) * width + Math.floor(u * width))
  return [data![i], data![i + 1], data![i + 2], data![i + 3]].map(x => x / 255)
}

/** Independent equations for the exact authored stack, not the graph compiler.
 * The test plane is normal to an orthographic camera. All normal strengths
 * are zero, the absorbing base is one local unit thick before modulation.
 * Both wrong transfer functions are evaluated as negative controls. */
export function expected(maps: Crystal['maps'], time = 0.25, measuredPigment?: Float32Array) {
  const frame = () => new Float32Array(side * side * 4)
  const base = frame(),
    mix = frame(),
    coat = frame(),
    glass = frame(),
    encoded = frame(),
    decodedData = frame()
  const color = frame(),
    packed = frame()
  const light = [0.14, 1.25, 3.6],
    gold = [12.8, 2.18, 0.09],
    blue = [0.22, 1.4, 4.6]
  const absorption = [0.23, 0.06, 0.12].map(k => smoothInterface(0, 1.46) * Math.exp(-0.48 * k))
  const beer = [0.5, 0.25, 0.875],
    transmission = smoothInterface(0, 1.5)
  let hdr = 0,
    peak = 0
  for (let i = 0; i < base.length; i += 4) {
    const u = (((i / 4) % side) + 0.5) / side,
      v = 1 - (Math.floor(i / 4 / side) + 0.5) / side
    const ink = sample(maps.Pigment, u, v),
      data = sample(maps.Packed, u, v),
      [thickness, , metal] = data
    const [, , rails, film] = sample(maps.CrystalSectors, u, v)
    const n = valueNoise2D([u - 0.137 * time, v + 0.083 * time], { scale: 5.4, seed: 48 })
    const t = Math.max(0, Math.min(1, (n - 0.28) / 0.47)),
      pit = t * t * (3 - 2 * t)
    const coverage = rails * (1 - pit),
      energy = pit * (1 - pit)
    for (let c = 0; c < 3; c++) {
      color[i + c] = linear(ink[c])
      packed[i + c] = data[c]
      const pigment = measuredPigment?.[i + c] ?? linear(ink[c])
      base[i + c] = energy * light[c] * pigment
      mix[i + c] = base[i + c] * (1 - coverage) + energy * gold[c] * coverage
      coat[i + c] = mix[i + c] * (1 - film + film * absorption[c]) + energy * blue[c] * film
      const path = (1 - metal) * transmission * beer[c] ** thickness
      glass[i + c] = pigment * path
      encoded[i + c] = ink[c] * path
      decodedData[i + c] = pigment * (1 - linear(metal)) * transmission * beer[c] ** linear(thickness)
    }
    const p = Math.max(coat[i], coat[i + 1], coat[i + 2])
    if (p > 1) hdr++
    peak = Math.max(peak, p)
  }
  return { base, mix, coat, glass, encoded, decodedData, color, packed, hdr, peak }
}

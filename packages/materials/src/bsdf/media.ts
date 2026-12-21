import type { OpticalMedium } from './controls.ts'
import { rgb } from './frame.ts'
import type { BsdfRGB as RGB } from './plan.ts'

export interface BsdfMediumSegment {
  readonly id: string
  readonly ior: number
  readonly lengthMm: number
  readonly interfaceTransmission: number
  readonly totalInternalReflection: boolean
}

const square = (x: number) => x * x
function boundary(from: number, incoming: number, to: number, outgoing: number) {
  if (from === to) return 1
  const ratio = (a: number, b: number) => square((a - b) / Math.max(1e-7, a + b))
  const s = ratio(from * incoming, to * outgoing)
  const p = ratio(to * incoming, from * outgoing)
  return Math.max(0, 1 - 0.5 * (s + p))
}

/** All interfaces are parallel. The transverse component of the wave vector
 * is conserved, so each cosine follows directly from the entry angle.
 * Track ballistic energy separately from the total reaching the forward
 * hemisphere. Their difference can be sampled with one broad footprint. */
export function traceMedia(
  layers: readonly OpticalMedium<number, RGB>[],
  normal: RGB,
  view: RGB,
  mu: number,
  substrateIor: number,
  offset: RGB,
  length: number,
) {
  const segments: BsdfMediumSegment[] = []
  // Compute (n? - 1) + cos? to retain grazing rays when n is exactly one.
  const cosine2 = mu * mu
  let index = substrateIor
  let cosine = Math.sqrt(Math.max(0, index * index - 1 + cosine2)) / index
  let direct: RGB = [1, 1, 1]
  let total = direct
  for (const { id, ior, thicknessMm, absorption, scattering, forward } of layers) {
    if (thicknessMm === 0) continue
    const radial = ior * ior - 1 + cosine2
    if (radial <= 0) {
      segments.push({ id, ior, lengthMm: 0, interfaceTransmission: 0, totalInternalReflection: true })
      direct = [0, 0, 0]
      total = direct
      break
    }
    const outgoing = Math.sqrt(radial) / ior
    const filter = boundary(index, cosine, ior, outgoing)
    const lengthMm = thicknessMm / Math.max(1e-5, outgoing)
    segments.push({ id, ior, lengthMm, interfaceTransmission: filter, totalInternalReflection: false })
    const distance = lengthMm * 0.001
    length += distance
    offset = rgb(i => offset[i] + ((normal[i] * mu - view[i]) / ior - normal[i] * outgoing) * distance)
    const survival = rgb(i => filter * Math.exp(-absorption[i] * lengthMm))
    if (scattering) {
      // Each scattering event loses only the backward fraction. Exponentiating
      // the loss rate keeps the result invariant under subdivision of a slab.
      direct = rgb(i => direct[i] * survival[i] * Math.exp(-scattering[i] * lengthMm))
      total = rgb(i => total[i] * survival[i] * Math.exp(-scattering[i] * (1 - forward) * lengthMm))
    } else {
      direct = rgb(i => direct[i] * survival[i])
      total = rgb(i => total[i] * survival[i])
    }
    index = ior
    cosine = outgoing
  }
  return { segments, offset, length, direct, total }
}

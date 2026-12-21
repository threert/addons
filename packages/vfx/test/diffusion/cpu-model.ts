import type { DiffusionProfile } from '@threert/materials/programs'

type Tap = { x: number; y: number; weights: number[] }
// Independent CDF inversion in double precision. Integrate the probability
// mass of the annulus before rounding offsets to actual raster positions.
export function referenceTaps(p: DiffusionProfile): Tap[] {
  const distances = p.distanceMm
  const cdf = (r: number, d: number) => {
    const u = Math.exp(-r / (3 * d))
    return 1 - (3 * u + u * u * u) / 4
  }
  function radius(goal: number) {
    if (goal >= 1) return Infinity
    let low = 0,
      high = 32 * Math.max(...distances)
    for (let iteration = 0; iteration < 58; iteration++) {
      const r = (low + high) / 2
      const v = distances.reduce((sum, d) => sum + cdf(r, d), 0) / 3
      if (v < goal) low = r
      else high = r
    }
    return high
  }
  const n = p.samples - (p.samples % 2 === 0 ? 1 : 0)
  const moment = (r: number, d: number) => {
    if (!Number.isFinite(r)) return 0
    const u = Math.exp(-r / (3 * d))
    return ((r + d) * u * u * u + 3 * (r + 3 * d) * u) / 4
  }
  let lower = radius(1 / n),
    previous = distances.map(d => cdf(lower, d))
  const taps = [{ x: 0, y: 0, weights: previous }]
  for (let index = 2; index < n; index += 2) {
    const upper = radius((index + 1) / n),
      next = distances.map(d => cdf(upper, d))
    const weights = next.map((s, i) => 0.5 * (s - previous[i]))
    const a = Math.PI * ((index / 2 - 1) / ((1 + Math.sqrt(5)) / 2) + 0.137)
    const radial = distances.map(d => moment(lower, d) - moment(upper, d))
    const r = radial.reduce((s, w) => s + w, 0) / (2 * weights.reduce((s, w) => s + w, 0))
    const x = r * Math.cos(a),
      y = r * Math.sin(a)
    lower = upper
    taps.push({ x, y, weights }, { x: -x, y: -y, weights })
    previous = next
  }
  return taps
}

export function planeReference(
  width: number,
  height: number,
  pxPerUnit: number,
  p: DiffusionProfile,
  alpha: Float32Array,
  beauty: Float32Array,
  diffuse: Float32Array,
  radiusScale: number,
  projectedX = 1,
) {
  const result = new Float32Array(beauty)
  const factor = (pxPerUnit * radiusScale) / p.millimetersPerUnit
  const taps = referenceTaps(p).map(tap => ({
    dx: Math.round(factor * tap.x * projectedX),
    dy: Math.round(-factor * tap.y),
    weights: tap.weights,
  }))
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const index = y * width + x,
        base = 4 * index
      if (!alpha[index]) continue
      const sum = [0, 0, 0],
        mass = [0, 0, 0]
      for (const { dx, dy, weights } of taps) {
        const a = x + dx,
          b = y + dy
        if (a < 0 || a >= width || b < 0 || b >= height) continue
        const neighbor = b * width + a,
          middle = ((b + y) >> 1) * width + ((a + x) >> 1)
        if (!alpha[neighbor] || !alpha[middle]) continue
        for (let c = 0; c < 3; c++) {
          const w = weights[c] * alpha[neighbor]
          mass[c] += w
          sum[c] += w * diffuse[4 * neighbor + c]
        }
      }
      for (let c = 0; c < 3; c++) {
        const transmitted = sum[c] / mass[c] - diffuse[base + c]
        result[base + c] += transmitted * p.strength * alpha[index]
      }
    }
  return result
}
export function delta(a: Float32Array, b: Float32Array, mask?: (pixel: number) => boolean) {
  let changed = 0,
    max = 0,
    total = 0,
    pixels = 0
  if (a.length !== b.length) throw Error('Mismatched raster dimensions')
  for (let i = 0; i < a.length; i += 4) {
    if (mask && !mask(i / 4)) continue
    let d = 0
    for (let k = 0; k < 4; k++) {
      const raw = Math.abs(a[i + k] - b[i + k])
      if (!Number.isFinite(raw)) throw Error('Nonfinite diffusion output')
      total += raw
      d = Math.max(d, raw)
    }
    pixels++
    if (d > 0.0005) changed++
    max = Math.max(max, d)
  }
  return { max, mean: total / (4 * Math.max(1, pixels)), changed, pixels }
}

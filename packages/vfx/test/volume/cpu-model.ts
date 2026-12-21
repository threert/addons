import type { VolumeProfile, VolumeBounds, VolumeVector } from '@threert/materials/programs'

export type V = VolumeVector
export type RGBA = readonly [number, number, number, number]
export type Ray = { origin: V; direction: V; near: number; far: number }
export type Sample = (u: number, v: number, w: number) => RGBA
export const empty: RGBA = [0, 0, 0, 0]
export const gridValue: RGBA = [0.5, 0.25, 0.125, 0.125]
export const box: VolumeBounds = { min: [-1.38, -1.13, -1], max: [1.38, 1.13, 1] }

const sat = (x: number) => Math.max(0, Math.min(1, x))
export function intersect(ray: Ray, bounds: VolumeBounds) {
  const { origin, direction } = ray
  let { near, far } = ray
  for (let i = 0; i < 3; i++) {
    if (direction[i] === 0) {
      if (origin[i] < bounds.min[i] || origin[i] > bounds.max[i]) return null
    } else {
      const a = (bounds.min[i] - origin[i]) / direction[i],
        b = (bounds.max[i] - origin[i]) / direction[i]
      near = Math.max(near, Math.min(a, b))
      far = Math.min(far, Math.max(a, b))
    }
  }
  return far > near ? { near, far } : null
}
const sampleAt = (sample: Sample, b: VolumeBounds, p: V) =>
  sample(
    (p[0] - b.min[0]) / (b.max[0] - b.min[0]),
    (p[1] - b.min[1]) / (b.max[1] - b.min[1]),
    (p[2] - b.min[2]) / (b.max[2] - b.min[2]),
  )
const point = (o: V, d: V, t: number): V => [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]
const density = (s: RGBA, p: VolumeProfile) => Math.max(0, s[0]) * p.densityScale * (1 - sat(s[3]))

export function phase(g: number, cosine: number) {
  return (1 - g ** 2) / (4 * Math.PI * (1 + g ** 2 - 2 * g * cosine) ** 1.5)
}

/** Double precision. A constant field with no shadow is integrated in one
 * closed form regardless of the shader step count. Varying fields use
 * midpoint quadrature and Math.expm1, independent of the TSL approximation. */
export function reference(
  ray: Ray,
  bounds: VolumeBounds,
  p: VolumeProfile,
  field: Sample | RGBA = gridValue,
  background: RGBA = empty,
): RGBA {
  const clip = intersect(ray, bounds)
  if (!clip) return background
  const constant = typeof field !== 'function'
  const n = constant && !p.shadowSteps ? 1 : p.steps
  const ds = (clip.far - clip.near) / n
  const [lx, ly, lz] = p.lightDirection,
    norm = Math.hypot(lx, ly, lz)
  const light: V = [lx / norm, ly / norm, lz / norm]
  const cosine = ray.direction.reduce((dot, d, i) => dot + d * light[i], 0)
  const factor = phase(p.anisotropy, cosine)
  const color = [0, 0, 0]
  let transmittance = 1
  for (let i = 0; i < n; i++) {
    const position = point(ray.origin, ray.direction, clip.near + (i + 0.5) * ds)
    const s = constant ? field : sampleAt(field, bounds, position)
    const rho = density(s, p),
      sigma = rho * p.extinction
    let shadow = 0
    if (p.shadowSteps && sigma > 0) {
      const reach =
        intersect({ origin: position, direction: light, near: 0, far: Infinity }, bounds)?.far ?? 0
      if (constant) shadow = reach * sigma
      else {
        const step = reach / p.shadowSteps
        for (let j = 0; j < p.shadowSteps; j++) {
          const v = sampleAt(field, bounds, point(position, light, step * (j + 0.5)))
          shadow += density(v, p) * step * p.extinction
        }
      }
    }
    const k = transmittance * (sigma === 0 ? ds : -Math.expm1(-sigma * ds) / sigma)
    const hot = sat(s[1] * p.temperatureScale),
      tracer = Math.max(0, s[2]) * (1 - sat(s[3]))
    for (let c = 0; c < 3; c++) {
      const lit = p.ambient[c] + factor * p.lightColor[c] * Math.exp(-shadow)
      const fire = tracer * ((1 - hot) * p.flame[c] + hot * p.hot[c])
      color[c] += k * (rho * p.emission[c] + fire + sigma * p.albedo[c] * lit)
    }
    transmittance *= Math.exp(-sigma * ds)
  }
  return [
    color[0] + background[0] * transmittance,
    color[1] + background[1] * transmittance,
    color[2] + background[2] * transmittance,
    1 - transmittance * (1 - background[3]),
  ]
}

// Raw RGBA8 values in a non-cubic grid. The shader only receives the texture.
export function makeGrid() {
  const w = 10,
    h = 8,
    d = 12,
    data = new Uint8Array(w * h * d * 4)
  let n = 0
  for (let z = 0; z < d; z++)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const u = (x + 0.5) / w,
          v = (y + 0.5) / h,
          t = (z + 0.5) / d
        const q = (u - 0.43 + 0.17 * Math.sin(v * 6 + t * 3)) ** 2 + 0.47 * (v - 0.47) ** 2 + (t - 0.63) ** 2
        data[n++] = Math.round(221 * Math.exp(-13 * q))
        data[n++] = Math.round(194 * v * (1 - 0.5 * u))
        data[n++] = Math.round(136 * Math.exp(-31 * q))
        data[n++] = x < 3 && y > 2 && z > 3 ? 241 : 0
      }
  return { sample: trilinear(w, h, d, data, 4, 0, 1 / 255), data, w, h, d }
}

export function trilinear(
  w: number,
  h: number,
  d: number,
  data: Uint8Array | Float32Array,
  stride: number,
  offset: number,
  scale: number,
): Sample {
  const clamp = (x: number, size: number) => Math.max(0, Math.min(size - 1, x * size - 0.5))
  const sample: Sample = (u, v, t) => {
    const x = clamp(u, w),
      y = clamp(v, h),
      z = clamp(t, d)
    const a = Math.floor(x),
      b = Math.floor(y),
      c = Math.floor(z)
    const out: [number, number, number, number] = [0, 0, 0, 0]
    for (let k = 0; k <= 1; k++)
      for (let j = 0; j <= 1; j++)
        for (let i = 0; i <= 1; i++) {
          const weight = (i ? x - a : 1 + a - x) * (j ? y - b : 1 + b - y) * (k ? z - c : 1 + c - z)
          if (weight === 0) continue
          const index = ((c + k) * h * w + (b + j) * w + a + i) * stride + offset
          for (let channel = 0; channel < 4; channel++) out[channel] += data[index + channel] * weight * scale
        }
    return out
  }
  return sample
}

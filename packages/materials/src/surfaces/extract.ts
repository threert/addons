import type { VolumeVector } from '../volume/profile.ts'
import { planIsoSurface, type IsoSurfaceGrid, type IsoSurfaceSettings, type IsoSurfacePlan } from './plan.ts'

export type IsoSurfaceSample = number | readonly [number, number, number, number]
export interface IsoSurfaceSamples extends IsoSurfaceGrid {
  /** The same normalized sample centers and RGBA channel order as VolumeField.
   * A scalar fills R, leaving GBA at zero. Both paths replace non-finite
   * components and values outside [-1e12, 1e12] with zero. */
  sample(uvw: VolumeVector): IsoSurfaceSample
}
export interface IsoSurfaceData {
  readonly plan: IsoSurfacePlan
  /** Vertex slots are indexed by linear cell ID. Read only the referenced slots. */
  readonly positions: Float32Array
  readonly normals: Float32Array
  readonly fields: Float32Array
  readonly indices: Uint32Array
  readonly activeCells: number
}

function sampleGrid(source: IsoSurfaceSamples, plan: IsoSurfacePlan) {
  const [x, y, z] = plan.resolution
  const rgba = new Float32Array(plan.samples * 4),
    signs = new Float32Array(plan.samples)
  const channel = plan.channel
  const k = channel === 'temperature' ? 1 : channel === 'emission' ? 2 : 0
  for (let i = 0; i < plan.samples; i++) {
    const uvw: VolumeVector = [
      ((i % x) + 0.5) / x,
      ((Math.floor(i / x) % y) + 0.5) / y,
      (Math.floor(i / (x * y)) + 0.5) / z,
    ]
    const result = source.sample(uvw)
    if (typeof result === 'number') rgba[i * 4] = result
    else {
      if (!Array.isArray(result) || result.length !== 4 || result.some(v => typeof v !== 'number'))
        throw new TypeError('Expected a scalar or RGBA sample')
      rgba.set(result, 4 * i)
    }
    for (let j = i * 4; j < i * 4 + 4; j++) if (!(Math.abs(rgba[j]) <= 1e12)) rgba[j] = 0
    const solid = Math.max(0, Math.min(1, rgba[4 * i + 3]))
    const masked = Math.fround(rgba[4 * i + k] * Math.fround(1 - solid))
    signs[i] =
      channel === 'distance' ? plan.level - rgba[4 * i] : (channel === 'solid' ? solid : masked) - plan.level
  }
  return { rgba, signs }
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t

/** CPU implementation of the dual grid. Each cell uses the mean of its cut
 * edges. One vertex is shared across all incident faces, including at saddles. */
export function extractIsoSurface(
  source: IsoSurfaceSamples,
  settings: IsoSurfaceSettings = {},
): IsoSurfaceData {
  const plan = planIsoSurface(source, settings)
  if (typeof source.sample !== 'function') throw new TypeError('Expected a scalar or RGBA sampler')
  const { rgba, signs } = sampleGrid(source, plan)
  const [nx, ny, nz] = plan.resolution,
    stride = [1, nx + 1, (nx + 1) * (ny + 1)]
  const positions = new Float32Array(3 * plan.cells)
  const normals = new Float32Array(3 * plan.cells)
  const fields = new Float32Array(4 * plan.cells)
  const index = new Uint32Array(plan.maxIndices)
  const p = [0, 0, 0],
    c = [0, 0, 0],
    g = [0, 0, 0]
  const d = new Float32Array(8),
    offset = new Uint32Array(8)
  let count = 0,
    activeCells = 0
  for (let id = 0; id < plan.cells; id++) {
    c[0] = id % (nx + 1)
    c[1] = Math.floor(id / stride[1]) % (ny + 1)
    c[2] = Math.floor(id / stride[2])
    let inside = 0
    for (let h = 0; h < 8; h++) {
      const x = c[0] + (h & 1) - 1,
        y = c[1] + ((h >> 1) & 1) - 1,
        z = c[2] + (h >> 2) - 1
      const i =
        Math.min(nx - 1, Math.max(x, 0)) +
        nx * (Math.min(ny - 1, Math.max(y, 0)) + ny * Math.min(nz - 1, Math.max(z, 0)))
      const ghost = x < 0 || x === nx || y < 0 || y === ny || z < 0 || z === nz
      // Mirroring the sign keeps the zero exactly halfway to an exterior ghost.
      d[h] = ghost && plan.boundary === 'closed' ? -Math.abs(signs[i]) : signs[i]
      offset[h] = 4 * i
      if (d[h] > 0) inside++
    }
    if (inside === 0 || inside === 8) continue
    activeCells++
    p.fill(0)
    let hits = 0,
      fallbackAxis = 0,
      fallbackSign = 1
    for (let k = 0; k < 3; k++) {
      const u = (k + 1) % 3,
        v = (k + 2) % 3
      for (let j = 0; j < 4; j++) {
        const a = ((j & 1) << u) | ((j >> 1) << v),
          b = a | (1 << k)
        const startInside = d[a] > 0
        const endInside = d[b] > 0
        if (startInside === endInside) continue
        const t = d[a] / (d[a] - d[b])
        // Keep a level exactly on a sample from collapsing an entire face.
        p[k] += Math.min(1 - 1 / 65536, Math.max(1 / 65536, t))
        p[u] += j & 1
        p[v] += j >> 1
        if (hits === 0) {
          fallbackAxis = k
          fallbackSign = startInside ? 1 : -1
        }
        hits++
        // This cell owns the three positive edges starting at its low corner.
        if (j === 0 && c[u] > 0 && c[v] > 0) {
          const b = id - stride[u],
            e = id - stride[v],
            f = b - stride[v]
          const first = startInside ? b : e,
            last = startInside ? e : b
          index[count++] = id
          index[count++] = first
          index[count++] = f
          index[count++] = id
          index[count++] = f
          index[count++] = last
        }
      }
    }
    for (let k = 0; k < 3; k++) p[k] /= hits
    for (let k = 0; k < 3; k++) {
      const u = (k + 1) % 3,
        v = (k + 2) % 3,
        a = 1 << k,
        b = 1 << u,
        e = 1 << v
      // Exact derivative of the cell's trilinear interpolant in world units.
      g[k] =
        mix(mix(d[0] - d[a], d[b] - d[b + a], p[u]), mix(d[e] - d[e + a], d[b + e] - d[7], p[u]), p[v]) /
        plan.spacing[k]
      const world = plan.min[k] + (c[k] + p[k] - 0.5) * plan.spacing[k]
      positions[3 * id + k] = Math.min(plan.max[k], Math.max(plan.min[k], world))
    }
    const length = Math.hypot(...g)
    if (length > 0) for (let k = 0; k < 3; k++) normals[3 * id + k] = g[k] / length
    else normals[3 * id + fallbackAxis] = fallbackSign
    for (let k = 0; k < 4; k++) {
      const lo = mix(
        mix(rgba[offset[0] + k], rgba[offset[1] + k], p[0]),
        mix(rgba[offset[2] + k], rgba[offset[3] + k], p[0]),
        p[1],
      )
      const hi = mix(
        mix(rgba[offset[4] + k], rgba[offset[5] + k], p[0]),
        mix(rgba[offset[6] + k], rgba[offset[7] + k], p[0]),
        p[1],
      )
      fields[4 * id + k] = mix(lo, hi, p[2])
    }
  }
  return { plan, positions, normals, fields, indices: index.subarray(0, count), activeCells }
}

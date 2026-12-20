import { check, child, fail } from '../error.ts'
import { point, vec } from '../data/values.ts'
import type { Vec3 } from '../types.ts'
import { numbers } from './buffer.ts'
import { clamp, plain, random, unit, type Geometry } from './geometry.ts'

type Triple = [number, number, number]
const mix = (a: number, b: number, u: number) => (1 - u) * a + u * b
const zeroError = (lo: number, hi: number) => 16 * Number.EPSILON * Math.max(-lo, hi)
const crosses = (a: number, b: number) => a !== b && Math.min(a, b) <= 0 && Math.max(a, b) >= 0
const lerp = (a: Vec3, b: Vec3, t: number): Triple => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
]

function value(c: number[], [x, y, z]: Vec3) {
  return mix(
    mix(mix(c[0], c[1], x), mix(c[2], c[3], x), y),
    mix(mix(c[4], c[5], x), mix(c[6], c[7], x), y),
    z,
  )
}
function gradient(c: number[], [x, y, z]: Vec3): Triple {
  return [
    mix(mix(c[1] - c[0], c[3] - c[2], y), mix(c[5] - c[4], c[7] - c[6], y), z),
    mix(mix(c[2] - c[0], c[3] - c[1], x), mix(c[6] - c[4], c[7] - c[5], x), z),
    mix(mix(c[4] - c[0], c[5] - c[1], x), mix(c[6] - c[2], c[7] - c[3], x), y),
  ]
}

// Trilinear interpolation along a segment is a cubic. Split at both extrema
// before finding a descending zero, even when both endpoints are outside.
function entrance(c: number[], p: Vec3, q: Vec3, tolerance: number) {
  function slope(at: Vec3) {
    const g = gradient(c, at)
    return g[0] * (q[0] - p[0]) + g[1] * (q[1] - p[1]) + g[2] * (q[2] - p[2])
  }
  const start = value(c, p),
    end = value(c, q)
  // Along a single grid axis the interpolation is exactly linear.
  if (Number(p[0] !== q[0]) + Number(p[1] !== q[1]) + Number(p[2] !== q[2]) <= 1) {
    if (start <= end || start < -tolerance || end > tolerance) return
    if (Math.abs(start) <= tolerance) return 0
    return Math.abs(end) <= tolerance ? 1 : start / (start - end)
  }
  const u = slope(p),
    v = slope(q)
  if (Math.abs(start) <= tolerance && u < 0) return 0
  // Derivative coefficients from the endpoint values and directional slopes.
  const a = 3 * (u + v - 2 * (end - start)),
    b = 2 * (3 * (end - start) - 2 * u - v)
  const cuts: number[] = []
  const cut = (t: number) => {
    if (t > 0 && t < 1) cuts.push(t)
  }
  if (a === 0) {
    if (b !== 0) cut(-u / b)
  } else {
    const d = b * b - 4 * a * u
    if (d > 0) {
      const h = -0.5 * (b + Math.sign(b || 1) * Math.sqrt(d))
      cut(h / a)
      cut(u / h)
      if (cuts[0] > cuts[1]) cuts.reverse()
    }
  }
  cuts.push(1)
  let lo = 0,
    above = start
  for (const stop of cuts) {
    const below = stop === 1 ? end : value(c, lerp(p, q, stop))
    if (above > tolerance && below < -tolerance) {
      if (a === 0 && b === 0) return start / (start - end)
      let hi = stop
      for (let i = 0; i < 52; i++) {
        const mid = (lo + hi) / 2
        if (value(c, lerp(p, q, mid)) > 0) lo = mid
        else hi = mid
      }
      return (lo + hi) / 2
    }
    lo = stop
    above = below
  }
  if (Math.abs(end) <= tolerance && v < 0) return 1
}

export function volume(input: unknown, path: string): Geometry {
  plain(input, path, ['kind', 'shape', 'origin', 'spacing', 'dimensions', 'distances'])
  const origin = point(input.origin, path + '/origin'),
    spacing = point(input.spacing, path + '/spacing')
  const dimensions = point(input.dimensions, path + '/dimensions')
  const extent = dimensions.map(n => n - 1)
  const upper = extent.map((n, k) => origin[k] + n * spacing[k])
  for (let k = 0; k < 3; k++) {
    const n = dimensions[k],
      s = spacing[k]
    check(
      Number.isInteger(n) && n >= 2,
      child(path + '/dimensions', k),
      'expected at least two samples along each axis',
    )
    check(
      Math.fround(s) > 0 &&
        Number.isFinite(Math.fround(upper[k])) &&
        origin[k] + s > origin[k] &&
        upper[k] - s < upper[k],
      child(path + '/spacing', k),
      'expected positive spacing within world coordinate precision',
    )
  }
  const [nx, ny, nz] = dimensions,
    plane = nx * ny,
    count = plane * nz
  check(count <= 16777216, path + '/dimensions', 'distance volume exceeds 16,777,216 samples')
  const distances = numbers(input.distances, count, path + '/distances')
  const definition = Object.freeze({
    kind: 'sdf',
    shape: 'volume',
    origin,
    spacing,
    dimensions,
    distances,
  } as const)

  function corners([x, y, z]: Vec3) {
    const a = x + y * nx + z * plane,
      b = a + plane,
      d = distances
    return [d[a], d[a + 1], d[a + nx], d[a + nx + 1], d[b], d[b + 1], d[b + nx], d[b + nx + 1]]
  }
  function index(x: number, k: number) {
    const g = (x - origin[k]) / spacing[k],
      n = Math.round(g)
    return origin[k] + n * spacing[k] === x ? n : g
  }
  function first(x: number, k: number, dir = 0) {
    return clamp(dir < 0 ? Math.ceil(x) - 1 : Math.floor(x), extent[k] - 1)
  }
  function normal(c: number[], local: Vec3) {
    const g = gradient(c, local),
      x = g[0] / spacing[0],
      y = g[1] / spacing[1],
      z = g[2] / spacing[2]
    return x || y || z ? unit(x, y, z) : vec(0, 1, 0)
  }
  function location(cell: Vec3, c: number[], local: Vec3) {
    const at = (k: number) => origin[k] + spacing[k] * (cell[k] + local[k])
    return Object.freeze({ position: vec(at(0), at(1), at(2)), normal: normal(c, local) })
  }
  function distance(p: Vec3) {
    if (p.some((x, k) => x < origin[k] || x > upper[k])) return
    const g = p.map(index),
      cell = g.map((x, k) => first(x, k)) as Triple
    const local = g.map((x, k) => clamp(x - cell[k])) as Triple,
      c = corners(cell)
    return Object.freeze({ distance: value(c, local), normal: normal(c, local) })
  }
  function height(x: number, z: number) {
    if (x < origin[0] || x > upper[0] || z < origin[2] || z > upper[2]) return
    const gx = index(x, 0),
      gz = index(z, 2),
      i = first(gx, 0),
      k = first(gz, 2)
    const u = clamp(gx - i),
      w = clamp(gz - k)
    for (let j = ny - 2; j >= 0; j--) {
      const cell: Triple = [i, j, k],
        c = corners(cell),
        a = value(c, [u, 0, w]),
        b = value(c, [u, 1, w])
      if (crosses(a, b)) return location(cell, c, [u, a / (a - b), w])
    }
  }

  // Index only on demand. A cell containing both signs must have at least
  // one crossing edge, so the fixed edge probes bound the search per sample.
  let active: Uint32Array | undefined
  function sample(seed: number) {
    if (!active) {
      const ids = new Uint32Array((nx - 1) * (ny - 1) * (nz - 1)),
        d = distances
      let n = 0
      for (let z = 0; z < nz - 1; z++)
        for (let y = 0; y < ny - 1; y++)
          for (let x = 0; x < nx - 1; x++) {
            const i = x + y * nx + z * plane,
              j = i + plane
            const lo = Math.min(
              d[i],
              d[i + 1],
              d[i + nx],
              d[i + nx + 1],
              d[j],
              d[j + 1],
              d[j + nx],
              d[j + nx + 1],
            )
            if (lo > 0) continue
            const hi = Math.max(
              d[i],
              d[i + 1],
              d[i + nx],
              d[i + nx + 1],
              d[j],
              d[j + 1],
              d[j + nx],
              d[j + nx + 1],
            )
            if (crosses(lo, hi)) ids[n++] = i
          }
      active = n * 2 < ids.length ? ids.slice(0, n) : ids.subarray(0, n)
    }
    check(active.length > 0, path + '/distances', 'the volume has no zero surface to sample')
    const i = active[Math.floor(random(seed, 0) * active.length)]
    const cell: Triple = [i % nx, Math.floor(i / nx) % ny, Math.floor(i / plane)],
      c = corners(cell)
    for (let t = 0; t < 24; t++) {
      const axis = t < 12 ? Math.floor(random(seed, 3 * t + 1) * 3) : Math.floor((t - 12) / 4)
      const p: Triple = [0, 0, 0]
      p[(axis + 1) % 3] = t < 12 ? random(seed, 3 * t + 2) : t & 1
      p[(axis + 2) % 3] = t < 12 ? random(seed, 3 * t + 3) : (t >> 1) & 1
      const a = value(c, p)
      p[axis] = 1
      const b = value(c, p)
      if (crosses(a, b)) {
        p[axis] = a / (a - b)
        return location(cell, c, p)
      }
    }
    return fail(path + '/distances', 'could not find a crossing edge')
  }

  // Parameterize by the dominant grid axis. Rebase on the first slab
  // before traversing so a distant, fast cast retains tiny cell intervals.
  function sweep(from: Vec3, to: Vec3) {
    const start = from.map(index),
      finish = to.map(index),
      ray = start.map((x, k) => finish[k] - x)
    let lead = 0
    for (let k = 1; k < 3; k++) if (Math.abs(ray[k]) > Math.abs(ray[lead])) lead = k
    const travel = Math.abs(ray[lead])
    if (!travel) return
    const u = start[lead],
      v = finish[lead],
      limit = extent[lead]
    if (Math.max(u, v) < 0 || Math.min(u, v) > limit) return
    const firstSlab = clamp(u, limit),
      lastSlab = clamp(v, limit)
    const offset = Math.abs(firstSlab - u),
      length = Math.abs(lastSlab - firstSlab)
    const d = ray.map(v => v / travel)
    const p = start.map((x, k) => {
      if (k === lead) return firstSlab
      if (offset === 0) return x
      return lastSlab === v ? finish[k] - d[k] * length : x + d[k] * offset
    })
    const fractionAt = (t: number) => clamp((offset + t) / travel)
    let begin = 0,
      exit = length
    for (let k = 0; k < 3; k++) {
      if (k === lead) continue
      if (d[k] === 0) {
        if (p[k] < 0 || p[k] > extent[k]) return
      } else {
        const lo = -p[k] / d[k],
          hi = (extent[k] - p[k]) / d[k]
        begin = Math.max(begin, Math.min(lo, hi))
        exit = Math.min(exit, Math.max(lo, hi))
        if (begin > exit) return
      }
    }
    const cell = p.map((x, k) => first(x + d[k] * begin, k, d[k])) as Triple
    const next = (k: number) => (d[k] === 0 ? Infinity : (cell[k] + (d[k] > 0 ? 1 : 0) - p[k]) / d[k])
    const local = (t: number) =>
      p.map((x, k) => clamp((lastSlab === v && t === length ? finish[k] : x + d[k] * t) - cell[k])) as Triple
    while (cell.every((i, k) => i >= 0 && i < extent[k])) {
      const crossings = [next(0), next(1), next(2)],
        end = Math.max(begin, Math.min(exit, ...crossings))
      const c = corners(cell),
        lo = Math.min(...c),
        hi = Math.max(...c),
        tolerance = zeroError(lo, hi)
      if (lo <= tolerance && hi >= -tolerance) {
        const a = local(begin),
          b = local(end)
        if (begin === exit) {
          const g = gradient(c, a)
          if (Math.abs(value(c, a)) <= tolerance && g[0] * d[0] + g[1] * d[1] + g[2] * d[2] < 0)
            return Object.freeze({ ...location(cell, c, a), fraction: fractionAt(begin) })
        } else if (end > begin) {
          const t = entrance(c, a, b, tolerance)
          if (t !== undefined)
            return Object.freeze({
              ...location(cell, c, lerp(a, b, t)),
              fraction: fractionAt(begin + (end - begin) * t),
            })
        }
      }
      if (end === exit) return
      for (let k = 0; k < 3; k++) if (crossings[k] <= end) cell[k] += Math.sign(d[k])
      begin = end
    }
  }
  return { definition, distance, height, sample, sweep }
}

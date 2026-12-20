import { check, child } from '../error.ts'
import { point, vec } from '../data/values.ts'
import type { Vec3 } from '../types.ts'
import type { MeshSurface, SurfacePoint } from './types.ts'
import { direction, plain, random, unit, type Geometry } from './geometry.ts'
import { createTree, cross, type Intersection } from './tree.ts'

function vertices(value: unknown, path: string, normals = false): readonly Vec3[] {
  check(Array.isArray(value) && value.length >= 3, path, 'expected at least three vertices')
  const result: Vec3[] = []
  for (let i = 0; i < value.length; i++) result.push((normals ? direction : point)(value[i], child(path, i)))
  return Object.freeze(result)
}
function read(input: unknown, path: string): MeshSurface {
  plain(input, path, ['kind', 'positions', 'indices', 'normals'])
  const positions = vertices(input.positions, path + '/positions')
  let normals: readonly Vec3[] | undefined, indices: number[] | undefined
  if ('normals' in input) {
    normals = vertices(input.normals, path + '/normals', true)
    check(normals.length === positions.length, path + '/normals', 'expected one normal per vertex')
  }
  if ('indices' in input) {
    const items = input.indices
    check(
      Array.isArray(items) && items.length >= 3 && items.length % 3 === 0,
      path + '/indices',
      'expected index triples',
    )
    indices = []
    for (let i = 0; i < items.length; i++) {
      const index = items[i]
      if (!Number.isInteger(index) || index < 0 || index >= positions.length)
        check(false, child(path + '/indices', i), 'invalid vertex index')
      indices.push(index)
    }
    Object.freeze(indices)
  } else check(positions.length % 3 === 0, path + '/positions', 'expected triangle triples')
  return Object.freeze({ kind: 'mesh', positions, ...(indices && { indices }), ...(normals && { normals }) })
}
function blend(a: Vec3, b: Vec3, c: Vec3, u: number, v: number, w: number): Vec3 {
  return vec(a[0] * u + b[0] * v + c[0] * w, a[1] * u + b[1] * v + c[1] * w, a[2] * u + b[2] * v + c[2] * w)
}

export function mesh(input: unknown, path: string): Geometry {
  return meshGeometry(read(input, path), path)
}

/** Reuse validated world-space triangles without copying reconstructed depth a second time. */
export function meshGeometry(definition: MeshSurface, path: string): Geometry {
  const { positions, indices, normals } = definition
  const index = (i: number) => (indices ? indices[i] : i)
  const p = (i: number) => positions[index(i)]
  const count = (indices ?? positions).length / 3
  // Twice-area is sufficient for relative probabilities. Zero-area triangles
  // get an empty CDF interval and retain their original number in the host data.
  const cdf = new Float64Array(count)
  let area = 0
  for (let face = 0; face < count; face++) {
    const i = face * 3
    area += Math.hypot(...cross(p(i), p(i + 1), p(i + 2)))
    cdf[face] = area
  }
  check(area > 0, path + (indices ? '/indices' : '/positions'), 'mesh has no nondegenerate triangles')

  function location(hit: Intersection, ray?: Vec3, vertical = false): SurfacePoint {
    const { face, u, v, w } = hit
    const i = face * 3,
      a = p(i),
      b = p(i + 1),
      c = p(i + 2)
    let n = cross(a, b, c)
    if (normals && (!ray || vertical)) {
      const smooth = blend(normals[index(i)], normals[index(i + 1)], normals[index(i + 2)], u, v, w)
      if (Math.hypot(...smooth) > 1e-12) n = smooth
    }
    if (ray && n[0] * ray[0] + n[1] * ray[1] + n[2] * ray[2] > 0) n = [-n[0], -n[1], -n[2]]
    // Anchor differences at a to preserve constant coordinates exactly.
    const coordinate = (k: number) => a[k] + (b[k] - a[k]) * v + (c[k] - a[k]) * w
    const position = vec(coordinate(0), coordinate(1), coordinate(2))
    return Object.freeze({ position, normal: unit(...n), triangle: face })
  }
  function sample(seed: number) {
    let lo = 0,
      hi = count - 1
    const target = random(seed, 0) * area
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (cdf[mid] <= target) lo = mid + 1
      else hi = mid
    }
    const r = Math.sqrt(random(seed, 1)),
      s = random(seed, 2)
    return location({ face: lo, u: 1 - r, v: r * (1 - s), w: r * s, fraction: 0 })
  }
  // Sampling-only emitters need no BVH. Construct it once on the first query.
  let tree: ReturnType<typeof createTree> | undefined
  function acceleration() {
    return (tree ??= createTree(count, p))
  }
  return {
    definition,
    sample,
    height(x, z) {
      const bvh = acceleration(),
        ray: Vec3 = [0, -1, 0]
      const hit = bvh.trace([x, bvh.top, z], ray, true)
      if (hit) return location(hit, ray, true)
    },
    sweep(from, to) {
      const ray: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]]
      const hit = acceleration().trace(from, ray, false)
      if (hit) return Object.freeze({ ...location(hit, ray), fraction: hit.fraction })
    },
  }
}

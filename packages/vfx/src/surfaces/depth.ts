import { check, child, fail } from '../error.ts'
import { scalar, vec } from '../data/values.ts'
import type { Vec3 } from '../types.ts'
import { numbers } from './buffer.ts'
import { plain, type Geometry } from './geometry.ts'
import { meshGeometry } from './mesh.ts'
import type { DepthSurface } from './types.ts'

function invertible(matrix: readonly number[]) {
  const a = matrix.slice()
  for (let k = 0; k < 4; k++) {
    let pivot = k
    for (let row = k + 1; row < 4; row++)
      if (Math.abs(a[4 * row + k]) > Math.abs(a[4 * pivot + k])) pivot = row
    if (a[4 * pivot + k] === 0) return false
    if (k !== pivot)
      for (let j = k; j < 4; j++) {
        const temp = a[4 * k + j]
        a[4 * k + j] = a[4 * pivot + j]
        a[4 * pivot + j] = temp
      }
    for (let row = k + 1; row < 4; row++) {
      const f = a[4 * row + k] / a[4 * k + k]
      for (let j = k + 1; j < 4; j++) a[4 * row + j] -= f * a[4 * k + j]
    }
  }
  return true
}

function size(value: unknown, path: string, min: number) {
  check(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min,
    path,
    'expected an integer >= ' + min,
  )
  return value
}

/** Reconstruct one immutable, visible layer from an existing CPU depth frame. */
export function depth(input: unknown, path: string): Geometry {
  plain(input, path, [
    'kind',
    'width',
    'height',
    'depth',
    'inverseViewProjection',
    'clipSpace',
    'rowOrigin',
    'reversed',
    'clearDepth',
    'stride',
    'maxEdge',
  ])
  const width = size(input.width, path + '/width', 2),
    height = size(input.height, path + '/height', 2)
  check(width * height <= 16777216, path + '/width', 'depth frame exceeds 16,777,216 pixels')
  const stride = 'stride' in input ? size(input.stride, path + '/stride', 1) : 1
  const cols = Math.ceil((width - 1) / stride) + 1,
    rows = Math.ceil((height - 1) / stride) + 1
  check(cols * rows <= 262144, path + '/stride', 'increase stride to reconstruct at most 262,144 vertices')
  const clipSpace = 'clipSpace' in input ? input.clipSpace : 'webgpu'
  const rowOrigin = 'rowOrigin' in input ? input.rowOrigin : 'top-left'
  const reversed = 'reversed' in input ? input.reversed : false
  check(clipSpace === 'webgpu' || clipSpace === 'webgl', path + '/clipSpace', 'expected webgpu or webgl')
  check(
    rowOrigin === 'top-left' || rowOrigin === 'bottom-left',
    path + '/rowOrigin',
    'expected top-left or bottom-left',
  )
  check(typeof reversed === 'boolean', path + '/reversed', 'expected a boolean')
  const clearDepth = 'clearDepth' in input ? input.clearDepth : reversed ? 0 : 1
  check(
    clearDepth === null || (typeof clearDepth === 'number' && clearDepth >= 0 && clearDepth <= 1),
    path + '/clearDepth',
    'expected a depth in [0,1] or null',
  )
  let maxEdge = Infinity
  if ('maxEdge' in input) {
    scalar(input.maxEdge, path + '/maxEdge')
    check(input.maxEdge > 0, path + '/maxEdge', 'expected a positive world-space length')
    maxEdge = input.maxEdge
  }
  const m = numbers(input.inverseViewProjection, 16, path + '/inverseViewProjection')
  check(invertible(m), path + '/inverseViewProjection', 'expected an invertible 4x4 matrix')
  const depth = numbers(input.depth, width * height, path + '/depth', true)
  const definition: DepthSurface = Object.freeze({
    kind: 'depth',
    width,
    height,
    depth,
    inverseViewProjection: m,
    clipSpace,
    rowOrigin,
    reversed,
    clearDepth,
    stride,
    ...(Number.isFinite(maxEdge) && { maxEdge }),
  })
  const pixels = new Int32Array(cols * rows).fill(-1)
  const positions: Vec3[] = [],
    indices: number[] = []
  let side = 0
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const u = Math.min(width - 1, i * stride),
        v = Math.min(height - 1, j * stride),
        pixel = u + width * v
      const d = depth[pixel]
      if (d === clearDepth) continue
      const x = (2 * (u + 0.5)) / width - 1,
        y = (rowOrigin === 'top-left' ? -1 : 1) * ((2 * (v + 0.5)) / height - 1)
      const z = clipSpace === 'webgpu' ? d : 2 * d - 1
      const w = m[3] * x + m[7] * y + m[11] * z + m[15]
      const world = (k: number) => (m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k]) / w
      const p = vec(world(0), world(1), world(2))
      if (!p.every(n => Number.isFinite(Math.fround(n))) || (side !== 0 && Math.sign(w) !== side))
        fail(
          child(path + '/depth', pixel),
          'depth does not reconstruct to a finite position in the same view',
        )
      side = Math.sign(w)
      pixels[i + j * cols] = positions.length
      positions.push(p)
    }

  function length(i: number, j: number) {
    if (i < 0 || j < 0) return Infinity
    const a = positions[i],
      b = positions[j]
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  }
  function triangle(i: number, j: number, k: number) {
    if (i < 0 || j < 0 || k < 0 || length(i, j) > maxEdge || length(j, k) > maxEdge || length(k, i) > maxEdge)
      return
    const a = positions[i],
      b = positions[j],
      c = positions[k]
    const u = b[0] - a[0],
      v = b[1] - a[1],
      w = b[2] - a[2]
    const x = c[0] - a[0],
      y = c[1] - a[1],
      z = c[2] - a[2]
    const nx = v * z - w * y,
      ny = w * x - u * z,
      nz = u * y - v * x
    // Derivative of world position with respect to clip Z points along
    // the viewing ray. Orient samples towards the camera in either convention.
    const dot = nx * (m[8] - a[0] * m[11]) + ny * (m[9] - a[1] * m[11]) + nz * (m[10] - a[2] * m[11])
    if (dot === 0) return
    if (dot * side * (reversed ? -1 : 1) > 0) indices.push(i, k, j)
    else indices.push(i, j, k)
  }
  for (let j = 0; j < rows - 1; j++)
    for (let i = 0; i < cols - 1; i++) {
      const t = i + j * cols,
        a = pixels[t],
        b = pixels[t + 1],
        c = pixels[t + cols],
        d = pixels[t + cols + 1]
      // The shorter surviving diagonal avoids discarding an entire quad
      // when a single sample is missing or on the far side of a silhouette.
      if (length(a, d) < length(b, c)) {
        triangle(a, b, d)
        triangle(a, d, c)
      } else {
        triangle(a, b, c)
        triangle(b, d, c)
      }
    }
  if (!indices.length)
    return {
      definition,
      height: () => undefined,
      sweep: () => undefined,
      sample: () => fail(path + '/depth', 'the frame has no visible triangles to sample'),
    }
  const mesh = meshGeometry(
    { kind: 'mesh', positions: Object.freeze(positions), indices: Object.freeze(indices) },
    path,
  )
  return { ...mesh, definition }
}

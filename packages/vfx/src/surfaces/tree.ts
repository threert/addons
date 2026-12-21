import type { Vec3 } from '../types.ts'
import { clamp } from './geometry.ts'

export function cross(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const x = b[0] - a[0],
    y = b[1] - a[1],
    z = b[2] - a[2],
    u = c[0] - a[0],
    v = c[1] - a[1],
    w = c[2] - a[2]
  return [y * w - z * v, z * u - x * w, x * v - y * u]
}
export interface Intersection {
  face: number
  u: number
  v: number
  w: number
  fraction: number
}
interface Bounds {
  min: number[]
  max: number[]
  start: number
  end: number
  left?: Bounds
  right?: Bounds
}

export function createTree(count: number, p: (index: number) => Vec3, next?: (index: number) => Vec3) {
  const order = new Uint32Array(count)
  let size = 0
  for (let i = 0; i < count; i++) {
    const j = i * 3,
      n = cross(p(j), p(j + 1), p(j + 2))
    // A collapsed face may have area between poses.
    if (next || n[0] || n[1] || n[2]) order[size++] = i
  }
  function build(start: number, end: number): Bounds {
    const min = [Infinity, Infinity, Infinity],
      max = [-Infinity, -Infinity, -Infinity]
    for (let i = start; i < end; i++) {
      const t = 3 * order[i],
        a = p(t),
        b = p(t + 1),
        c = p(t + 2)
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], a[k], b[k], c[k])
        max[k] = Math.max(max[k], a[k], b[k], c[k])
      }
      if (next) {
        const u = next(t),
          v = next(t + 1),
          w = next(t + 2)
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], u[k], v[k], w[k])
          max[k] = Math.max(max[k], u[k], v[k], w[k])
        }
      }
    }
    const node: Bounds = { min, max, start, end }
    if (end - start <= 8) return node
    let axis = 0
    for (let k = 1; k < 3; k++) if (max[k] - min[k] > max[axis] - min[axis]) axis = k
    const split = 1.5 * (max[axis] + min[axis])
    let mid = start
    for (let i = start; i < end; i++) {
      const t = 3 * order[i]
      let center = p(t)[axis] + p(t + 1)[axis] + p(t + 2)[axis]
      if (next) center = (center + next(t)[axis] + next(t + 1)[axis] + next(t + 2)[axis]) * 0.5
      if (center < split) {
        const temp = order[i]
        order[i] = order[mid]
        order[mid++] = temp
      }
    }
    // Keep recursion bounded for coincident faces and heavily skewed meshes.
    if (Math.min(mid - start, end - mid) < (end - start) / 8) mid = Math.floor((start + end) / 2)
    node.left = build(start, mid)
    node.right = build(mid, end)
    return node
  }
  const root = build(0, size)
  function trace(from: Vec3, ray: Vec3, vertical: boolean): Intersection | undefined {
    let axis = 0
    for (let k = 1; k < 3; k++) if (Math.abs(ray[k]) > Math.abs(ray[axis])) axis = k
    const speed = ray[axis]
    if (!speed) return
    const x = (axis + 1) % 3,
      y = (axis + 2) % 3,
      sx = ray[x] / speed,
      sy = ray[y] / speed
    // Allow rounding at a segment endpoint reconstructed from a sampled point.
    const magnitude = Math.max(Math.abs(from[0]), Math.abs(from[1]), Math.abs(from[2]))
    const epsilon = vertical ? 0 : Math.min(1e-7, 16 * Number.EPSILON * (1 + magnitude / Math.abs(speed)))
    let best = vertical ? Infinity : 1,
      face = -1,
      u = 0,
      v = 0,
      w = 0
    function entry(box: Bounds) {
      let a = 0,
        b = best
      for (let k = 0; k < 3; k++) {
        if (ray[k] === 0) {
          if (from[k] < box.min[k] || from[k] > box.max[k]) return Infinity
        } else {
          const lo = (box.min[k] - from[k]) / ray[k],
            hi = (box.max[k] - from[k]) / ray[k]
          a = Math.max(a, Math.min(lo, hi))
          b = Math.min(b, Math.max(lo, hi))
          if (a > b + epsilon) return Infinity
        }
      }
      return a
    }

    function intersect(f: number) {
      // Shear the ray to its dominant axis. Shared edges use the same two
      // projected products in adjacent triangles, avoiding cracks on seams.
      const i = 3 * f,
        a = p(i),
        b = p(i + 1),
        c = p(i + 2)
      const az = a[axis] - from[axis],
        bz = b[axis] - from[axis],
        cz = c[axis] - from[axis]
      const ax = a[x] - from[x] - sx * az,
        ay = a[y] - from[y] - sy * az
      const bx = b[x] - from[x] - sx * bz,
        by = b[y] - from[y] - sy * bz
      const cx = c[x] - from[x] - sx * cz,
        cy = c[y] - from[y] - sy * cz
      const au = bx * cy - by * cx,
        bv = cx * ay - cy * ax,
        cw = ax * by - ay * bx
      if ((au < 0 || bv < 0 || cw < 0) && (au > 0 || bv > 0 || cw > 0)) return
      const det = au + bv + cw
      if (!det) return
      let t = (az * au + bz * bv + cz * cw) / det / speed
      if (!vertical) {
        if (t < -epsilon || t > 1 + epsilon) return
        t = Math.abs(t) <= epsilon ? 0 : Math.abs(1 - t) <= epsilon ? 1 : t
      }
      if (t < 0 || t > best || (t === best && face >= 0 && f >= face)) return
      if (!vertical && t === 0 && det * speed > 0) return
      face = f
      best = t
      u = au / det
      v = bv / det
      w = cw / det
    }
    function visit(node: Bounds) {
      const left = node.left,
        right = node.right
      if (left && right) {
        const a = entry(left),
          b = entry(right)
        if (a <= b) {
          if (a !== Infinity) visit(left)
          if (b !== Infinity && b <= best) visit(right)
        } else {
          if (b !== Infinity) visit(right)
          if (a !== Infinity && a <= best) visit(left)
        }
      } else for (let i = node.start; i < node.end; i++) intersect(order[i])
    }
    if (entry(root) !== Infinity) visit(root)
    if (face >= 0) return { face, u, v, w, fraction: clamp(best) }
  }
  /** A linearly interpolated face stays in the union bounds of both endpoint poses. */
  function candidates(from: Vec3, to: Vec3, test: (face: number) => void) {
    function visit(node: Bounds) {
      let near = 0,
        far = 1
      for (let k = 0; k < 3; k++) {
        const d = to[k] - from[k]
        if (d === 0) {
          if (from[k] < node.min[k] || from[k] > node.max[k]) return
        } else {
          const a = (node.min[k] - from[k]) / d,
            b = (node.max[k] - from[k]) / d
          near = Math.max(near, Math.min(a, b))
          far = Math.min(far, Math.max(a, b))
          if (near > far + 1e-12) return
        }
      }
      if (node.left && node.right) {
        visit(node.left)
        visit(node.right)
      } else for (let i = node.start; i < node.end; i++) test(order[i])
    }
    visit(root)
  }
  return { trace, candidates, top: root.max[1] }
}

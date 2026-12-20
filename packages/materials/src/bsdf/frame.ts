import {
  hasBsdfFrame,
  type BsdfFrame,
  type BsdfLocalFrame,
  type BsdfRGB as V,
  type BsdfUV,
  type BsdfUVTransform,
} from './plan.ts'
import type { BsdfScalarReader } from './controls.ts'

type Frame = BsdfLocalFrame<V, number>
export type Tangent = readonly [number, number, number, number]
export const zAxis: V = [0, 0, 1]
export const xAxis: V = [1, 0, 0]
export const rgb = (f: (i: number) => number): V => [f(0), f(1), f(2)]
export const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: V, b: V): V => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
export const clamp = (v: number, min = 0, max = 1) => Math.min(max, Math.max(min, v))
function unit(v: V, fallback: V): V {
  const l = Math.hypot(...v)
  return l >= 1e-6 ? rgb(i => v[i] / l) : fallback
}

/** Orthonormal fallback for a unit normal, including the south pole. */
export function orthogonal([x, y, z]: V): V {
  const sign = z < 0 ? -1 : 1
  const a = -1 / (sign + z)
  return [1 + sign * x * x * a, sign * x * y * a, -sign * x]
}
function project(t: V, n: V) {
  const d = dot(t, n)
  return unit(
    rgb(i => t[i] - n[i] * d),
    orthogonal(n),
  )
}
function axes(normal: V, tangent?: Tangent) {
  const t = tangent ? project([tangent[0], tangent[1], tangent[2]], normal) : orthogonal(normal)
  const b = cross(normal, t)
  const hand = tangent?.[3] === -1 ? -1 : 1
  return { t, b, hand }
}
export function bsdfBasis(normal: V, tangent?: Tangent) {
  const { t, b, hand } = axes(normal, tangent)
  return (v: V): V => [dot(v, t), dot(v, b) * hand, dot(v, normal)]
}

export function bsdfDirection(v: V, normal: V, tangent?: Tangent) {
  const { t, b, hand } = axes(normal, tangent)
  return rgb(i => t[i] * v[0] + b[i] * v[1] * hand + normal[i] * v[2])
}

export function mapUV([x, y]: BsdfUV, uv?: BsdfUVTransform): BsdfUV {
  if (!uv) return [x, y]
  const [sx, sy] = uv.scale ?? [1, 1],
    [dx, dy] = uv.offset ?? [0, 0]
  const c = Math.cos(uv.rotation ?? 0),
    s = Math.sin(uv.rotation ?? 0)
  return [x * sx * c - y * sy * s + dx, x * sx * s + y * sy * c + dy]
}

/** Rotate from map axes back into host UV space. Tiling frequency does not
 * change map strength. Mirrored axes reverse the corresponding component. */
export function mapAxes(uv?: BsdfUVTransform) {
  const [sx, sy] = uv?.scale ?? [1, 1]
  const c = Math.cos(uv?.rotation ?? 0),
    s = Math.sin(uv?.rotation ?? 0)
  return [Math.sign(sx) * c, Math.sign(sx) * s, -Math.sign(sy) * s, Math.sign(sy) * c] as const
}
function decode(texel: readonly number[], uv?: BsdfUVTransform): BsdfUV {
  const x = 2 * clamp(texel[0]) - 1,
    y = 2 * clamp(texel[1]) - 1
  const [a, b, c, d] = mapAxes(uv)
  return [x * a + y * b, x * c + y * d]
}

/** Static tangent-plane basis for reorienting a normal map. */
export function detailBasis(f: BsdfFrame) {
  const n = f.normal ? unit(f.normal, zAxis) : zAxis
  const t = orthogonal(n)
  return { n, t, b: cross(n, t) }
}

export function localFrame(
  f: BsdfFrame,
  scalar: BsdfScalarReader<number>,
  read: (key: string, uv?: BsdfUVTransform) => readonly number[],
): { frame?: Frame } {
  if (!hasBsdfFrame(f)) return {}
  const { n, t, b } = detailBasis(f)
  let normal = n
  if (f.normalMap) {
    const map = f.normalMap,
      texel = read(map.texture, map.uv)
    const [x, y] = decode(texel, map.uv)
    const z =
      map.encoding === 'rg' ? Math.sqrt(Math.max(0, 1 - x * x - y * y)) : Math.max(0, 2 * clamp(texel[2]) - 1)
    const scale = scalar(map.scale ?? 1, 'normalScale')
    const local = rgb(i => (t[i] * x + b[i] * y) * scale + n[i] * z)
    normal = unit([local[0], local[1], Math.max(0, local[2])], n)
  }
  const a = project(unit(f.tangent ?? xAxis, xAxis), normal),
    side = cross(normal, a)
  let anisotropy = scalar(f.anisotropy ?? 0),
    angle = scalar(f.rotation ?? 0, 'rotation')
  if (f.tangentMap) {
    const map = f.tangentMap,
      texel = read(map.texture, map.uv)
    const [x, y] = decode(texel, map.uv)
    if (Math.hypot(x, y) >= 1e-6) angle += Math.atan2(y, x)
    if (map.strengthChannel) anisotropy *= clamp(texel[map.strengthChannel === 'b' ? 2 : 3])
  }
  const tangent = rgb(i => a[i] * Math.cos(angle) + side[i] * Math.sin(angle))
  return { frame: { normal, tangent, anisotropy } }
}

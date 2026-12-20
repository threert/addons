import type { MaterialBinding, MaterialProgramSpec } from './material-types.ts'
export type { MaterialBinding, MaterialProgramSpec } from './material-types.ts'
import type { OutputTransform } from './renderers/index.ts'
import type { TrailProfile } from './trail.ts'
import type { Motion } from './motion.ts'

export type RGB = [number, number, number]
export type RGBA = [number, number, number, number]
export type Span = number | [number, number]
export type Key =
  [time: number, value: number] | [time: number, value: number, inSlope: number, outSlope: number]
export type Curve = Key[]

export type Shape =
  | { kind: 'sprite' }
  | ({ kind: 'trail' } & TrailProfile)
  | { kind: 'stretched'; length: number; speed: number }
  | { kind: 'mesh'; mesh: string }
/** Within one compatible draw, far/high first unless ordered ascending. */
export type ParticleSort =
  | { readonly by: 'depth' | 'distance'; readonly order?: 'ascending' | 'descending' }
  | { readonly by: 'attribute'; readonly attribute: string; readonly order?: 'ascending' | 'descending' }
/** Choose one named mesh output per admitted particle on the resident GPU path.
 * Attribute values are floored and clamped to [0, outputs.length - 1].
 * LOD thresholds descend in projected diameters relative to viewport height.
 * The shared local radius is scaled by particle size and emitter transform. */
export type MeshSelection =
  | { by: 'attribute'; attribute: string; outputs: string[] }
  | { by: 'projectedSize'; radius: number; thresholds: number[]; outputs: string[] }
export interface Output extends OutputTransform {
  sort?: ParticleSort
  shape: Shape
  material: string
  bindings?: Record<string, MaterialBinding>
  atlas?: { columns: number; rows: number; frame: 'random' | number }
  opacity?: Curve
  size?: Curve | { x: Curve; y: Curve; z: Curve }
}
export interface EmitterProfile {
  importance?: 'primary' | 'detail'
  lifetime: Span
  startSize: Span | { x: Span; y: Span; z: Span }
  startColorSpace?: 'linear' | 'srgb'
  startColor: RGBA | { from: RGBA; to: RGBA }
  space: 'local' | 'world'
  motion: Motion
  output: Output
  outputs?: Record<string, Output>
  meshSelection?: MeshSelection
}
export interface Resources {
  effects?: ReadonlyMap<string, unknown>
  materials: ReadonlyMap<string, MaterialProgramSpec>
  meshes: ReadonlySet<string>
  fields?: readonly { id: string; type: 'float' | 'vec3' }[]
}

export function evaluate(keys: readonly Key[], t: number): number {
  if (t <= keys[0][0]) return keys[0][1]
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1],
      b = keys[i]
    if (t > b[0]) continue
    const width = b[0] - a[0],
      s = (t - a[0]) / width,
      d = b[1] - a[1]
    if (a.length === 2) return a[1] + s * d
    const m = a[3] * width,
      n = (b[2] ?? 0) * width
    return a[1] + s * (m + s * (3 * d - 2 * m - n + s * (m + n - 2 * d)))
  }
  return keys[keys.length - 1][1]
}
export const large = (s: Span) => (typeof s === 'number' ? s : s[1])
export const between = (s: Span, r: number) => (typeof s === 'number' ? s : s[0] + (s[1] - s[0]) * r)
export const xSize = (e: EmitterProfile) => {
  const v = e.output.size
  return !v ? undefined : Array.isArray(v) ? v : v.x
}
export function seedOf(label: string): number {
  let r = 2166136261
  for (let i = 0; i < label.length; i++) r = Math.imul(r ^ label.charCodeAt(i), 16777619)
  return r >>> 0
}
export function mix(seed: number, idx: number): number {
  let s = (seed ^ Math.imul(idx + 1, 0x9e3779b1)) >>> 0
  s = Math.imul(s ^ (s >>> 16), 0x7feb352d)
  s = Math.imul(s ^ (s >>> 15), 0x846ca68b)
  return (s ^ (s >>> 16)) >>> 0
}
// Each semantic has a fixed stream. Removing an atlas never changes launch speed.
export function initial(e: EmitterProfile, seed: number) {
  const random = (n: number) => mix(seed, n) / 4294967296
  const a = e.startSize
  const d = typeof a === 'object' && !Array.isArray(a)
  const x = between(d ? a.x : a, random(1))
  const size: RGB = d ? [x, between(a.y, random(2)), between(a.z, random(3))] : [x, x, x]
  const c = e.startColor,
    t = random(4)
  const color: RGBA = Array.isArray(c) ? [...c] : (c.from.map((v, i) => v + (c.to[i] - v) * t) as RGBA)
  const atlas = e.output.atlas
  const frame =
    atlas?.frame === 'random' ? Math.floor(random(5) * atlas.columns * atlas.rows) : (atlas?.frame ?? 0)
  return { life: between(e.lifetime, random(0)), size, color, frame, seed: mix(seed, 6) }
}
export function appearance(o: Output, age: number) {
  const t = Math.max(0, Math.min(1, age))
  const s = o.size
  const size: RGB = !s
    ? [1, 1, 1]
    : Array.isArray(s)
      ? [evaluate(s, t), evaluate(s, t), evaluate(s, t)]
      : [evaluate(s.x, t), evaluate(s.y, t), evaluate(s.z, t)]
  const opacity = o.opacity ? evaluate(o.opacity, t) : 1
  return { size, opacity }
}

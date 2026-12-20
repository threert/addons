/** Independent CPU oracles for the numeric checks. Input literals here are
 * assumed valid. The shader's automatic stripe width must be provided explicitly. */
import {
  functionCatalog,
  type Coordinate2,
  type Triple,
  type FunctionName,
  type Literal,
  type FunctionType,
} from './catalog.ts'

type Params<K extends FunctionName> = (typeof functionCatalog)[K]['parameters']
type Options<K extends FunctionName> = {
  [P in keyof Params<K>]?: Params<K>[P] extends { type: infer T extends FunctionType } ? Literal<T> : never
}
const fract = (x: number) => x - Math.floor(x)
const clamp = (x: number) => Math.min(1, Math.max(0, x))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
function fade(x: number) {
  const t = clamp(x)
  return t * t * (3 - 2 * t)
}

// Match the integer operations of Three's built-in TSL hash.
function lattice(x: number, y: number, seed: number) {
  const u = (Math.imul(x, 1597334677) + Math.imul(y, 3812015801)) ^ seed
  const state = (Math.imul(u, 747796405) + 2891336453) >>> 0
  const word = Math.imul((state >>> ((state >>> 28) + 4)) ^ state, 277803737)
  return (((word >>> 22) ^ word) >>> 0) / 4294967296
}
export function valueNoise2D(uv: Coordinate2, { scale = 1, seed = 0 }: Options<'valueNoise2D'> = {}) {
  const x = uv[0] * scale,
    y = uv[1] * scale
  const i = Math.floor(x),
    j = Math.floor(y)
  const row = (k: number) => mix(lattice(i, k, seed), lattice(i + 1, k, seed), fade(x - i))
  return mix(row(j), row(j + 1), fade(y - j))
}

const colors = functionCatalog.heatRamp.parameters
export function heatRamp(
  heat: number,
  {
    cold = colors.cold.default,
    warm = colors.warm.default,
    hot = colors.hot.default,
    pivot = 0.5,
  }: Options<'heatRamp'> = {},
): Triple {
  const t = clamp(heat)
  const rgb = (channel: number) =>
    t <= pivot
      ? mix(cold[channel], warm[channel], t / pivot)
      : mix(warm[channel], hot[channel], (t - pivot) / (1 - pivot))
  return [rgb(0), rgb(1), rgb(2)]
}

export function polarUV(
  uv: Coordinate2,
  { center = [0.5, 0.5], rotation = 0 }: Options<'polarUV'> = {},
): Coordinate2 {
  const x = uv[0] - center[0],
    y = uv[1] - center[1]
  const r = Math.hypot(x, y)
  return [fract(rotation + (r ? Math.atan2(y, x) / (2 * Math.PI) : 0)), r]
}

export function swirlUV(
  uv: Coordinate2,
  { center = [0.5, 0.5], radius = 0.5, turns = 0.25 }: Options<'swirlUV'> = {},
): Coordinate2 {
  const [angle, r] = polarUV(uv, { center })
  if (r >= radius) return uv
  const a = 2 * Math.PI * (angle + turns * fade(1 - r / radius))
  return [center[0] + r * Math.cos(a), center[1] + r * Math.sin(a)]
}

export function flowUV(
  uv: Coordinate2,
  { time = 0, velocity = [0, 0], warp = [0, 0], strength = 1 }: Options<'flowUV'> = {},
): Coordinate2 {
  const shift = (i: number) => uv[i] - velocity[i] * time + warp[i] * strength
  return [shift(0), shift(1)]
}

export function dissolveEdge(
  field: number,
  { progress = 0.5, width = 0.08, softness = 0.01 }: Options<'dissolveEdge'> = {},
): Coordinate2 {
  if (progress <= 0) return [1, 0]
  if (progress >= 1) return [0, 0]
  const d = clamp(field) - mix(-softness, 1 + softness, progress)
  const coverage = (x: number) => (softness > 0 ? fade((x + softness) / (2 * softness)) : Number(x >= 0))
  const body = coverage(d)
  const edge = width === 0 ? 0 : (body - coverage(d - width)) * fade(progress / (width + softness))
  return [body, edge]
}

export function fresnelMask(normal: Triple, view: Triple, { power = 3 }: Options<'fresnelMask'> = {}) {
  const product = Math.hypot(...normal) * Math.hypot(...view)
  if (product === 0) return 0
  const dot = normal.reduce((sum, n, i) => sum + n * view[i], 0)
  return (1 - clamp(Math.abs(dot / product))) ** power
}

export function ribbonMask(
  [u, v]: Coordinate2,
  { start = 0, end = 1, feather = 0.08, width = 1, softness = 0.12 }: Options<'ribbonMask'> = {},
) {
  function interval(x: number, lo: number, hi: number, amount: number) {
    if (lo >= hi || x < lo || x > hi) return 0
    return amount > 0 ? fade(Math.min(x - lo, hi - x) / Math.min(amount, (hi - lo) / 2)) : 1
  }
  return interval(u, start, end, feather) * interval(v, 0.5 - width / 2, 0.5 + width / 2, softness)
}

export function stripeMask(
  phase: number,
  { duty = 0.5, footprint }: Options<'stripeMask'> & { footprint: number },
) {
  if (footprint === 0) return Number(fract(phase) < duty)
  const integral = (x: number) => Math.floor(x) * duty + Math.min(fract(x), duty)
  return clamp((integral(phase + footprint / 2) - integral(phase - footprint / 2)) / footprint)
}

const detail = functionCatalog.detailVisibility.parameters
export function detailVisibility(
  _coord: number,
  {
    start = detail.start.default,
    end = detail.end.default,
    footprint,
  }: Options<'detailVisibility'> & { footprint: number },
) {
  const lo = Math.max(0, start)
  return 1 - fade((Math.max(0, footprint) - lo) / Math.max(end - lo, 1e-7))
}

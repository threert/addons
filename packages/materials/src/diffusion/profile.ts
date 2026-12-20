import { MaterialError, plain, pointer, type Vector3Value } from '../parameters.ts'

export const diffusionFormat = 'threert.diffusion/1'
export interface DiffusionProfile {
  readonly format: typeof diffusionFormat
  readonly distanceMm: Vector3Value
  readonly millimetersPerUnit: number
  readonly strength: number
  readonly samples: number
  readonly depthFalloffMm: number
  readonly normalThreshold: number
}
export type DiffusionSettings = Partial<DiffusionProfile>
export type DiffusionDefinition = DiffusionSettings & { readonly format: typeof diffusionFormat }
const defaults: DiffusionProfile = {
  format: diffusionFormat,
  distanceMm: [1.25, 0.47, 0.24],
  millimetersPerUnit: 1000,
  strength: 0.72,
  samples: 49,
  depthFalloffMm: 4,
  normalThreshold: 0.35,
}
export function invalid(path: string, value: unknown, expected: unknown): never {
  throw new MaterialError(
    'INVALID_DIFFUSION',
    path,
    value,
    expected,
    'Check the subsurface diffusion parameters and scene inputs.',
  )
}
export function numeric(v: unknown, path: string, min: number, max: number, integer = false) {
  if (typeof v !== 'number' || !(v >= min && v <= max) || (integer && !Number.isSafeInteger(v))) {
    invalid(path, v, { type: integer ? 'integer' : 'float', min, max })
  }
  return v
}
export function properties(value: unknown, keys: readonly string[]) {
  if (!plain(value)) invalid('', value, 'plain parameter object')
  for (const key of Reflect.ownKeys(value)) {
    const d = Object.getOwnPropertyDescriptor(value, key)
    if (
      !d?.enumerable ||
      !('value' in d) ||
      d.value === undefined ||
      typeof key !== 'string' ||
      !keys.includes(key)
    ) {
      invalid('/' + pointer(String(key)), String(key), keys)
    }
  }
}

export function resolveDiffusion(
  settings: DiffusionSettings = {},
  previous: DiffusionProfile = defaults,
): DiffusionProfile {
  properties(settings, Object.keys(defaults))
  const p = { ...previous, ...settings }
  if (p.format !== diffusionFormat) invalid('/format', p.format, diffusionFormat)
  const d = p.distanceMm
  if (!Array.isArray(d) || d.length !== 3) invalid('/distanceMm', d, 'three diffusion lengths in mm')
  const mm = (i: number) =>
    numeric(Object.getOwnPropertyDescriptor(d, String(i))?.value, '/distanceMm/' + i, 0.01, 300)
  return Object.freeze({
    format: diffusionFormat,
    distanceMm: Object.freeze([mm(0), mm(1), mm(2)] as const),
    millimetersPerUnit: numeric(p.millimetersPerUnit, '/millimetersPerUnit', 0.01, 1e6),
    strength: numeric(p.strength, '/strength', 0, 1),
    samples: numeric(p.samples, '/samples', 9, 129, true),
    depthFalloffMm: numeric(p.depthFalloffMm, '/depthFalloffMm', 0.01, 1000),
    normalThreshold: numeric(p.normalThreshold, '/normalThreshold', -1, 0.99),
  })
}

export type DiffusionTap = readonly [xMm: number, yMm: number, red: number, green: number, blue: number]

// Integrated radial survival probability of a normalized Burley profile.
// 2πrR(r,d) = (exp(-r/d)+exp(-r/(3d)))/(4d).
function tail(r: number, d: number) {
  return 0.25 * Math.exp(-r / d) + 0.75 * Math.exp(-r / (3 * d))
}

function moment(r: number, d: number) {
  if (r === Infinity) return 0
  return 0.25 * (r + d) * Math.exp(-r / d) + 0.75 * (r + 3 * d) * Math.exp(-r / (3 * d))
}

/** Integrate each RGB annulus exactly, placing its paired quadrature points
 * at the mean radius of the RGB mixture. The central disc includes r=0
 * without evaluating the 1/r singularity. Weights sum to one per channel. */
export function diffusionKernel(settings: DiffusionSettings = {}): readonly DiffusionTap[] {
  const { distanceMm: d, samples } = resolveDiffusion(settings)
  const pairs = Math.floor((samples - 1) * 0.5),
    count = 2 * pairs + 1
  function radius(probability: number) {
    if (probability >= 1) return Infinity
    let low = 0,
      high = Math.max(...d) * 60
    for (let j = 0; j < 48; j++) {
      const mid = (low + high) * 0.5
      const mass = 1 - (tail(mid, d[0]) + tail(mid, d[1]) + tail(mid, d[2])) / 3
      if (mass < probability) low = mid
      else high = mid
    }
    return (low + high) * 0.5
  }
  const taps: DiffusionTap[] = []
  let inner = radius(1 / count)
  taps.push(Object.freeze([0, 0, 1 - tail(inner, d[0]), 1 - tail(inner, d[1]), 1 - tail(inner, d[2])]))
  for (let i = 0; i < pairs; i++) {
    const outer = radius((2 * i + 3) / count)
    // The mixture has mass 2/count in each ring. The final ring extends
    // to infinity, where a midpoint radius would truncate long-wavelength transport.
    const r = (d.reduce((sum, length) => sum + moment(inner, length) - moment(outer, length), 0) * count) / 6
    const angle = Math.PI * ((Math.sqrt(5) - 1) * 0.5 * i + 0.137)
    const x = r * Math.cos(angle),
      y = r * Math.sin(angle)
    const weight = (channel: number) => (tail(inner, d[channel]) - tail(outer, d[channel])) * 0.5
    const red = weight(0),
      green = weight(1),
      blue = weight(2)
    taps.push(Object.freeze([x, y, red, green, blue]), Object.freeze([-x, -y, red, green, blue]))
    inner = outer
  }
  return Object.freeze(taps)
}

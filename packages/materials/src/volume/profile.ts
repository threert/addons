import { MaterialError, plain, pointer, type Vector3Value } from '../parameters.ts'

export type VolumeVector = Vector3Value
export interface VolumeBounds {
  readonly min: VolumeVector
  readonly max: VolumeVector
}

export const volumeFormat = 'threert.volume/1'
export interface VolumeValues {
  readonly steps: number
  readonly shadowSteps: number
  readonly densityScale: number
  readonly extinction: number
  readonly albedo: VolumeVector
  readonly emission: VolumeVector
  readonly flame: VolumeVector
  readonly hot: VolumeVector
  readonly temperatureScale: number
  readonly ambient: VolumeVector
  /** World direction from a sample toward the light. */
  readonly lightDirection: VolumeVector
  readonly lightColor: VolumeVector
  readonly anisotropy: number
}
export type VolumeDefinition = { readonly format: typeof volumeFormat } & Partial<VolumeValues>
export type VolumeSettings = Partial<VolumeDefinition>
export type VolumeProfile = Readonly<VolumeDefinition & VolumeValues>

function invalid(path: string, value: unknown, expected: unknown): never {
  throw new MaterialError(
    'INVALID_VOLUME',
    path,
    value,
    expected,
    'Check the volume parameters, world-space bounds and field sampling conventions.',
  )
}
function finite(value: unknown, path: string, min: number, max: number, integer = false): number {
  if (typeof value !== 'number' || !(value >= min && value <= max) || (integer && !Number.isInteger(value))) {
    invalid(path, value, { type: integer ? 'integer' : 'float', min, max })
  }
  return value
}
function vector(value: unknown, path: string, min = 0, max = 65504): VolumeVector {
  if (!Array.isArray(value) || value.length !== 3) invalid(path, value, 'vec3')
  const at = (i: number) =>
    finite(Object.getOwnPropertyDescriptor(value, String(i))?.value, path + '/' + i, min, max)
  return Object.freeze([at(0), at(1), at(2)] as const)
}

/** Validate after f32 conversion so a translated sub-ULP box is rejected. */
export function volumeBounds(value: VolumeBounds): VolumeBounds {
  const min = vector(value?.min, '/min', -1e12, 1e12),
    max = vector(value?.max, '/max', -1e12, 1e12)
  for (let i = 0; i < 3; i++) {
    if (!(Math.fround(max[i]) - Math.fround(min[i]) >= 1e-7))
      invalid('/max/' + i, max[i], 'greater than min by at least 1e-7 m in f32')
  }
  return Object.freeze({ min, max })
}

const defaults: VolumeValues = {
  steps: 48,
  shadowSteps: 0,
  densityScale: 1,
  extinction: 1.2,
  albedo: [0.68, 0.72, 0.78],
  emission: [0, 0, 0],
  flame: [1.4, 0.085, 0.008],
  hot: [3.4, 1.82, 0.38],
  temperatureScale: 1,
  ambient: [0.16, 0.18, 0.22],
  lightDirection: [0.38, 0.85, 0.42],
  lightColor: [4.2, 3.9, 3.5],
  anisotropy: 0.2,
}

/** Validate a partial update before changing any live uniforms. A full snapshot is JSON-safe. */
export function resolveVolume(input: VolumeSettings = {}, base: VolumeValues = defaults): VolumeProfile {
  if (!plain(input)) invalid('', input, 'plain volume settings object')
  for (const key of Reflect.ownKeys(input)) {
    const item = Object.getOwnPropertyDescriptor(input, key)
    if (
      typeof key !== 'string' ||
      !item?.enumerable ||
      !('value' in item) ||
      item.value === undefined ||
      (key !== 'format' && !Object.hasOwn(defaults, key))
    ) {
      invalid('/' + pointer(String(key)), String(key), 'declared volume data property')
    }
  }
  if (Object.hasOwn(input, 'format') && input.format !== volumeFormat)
    invalid('/format', input.format, volumeFormat)
  const p = { ...base, ...input }
  const lightDirection = vector(p.lightDirection, '/lightDirection', -1e6, 1e6)
  if (Math.hypot(...lightDirection) < 1e-6) invalid('/lightDirection', lightDirection, 'length >= 1e-6')
  return Object.freeze({
    format: volumeFormat,
    steps: finite(p.steps, '/steps', 1, 512, true),
    shadowSteps: finite(p.shadowSteps, '/shadowSteps', 0, 32, true),
    densityScale: finite(p.densityScale, '/densityScale', 0, 1e4),
    extinction: finite(p.extinction, '/extinction', 0, 1e4),
    albedo: vector(p.albedo, '/albedo', 0, 1),
    emission: vector(p.emission, '/emission'),
    flame: vector(p.flame, '/flame'),
    hot: vector(p.hot, '/hot'),
    temperatureScale: finite(p.temperatureScale, '/temperatureScale', 0, 1e4),
    ambient: vector(p.ambient, '/ambient'),
    lightDirection,
    lightColor: vector(p.lightColor, '/lightColor'),
    anisotropy: finite(p.anisotropy, '/anisotropy', -0.95, 0.95),
  })
}

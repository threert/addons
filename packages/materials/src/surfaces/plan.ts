import { MaterialError, plain, pointer } from '../parameters.ts'
import { volumeBounds, type VolumeBounds, type VolumeVector } from '../volume/profile.ts'

export interface IsoSurfaceGrid extends VolumeBounds {
  /** Number of sample centers along each axis. */
  readonly resolution?: VolumeVector
}
export type IsoSurfaceChannel = 'density' | 'temperature' | 'emission' | 'solid' | 'distance'
export interface IsoSurfaceSettings {
  /** Overrides the source resolution. Defaults to 32 samples per axis when absent. */
  readonly resolution?: VolumeVector
  /** Fluid channels are attenuated by the unoccupied fraction. Distance uses raw R. */
  readonly channel?: IsoSurfaceChannel
  /** Interior is strictly above this value, or below for signed distance. */
  readonly level?: number
  /** Close the field at box faces or extend open contours to the boundary. */
  readonly boundary?: 'closed' | 'open'
  /** Cap on the six persistent data buffers, in bytes. */
  readonly maxBytes?: number
}

export interface IsoSurfacePlan extends Required<IsoSurfaceSettings>, VolumeBounds {
  readonly spacing: VolumeVector
  readonly samples: number
  readonly cells: number
  readonly maxIndices: number
  readonly storageBytes: number
  readonly largestBufferBytes: number
}

function invalid(path: string, value: unknown, expected: unknown): never {
  throw new MaterialError(
    'INVALID_ISOSURFACE',
    path,
    value,
    expected,
    'Check the sample lattice, field channel and index buffer budget.',
  )
}

export function checkedLevel(value: number) {
  if (typeof value !== 'number' || !(Math.abs(value) <= 1e12))
    invalid('/level', value, 'finite number in [-1e12, 1e12]')
  return Math.fround(value)
}

function resolution(value: VolumeVector) {
  if (!Array.isArray(value) || value.length !== 3) invalid('/resolution', value, 'three dimensions')
  function axis(i: number): number {
    const n = Object.getOwnPropertyDescriptor(value, i)?.value
    if (!Number.isInteger(n) || n < 2 || n > 512) invalid('/resolution/' + i, n, 'integer in [2, 512]')
    return n
  }
  return Object.freeze([axis(0), axis(1), axis(2)] as const)
}

const keys = ['resolution', 'level', 'channel', 'boundary', 'maxBytes']
const channels = ['density', 'temperature', 'emission', 'solid', 'distance']
const MiB = 1024 * 1024

function validateSettings(settings: unknown) {
  if (!plain(settings)) invalid('', settings, 'plain settings object')
  for (const key of Reflect.ownKeys(settings)) {
    const prop = Object.getOwnPropertyDescriptor(settings, key)
    if (typeof key !== 'string' || !keys.includes(key) || !prop?.enumerable || prop.value == null)
      invalid('/' + pointer(String(key)), String(key), 'defined settings data property')
  }
}

/** One dual vertex slot per cell. A lattice edge has four incident cells and
 * produces at most six indices, even for alternating signs at every sample. */
export function planIsoSurface(grid: IsoSurfaceGrid, settings: IsoSurfaceSettings = {}): IsoSurfacePlan {
  const bounds = volumeBounds(grid)
  validateSettings(settings)
  const channel = settings.channel ?? 'density'
  if (!channels.includes(channel)) invalid('/channel', channel, channels)
  const level = checkedLevel(settings.level ?? (channel === 'distance' ? 0 : 0.5))
  const boundary = settings.boundary ?? 'closed'
  if (boundary !== 'closed' && boundary !== 'open') invalid('/boundary', boundary, 'closed or open')
  const size = resolution(settings.resolution ?? grid.resolution ?? [32, 32, 32])
  function step(i: number) {
    const low = Math.fround(bounds.min[i]),
      high = Math.fround(bounds.max[i])
    const d = Math.fround((high - low) / size[i])
    if (!(Math.fround(low + d / 2) > low && Math.fround(high - d / 2) < high))
      invalid('/resolution/' + i, size[i], 'sample centers distinguishable from their bounds in float32')
    return d
  }
  const spacing = Object.freeze([step(0), step(1), step(2)] as const)
  const [x, y, z] = size
  const samples = x * y * z
  // A single layer of virtual neighbors extends the dual mesh to the box walls.
  const cells = (x + 1) * (y + 1) * (z + 1)
  const maxIndices = 6 * ((x + 1) * y * z + x * (y + 1) * z + x * y * (z + 1))
  const maxBytes = settings.maxBytes ?? 256 * MiB
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 512 * MiB)
    invalid('/maxBytes', maxBytes, 'integer in [1, 536870912]')
  // Cell-centered RGBA samples, aligned position/normal/field, u32 indices and drawIndexedIndirect.
  const storageBytes = 16 * samples + 48 * cells + 4 * maxIndices + 20
  if (storageBytes > maxBytes) invalid('/maxBytes', maxBytes, { required: storageBytes })
  return Object.freeze({
    ...bounds,
    resolution: size,
    spacing,
    samples,
    cells,
    maxIndices,
    storageBytes,
    largestBufferBytes: Math.max(16 * cells, 4 * maxIndices),
    maxBytes,
    channel,
    boundary,
    level,
  })
}

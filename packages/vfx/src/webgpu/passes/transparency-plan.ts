import { check } from '../../error.ts'
import { record } from '../../source.ts'

export type TransparencyMode = 'sorted' | 'weighted'
export type TransparencyFallbackReason = 'budget' | 'material'
export interface TransparencyOptions {
  /** The native Three queue is the default. */
  readonly mode?: TransparencyMode
  /** Additional logical texture bytes. Excludes backend padding and the base pipeline. */
  readonly maxBytes?: number
  /** What to do when the attachments do not fit or a material cannot be derived. */
  readonly fallback?: 'sorted' | 'error'
  /** Eye-space distance where the depth part of the weight falls to one quarter. */
  readonly depthScale?: number
}

const path = '/scenePipeline/transparency'
const bytesPerPixel = 8 + 2 + 4 // RGBA16F sum, R16F optical thickness, Depth32F
export function checkTransparencyMode(mode: unknown, at: string): asserts mode is TransparencyMode {
  check(mode === 'weighted' || mode === 'sorted', at, 'expected weighted or sorted')
}

export function transparencySettings(options: TransparencyOptions = {}) {
  record(options as unknown, path, ['mode', 'fallback', 'maxBytes', 'depthScale'])
  const { mode = 'sorted', maxBytes = 128 * 1024 * 1024, fallback = 'sorted', depthScale = 1 } = options
  checkTransparencyMode(mode, path + '/mode')
  check(fallback === 'sorted' || fallback === 'error', path + '/fallback', 'expected sorted or error')
  check(
    Number.isSafeInteger(maxBytes) && maxBytes >= 0,
    path + '/maxBytes',
    'expected a non-negative integer',
  )
  check(
    typeof depthScale === 'number' &&
      Number.isFinite(Math.fround(depthScale)) &&
      Math.fround(depthScale) >= 2 ** -126,
    path + '/depthScale',
    'expected a positive finite shader distance',
  )
  return Object.freeze({ mode, maxBytes, fallback, depthScale })
}

/** Pure estimate for the two auxiliary fullscreen draws and one gather.
 * A frame without eligible surfaces does not have to allocate the targets. */
export function planTransparency(width: number, height: number, options: TransparencyOptions = {}) {
  const settings = transparencySettings(options)
  for (const [key, value] of [
    ['width', width],
    ['height', height],
  ] as const)
    check(Number.isSafeInteger(value) && value >= 1, path + '/' + key, 'expected a positive integer')
  const requested = settings.mode
  const requiredBytes = requested === 'weighted' ? width * height * bytesPerPixel : 0
  check(Number.isSafeInteger(requiredBytes), path, 'unsafe render target byte count')
  const over = requiredBytes > settings.maxBytes
  check(
    !over || settings.fallback === 'sorted',
    path + '/maxBytes',
    'weighted transparency requires ' + requiredBytes + ' bytes',
  )
  const mode: TransparencyMode = over ? 'sorted' : requested
  return Object.freeze({
    ...settings,
    width,
    height,
    requested,
    mode,
    reason: over ? ('budget' as const) : undefined,
    requiredBytes,
    bytesPerPixel,
    bytes: over ? 0 : requiredBytes,
    fullscreenDraws: mode === 'weighted' ? 2 : 0,
  })
}
export type TransparencyPlan = ReturnType<typeof planTransparency>

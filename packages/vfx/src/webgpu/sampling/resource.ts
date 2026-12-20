import type * as T from 'three/webgpu'
import { check } from '../../error.ts'
import { record } from '../../source.ts'
import { nativeBackend } from '../backend.ts'
import type { GpuSdfSurface, GpuSkinSurface } from './types.ts'

export type Target = GPUDevice | T.WebGPURenderer
export type Sampler = GpuSkinSurface | GpuSdfSurface
export const samplers = new WeakSet<Sampler>()

export function live(value: Sampler, at: string, device?: GPUDevice) {
  check(samplers.has(value) && !value.disposed, at, 'expected a live device surface')
  if (device) check(value.device === device, at, 'surface belongs to another GPU device')
}
export async function deviceOf(target: Target) {
  check(target && typeof target === 'object', '/device', 'expected a GPUDevice or a WebGPURenderer')
  if ('backend' in target && !target.initialized) await target.init()
  const device = 'backend' in target ? nativeBackend(target)?.device : target
  check(device && typeof device.createTexture === 'function' && device.queue, '/device', 'expected WebGPU')
  return device
}
export function budget(options: { maxBytes?: number }, at: string) {
  record(options, at, ['maxBytes'])
  const n = Object.hasOwn(options, 'maxBytes') ? options.maxBytes : 128 * 1024 * 1024
  check(
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 0,
    at + '/maxBytes',
    'expected a nonnegative safe byte count',
  )
  return n
}

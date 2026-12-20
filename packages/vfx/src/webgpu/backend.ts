import type { BufferAttribute, InterleavedBuffer, Texture, WebGPUBackend, WebGPURenderer } from 'three/webgpu'

// @types/three r187 exports the WebGPUBackend class, but not its native device
// or buffer accessors. Keep these narrow runtime checks inside the adapter.
type Backend = WebGPURenderer['backend']
type Native = WebGPUBackend & { readonly device: GPUDevice }
type Attribute = BufferAttribute | InterleavedBuffer
interface Storage extends Native {
  has(attribute: Attribute): boolean
  get(attribute: Attribute): { buffer?: GPUBuffer }
  createStorageAttribute(attribute: Attribute): void
  destroyAttribute(attribute: Attribute): void
}
export interface IndirectBackend extends Storage {
  createIndirectStorageAttribute(attribute: BufferAttribute): void
}
interface Textures extends Native {
  get(texture: Texture): { texture?: GPUTexture }
}

function hasDevice(b?: Backend): b is Backend & { readonly device: GPUDevice } {
  return !!b && 'device' in b && !!b.device
}
function isNative(b?: Backend): b is Native {
  return hasDevice(b) && 'isWebGPUBackend' in b && b.isWebGPUBackend === true
}
function hasStorage(b?: Native): b is Storage {
  return (
    !!b &&
    'get' in b &&
    typeof b.get === 'function' &&
    'has' in b &&
    typeof b.has === 'function' &&
    'createStorageAttribute' in b &&
    typeof b.createStorageAttribute === 'function' &&
    'destroyAttribute' in b &&
    typeof b.destroyAttribute === 'function'
  )
}
function hasIndirect(b?: Storage): b is IndirectBackend {
  return (
    !!b && 'createIndirectStorageAttribute' in b && typeof b.createIndirectStorageAttribute === 'function'
  )
}
function hasTextures(b?: Native): b is Textures {
  return !!b && 'get' in b && typeof b.get === 'function'
}

/** Layout validation also runs on a bare set of limits before a draw. */
export function deviceLimits(renderer?: WebGPURenderer) {
  const b = renderer?.backend
  return hasDevice(b) ? b.device.limits : undefined
}
export function nativeBackend(renderer?: WebGPURenderer) {
  const b = renderer?.backend
  return isNative(b) ? b : undefined
}
export function textureBackend(renderer: WebGPURenderer) {
  const b = nativeBackend(renderer)
  return hasTextures(b) ? b : undefined
}
export function storageBackend(renderer: WebGPURenderer) {
  const b = nativeBackend(renderer)
  return hasStorage(b) ? b : undefined
}
export function indirectBackend(renderer: WebGPURenderer) {
  const b = storageBackend(renderer)
  return hasIndirect(b) ? b : undefined
}

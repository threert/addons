import type { BufferAttribute, InterleavedBuffer, Texture, WebGPURenderer } from 'three/webgpu'
import { check, child } from '../error.ts'
import { record } from '../source.ts'

type Resource = BufferAttribute | InterleavedBuffer | Texture | GPUBuffer | GPUTexture | GPUTextureView

export interface GpuResourceLease<T> {
  /** Same GPU objects the producer supplied. Bind them before the lease ends. */
  readonly resources: Readonly<T>
  dispose(): void
}

export interface SharedGpuResources<T> {
  /** Closed for new consumers. Existing leases stay usable. */
  readonly disposed: boolean
  readonly references: number
  acquire(renderer: WebGPURenderer): GpuResourceLease<T>
  dispose(): void
}

/** One producer and any number of effect instances on the same renderer.
 * Only the owner may supply cleanup. With no callback all objects are borrowed. */
export function shareGpuResources<const T extends Record<keyof T, Resource>>(
  renderer: WebGPURenderer,
  resources: T,
  release?: (resources: Readonly<T>) => void,
): SharedGpuResources<T> {
  const path = '/shared'
  check(renderer?.isWebGPURenderer, '/shared/renderer', 'expected a WebGPU renderer')
  check(
    release === undefined || typeof release === 'function',
    '/shared/release',
    'expected a release callback',
  )
  record(resources, path)
  const values = Object.freeze({ ...resources })
  check(Object.keys(values).length, path, 'expected GPU resources')
  for (const [name, value] of Object.entries(values)) {
    check(value && typeof value === 'object', child(path, name), 'expected a buffer or texture')
  }
  let owner: { renderer: WebGPURenderer; values: Readonly<T>; release?: typeof release } | undefined = {
    renderer,
    values,
    release,
  }
  let disposed = false,
    references = 0
  function drain() {
    if (!disposed || references || !owner) return
    const current = owner
    owner = undefined
    current.release?.(current.values)
  }
  return {
    get disposed() {
      return disposed
    },
    get references() {
      return references
    },
    acquire(consumer) {
      check(!disposed && owner, path, 'resource owner disposed')
      check(consumer === owner.renderer, '/shared/renderer', 'expected the producer renderer')
      references++
      let active = true
      return {
        get resources() {
          check(active && owner, path, 'resource lease disposed')
          return owner.values
        },
        dispose() {
          if (!active) return
          active = false
          references--
          drain()
        },
      }
    },
    dispose() {
      disposed = true
      drain()
    },
  }
}

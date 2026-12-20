import type { Geometry } from './geometry.ts'
import type { SurfaceGeometry, SurfaceProvider } from './types.ts'

// Admission limits for one synchronous player update. Keep early samples
// resident instead of thrashing an LRU while several bursts scan the same times.
const maxEntries = 128,
  maxBytes = 32 * 1024 * 1024
function weight(shape: SurfaceGeometry) {
  if (shape.kind === 'plane') return 512
  if (shape.kind === 'heightfield') return 512 + 8 * shape.heights.length
  if (shape.kind === 'sdf') return shape.shape === 'volume' ? 512 + 12 * shape.distances.length : 512
  if (shape.kind === 'depth') {
    const stride = shape.stride ?? 1
    const cols = Math.ceil((shape.width - 1) / stride) + 1,
      rows = Math.ceil((shape.height - 1) / stride) + 1
    return 512 + 8 * shape.depth.length + 384 * cols * rows
  }
  const { positions, normals, indices } = shape
  // Approximate the copied arrays, vertex tuples, CDF and lazy BVH together.
  const faces = (indices ?? positions).length / 3
  return 512 + 80 * (positions.length + (normals?.length ?? 0)) + 8 * (indices?.length ?? 0) + 128 * faces
}

class Snapshots {
  readonly epoch = Symbol()
  readonly #providers = new Map<SurfaceProvider, Map<number, Geometry>>()
  #entries = 0
  #bytes = 0

  capture(provider: SurfaceProvider, tick: number, read: () => Geometry): Geometry {
    let times = this.#providers.get(provider)
    const found = times?.get(tick)
    if (found) return found
    const value = read()
    const bytes = weight(value.definition)
    if (this.#entries < maxEntries && this.#bytes + bytes <= maxBytes) {
      if (!times) this.#providers.set(provider, (times = new Map()))
      times.set(tick, value)
      this.#entries++
      this.#bytes += bytes
    }
    return value
  }
}

// Undefined is outside a player update. Null means no dynamic surface has
// been requested yet, so ordinary plays allocate no cache or epoch.
let current: Snapshots | null | undefined
export function surfaceSnapshots() {
  if (current === null) current = new Snapshots()
  return current
}

/** Isolate nested players, including synchronous callbacks that throw. No
 * returned view or runtime retains the window beyond this call. */
export function withSurfaceSnapshots<T>(visit: () => T): T {
  const previous = current
  current = null
  try {
    return visit()
  } finally {
    current = previous
  }
}

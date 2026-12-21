import type { BufferGeometry } from 'three/webgpu'
import { check } from '../../error.ts'
import { record } from '../../source.ts'
import { nativeGeometry, prepareMesh } from './mesh.ts'
import type {
  GeometryCache,
  GeometryDefinition,
  GeometryFrame,
  GeometrySource,
  ResolvedGeometry,
} from './types.ts'

export type * from './types.ts'
const start = Object.freeze({ time: 0, delta: 0, seed: 0 })

function checkFrame(frame: GeometryFrame) {
  check(frame && Number.isFinite(frame.time), '/geometry/time', 'expected finite seconds')
  if (frame.delta !== undefined)
    check(Number.isFinite(frame.delta) && frame.delta >= 0, '/geometry/delta', 'expected nonnegative seconds')
  if (frame.seed !== undefined)
    check(
      Number.isInteger(frame.seed) && frame.seed >= 0 && frame.seed <= 0xffffffff,
      '/geometry/seed',
      'expected an unsigned 32-bit seed',
    )
}

/** Validate callbacks without invoking them. Keep native meshes by identity. */
export function defineGeometry<const D extends GeometrySource>(definition: D): D {
  if (nativeGeometry(definition)) return definition
  const at = '/geometry'
  check(definition?.kind === 'factory', at + '/kind', 'expected a geometry factory')
  record(definition, at, ['kind', 'create', 'update', 'shared', 'updateMode'])
  if ('updateMode' in definition)
    check(
      typeof definition.update === 'function' &&
        (definition.updateMode === 'manual' || definition.updateMode === 'auto'),
      at + '/updateMode',
      'expected an update callback and auto or manual ownership',
    )
  check(typeof definition.create === 'function', at + '/create', 'expected a geometry factory')
  check(
    definition.update === undefined || typeof definition.update === 'function',
    at + '/update',
    'expected an update callback',
  )
  check(
    definition.shared === undefined || typeof definition.shared === 'boolean',
    at + '/shared',
    'expected a boolean',
  )
  check(
    !definition.shared || !definition.update,
    at + '/shared',
    'dynamic geometry requires a private instance',
  )
  return Object.freeze({ ...definition }) as D
}

type Advance = (current: BufferGeometry, frame: GeometryFrame) => BufferGeometry
function handle(geometry: BufferGeometry, release?: () => void, advance?: Advance): ResolvedGeometry {
  let disposed = false,
    updating = false
  return {
    get geometry() {
      return geometry
    },
    ownership: release ? 'shared' : 'private',
    dynamic: !!advance,
    get disposed() {
      return disposed
    },
    update(frame) {
      check(!disposed && !updating, '/geometry', 'cannot update disposed or busy geometry')
      if (!advance) return geometry
      checkFrame(frame)
      updating = true
      try {
        const next = advance(geometry, frame)
        if (next !== geometry) {
          const previous = geometry
          geometry = next
          previous.dispose()
        }
        return geometry
      } finally {
        updating = false
      }
    },
    dispose() {
      if (disposed) return
      check(!updating, '/geometry', 'cannot dispose during an update')
      disposed = true
      if (release) release()
      else geometry.dispose()
    },
  }
}

function make(source: GeometrySource, initial: GeometryFrame): ResolvedGeometry {
  const def = defineGeometry(source)
  if (nativeGeometry(def)) return handle(prepareMesh(def, 'borrowed', false, true), () => {})
  const frame = def.shared ? start : initial
  const live = !!def.update
  const geometry = prepareMesh(def.create(frame), def.kind, live, true)
  if (!live) return handle(geometry)
  const seed = frame.seed
  return handle(geometry, undefined, (current, input) => {
    const tick = seed !== undefined && input.seed === undefined ? { ...input, seed } : input
    const result = def.update!(current, tick)
    const next = result === undefined ? current : result
    // The host already owns dirty ranges and conservative bounds here. Do not
    // rescan unchanged indices or publish untouched buffers after every tick.
    if (next === current && def.updateMode === 'manual') return current
    return prepareMesh(next, def.kind, true, next !== current)
  })
}

export function resolveGeometry(
  source: GeometrySource,
  initial: GeometryFrame = start,
  cache?: GeometryCache,
): ResolvedGeometry {
  if (cache) return cache.resolve(source, initial)
  checkFrame(initial)
  return make(source, initial)
}

/** Each scope keys static definitions by identity. The last live handle
 * releases the storage owned by that definition. */
export function createGeometryCache(): GeometryCache {
  const entries = new Map<GeometryDefinition, { mesh: ResolvedGeometry; refs: number }>()
  const creating = new Set<GeometryDefinition>()
  let disposed = false
  return {
    get size() {
      return entries.size
    },
    get disposed() {
      return disposed
    },
    resolve(source, initial = start) {
      check(!disposed, '/geometry/cache', 'the geometry cache is disposed')
      checkFrame(initial)
      if (nativeGeometry(source) || !source?.shared) return make(source, initial)
      let entry = entries.get(source)
      if (!entry) {
        check(!creating.has(source), '/geometry/cache', 'recursive shared geometry creation')
        creating.add(source)
        try {
          const mesh = make(source, start)
          if (disposed) {
            mesh.dispose()
            check(false, '/geometry/cache', 'cache disposed during geometry creation')
          }
          entry = { mesh, refs: 0 }
          entries.set(source, entry)
        } finally {
          creating.delete(source)
        }
      }
      entry.refs++
      const owned = entry
      return handle(owned.mesh.geometry, () => {
        if (--owned.refs) return
        entries.delete(source)
        owned.mesh.dispose()
      })
    },
    dispose() {
      disposed = true
    },
  }
}

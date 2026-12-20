import { check, child } from '../error.ts'
import { scalar } from '../data/values.ts'
import type { SurfaceGeometry, SurfaceRuntime } from './types.ts'

/** Neither a second provider call nor a sampled height can tell the GPU
 * what the immutable play snapshot was. Retain its exact validated kind. */
const snapshots = new WeakMap<SurfaceRuntime, (name: string) => SurfaceGeometry | undefined>()

export function withStaticSurfaces(
  runtime: SurfaceRuntime,
  read: (name: string) => SurfaceGeometry | undefined,
) {
  snapshots.set(runtime, read)
  return runtime
}

export function staticSurface(runtime: SurfaceRuntime | undefined, name: string) {
  return runtime && snapshots.get(runtime)?.(name)
}

export const hostPlane = Symbol('play plane')
export type PlaneValues = readonly [number, number, number, number]
export type PlayPlanes = Readonly<Record<string, PlaneValues>>

export function playPlanes(runtime: SurfaceRuntime | undefined, names: ReadonlySet<string>): PlayPlanes {
  const planes: Record<string, PlaneValues> = Object.create(null)
  for (const name of names) {
    const source = staticSurface(runtime, name),
      path = child('/surfaces', name)
    check(source?.kind === 'plane', path + '/kind', 'expected a static plane snapshot for GPU contact')
    // SurfaceRuntime has already normalized this vector and supplied defaults.
    const [x, y, z] = source.normal!,
      [a, b, c] = source.origin!
    const offset = x * a + y * b + z * c
    scalar(offset, path + '/origin')
    planes[name] = Object.freeze([x, y, z, offset])
  }
  return Object.freeze(planes)
}

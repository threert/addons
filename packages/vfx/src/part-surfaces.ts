import { check } from './error.ts'
import { createSurfaces } from './surfaces/index.ts'
import { staticSurface, withStaticSurfaces } from './surfaces/static.ts'
import type { SurfacePlan, SurfaceRuntime, SurfaceView, SurfaceDefinitions } from './types.ts'

/** Child host declarations borrow the parent's named world geometry. */
export function partSurfaces(
  plan: SurfacePlan,
  parent: SurfaceRuntime | undefined,
  start: number,
): SurfaceRuntime {
  const names = new Set<string>()
  const definitions: SurfaceDefinitions = Object.create(null)
  for (const [name, spec] of Object.entries(plan.definitions)) {
    if (spec.kind === 'host') names.add(name)
    else definitions[name] = spec
  }
  if (!names.size) return createSurfaces(plan)
  const local = createSurfaces({ definitions })
  let disposed = false
  let previous: { own: SurfaceView; shared: SurfaceView; view: SurfaceView } | undefined
  return withStaticSurfaces(
    {
      at(time): SurfaceView {
        check(!disposed, '/surfaces', 'surface runtime disposed')
        const own = local.at(time),
          shared = parent!.at(start + own.time)
        if (previous?.own === own && previous.shared === shared) return previous.view
        const pick = (name: string) => (names.has(name) ? shared : own)
        const view = Object.freeze<SurfaceView>({
          time: own.time,
          height: (name, x, z) => pick(name).height(name, x, z),
          distance: (name, p) => pick(name).distance(name, p),
          sample: (name, seed, index) => pick(name).sample(name, seed, index),
          sweep: (name, from, to) => pick(name).sweep(name, from, to),
        })
        previous = { own, shared, view }
        return view
      },
      interval(name, from, to, limit) {
        check(!disposed, '/surfaces', 'surface runtime disposed')
        return names.has(name)
          ? parent!.interval(name, start + from, start + to, limit)
          : local.interval(name, from, to, limit)
      },
      dispose() {
        disposed = true
        previous = undefined
        local.dispose()
      },
    },
    name => (disposed ? undefined : staticSurface(names.has(name) ? parent : local, name)),
  )
}

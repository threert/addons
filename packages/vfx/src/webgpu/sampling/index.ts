import type * as T from 'three/webgpu'
import { check, child } from '../../error.ts'
import { record, id } from '../../source.ts'
import type { EffectProgram } from '../../types.ts'
import type { PoolPlans } from '../../execution/pool.ts'
import type { SimulationLayer } from '../../simulation/types.ts'
import { isPrimitive, type GpuSurfaceLayout } from '../../surfaces/device.ts'
import { nativeBackend } from '../backend.ts'
import { releaseDrawResources } from '../release.ts'
import { live, type Sampler } from './resource.ts'
import { createGpuSdfSurface } from './sdf.ts'
import type { GpuSurfaceBindings, GpuParticleSdf, GpuParticleSpawn } from './types.ts'

export type * from './types.ts'
export { createGpuSdfSurface }
export { createGpuSkinSurface } from './skin.ts'

export function captureGpuSurfaces(
  bindings: GpuSurfaceBindings,
  renderer?: T.WebGPURenderer,
): GpuSurfaceBindings {
  record(bindings as unknown, '/gpuSurfaces')
  const device = nativeBackend(renderer)?.device
  const result: Record<string, GpuSurfaceBindings[string]> = Object.create(null)
  for (const [key, surface] of Object.entries(bindings)) {
    const path = child('/gpuSurfaces', key)
    id(key, path)
    if (!isPrimitive(surface)) live(surface, path, device)
    result[key] = surface
  }
  return Object.freeze(result)
}
export function surfaceLayout(
  bindings?: GpuSurfaceBindings,
  renderer?: T.WebGPURenderer,
): GpuSurfaceLayout | undefined {
  if (bindings === undefined) return
  const snapshot = captureGpuSurfaces(bindings, renderer)
  return Object.freeze(
    Object.fromEntries(Object.entries(snapshot).map(([key, s]) => [key, isPrimitive(s) ? s : s.kind])),
  )
}

export function surfaceOptions(
  plan: { sdf?: string; skin?: string },
  sim?: SimulationLayer,
  bindings: GpuSurfaceBindings = {},
) {
  let sdf: GpuParticleSdf | undefined, spawn: GpuParticleSpawn | undefined
  if (plan.sdf) {
    const surface = bindings[plan.sdf]
    check(
      !isPrimitive(surface) && surface?.kind === 'sdf',
      child('/gpuSurfaces', plan.sdf),
      'missing distance surface',
    )
    const { signal, surface: name, continuous, maxSurfaceSpeed, ...rest } = sim!.contact!
    sdf = { surface, ...rest }
  }
  if (plan.skin) {
    const surface = bindings[plan.skin]
    check(
      !isPrimitive(surface) && surface?.kind === 'skin',
      child('/gpuSurfaces', plan.skin),
      'missing skin surface',
    )
    spawn = { ...sim!.spawn!, surface }
  }
  return { ...(sdf && { sdf }), ...(spawn && { spawn }) }
}

/** Share immutable authored volumes across every play slot of a program.
 * A dynamic sampler remains borrowed even when its name occurs in a child. */
export async function prepareSurfaceBindings(
  renderer: T.WebGPURenderer,
  program: EffectProgram,
  decisions: PoolPlans,
  bindings: GpuSurfaceBindings = {},
) {
  const shared = captureGpuSurfaces(bindings, renderer)
  const local: Record<string, GpuSurfaceBindings[string]> = Object.create(null)
  const owned: Sampler[] = []
  function dispose() {
    releaseDrawResources(owned.splice(0))
  }
  try {
    for (const { sdf, skin, path } of Object.values(decisions)) {
      if (path !== 'pool') continue
      if (skin) local[skin] = shared[skin]
      if (!sdf || local[sdf]) continue
      const source = program.surfaces!.definitions[sdf]
      if (source.kind === 'sdf' && source.shape === 'volume') {
        const surface = await createGpuSdfSurface(renderer, source)
        owned.push(surface)
        local[sdf] = surface
      } else local[sdf] = shared[sdf]
    }
    const entries = Object.entries(local)
    function validate() {
      for (const [key, surface] of entries)
        if (!surface || isPrimitive(surface) || surface.disposed)
          check(false, child('/gpuSurfaces', key), 'expected a live surface for this play')
    }
    validate()
    return { bindings: Object.freeze(local), validate, dispose }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}

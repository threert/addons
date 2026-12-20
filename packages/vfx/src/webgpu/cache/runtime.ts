import { check } from '../../error.ts'
import type { VfxRenderer } from '../renderer.ts'
import { openCache } from './engine.ts'
import type { GpuSimulationCache, SimulationCacheOptions } from './types.ts'
export type { SimulationCacheOptions } from './types.ts'

const leases = new WeakMap<VfxRenderer, Map<string, GpuSimulationCache | undefined>>()

export function reservePreview(graphics: VfxRenderer, id: string) {
  let active = leases.get(graphics)
  if (!active) leases.set(graphics, (active = new Map()))
  check(!active.has(id), '/cache/play', 'a simulation cache already owns this preview')
  active.set(id, undefined)
  let closed = false
  function onClose() {
    if (closed) return
    closed = true
    active!.delete(id)
    if (!active!.size && leases.get(graphics) === active) leases.delete(graphics)
  }
  return {
    onClose,
    bind(cache: GpuSimulationCache) {
      check(!closed && !cache.disposed, '/cache/play', 'play ended during cache preparation')
      active!.set(id, cache)
    },
  }
}

/** A runtime owns its authoring timeline. Save the currently live slot in a
 * separate reservation before previewing a captured draw. */
export async function createRuntimeSimulationCache(
  graphics: VfxRenderer,
  id: string,
  options: SimulationCacheOptions = {},
): Promise<GpuSimulationCache> {
  const source = graphics.lifecycle?.cacheTarget(id)
  const target = graphics.ribbons?.cacheTarget?.(id, source) ?? source
  check(target, '/cache/play', 'expected an active play with device-owned particle or ribbon layers')
  const { bind, onClose } = reservePreview(graphics, id)
  try {
    const pools = Object.fromEntries(Object.entries(target.layers).map(([k, l]) => [k, l.pool]))
    const cache = await openCache(pools, options, { target, onClose })
    bind(cache)
    return cache
  } catch (error) {
    onClose()
    throw error
  }
}

/** Restoring the backup leaves the player clock and all unrelated plays alone. */
export function resumeSimulationCaches(graphics: VfxRenderer) {
  const active = leases.get(graphics)
  if (active) for (const cache of active.values()) cache?.resume()
}

/** Frame diagnostics can retain cache costs without retaining any device object. */
export function simulationCacheStats(graphics: VfxRenderer) {
  const active = leases.get(graphics)
  if (!active?.size) return
  const groups = new Map<GpuSimulationCache, string[]>()
  for (const [id, cache] of active)
    if (cache) {
      const ids = groups.get(cache)
      if (ids) ids.push(id)
      else groups.set(cache, [id])
    }
  return [...groups].map(([cache, ids]) => ({
    play: ids[0],
    ...(ids.length > 1 && { plays: ids }),
    ...cache.stats,
  }))
}

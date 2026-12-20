import { poolStates } from '../pool/state.ts'
import type { GpuParticlePool } from '../pool/types.ts'
import { openCache } from './engine.ts'
import type { PoolCollection } from './target.ts'
import type { GpuSimulationCache, SimulationCacheOptions } from './types.ts'
export { createChannelCache } from './channels.ts'
export type { ChannelCacheMembers, GpuChannelCache } from './types.ts'

export type {
  GpuSimulationCache,
  SimulationCacheEntry,
  SimulationCacheOptions,
  SimulationCacheReadOptions,
  SimulationCacheSnapshot,
  SimulationCacheStats,
  SimulationCacheComparison,
  SimulationCacheDifference,
  CachedStageSnapshot,
} from './types.ts'

/** Native caches restore the complete device simulation and command clock.
 * For a runtime-owned pool use VfxRuntime.simulationCache(handle, options). */
export async function createSimulationCache(
  input: GpuParticlePool | PoolCollection,
  options: SimulationCacheOptions = {},
): Promise<GpuSimulationCache> {
  const pools = poolStates.has(input as GpuParticlePool)
    ? { main: input as GpuParticlePool }
    : (input as PoolCollection)
  return openCache(pools, options)
}

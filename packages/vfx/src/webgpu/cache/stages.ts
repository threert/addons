import type { GpuParticlePool } from '../pool/types.ts'
import type { GpuSimulationStages } from '../stages/types.ts'
import type { StageBanks } from '../stages/schedule.ts'

export interface StageState {
  readonly executor: GpuSimulationStages
  readonly bodies: readonly string[]
  front(frame: number, key: string): GPUBuffer
  readonly banks: StageBanks
  readonly faults: GPUBuffer
  restore(frame: number): void
}

const states = new WeakMap<GpuParticlePool, Set<StageState>>()
const watchers = new WeakMap<GpuParticlePool, Set<() => void>>()

/** Changing a pool's stage topology invalidates all previously recorded layouts. */
export function registerStages(pool: GpuParticlePool, state: StageState) {
  for (const release of watchers.get(pool) ?? []) release()
  let set = states.get(pool)
  if (!set) states.set(pool, (set = new Set()))
  set.add(state)
  return () => {
    if (!set.has(state)) return
    for (const release of watchers.get(pool) ?? []) release()
    set.delete(state)
  }
}
export function watchStages(pool: GpuParticlePool, release: () => void) {
  let callbacks = watchers.get(pool)
  if (!callbacks) watchers.set(pool, (callbacks = new Set()))
  callbacks.add(release)
  return () => {
    callbacks.delete(release)
  }
}
export function stagesOf(pool: GpuParticlePool) {
  return Array.from(states.get(pool) ?? [])
}

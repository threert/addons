import type { GpuParticlePool } from '../pool/types.ts'

// Restore can replace rows at the same tick. Consumers of motion history must
// invalidate previous samples even when the simulation clock did not rewind.
const revisions = new WeakMap<GpuParticlePool, number>()
export function restoreRevision(pool: GpuParticlePool) {
  return revisions.get(pool) ?? 0
}
export function restored(pool: GpuParticlePool) {
  revisions.set(pool, restoreRevision(pool) + 1)
}

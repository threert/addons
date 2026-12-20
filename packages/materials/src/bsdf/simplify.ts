import type { BsdfLayer } from './plan.ts'

/** Reserve one boundary for the visible substrate. Fuse a contiguous prefix
 * so no coat or mask has to cross another layer. Artist controls, including
 * texture lookups, stay live in both sections. Zero and occluded layers have
 * already been removed by the planner. */
export function simplifyBsdf(active: readonly BsdfLayer[], cap: number) {
  const split = Math.max(0, active.length + 1 - cap)
  const layers = active.slice(split)
  return { merged: active.slice(0, split), layers, lobeCount: layers.length + 1 }
}

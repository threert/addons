import type { PoolExecutionPlan } from './pool.ts'
import { fieldWords, headerBytes } from './storage.ts'

/** Upper bound for command buffers represented by one shared encoder. */
export const maxCommands = 512

/** Each step up to the last contains a launch. The renderer can pack their
 * controls into one pool's existing input region. It copies each later
 * control block through that pool's scratch buffer before dispatch. Field
 * and table suffixes stay at fixed addresses throughout the frame. */
export function fitsSegments(plan: PoolExecutionPlan, segments: number, emissions: number) {
  if (
    plan.path !== 'pool' ||
    !Number.isSafeInteger(segments) ||
    segments < 1 ||
    !Number.isSafeInteger(emissions) ||
    emissions < segments - 1 ||
    emissions > plan.commandCapacity ||
    plan.eventCapacity ||
    plan.routes ||
    plan.stageWorkgroups ||
    plan.channels.length ||
    plan.skin ||
    plan.sdf ||
    plan.depth ||
    plan.channelBurst
  )
    return false
  const outputs = Object.values(plan.outputs)
  if (segments + outputs.length > maxCommands || outputs.some(o => o.shape === 'trail')) return false
  if (segments === 1) return true
  // Remove per-view controls and the two immutable suffixes. What remains
  // is the region that a full command queue can occupy in one slot.
  const available =
    plan.uploadBytes / plan.slots -
    outputs.reduce((n, o) => n + o.uploadedBytes, 0) -
    4 * (plan.maxFields * fieldWords + (plan.authoredInputs?.words ?? 0))
  const fixed = available - plan.commandBytes * plan.commandCapacity
  // At least segments-2 launches belong to other steps even when the final
  // step only advances the clock. Bound the largest possible later block.
  const largest = fixed + (emissions - segments + 2) * plan.commandBytes
  return (
    fixed >= headerBytes &&
    fixed * segments + emissions * plan.commandBytes <= available &&
    largest <= plan.capacity * plan.recordBytes
  )
}

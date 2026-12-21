import type { ExecutionCapabilities } from '../execution/index.ts'
import type { PoolPlans } from '../execution/pool.ts'
import type { MaterialRenderState } from '../material-contract.generated.ts'
import { outputsOf } from '../renderers/index.ts'
import type { EffectProgram } from '../types.ts'

type QueueKind = 'sum' | 'coverage' | 'transparent' | 'blocked'
export type QueuePolicies = ReadonlyMap<number, QueueKind>

/** RGB contributions must not depend on the current destination. Alpha
 * can either accumulate or compute coverage (a + d - a*d). Each operation
 * commutes with itself, but composing the two operations in reverse order
 * changes the alpha delivered to the next pass. */
function blendKind(render: MaterialRenderState): QueueKind {
  const { blend } = render
  if (render.depthWrite || !render.colorWrite || blend === 'opaque') return 'blocked'
  const { color, alpha } = blend
  if (color.operation !== 'add' || alpha.operation !== 'add') return 'blocked'
  if (color.srcFactor !== 'one' && color.srcFactor !== 'src-alpha') return 'blocked'
  const coverage = alpha.srcFactor === 'one' && alpha.dstFactor === 'one-minus-src-alpha'
  if (color.dstFactor === 'one-minus-src-alpha' && coverage) return 'transparent'
  if (color.dstFactor !== 'one') return 'blocked'
  if (coverage) return 'coverage'
  if (
    alpha.dstFactor === 'one' &&
    (alpha.srcFactor === 'one' || alpha.srcFactor === 'src-alpha' || alpha.srcFactor === 'zero')
  )
    return 'sum'
  return 'blocked'
}

export function reorderableQueue(kind: QueueKind | undefined) {
  return kind === 'sum' || kind === 'coverage'
}

export function additive(render: MaterialRenderState) {
  return reorderableQueue(blendKind(render))
}

/** Plan the whole library, including independently registered roots and
 * nested programs. One ordered participant is a barrier for the queue.
 * A lone transparent output may order its plays, never fuse them. */
export function queuePolicies(programs: Iterable<EffectProgram>): QueuePolicies {
  const queues = new Map<number, QueueKind>()
  function add(queue: number, kind: QueueKind) {
    const prior = queues.get(queue)
    queues.set(queue, prior !== undefined && (kind !== prior || kind === 'transparent') ? 'blocked' : kind)
  }
  const all = new Set(programs)
  for (const program of all) {
    for (const part of Object.values(program.parts)) all.add(part.program)
    const specs = program.materialPlan?.specs
    for (const layer of Object.values(program.layers)) {
      if (layer.type === 'emitter') {
        for (const [, output] of outputsOf(layer.settings)) {
          if (output.visible === false) continue
          const render = specs?.[output.material]?.render
          if (!render) return new Map()
          add(render.queue, output.sort || output.shape.kind === 'trail' ? 'blocked' : blendKind(render))
        }
      } else if (layer.type === 'mesh') add(2, 'blocked')
      else if (layer.type === 'arc') add(10, 'blocked')
      else if (layer.type === 'ribbon') {
        const queue = layer.settings ? specs?.[layer.settings.material]?.render.queue : 9
        if (queue === undefined) return new Map()
        add(queue, 'blocked')
      }
    }
  }
  return queues
}

/** Mixed burst widths share a layer grant. The second row carries its
 * global rank interval so partial grants sample exactly the same ordinals. */
export const selectionBytes = (groups: number) => (groups > 1 ? 32 : 16)

/** The policy owner decides whether to opt in. This check is independent
 * of how siblings are scheduled, so a later budget demotion is harmless.
 * Every slot keeps its own grant, population and local clock. */
export function statelessBatchEligible(
  program: EffectProgram,
  key: string,
  plans: PoolPlans,
  caps: Partial<ExecutionCapabilities> = {},
  queues?: QueuePolicies,
): boolean {
  const plan = plans[key]
  if (plan?.path !== 'stateless' || !plan.stateless?.length) return false
  const { slots, storageBytes } = plan
  if (
    slots < 2 ||
    slots > 128 ||
    storageBytes >
      Math.min(16 * 1024 ** 2, caps.maxBufferSize ?? Infinity, caps.maxStorageBufferBindingSize ?? Infinity)
  )
    return false
  if (
    (caps.maxUniformBufferBindingSize ?? 65536) < selectionBytes(plan.stateless.length) * slots ||
    (caps.maxUniformBuffersPerShaderStage ?? 12) < 4 ||
    (caps.maxBindingsPerBindGroup ?? 1000) < 8
  )
    return false
  return reorderable(program, key, queues)
}

export function reorderable(program: EffectProgram, key: string, queues = queuePolicies([program])): boolean {
  const specs = program.materialPlan?.specs,
    emitter = program.layers[key]
  if (!specs || emitter?.type !== 'emitter') return false
  let visible = false
  for (const [, output] of outputsOf(emitter.settings)) {
    if (output.visible === false) continue
    visible = true
    const render = specs[output.material]?.render
    if (!render || !additive(render) || queues.get(render.queue) !== blendKind(render)) return false
  }
  return visible
}

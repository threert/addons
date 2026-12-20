import type { ExecutionCapabilities } from '../execution/index.ts'
import type { PoolPlans } from '../execution/pool.ts'
import type { MaterialRenderState } from '../material-contract.generated.ts'
import { outputsOf } from '../renderers/index.ts'
import type { EffectProgram } from '../types.ts'

/** Reordering additive fragments is safe when every participant in the
 * queue reads the same depth image and no participant can change it.
 * Both channels matter, including alpha in the downstream composite. */
export function additive(render: MaterialRenderState) {
  const { blend } = render
  return (
    !render.depthWrite &&
    blend !== 'opaque' &&
    [blend.color, blend.alpha].every(
      c => c.operation === 'add' && c.srcFactor === 'one' && c.dstFactor === 'one',
    )
  )
}

/** The policy owner decides whether to opt in. This check is independent
 * of how siblings are scheduled, so a later budget demotion is harmless.
 * One unsigned vec4 per slot carries prefix, grant, population and time. */
export function statelessBatchEligible(
  program: EffectProgram,
  key: string,
  plans: PoolPlans,
  caps: Partial<ExecutionCapabilities> = {},
): boolean {
  const plan = plans[key]
  if (plan?.path !== 'stateless' || plan.stateless?.length !== 1) return false
  const { slots, storageBytes } = plan
  if (
    slots < 2 ||
    slots > 128 ||
    storageBytes >
      Math.min(16 * 1024 ** 2, caps.maxBufferSize ?? Infinity, caps.maxStorageBufferBindingSize ?? Infinity)
  )
    return false
  if (
    (caps.maxUniformBufferBindingSize ?? 65536) < 16 * slots ||
    (caps.maxUniformBuffersPerShaderStage ?? 12) < 4 ||
    (caps.maxBindingsPerBindGroup ?? 1000) < 8
  )
    return false
  return reorderable(program, key)
}

export function reorderable(program: EffectProgram, key: string): boolean {
  const specs = program.materialPlan?.specs,
    emitter = program.layers[key]
  if (!specs || emitter?.type !== 'emitter') return false
  const queues = new Set<number>()
  for (const [, o] of outputsOf(emitter.settings)) {
    if (o.visible === false) continue
    const render = specs[o.material]?.render
    if (!render || !additive(render)) return false
    queues.add(render.queue)
  }
  if (!queues.size) return false
  for (const layer of Object.values(program.layers)) {
    if (layer.type !== 'emitter') continue
    for (const [, o] of outputsOf(layer.settings)) {
      if (o.visible === false) continue
      const render = specs[o.material]?.render
      if (!render || (queues.has(render.queue) && !additive(render))) return false
    }
  }
  return true
}

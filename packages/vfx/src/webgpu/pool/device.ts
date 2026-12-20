import type { PoolPlan } from './plan.ts'
import { poolSources, combined } from './shader.ts'
import { pipelineVariants } from '../analysis/pipelines.ts'
import { surfaceLayouts } from '../sampling/pool.ts'

/** Error scopes belong to the device stack. Pop before any asynchronous
 * suspension, including pipeline compilation, to avoid capturing a sibling. */
export async function checked<T>(device: GPUDevice, create: () => T): Promise<Awaited<T>> {
  device.pushErrorScope('validation')
  device.pushErrorScope('out-of-memory')
  let result: T
  try {
    result = create()
  } catch (error) {
    await Promise.all([device.popErrorScope(), device.popErrorScope()])
    throw error
  }
  const scopes = Promise.all([device.popErrorScope(), device.popErrorScope()])
  const [errors, value] = await Promise.all([scopes, result])
  const failure = errors.find(e => e)
  if (failure) throw Error('GPU particle pool: ' + failure.message)
  return value as Awaited<T>
}

export const allocationTurn = Symbol('pool allocation turn')
type Sources = ReturnType<typeof poolSources>

async function stages(
  device: GPUDevice,
  layout: GPUPipelineLayout,
  code: string,
  entries: readonly string[],
) {
  const module = await checked(device, () => device.createShaderModule({ label: 'VFX pool | kernel', code }))
  const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
  if (errors.length) throw Error(errors.map(m => 'WGSL ' + m.lineNum + ': ' + m.message).join('\n'))
  return checked(device, () =>
    Promise.all(
      entries.map(entryPoint =>
        device.createComputePipelineAsync({
          label: 'VFX pool | ' + entryPoint,
          layout,
          compute: { module, entryPoint },
        }),
      ),
    ),
  )
}

// Only the fixed six-buffer, explicitly laid-out path enters this cache.
// The bind groups of structurally identical explicit layouts are compatible.
// Keep each pool's group handle separate: route programs also use that handle
// as the identity of a complete, potentially different launch specialization.
const variants = pipelineVariants<GPUComputePipeline[]>(112, 7 * 1024 * 1024)
async function authoredStages(device: GPUDevice, layout: GPUPipelineLayout, source: Sources) {
  const bank = variants(device)
  const names = [['advance'], ['offsets', 'repair'], ['compact']]
  const keys = names.map((group, i) => group.join(',') + '\n' + combined(source, i === 0, i === 1, i === 2))
  const hits = keys.map(bank.find)
  const [simulate, pack, birth] = hits
  if (!simulate || !pack || !birth) {
    // One module and one validation pass even on a completely cold device.
    // Only compile the entry points that missed their exact source key.
    const code = combined(source, !simulate, !pack, !birth)
    const missing = names.flatMap((group, i) => (hits[i] ? [] : group))
    const pending = stages(device, layout, code, missing)
    let next = 0
    for (const [i, group] of names.entries())
      if (!hits[i]) {
        const first = next
        next += group.length
        hits[i] = bank.keep(
          keys[i],
          pending.then(values => values.slice(first, first + group.length)),
        )
      }
  }
  const [[advance], [offsets, repair], [compact]] = await Promise.all(hits.map(hit => hit!))
  return [advance, offsets, compact, repair]
}

async function compile(device: GPUDevice, plan: PoolPlan, source: Sources, code: string) {
  const { group, depth, layout } = await checked(device, () => {
    const group = device.createBindGroupLayout({
      label: 'VFX pool | layout',
      entries: [
        ...Array.from(
          { length: 6 },
          (_, binding): GPUBindGroupLayoutEntry => ({
            binding,
            visibility: GPUShaderStage.COMPUTE,
            buffer: { type: binding ? 'storage' : 'read-only-storage' },
          }),
        ),
        ...surfaceLayouts(plan),
      ],
    })
    const depth = plan.depth
      ? device.createBindGroupLayout({
          label: 'VFX pool | depth layout',
          entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth' } }],
        })
      : undefined
    const layout = device.createPipelineLayout({ bindGroupLayouts: depth ? [group, depth] : [group] })
    return { group, depth, layout }
  })
  if (
    plan.profile &&
    !plan.channels &&
    !plan.eventCapacity &&
    !plan.provenance &&
    !plan.depth &&
    !plan.sdf &&
    !plan.spawn
  ) {
    return { group, programs: await authoredStages(device, layout, source), depth }
  }
  const entries = ['advance', 'offsets', 'compact']
  if (
    plan.profile ||
    plan.spawn ||
    plan.emitter.init.length ||
    Object.keys(plan.emitter.outputs).length ||
    plan.materialReads.length
  )
    entries.push('repair')
  const programs = await stages(device, layout, code, entries)
  return { group, programs, depth }
}

// A prepared emitter may own many independent play slots. Only immutable
// pipelines/layouts are shared. Keep one exact specialization per profile
// and device, evicting errors so a subsequent preparation can retry.
type Cached = { code: string; pending: ReturnType<typeof compile> }
const cache = new WeakMap<GPUDevice, WeakMap<NonNullable<PoolPlan['profile']>, Cached>>()
export function pipelines(device: GPUDevice, plan: PoolPlan) {
  const source = poolSources(plan),
    code = combined(source),
    profile = plan.profile
  if (!profile) return compile(device, plan, source, code)
  let entries = cache.get(device)
  if (!entries) {
    entries = new WeakMap()
    cache.set(device, entries)
    void device.lost.then(() => cache.delete(device))
  }
  const previous = entries.get(profile)
  if (previous?.code === code) return previous.pending
  const pending = compile(device, plan, source, code)
  entries.set(profile, { code, pending })
  void pending.catch(() => {
    if (entries.get(profile)?.pending === pending) entries.delete(profile)
  })
  return pending
}

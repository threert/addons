import { child } from '../error.ts'
import { outputsOf, outputPath } from '../renderers/index.ts'
import { statelessEmitters, type StatelessLayer } from '../stateless/plan.ts'
import { outputDiagnostics } from '../compatibility.ts'
import { bindingCost, bindingInterface } from './bindings.ts'
import type { CompiledPart, EffectProgram, EmitterProfile } from '../types.ts'
import type { ExecutionCapabilities, ExecutionMode } from './index.ts'
import type { PoolExecutionPlan, PoolOutputPlan } from './pool.ts'

type Issue = NonNullable<PoolExecutionPlan['statelessIssue']>
interface SelectionOptions {
  readonly mode?: ExecutionMode
  readonly particleMotion?: boolean
  readonly capabilities: ExecutionCapabilities
}
const device = '/pool/device'

/** A part start or stop only changes the child's clock. Its origin is
 * already a point in each scheduled burst. An explicit translation of
 * signals, live parameters or binding poses crosses that boundary. */
export function partDependency({ key, rule }: CompiledPart): Issue | undefined {
  const path = child('/parts', key)
  if (Object.keys(rule.signals ?? {}).length)
    return {
      pointer: path + '/signals',
      reason: 'the parent forwards signals to the child',
    }
  if (Object.keys(rule.bindings ?? {}).length)
    return { pointer: path + '/bindings', reason: 'child bindings require pose history' }
  for (const [name, source] of Object.entries(rule.parameters ?? {})) {
    if (typeof source === 'object' && !Array.isArray(source))
      return {
        pointer: child(path + '/parameters', name),
        reason: 'a child inherits parameters from its parent',
      }
  }
}

/** Each draw reads one lifetime texture plus its material curve pages. */
export function drawTextures(profile: EmitterProfile, c: ExecutionCapabilities, visibleOnly = false) {
  return (
    c.maxTextureDimension2D >= 17 &&
    outputsOf(profile).every(([, output]) => {
      if (visibleOnly && output.visible === false) return true
      const pages = Math.ceil(bindingCost(output).curves / c.maxTextureDimension2D)
      return c.maxSampledTexturesPerShaderStage >= 1 + pages
    })
  )
}

function unavailable({ mode, particleMotion, capabilities: c }: SelectionOptions): Issue | undefined {
  if (mode && mode !== 'auto')
    return { pointer: '/mode', reason: 'explicit attribute execution does not select a stateless draw' }
  if (particleMotion)
    return { pointer: '/particleMotion', reason: 'motion vectors require the previous particle state' }
  if (!c.webgpu || !c.compute) return { pointer: device, reason: 'an initialized WebGPU device is required' }
  // At minimum the vertex stage binds the launch table, clock and lifetime texture.
  if (
    c.maxStorageBuffersPerShaderStage < 1 ||
    (c.maxBindingsPerBindGroup ?? 1000) * (c.maxBindGroups ?? 4) < 3 ||
    (c.maxUniformBuffersPerShaderStage ?? 12) < 1 ||
    (c.maxUniformBufferBindingSize ?? 65536) < 16
  )
    return {
      pointer: device,
      reason: 'insufficient storage, uniform or texture bindings for a stateless draw',
    }
}

/** Keep the original compiled references available to the renderer without
 * duplicating entire emitter definitions in serialized planning reports. */
function groupAt(group: StatelessLayer, hz: number): StatelessLayer {
  const row = { ...group, hz }
  Object.defineProperties(row, { emitter: { enumerable: false }, tracks: { enumerable: false } })
  return Object.freeze(row)
}

/** Construct this once per compiled program. The same analyzer supplies the
 * manual seek API. Here the original timeline remains the only scheduler,
 * so a fixed, independent part does not require a synthetic subprogram. */
export function statelessSelection(program: EffectProgram, options: SelectionOptions, blocked?: Issue) {
  const { capabilities: c } = options
  const global = blocked ?? unavailable(options)
  const candidates = global ? undefined : statelessEmitters(program)
  return (key: string, original: PoolExecutionPlan): PoolExecutionPlan => {
    function reject(issue: Issue): PoolExecutionPlan {
      return { ...original, statelessIssue: Object.freeze(issue) }
    }
    if (global) return reject(global)
    const { groups, cost, issue } = candidates!.get(key)!
    if (issue) return reject({ pointer: issue.pointer, reason: issue.message })
    const { slots, hz } = original
    const base = child('/layers', key)
    if (slots > 65536)
      return reject({ pointer: '/maxPlays', reason: 'more than 65536 independent trigger tables per group' })
    if (original.channels.length || original.channelBurst || original.eventCapacity || original.routes)
      return reject({
        pointer: base,
        reason: 'channel or event participants require a shared device schedule',
      })
    const limit = Math.min(c.maxBufferSize, c.maxStorageBufferBindingSize)
    for (const group of groups) {
      const bytes = group.bursts * group.stride * 16
      if (bytes > limit)
        return reject({
          pointer: device,
          reason: 'trigger table requires ' + bytes + ' bytes, device limit ' + limit,
        })
    }
    const outputs: Record<string, PoolOutputPlan> = Object.create(null)
    if (!drawTextures(groups[0].emitter.settings, c, true))
      return reject({
        pointer: device,
        reason: 'insufficient vertex curve texture dimensions or sampling slots',
      })
    for (const [name, output] of outputsOf(groups[0].emitter.settings)) {
      const shape = output.shape.kind
      outputs[name] = Object.freeze({
        shape,
        indexed: true,
        deviceBytes: 0,
        uploadedBytes: 0,
        workgroups: 0,
        dispatches: 0,
      })
      if (output.visible === false) continue
      const pointer = outputPath(base + '/settings', name) + '/material'
      const spec = program.materialPlan!.specs[output.material]
      const varying = (c.maxInterStageShaderVariables ?? 16) - Number(!!spec.requirements.customVaryings)
      const [failure] = outputDiagnostics(spec, {
        output: shape,
        resident: true,
        ...bindingInterface(spec, output.bindings),
        limits: { ...c, maxInterStageShaderVariables: varying },
      })
      if (failure) return reject({ pointer, reason: failure.message })
    }
    const stateless = Object.freeze(groups.map(group => groupAt(group, hz)))
    const storageBytes = slots * cost.bytes
    return {
      path: 'stateless',
      pointer: base,
      reason: 'vertex evaluation from independent burst records',
      stateless,
      slots,
      hz,
      capacity: cost.particles,
      commandCapacity: cost.bursts,
      recordBytes: 0,
      commandBytes: groups[0].stride * 16,
      outputs: Object.freeze(outputs),
      storageBytes,
      uploadBytes: storageBytes,
      eventCapacity: 0,
      maxFields: 0,
      channels: Object.freeze([]),
      workgroups: 0,
      routes: 0,
      routeWorkgroups: 0,
      stageWorkgroups: 0,
      outputWorkgroups: 0,
      channelWorkgroups: 0,
    }
  }
}

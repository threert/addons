import { outputsOf, outputPath } from '../renderers/index.ts'
import { child } from '../error.ts'
import { linkMaterialInputs } from '../materials.ts'
import { poolOrderCost, meshSelectionOf, type PoolMeshSelection } from '../sorting/pool.ts'
import { motionColumns } from './pool-motion.ts'
import { poolTrailCost } from './trails.ts'
import { outputDiagnostics } from '../compatibility.ts'
import { bindingInterface } from './bindings.ts'
import type { ExecutionCapabilities } from './index.ts'
import type { CompiledEmitter, EffectProgram, ParticleSort } from '../types.ts'
import type { EmitterProfile } from '../model.ts'
import type { MaterialComponents } from '../material-types.ts'
import type { MaterialDataRead } from '../data/types.ts'

export const forcePose = Symbol('full particle basis for a bound transform')

/** Basic billboards need only appearance, dimensions and acceleration.
 * Complex outputs share a complete per-particle launch basis and pose. */
export function poolPoseColumns(profile: EmitterProfile, affine = false) {
  if (affine || motionColumns(profile)) return 4
  for (const [name, o] of outputsOf(profile)) {
    if (
      o.shape.kind === 'mesh' ||
      o.shape.kind === 'stretched' ||
      o.shape.kind === 'trail' ||
      o.offset ||
      o.pivot ||
      o.hinge ||
      o.rotation ||
      (name !== 'main' && o.atlas?.frame === 'random')
    )
      return 4
  }
  return 0
}

/** A host socket may supply a scaled or sheared launch basis. */
export function attachedPose(layer: CompiledEmitter) {
  const position = layer.inputs?.position
  return !!position && ('binding' in position || 'path' in position)
}

type Ports = Readonly<Record<string, MaterialDataRead>>
function deviceRead(read: MaterialDataRead): MaterialDataRead | undefined {
  if (read.type !== 'vec4') return read
  // Live parameters are uniforms in the material graph. Only the remaining
  // expressions consume storage, regardless of which outputs use them.
  const lane = (i: number) => {
    const value = read.components[i]
    return typeof value === 'object' && 'param' in value ? 0 : value
  }
  const components: MaterialComponents = [lane(0), lane(1), lane(2), lane(3)]
  if (components.every(v => typeof v === 'number')) return
  return { type: 'vec4', components }
}
function signature(read: MaterialDataRead) {
  // Authored expressions are already validated, acyclic data. Ignore object
  // key order but retain the type tag, operation order and vector lanes.
  return JSON.stringify(read, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map(key => [key, value[key]]),
        )
      : value,
  )
}

/** Map output-local input names to the shared columns. Preserve the primary
 * layout so low-level callers can still inspect its original named ports. */
export function poolReads(sources: Readonly<Record<string, Ports>>) {
  const inputs: Record<string, MaterialDataRead> = Object.create(null)
  const aliases: Record<string, Record<string, string>> = Object.create(null)
  const shared = new Map<string, string>()
  let serial = 0
  function add(name: string, ports: Ports) {
    const keys: Record<string, string> = Object.create(null)
    aliases[name] = keys
    for (const [key, port] of Object.entries(ports)) {
      const read = deviceRead(port)
      if (!read) continue
      const code = signature(read)
      const known = shared.get(code)
      if (name !== 'main' && known !== undefined) {
        keys[key] = known
        continue
      }
      let column = key
      while (Object.hasOwn(inputs, column)) column = 'input' + ++serial
      inputs[column] = read
      keys[key] = column
      shared.set(code, column)
    }
  }
  if (Object.hasOwn(sources, 'main')) add('main', sources.main)
  for (const [key, ports] of Object.entries(sources)) if (key !== 'main') add(key, ports)
  return { inputs, aliases }
}

export interface PoolOutputPlan {
  readonly shape: EmitterProfile['output']['shape']['kind']
  readonly indexed: boolean
  /** Independently retained histories for one trail output and play. */
  readonly trails?: number
  readonly sort?: ParticleSort
  readonly selection?: PoolMeshSelection
  /** Cost of draw arguments and sorting for a single play. */
  readonly deviceBytes: number
  readonly uploadedBytes: number
  readonly dispatches: number
  readonly workgroups: number
}

export function planOutputs(
  p: EffectProgram,
  profile: EmitterProfile,
  at: string,
  capacity: number,
  c: ExecutionCapabilities,
  particleMotion = false,
  maxTrails = 512,
) {
  const outputs: Record<string, PoolOutputPlan> = Object.create(null)
  const ports: Record<string, Ports> = Object.create(null)
  let deviceBytes = 0,
    uploadedBytes = 0,
    workgroups = 0
  let issue: { pointer: string; reason: string } | undefined
  function reject(pointer: string, reason: string) {
    issue ??= { pointer, reason }
  }
  for (const [key, out] of outputsOf(profile)) {
    const path = outputPath(at, key),
      shape = out.shape.kind
    const spec = p.materialPlan!.specs[out.material]
    ports[key] = linkMaterialInputs(spec, out.bindings ?? {}, p.definition.params, path).reads
    // Authored meshes are validated indexed triangles. Billboards use the six-vertex quad.
    const indexed = out.shape.kind === 'mesh' || shape === 'trail'
    const { sort } = out
    const selection = meshSelectionOf(profile, key)
    const order =
      shape === 'trail'
        ? poolTrailCost(capacity, maxTrails)
        : poolOrderCost(Math.min(capacity, 1 << 20), { indexed, sort, selection })
    const { buffers, storageBuffers, workgroupStorage, ...cost } = order
    outputs[key] = Object.freeze({
      shape,
      indexed,
      ...(sort && { sort }),
      ...(selection && { selection }),
      ...cost,
    })
    deviceBytes += cost.deviceBytes
    uploadedBytes += cost.uploadedBytes
    workgroups += cost.workgroups
    if (shape === 'trail') {
      if (!maxTrails) reject(path + '/shape', 'maxTrails is zero')
      if (
        c.maxStorageBuffersPerShaderStage < storageBuffers ||
        (c.maxBindingsPerBindGroup ?? 1000) < storageBuffers
      )
        reject(path + '/shape', 'insufficient storage bindings for particle trail history')
      if (
        Math.ceil(Math.min(capacity, maxTrails) / 64) > c.maxComputeWorkgroupsPerDimension ||
        buffers.some((size, i) => size > c.maxBufferSize || (i < 4 && size > c.maxStorageBufferBindingSize))
      )
        reject(path + '/shape', 'particle trail history exceeds device storage or dispatch limits')
    }
    const pointer = selection ? at + '/meshSelection' : path + (sort ? '/sort' : '/shape')
    if (sort || selection) {
      const uniforms = sort ? 2 : 1
      if (
        c.maxStorageBuffersPerShaderStage < storageBuffers ||
        (c.maxBindingsPerBindGroup ?? 1000) < storageBuffers + uniforms ||
        (c.maxUniformBuffersPerShaderStage ?? 12) < uniforms ||
        (c.maxUniformBufferBindingSize ?? 65536) < cost.uploadedBytes ||
        (sort && (c.maxDynamicUniformBuffersPerPipelineLayout ?? 8) < 1)
      )
        reject(pointer, 'insufficient bindings for resident particle sorting or mesh selection')
      if (
        (c.maxComputeWorkgroupStorageSize ?? 16384) < workgroupStorage ||
        Math.ceil(capacity / 64) > c.maxComputeWorkgroupsPerDimension
      )
        reject(pointer, 'resident particle sorting or mesh selection exceeds device workgroup limits')
    }
    if (
      shape !== 'trail' &&
      buffers.some(
        (size, i) => size > c.maxBufferSize || (i !== 1 && i !== 4 && size > c.maxStorageBufferBindingSize),
      )
    )
      reject(pointer, 'indirect draw buffers exceed device storage limits')
    const [diagnostic] = outputDiagnostics(spec, {
      output: shape,
      resident: true,
      ...bindingInterface(spec, out.bindings),
      limits: {
        ...c,
        maxInterStageShaderVariables:
          (c.maxInterStageShaderVariables ?? 16) - Number(particleMotion) * (shape === 'trail' ? 2 : 1),
      },
    })
    if (diagnostic) reject(path + '/material', diagnostic.message)
  }
  const { inputs, aliases } = poolReads(ports)
  const seen = new Set<string>(),
    sharedReads = new Set<string>()
  for (const [name, bindings] of Object.entries(aliases)) {
    for (const [port, key] of Object.entries(bindings)) {
      if (seen.has(key)) sharedReads.add(child(outputPath(at, name) + '/bindings', port))
      seen.add(key)
    }
  }
  return {
    outputs: Object.freeze(outputs),
    reads: Object.keys(inputs).length,
    sharedReads,
    deviceBytes,
    uploadedBytes,
    workgroups,
    issue,
  }
}

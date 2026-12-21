import { DEFAULT_SIMULATION_HZ } from '../../timing.ts'
import { check, child } from '../../error.ts'
import { defaultPoolSteps, isPrimitive, motionRows, surfaceLimit } from '../../surfaces/device.ts'
import { hostPlane } from '../../surfaces/static.ts'
import { readSdf, readSpawn } from '../sampling/pool.ts'
import { freeze, record, snapshot } from '../../source.ts'
import { name, scalar, vector } from '../../data/values.ts'
import { createFields } from '../../data/fields.ts'
import { compileEmitterData } from '../../data/compile.ts'
import { compileDataRead } from '../../data/reads.ts'
import type { Context, EmitterPlan } from '../../data/plan.ts'
import type { EmitterData, FieldSource, FieldType } from '../../data/types.ts'
import type { Behavior } from '../../simulation/types.ts'
import type {
  GpuParticleDepth,
  GpuParticleLayout,
  GpuParticlePlane,
  GpuParticlePoolOptions,
} from './types.ts'
import { authored } from '../lifecycle/launch.ts'
import { channelStorage, checkMapping } from '../../channels/index.ts'
import { stateOf } from '../channels/state.ts'
import { motionColumns } from '../../execution/pool-motion.ts'
import { provenanceKey } from '../../execution/provenance.ts'
import { poolStorage, width } from '../../execution/storage.ts'
import { forcePose, poolPoseColumns } from '../../execution/outputs.ts'
import { attachment } from '../../execution/space.ts'
import { trajectory } from '../../execution/paths.ts'
import { inputLayout } from '../../execution/inputs.ts'

export {
  width,
  headerBytes,
  eventBytes,
  commandWords,
  cameraWords,
  fieldWords,
} from '../../execution/storage.ts'
export const uintMax = 0xffff_ffff
export function integer(x: unknown, path: string, lo: number, hi: number): asserts x is number {
  check(
    typeof x === 'number' && Number.isSafeInteger(x) && x >= lo && x <= hi,
    path,
    'expected an integer from ' + lo + ' to ' + hi,
  )
}
function positive(value: unknown, path: string) {
  scalar(value, path)
  check(Math.fround(value) > 0, path, 'expected a positive value')
}
function response(p: GpuParticleDepth, path: string) {
  check(
    ['bounce', 'slide', 'rest', 'kill'].includes(p.response),
    path + '/response',
    'unknown contact response',
  )
  for (const key of ['friction', 'restitution'] as const) {
    const x = key in p ? p[key] : 0
    scalar(x, child(path, key))
    check(x >= 0 && x <= 1, child(path, key), 'expected a ratio')
  }
  if ('once' in p) check(typeof p.once === 'boolean', path + '/once', 'expected boolean')
}
function plane(p: GpuParticlePlane) {
  const path = '/pool/plane'
  record(p, path, ['normal', 'offset', 'response', 'friction', 'restitution', 'once'])
  vector(p.normal, path + '/normal')
  const length = Math.hypot(...p.normal)
  check(length > 0, path + '/normal', 'expected a nonzero normal')
  scalar(p.offset ?? 0, path + '/offset')
  response(p, path)
  return { ...p, normal: p.normal.map(x => x / length) }
}

function behaviors(ops: readonly Behavior[], fields: Record<string, FieldType>) {
  const bindings: string[] = []
  check(Array.isArray(ops) && ops.length <= 64, '/pool/behaviors', 'expected at most 64 operations')
  for (const [i, op] of ops.entries()) {
    const path = '/pool/behaviors/' + i
    record(op, path)
    switch (op.kind) {
      case 'gravity':
      case 'force':
        record(op, path, ['kind', 'value'])
        vector(op.value, path + '/value')
        break
      case 'attract':
        record(op, path, ['kind', 'target', 'strength', 'radius'])
        scalar(op.strength, path + '/strength')
        if ('radius' in op) positive(op.radius, path + '/radius')
        if (Array.isArray(op.target)) vector(op.target, path + '/target')
        else {
          record(op.target, path + '/target', ['binding'])
          name(op.target.binding, path + '/target/binding')
          if (!bindings.includes(op.target.binding)) bindings.push(op.target.binding)
        }
        break
      case 'drag':
        record(op, path, ['kind', 'rate'])
        scalar(op.rate, path + '/rate')
        check(op.rate >= 0, path + '/rate', 'negative drag')
        break
      case 'field':
        record(op, path, ['kind', 'field', 'scale'])
        name(op.field, path + '/field')
        check(
          Object.hasOwn(fields, op.field) && fields[op.field] === 'vec3',
          path + '/field',
          'expected a declared vector field',
        )
        scalar(op.scale ?? 1, path + '/scale')
        break
      default:
        check(false, path + '/kind', 'unknown pool behavior')
    }
  }
  return bindings
}

export function checkedFields(
  layout: Record<string, FieldType>,
  fields: readonly FieldSource[],
  limit: number,
) {
  check(Array.isArray(fields) && fields.length <= limit, '/pool/fields', 'field source capacity exceeded')
  createFields(layout, fields)
  return fields
}

/** Construct and fully validate the CPU-side plan before allocating a device resource. */
export function planPool(options: GpuParticlePoolOptions) {
  record(options, '/pool', [
    'capacity',
    'hz',
    'maxStepsPerUpdate',
    'commandCapacity',
    'behaviors',
    'plane',
    'movingSurface',
    'depth',
    'fieldTypes',
    'fields',
    'maxFields',
    'modules',
    'use',
    'attributes',
    'outputs',
    'materialInputs',
    'eventCapacity',
    'events',
    'material',
    'gpuChannels',
    'source',
    'publish',
    'updateMode',
    'subscribe',
    'sdf',
    'spawn',
  ])
  const { material, gpuChannels, subscribe, sdf: distance, spawn: sampler, ...raw } = options
  if ('gpuChannels' in options) stateOf(gpuChannels!)
  const registry = gpuChannels?.definitions
  function subscription() {
    if (!('subscribe' in options)) return
    const path = '/pool/subscribe'
    check(registry, '/pool/gpuChannels', 'subscribing requires a GPU channel registry')
    record(subscribe as unknown, path)
    const { burst, ...mapping } = subscribe!
    check(burst !== undefined, path + '/burst', 'expected a burst or template resolver')
    checkMapping(mapping, path, registry)
    return snapshot(mapping) as unknown as typeof mapping
  }
  const map = subscription()
  check(
    material === undefined || typeof material === 'function',
    '/pool/material',
    'expected a material factory',
  )
  const data = snapshot(raw) as unknown as Omit<GpuParticlePoolOptions, 'material'>
  const {
    capacity,
    hz = DEFAULT_SIMULATION_HZ,
    commandCapacity = 256,
    eventCapacity = 0,
    maxStepsPerUpdate = defaultPoolSteps,
    maxFields = 64,
    fieldTypes = {},
    fields = [],
    behaviors: ops = [],
    events = ['contact'],
  } = data
  integer(capacity, '/pool/capacity', 1, 1 << 20)
  integer(hz, '/pool/hz', 1, 4096)
  // An SDF can receive up to four impacts per fixed step. Reserve space
  // for the birth and death counters even when every event is enabled.
  const perTick = distance?.response === 'bounce' || distance?.response === 'slide' ? 4 : 1
  integer(
    maxStepsPerUpdate,
    '/pool/maxStepsPerUpdate',
    1,
    Math.min(65536, Math.floor((uintMax / capacity - 2) / perTick)),
  )
  integer(commandCapacity, '/pool/commandCapacity', 1, 1 << 16)
  integer(eventCapacity, '/pool/eventCapacity', 0, 1 << 20)
  integer(maxFields, '/pool/maxFields', 0, 1 << 16)
  check(
    Array.isArray(events) &&
      events.every(x => ['birth', 'death', 'contact'].includes(x)) &&
      new Set(events).size === events.length,
    '/pool/events',
    'expected distinct event kinds',
  )
  checkedFields(fieldTypes, fields, maxFields)
  const bindings = behaviors(ops, fieldTypes)
  const contact = data.plane === undefined ? undefined : plane(data.plane)
  const depth = data.depth
  const spawn = 'spawn' in options ? readSpawn(sampler) : undefined
  const sdf = 'sdf' in options ? readSdf(distance) : undefined
  const movingSurface = data.movingSurface
  if ('movingSurface' in data) {
    const path = '/pool/movingSurface'
    record(movingSurface as unknown, path, [
      'surface',
      'kind',
      'response',
      'once',
      'maxSurfaceSpeed',
      'friction',
      'restitution',
    ])
    check(
      movingSurface && !options[hostPlane] && !contact && !sdf && !depth,
      path,
      'choose one contact surface',
    )
    check(isPrimitive(movingSurface.kind), path + '/kind', 'expected plane, sphere or box')
    name(movingSurface.surface, path + '/surface')
    if ('maxSurfaceSpeed' in movingSurface) positive(movingSurface.maxSurfaceSpeed, path + '/maxSurfaceSpeed')
    response(movingSurface, path)
  }
  const captured = options[hostPlane] ?? movingSurface
  if (captured && !movingSurface) {
    check(!contact && !sdf && !depth, '/pool/plane', 'choose one contact surface')
    response(captured, '/pool/plane')
  }
  if (sdf) {
    check(!contact && !depth, '/pool/sdf', 'choose one plane, depth or signed distance receiver')
    response(sdf, '/pool/sdf')
  }
  if (depth !== undefined) {
    check(!contact, '/pool/depth', 'choose either plane or depth contact')
    record(depth, '/pool/depth', ['response', 'friction', 'restitution', 'once'])
    response(depth, '/pool/depth')
  }
  const profile = options[authored],
    provenance = options[provenanceKey]
  const spec: EmitterData = {}
  if ('use' in data) spec.use = data.use
  if ('attributes' in data) spec.attributes = data.attributes
  if ('outputs' in data) spec.outputs = data.outputs
  if ('updateMode' in data) {
    spec.updateMode = data.updateMode
  }
  if ('publish' in data) {
    check(registry, '/pool/gpuChannels', 'publishing requires a GPU channel registry')
    name(data.source, '/pool/source')
    spec.publish = data.publish
  } else check(!('source' in data), '/pool/source', 'a source name requires a publication')
  const moduleScope = data.modules === undefined ? {} : { modules: data.modules }
  const feed = options[inputLayout],
    authoredInputs = feed?.plan
  const sources = {
    fields: fieldTypes,
    ...(feed && { tables: feed.tables, channels: feed.channels }),
    ...(registry && { channels: registry }),
  }
  const emitter: Pick<EmitterPlan, 'init' | 'update' | 'outputs' | 'publish' | 'accesses'> = Object.keys(spec)
    .length
    ? compileEmitterData(spec, { ...sources, ...moduleScope }, '/pool')
    : { init: [], update: [], outputs: {}, accesses: [] }
  if (emitter.publish?.on === 'contact') {
    const receiver = contact ?? captured ?? depth ?? sdf
    check(receiver, '/pool/publish/on', 'contact publication requires a receiver')
    check(receiver.once !== false, '/pool/publish/on', 'publication requires a single contact per particle')
  }
  check(emitter.init.length <= 32, '/pool/attributes', 'at most 32 attributes')
  const shape = Object.fromEntries(emitter.init.map(({ name, type }) => [name, type]))
  const ports = data.materialInputs ?? {}
  record(ports, '/pool/materialInputs')
  check(Object.keys(ports).length <= 32, '/pool/materialInputs', 'at most 32 material inputs')
  const materialReads = Object.entries(ports).map(([key, binding]) => {
    const path = child('/pool/materialInputs', key)
    name(key, path)
    record(binding, path)
    const scope = { ...sources, attributes: shape }
    if (binding.type === 'vec4') {
      record(binding, path, ['type', 'components'])
      const at = path + '/components'
      check(
        Array.isArray(binding.components) && binding.components.length === 4,
        at,
        'expected four scalar reads',
      )
      const lanes = binding.components.map((lane, i) =>
        compileDataRead(lane, 'float', scope, 'output', child(at, i)),
      )
      const [x, y, z, w] = lanes
      return {
        key,
        type: 'vec4' as const,
        lanes: lanes.map(v => v.ir),
        accesses: lanes.flatMap(v => v.accesses),
        evaluate: (state: Context) =>
          Object.freeze([
            x.evaluate(state),
            y.evaluate(state),
            z.evaluate(state),
            w.evaluate(state),
          ] as const),
      }
    }
    record(binding, path, ['type', 'read'])
    return { key, ...compileDataRead(binding.read, binding.type, scope, 'output', path + '/read') }
  })
  const channels = registry
    ? {
        ...channelStorage(
          [...emitter.accesses, ...materialReads.flatMap(x => x.accesses)],
          registry,
          emitter.publish?.channel,
          capacity,
          data.updateMode !== 'fixed' && emitter.update.length > 0,
          map,
        ),
        source: data.source,
        definitions: registry,
      }
    : undefined
  if (channels)
    check(
      channels.names.length > 0,
      '/pool/gpuChannels',
      'expected a channel read, subscription or publication',
    )
  const path = options[trajectory]
  const poseColumns = profile ? poolPoseColumns(profile, options[forcePose] || !!path) : 0
  const motionCount = motionColumns(profile, !!path)
  const frame = emitter.update.length > 0 && (data.updateMode === 'frame' || !!channels?.frame)
  const control = frame || !!channels?.control
  const { stride, groups, rangeWords, sizes } = poolStorage({
    capacity,
    commandCapacity,
    eventCapacity,
    maxFields,
    channels,
    frame,
    authoredInputs,
    attachment: options[attachment],
    trajectory: path,
    motionColumns: motionCount,
    wake: !path && profile?.motion.sweep?.kind === 'wake',
    bindings: bindings.length + (movingSurface ? motionRows * maxStepsPerUpdate : Number(!!captured)),
    attributes: emitter.init.length,
    reads: materialReads.length,
    authored: !!profile,
    poseColumns,
    depth: !!depth,
    ids: provenance,
  })
  const attributes = Object.fromEntries(
    emitter.init.map(({ name, type }, i) => [name, { type, offset: 112 + i * 16 }]),
  )
  const inputs = Object.fromEntries(
    materialReads.map(({ key, type }, i) => [key, { type, offset: 112 + (emitter.init.length + i) * 16 }]),
  )
  const layout: GpuParticleLayout = freeze({
    stride,
    positionAge: 0,
    velocityLifetime: 16,
    tintGain: 32,
    normalSize: 48,
    identity: 64,
    offsetSize: 80,
    outputTintGain: 96,
    attributes,
    inputs,
  } as const)
  return freeze({
    capacity,
    hz,
    groups,
    maxStepsPerUpdate,
    commandCapacity,
    commandWords: rangeWords,
    eventCapacity,
    profile,
    depth,
    sdf,
    spawn,
    provenance,
    motionColumns: motionCount,
    attachment: options[attachment],
    captured,
    movingSurface,
    path,
    frame,
    control,
    authoredInputs,
    events,
    fieldTypes,
    fieldNames: Object.keys(fieldTypes),
    fields,
    maxFields,
    bindings,
    ops,
    contact,
    layout,
    emitter,
    materialReads,
    sizes,
    channels,
    poseColumns,
  })
}
export type PoolPlan = ReturnType<typeof planPool>

export function checkLimits(plan: PoolPlan, limits: GPUSupportedLimits) {
  const path = '/pool/device'
  if (plan.sdf || plan.spawn)
    check(
      surfaceLimit(!!plan.sdf, !!plan.spawn, !!plan.depth, limits),
      path,
      'insufficient device texture bindings for surface sampling',
    )
  if (plan.channels?.subscription)
    check(
      limits.maxBindGroups >= 2 &&
        limits.maxStorageBuffersPerShaderStage >= 7 &&
        limits.maxUniformBuffersPerShaderStage >= 1 &&
        limits.maxUniformBufferBindingSize >= 16 &&
        Math.ceil(plan.channels.rows / width) <= limits.maxComputeWorkgroupsPerDimension,
      path + '/subscribe',
      'channel subscription exceeds device binding or scan limits',
    )
  if (plan.depth)
    check(
      limits.maxBindGroups >= 2 && limits.maxSampledTexturesPerShaderStage >= 1,
      path + '/depth',
      'depth contact needs a sampled texture and a second bind group',
    )
  check(
    limits.maxStorageBuffersPerShaderStage >= 6 && limits.maxBindingsPerBindGroup >= 6,
    path,
    'at least six compute storage bindings are required',
  )
  check(
    limits.maxComputeWorkgroupSizeX >= width &&
      limits.maxComputeInvocationsPerWorkgroup >= width &&
      limits.maxComputeWorkgroupStorageSize >= 4 * width &&
      limits.maxComputeWorkgroupsPerDimension >= plan.groups,
    path,
    'particle workgroups exceed the device limits',
  )
  for (const [name, bytes] of Object.entries(plan.sizes)) {
    check(
      bytes <= Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize),
      child(path, name),
      'storage buffer exceeds the device limit',
    )
  }
}

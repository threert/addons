import { outputsOf } from '../renderers/index.ts'
import { child, fail } from '../error.ts'
import { planMotion, type MotionPlan } from './resident.ts'
export { planMotion, type MotionPlan, type MotionOptions } from './resident.ts'
import { bindingCost } from './bindings.ts'
import { materialStreamUsage } from '../compatibility.ts'
import { particleSortCost, sortBlock } from '../sorting/index.ts'
import { planPools, type PoolPlans, type PoolExecutionPlan, type PoolPolicy } from './pool.ts'
import { planWeaponRibbons, reservedPoolBytes, type WeaponRibbonPlan } from './weapon-ribbons.ts'
import { trailPoints } from './trails.ts'
export type { PoolExecutionPlan, PoolPolicy, PoolOutputPlan } from './pool.ts'
export type {
  ConcurrencyDecision,
  ConcurrencyEstimate,
  ConcurrencyPolicy,
  ConcurrencyWeights,
} from './concurrency.ts'
import { maxCandidates } from './limits.ts'
import type { MaterialProgramSpec } from '../material-types.ts'
import type { MaterialVariantBudget } from '../analysis/variants.ts'
import type { Channel, EmitterProfile, EffectProgram } from '../types.ts'
import type { DataAccess } from '../data/types.ts'
import type { GpuChannelBursts } from '../channels/index.ts'
import type { GpuSurfaceLayout } from '../surfaces/device.ts'

export type ExecutionPath = 'cpu' | 'vertex' | 'compute'
export type ExecutionMode = 'auto' | ExecutionPath
export const workgroupSize = 64
export const instanceStride = 24

/** Only values cross the compiler boundary. No dependency on a renderer or the DOM. */
export interface ExecutionCapabilities {
  readonly webgpu: boolean
  readonly compute: boolean
  readonly maxBufferSize: number
  readonly maxStorageBufferBindingSize: number
  readonly maxStorageBuffersPerShaderStage: number
  readonly maxBindingsPerBindGroup?: number
  readonly maxBindGroups?: number
  readonly maxDynamicUniformBuffersPerPipelineLayout?: number
  readonly maxUniformBuffersPerShaderStage?: number
  readonly maxUniformBufferBindingSize?: number
  readonly maxComputeWorkgroupStorageSize?: number
  readonly maxComputeWorkgroupsPerDimension: number
  readonly maxComputeWorkgroupSizeX: number
  readonly maxComputeInvocationsPerWorkgroup: number
  readonly maxSampledTexturesPerShaderStage: number
  readonly maxTextureDimension2D: number
  readonly maxTextureDimension3D?: number
  readonly maxVertexAttributes: number
  readonly maxVertexBuffers: number
  readonly maxVertexBufferArrayStride: number
  readonly maxInterStageShaderVariables?: number
}
// Conservative WebGPU limits. Without an initialized device only vertex shaders
// can be prepared for a future draw, compute dispatches require a live device.
const limits: Required<ExecutionCapabilities> = {
  webgpu: true,
  compute: false,
  maxBufferSize: 256 * 1024 ** 2,
  maxStorageBufferBindingSize: 128 * 1024 ** 2,
  maxStorageBuffersPerShaderStage: 8,
  maxComputeWorkgroupsPerDimension: 65535,
  maxComputeWorkgroupSizeX: 256,
  maxComputeInvocationsPerWorkgroup: 256,
  maxSampledTexturesPerShaderStage: 16,
  maxTextureDimension2D: 8192,
  maxTextureDimension3D: 2048,
  maxVertexAttributes: 16,
  maxVertexBuffers: 8,
  maxVertexBufferArrayStride: 2048,
  maxInterStageShaderVariables: 16,
  maxBindGroups: 4,
  maxBindingsPerBindGroup: 1000,
  maxComputeWorkgroupStorageSize: 16384,
  maxDynamicUniformBuffersPerPipelineLayout: 8,
  maxUniformBuffersPerShaderStage: 12,
  maxUniformBufferBindingSize: 65536,
}
// The planner, offline inspector and WebGPU bridge all use this same list.
export { executionLimitKeys } from '../device-contract.generated.ts'

interface Common {
  readonly mode?: ExecutionMode
  readonly capabilities?: Partial<ExecutionCapabilities>
  readonly views?: number
}
export interface EmitterOptions extends Common {
  readonly capacity: number
  readonly vertices: number
  readonly curveRows?: number
  /** Needed for exact vector widths of dynamic material sources. */
  readonly material?: MaterialProgramSpec
  /** Number of vertex texture pages once compatible bindings are pooled. */
  readonly bindingTextures?: number
  readonly accesses?: readonly DataAccess[]
}
export interface ExecutionOptions extends Common {
  /** Allow independent resident simulations to share command buffers. Defaults to true. */
  readonly batchSubmissions?: boolean
  /** Host instance ceiling used when evaluating standard draw candidates. */
  readonly maxParticles?: number
  /** A library cap can switch groups of automatic draws back to shared pool shaders. */
  readonly variantBudget?: MaterialVariantBudget
  readonly pool?: PoolPolicy
  /** Reserve an additional varying for the previous clip position. */
  readonly particleMotion?: boolean
  /** Histories retained by each device trail view. */
  readonly maxTrails?: number
  /** Maximum number of independent ribbon window histories. */
  readonly maxRibbons?: number
  /** Host surface names with a live depth provider, for offline planning. */
  readonly depthSurfaces?: readonly string[]
  /** Host-provided distance volumes, skinned mesh samplers and static plane snapshots. */
  readonly gpuSurfaces?: GpuSurfaceLayout
  /** Definitions of channels supplied by the host's shared device registry. */
  readonly gpuChannels?: Readonly<Record<string, Channel>>
  readonly channelBursts?: GpuChannelBursts
  readonly maxPlays?: number
  /** Geometry vertex count per emitter. Unknown meshes use a conservative quad estimate. */
  readonly vertices?: Readonly<Record<string, number>>
}
export interface ExecutionCost {
  /** Included in workgroups, storageBytes and uploadBytes on the device path. */
  readonly sort?: Readonly<ReturnType<typeof particleSortCost>>
  readonly capacity: number
  readonly vertices: number
  readonly views: number
  /** Calls to the opacity and three-axis size evaluator at full occupancy. */
  readonly evaluations: number
  /** Dynamic float count per instance and its full-capacity buffer. */
  readonly bindingComponents: number
  readonly bindingBytes: number
  /** Explicit curve costs for this output before cross-output pooling. */
  readonly bindingKeyLoadsPerVertex: number
  readonly bindingCurveBytes: number
  readonly vertexEvaluations: number
  /** Worst-case header and source-key loads, before any early returns. */
  readonly keyLoadsPerEvaluation: number
  readonly workgroups: number
  /** Extra GPU storage and uploads beyond the common 24-float instance stream. */
  readonly storageBytes: number
  readonly uploadBytes: number
  readonly sharedInstanceBytes: number
}
export interface ExecutionPlan {
  readonly path: ExecutionPath
  readonly requested: ExecutionMode
  readonly available: readonly ExecutionPath[]
  readonly rejected: Readonly<Partial<Record<ExecutionPath, string>>>
  readonly reason: string
  /** Retained particle data operations evaluated once on the host per update. */
  readonly hostAccesses: readonly DataAccess[]
  readonly cost: ExecutionCost
  readonly stages: {
    readonly motion: ExecutionPath | 'mixed'
    readonly data: 'cpu' | 'compute' | 'none'
    readonly sort?: 'cpu' | 'compute'
    readonly bindings: 'cpu' | 'vertex' | 'mixed' | 'none'
    readonly attributes: ExecutionPath
    readonly geometry: 'vertex'
  }
}

/** Output-specific costs describe main, or the first active stateless output if
 * main is hidden. Workgroups, storage and uploads include the shared simulation
 * or launch tables once, with per-view costs in outputs. */
export interface LayerExecutionPlan extends ExecutionPlan {
  readonly pool?: PoolExecutionPlan
  readonly motionByTrack: Readonly<Record<string, MotionPlan>>
  readonly outputs: Readonly<Record<string, ExecutionPlan>>
}
function integer(n: number, name: string, minimum = 1) {
  if (!Number.isSafeInteger(n) || n < minimum)
    throw RangeError(name + ' must be a safe integer >= ' + minimum)
  return n
}
const paths: readonly ExecutionPath[] = ['cpu', 'vertex', 'compute']
export function checkedCapabilities(caps: Partial<ExecutionCapabilities> | undefined) {
  const result = { ...limits, ...caps }
  for (const [key, n] of Object.entries(result)) {
    if (key === 'webgpu' || key === 'compute') {
      if (typeof n !== 'boolean') throw TypeError('Expected boolean ' + key)
    } else {
      if (typeof n !== 'number') throw TypeError('Expected numeric ' + key)
      integer(n, key, 0)
    }
  }
  return result
}
function keyLoads(profile: EmitterProfile) {
  const { opacity, size } = profile.output
  const keys = ['x', 'y', 'z'] as const
  const axes = keys.map(k => (Array.isArray(size) ? size.length : (size?.[k].length ?? 0)))
  const counts = [opacity?.length ?? 0, ...axes]
  if (counts.some(n => n > 16)) throw RangeError('More than 16 lifetime keys in one channel')
  return 4 + counts.reduce((a, b) => a + b, 0)
}
const lifetimes = {
  attribute: 'particle',
  channel: 'retained',
  field: 'frame',
  table: 'play',
  particle: 'particle',
} as const
/** Retained writes are host operations. They must not run once per camera or vertex. */
function checkAccess(a: DataAccess) {
  if (!Object.hasOwn(lifetimes, a.kind)) throw TypeError('Unknown data kind at ' + a.pointer)
  if (a.mode !== 'read' && a.mode !== 'write') throw TypeError('Unknown data mode at ' + a.pointer)
  if (!['float', 'vec3', 'uint'].includes(a.type)) throw TypeError('Unknown value type at ' + a.pointer)
  if (a.kind === 'field' && a.type === 'uint') throw TypeError('Field requires float or vec3 at ' + a.pointer)
  if (!['init', 'update', 'publish', 'output'].includes(a.phase))
    throw TypeError('Unknown data phase at ' + a.pointer)
  if (a.mode === 'write') {
    const legal =
      (a.kind === 'attribute' && (a.phase === 'init' || a.phase === 'update')) ||
      (a.kind === 'channel' && a.phase === 'publish')
    if (!legal) throw TypeError('Illegal ' + a.kind + ' write in ' + a.phase + ' at ' + a.pointer)
  }
  if (a.kind === 'channel' && a.mode === 'read' && a.phase !== 'update' && a.phase !== 'output')
    throw TypeError('Retained messages require update or output at ' + a.pointer)
  if (a.kind === 'particle' && a.name === 'delta' && a.phase !== 'update')
    throw TypeError('Particle delta requires update at ' + a.pointer)
  if (a.lifetime !== lifetimes[a.kind]) throw TypeError('Unexpected ' + a.kind + ' lifetime at ' + a.pointer)
}

/** Choose an attribute route for one draw stream before allocating a batch.
 * Motion for an entire layer is planned by planExecution. */
export function planEmitter(profile: EmitterProfile, options: EmitterOptions): ExecutionPlan {
  if (profile.meshSelection)
    fail('/settings/meshSelection', 'mesh selection requires a layer with a resident particle pool')
  const requested = options.mode ?? 'auto',
    caps = checkedCapabilities(options.capabilities)
  if (requested !== 'auto' && !paths.includes(requested))
    throw TypeError('Unknown execution mode ' + requested)
  const capacity = integer(options.capacity, 'capacity')
  const vertices = integer(options.vertices, 'vertices')
  const views = integer(options.views ?? 1, 'views')
  const rows = integer(options.curveRows ?? 4, 'curveRows')
  const vertexEvaluations = integer(capacity * vertices * views, 'vertex evaluations')
  const trail = profile.output.shape.kind === 'trail'
  const sharedInstanceBytes = trail ? 0 : integer(capacity * instanceStride * 4, 'instance bytes')
  const keyLoadsPerEvaluation = keyLoads(profile)
  const workgroups = Math.ceil(capacity / workgroupSize)
  const bindings = bindingCost(profile.output, options.material)
  const bindingTextures = integer(options.bindingTextures ?? (bindings.curves ? 1 : 0), 'bindingTextures', 0)
  if (
    !trail &&
    bindingTextures &&
    (bindingTextures > caps.maxSampledTexturesPerShaderStage || caps.maxTextureDimension2D < 17)
  )
    throw RangeError('Material binding textures exceed vertex shader limits')
  if (!trail && bindings.components > 20)
    throw RangeError('Particle material exceeds 20 dynamic float components')
  const extra = Math.ceil(bindings.components / 4)
  const bindingBytes = integer(bindings.components * 4 * capacity, 'material binding bytes', 0)
  const streams = materialStreamUsage(options.material)
  const buffers = 4 + Number(extra > 0) + streams.buffers
  const slots = 9 + extra + streams.attributes
  const rejected: Partial<Record<ExecutionPath, string>> = {}
  const hostAccesses = Object.freeze(
    (options.accesses ?? []).map(access => {
      checkAccess(access)
      return Object.freeze({ ...access })
    }),
  )
  if (
    !trail &&
    (sharedInstanceBytes > caps.maxBufferSize ||
      caps.maxVertexBufferArrayStride < Math.max(instanceStride * 4, streams.stride) ||
      caps.maxVertexAttributes < slots ||
      caps.maxVertexBuffers < buffers ||
      bindingBytes > caps.maxBufferSize)
  )
    throw RangeError('Instance stream exceeds the device vertex or buffer limits')
  if (!trail && (caps.maxVertexAttributes < slots + 1 || caps.maxVertexBuffers < buffers + 1))
    rejected.cpu = rejected.compute = 'Opacity and size require an additional instance attribute'
  // Compute uses the lifetime texture in a separate shader stage. The
  // vertex path must have room for that texture beside all binding pages.
  if (bindingTextures >= caps.maxSampledTexturesPerShaderStage)
    rejected.vertex = 'Opacity and size require an additional vertex texture'
  if (!caps.webgpu) rejected.compute = rejected.vertex = 'WebGPU is unavailable'
  else if (caps.maxSampledTexturesPerShaderStage < 1 || caps.maxTextureDimension2D < Math.max(rows, 17))
    rejected.compute = rejected.vertex = 'Shader curve textures exceed the device limits'
  else if (!caps.compute) rejected.compute = 'No initialized compute device'
  else if (sharedInstanceBytes > caps.maxStorageBufferBindingSize || caps.maxStorageBuffersPerShaderStage < 2)
    rejected.compute = 'The instance stream or two storage bindings exceed the device limits'
  else if (
    workgroups > caps.maxComputeWorkgroupsPerDimension ||
    Math.min(caps.maxComputeWorkgroupSizeX, caps.maxComputeInvocationsPerWorkgroup) < workgroupSize
  )
    rejected.compute = 'The dispatch exceeds the device workgroup limits'
  if (trail) rejected.vertex = rejected.compute = 'Trail heads require host history updates'
  const sort = profile.output.sort
  if (
    sort &&
    !rejected.compute &&
    (caps.maxStorageBuffersPerShaderStage < (bindings.components ? 7 : 5) ||
      Math.ceil(2 ** Math.ceil(Math.log2(capacity)) / sortBlock) > caps.maxComputeWorkgroupsPerDimension ||
      (caps.maxComputeWorkgroupStorageSize ?? 16384) < 2048)
  )
    rejected.compute = 'Particle sorting exceeds the compute storage or workgroup limits'
  const available = paths.filter(p => !rejected[p])
  if (!available.length)
    throw RangeError('No supported attribute path: ' + Object.values(rejected).join(', '))
  // This is a reuse heuristic in key loads, not a timing estimate. Avoid a new
  // dispatch for tiny groups and for geometry with little repeated work.
  const reuse = integer((vertexEvaluations - capacity) * keyLoadsPerEvaluation, 'key load savings', 0)
  const resident =
    requested === 'auto' &&
    !rejected.compute &&
    planMotion(profile, {
      capacity,
      capabilities: caps,
      accesses: hostAccesses,
    }).path === 'compute'
  let path: ExecutionPath, reason: string
  if (requested !== 'auto' && !rejected[requested]) {
    path = requested
    reason = 'Explicit ' + path + ' attribute evaluation'
  } else if (
    !rejected.compute &&
    (sort || resident || rejected.vertex || (capacity >= 32 && reuse >= 16384))
  ) {
    path = 'compute'
    reason = sort
      ? 'Keep sorted particle rows on the device'
      : resident
        ? 'Keep the draw stream writable for resident particle motion'
        : 'Share one evaluation per instance across ' + vertices + ' vertices and ' + views + ' view(s)'
  } else if (!rejected.vertex) {
    path = 'vertex'
    reason = rejected.compute ?? 'Small draw, avoid a separate dispatch and extra instance buffers'
  } else {
    path = 'cpu'
    reason = rejected.vertex
  }
  if (requested !== 'auto' && requested !== path)
    reason = requested + ' unavailable (' + rejected[requested] + '), using ' + path
  const evaluations = path === 'vertex' ? vertexEvaluations : capacity
  const sorting =
    sort && path === 'compute'
      ? Object.freeze(particleSortCost(sort, capacity, bindings.components))
      : undefined
  const cost: ExecutionCost = Object.freeze({
    capacity,
    vertices,
    views,
    keyLoadsPerEvaluation,
    sharedInstanceBytes,
    vertexEvaluations,
    evaluations,
    workgroups: path === 'compute' ? workgroups + (sorting?.workgroups ?? 0) : 0,
    ...(sorting && { sort: sorting }),
    bindingComponents: bindings.components,
    bindingBytes,
    bindingKeyLoadsPerVertex: bindings.keys,
    bindingCurveBytes: bindings.curves * 17 * 16,
    storageBytes:
      bindingBytes + (trail || path === 'vertex' ? 0 : 16 * capacity) + (sorting?.deviceBytes ?? 0),
    uploadBytes:
      bindingBytes + (!trail && path === 'cpu' ? 16 * capacity : 0) + (sorting?.uploadedBytes ?? 0),
  })
  return Object.freeze({
    path,
    requested,
    reason,
    cost,
    hostAccesses,
    stages: Object.freeze({
      motion: 'cpu',
      data: hostAccesses.length || bindings.components ? 'cpu' : 'none',
      bindings: bindings.stage,
      attributes: path,
      geometry: 'vertex',
      ...(sort && { sort: path === 'compute' ? ('compute' as const) : ('cpu' as const) }),
    } as const),
    available: Object.freeze(available),
    rejected: Object.freeze(rejected),
  })
}

/** One read-only launch table per burst width and slot. Its consumers are
 * indexed draws, with no instance streams or per-particle simulation state. */
function stateless(
  p: EffectProgram,
  name: string,
  pool: PoolExecutionPlan,
  options: ExecutionOptions,
): LayerExecutionPlan {
  const groups = pool.stateless!
  const profile = groups[0].emitter.settings
  const capacity = integer(pool.capacity * pool.slots, 'stateless capacity')
  const views = integer(options.views ?? 1, 'views')
  const outputs: Record<string, ExecutionPlan> = Object.create(null)
  for (const [id, o] of outputsOf(profile)) {
    if (!groups[0].outputs.includes(id)) continue
    const vertices = integer(
      o.shape.kind === 'mesh' ? (options.vertices?.[name + '/' + id] ?? options.vertices?.[name] ?? 4) : 4,
      'vertices',
    )
    const vertexEvaluations = integer(capacity * vertices * views, 'vertex evaluations')
    const bindings = bindingCost(o, p.materialPlan?.specs[o.material])
    // Each output owns an atlas for every draw. Animated gain reads a
    // second row group from the lifetime texture in the same vertex.
    const loads =
      keyLoads({ ...profile, output: o }) +
      (Array.isArray(o.gain) ? keyLoads({ ...profile, output: { ...o, opacity: o.gain } }) : 0)
    const cost: ExecutionCost = Object.freeze({
      capacity,
      vertices,
      views,
      evaluations: vertexEvaluations,
      vertexEvaluations,
      bindingComponents: bindings.components,
      bindingBytes: 0,
      bindingKeyLoadsPerVertex: bindings.keys,
      bindingCurveBytes: bindings.curves * 17 * 16 * groups.length * (pool.batchSlots ? 1 : pool.slots),
      keyLoadsPerEvaluation: loads,
      workgroups: 0,
      storageBytes: 0,
      uploadBytes: 0,
      sharedInstanceBytes: 0,
    })
    outputs[id] = Object.freeze({
      path: 'vertex',
      requested: options.mode ?? 'auto',
      reason: pool.reason,
      cost,
      hostAccesses: Object.freeze([]),
      available: Object.freeze(['vertex'] as const),
      rejected: Object.freeze({}),
      stages: Object.freeze({
        motion: 'vertex',
        data: 'none',
        bindings: bindings.stage === 'none' ? 'none' : 'vertex',
        attributes: 'vertex',
        geometry: 'vertex',
      } as const),
    })
  }
  const first = outputs.main ?? outputs[groups[0].outputs[0]]
  const cost = Object.freeze({
    ...first.cost,
    storageBytes: pool.storageBytes,
    uploadBytes: pool.uploadBytes,
  })
  const motionByTrack: Record<string, MotionPlan> = Object.create(null)
  for (const group of groups)
    for (const track of group.tracks)
      motionByTrack[track.key] = Object.freeze({
        path: 'vertex',
        kind: 'analytic',
        reason: pool.reason,
        birthBytes: group.stride * 16,
        stateBytes: 0,
      })
  return Object.freeze({
    ...first,
    cost,
    pool,
    outputs: Object.freeze(outputs),
    motionByTrack: Object.freeze(motionByTrack),
  })
}

function pooled(
  p: EffectProgram,
  key: string,
  name: string,
  pool: PoolExecutionPlan,
  options: ExecutionOptions,
): LayerExecutionPlan {
  const layer = p.layers[key]
  if (layer.type !== 'emitter') throw TypeError('Expected a particle emitter')
  const profile = layer.settings
  const capacity = integer(pool.capacity * pool.slots, 'pool capacity')
  const views = integer(options.views ?? 1, 'views')
  const data = !!p.data?.emitters[key]
  const outputs: Record<string, ExecutionPlan> = Object.create(null)
  for (const [id, o] of outputsOf(profile)) {
    const plan = pool.outputs[id]
    const vertices = integer(
      o.shape.kind === 'trail'
        ? 2 * trailPoints
        : o.shape.kind === 'mesh'
          ? (options.vertices?.[name + '/' + id] ?? options.vertices?.[name] ?? 4)
          : 6,
      'vertices',
    )
    const vertexEvaluations = integer(
      (plan.trails ? plan.trails * pool.slots : capacity) * vertices * views,
      'vertex evaluations',
    )
    const bindings = bindingCost(o, p.materialPlan?.specs[o.material])
    const storageBytes = plan.deviceBytes * pool.slots,
      uploadBytes = plan.uploadedBytes * pool.slots
    const workgroups = plan.workgroups * pool.slots
    const sort =
      o.sort &&
      Object.freeze({
        deviceBytes: storageBytes,
        uploadedBytes: uploadBytes,
        workgroups,
        dispatches: plan.dispatches * pool.slots,
      })
    const cost: ExecutionCost = Object.freeze({
      capacity,
      vertices,
      views,
      evaluations: vertexEvaluations,
      vertexEvaluations,
      bindingComponents: bindings.components,
      bindingBytes: 0,
      bindingKeyLoadsPerVertex: bindings.keys,
      bindingCurveBytes: bindings.curves * 17 * 16 * pool.slots,
      keyLoadsPerEvaluation: keyLoads({ ...profile, output: o }),
      workgroups,
      storageBytes,
      uploadBytes,
      sharedInstanceBytes: 0,
      ...(sort && { sort }),
    })
    outputs[id] = Object.freeze({
      path: 'compute',
      requested: options.mode ?? 'auto',
      reason: pool.reason,
      cost,
      hostAccesses: Object.freeze([]),
      available: Object.freeze(['compute'] as const),
      rejected: Object.freeze({}),
      stages: Object.freeze({
        motion: 'compute',
        data: data ? 'compute' : 'none',
        bindings: bindings.stage === 'none' ? 'none' : 'vertex',
        attributes: 'vertex',
        geometry: 'vertex',
        ...(sort && { sort: 'compute' as const }),
      } as const),
    })
  }
  // The layer total owns one simulation and all views. Individual outputs
  // contain only their own draw allocations and post-simulation work.
  const cost: ExecutionCost = Object.freeze({
    ...outputs.main.cost,
    storageBytes: pool.storageBytes,
    uploadBytes: pool.uploadBytes,
    workgroups:
      pool.slots *
      (2 * pool.workgroups +
        2 +
        pool.routeWorkgroups +
        pool.stageWorkgroups +
        pool.channelWorkgroups +
        pool.outputWorkgroups),
  })
  const motionByTrack: Record<string, MotionPlan> = Object.create(null)
  for (const [name, { rule }] of Object.entries(p.tracks)) {
    if (rule.kind === 'burst' && rule.layer === key)
      motionByTrack[name] = Object.freeze({
        path: 'compute',
        kind: 'persistent',
        reason: pool.reason,
        birthBytes: pool.commandBytes,
        stateBytes: rule.count * pool.recordBytes,
      })
  }
  return Object.freeze({
    ...outputs.main,
    cost,
    pool,
    outputs: Object.freeze(outputs),
    motionByTrack: Object.freeze(motionByTrack),
  })
}

/** Per-emitter reservation for one simultaneous activation of each track per play.
 * Renderers can replan pooled batches when they grow beyond this reservation. */
export function planExecution(
  program: EffectProgram,
  options: ExecutionOptions = {},
): Readonly<Record<string, LayerExecutionPlan>> {
  return planLibraryExecution([program], options).roots.get(program)!
}

export interface LibraryExecution {
  /** Paths include nested part names, relative to each root. */
  readonly roots: ReadonlyMap<EffectProgram, Readonly<Record<string, LayerExecutionPlan>>>
  /** One decision per compiled emitter even when it is shared by many roots. */
  readonly pools?: ReadonlyMap<EffectProgram, PoolPlans>
  readonly ribbons?: WeaponRibbonPlan
}

/** Reserve for the whole library before estimating any one effect. A common
 * child inherits the most demanding transform across all of its placements. */
export function planLibraryExecution(
  programs: readonly EffectProgram[],
  options: ExecutionOptions = {},
): LibraryExecution {
  if (!Array.isArray(programs) || !programs.length) fail('/effects', 'expected one or more compiled effects')
  if (options.batchSubmissions !== undefined && typeof options.batchSubmissions !== 'boolean')
    fail('/batchSubmissions', 'expected a boolean')
  if (
    options.maxParticles !== undefined &&
    (!Number.isSafeInteger(options.maxParticles) ||
      options.maxParticles < 0 ||
      options.maxParticles > maxCandidates)
  )
    fail('/maxParticles', 'expected a nonnegative integer at most ' + maxCandidates)
  if (options.particleMotion !== undefined && typeof options.particleMotion !== 'boolean')
    fail('/particleMotion', 'expected a boolean')
  if (options.channelBursts !== undefined && options.gpuChannels === undefined)
    fail('/channelBursts', 'channel subscriptions require a GPU registry')
  if (options.gpuChannels !== undefined && options.pool === undefined)
    fail('/gpuChannels', 'a device channel registry requires the runtime particle pool')
  if (options.gpuSurfaces !== undefined && options.pool === undefined)
    fail('/gpuSurfaces', 'device surface sampling requires the runtime particle pool')
  if (options.mode !== undefined && options.mode !== 'auto' && !paths.includes(options.mode))
    throw TypeError('Unknown execution mode ' + options.mode)
  const maxPlays = integer(options.maxPlays ?? 1, 'maxPlays')
  const pools =
    options.pool === undefined
      ? undefined
      : planPools(programs, {
          ...options,
          pool: options.pool,
          maxPlays,
          capabilities: checkedCapabilities(options.capabilities),
        })
  const roots = new Map<EffectProgram, Readonly<Record<string, LayerExecutionPlan>>>()
  for (const program of programs) roots.set(program, projectExecution(program, options, maxPlays, pools))
  const ribbons =
    pools &&
    options.pool &&
    planWeaponRibbons(programs, {
      ...options,
      pool: options.pool,
      maxPlays,
      reservedBytes: reservedPoolBytes(pools),
    })
  return { roots, ...(pools && { pools }), ...(ribbons && ribbons.path !== 'none' && { ribbons }) }
}

function projectExecution(
  program: EffectProgram,
  options: ExecutionOptions,
  maxPlays: number,
  policies?: ReadonlyMap<EffectProgram, PoolPlans>,
) {
  const plans: Record<string, LayerExecutionPlan> = Object.create(null)
  function visit(p: EffectProgram, prefix: string) {
    const counts = new Map<string, number>()
    for (const [key, track] of Object.entries(p.tracks)) {
      if (track.rule.kind !== 'burst') continue
      const layer = track.rule.layer
      counts.set(layer, (counts.get(layer) ?? 0) + p.bounds[key].particles)
    }
    const entries = Object.entries(p.layers).filter(([, layer]) => layer.type === 'emitter')
    const accesses = p.data?.accesses ?? []
    const rows =
      4 * entries.reduce((n, [, l]) => n + (l.type === 'emitter' ? outputsOf(l.settings).length : 0), 0)
    for (const [key, layer] of entries) {
      if (layer.type !== 'emitter') continue
      const name = prefix + key
      const pool = policies?.get(p)?.[key]
      if (!pool && layer.settings.meshSelection)
        fail(
          child('/layers', key) + '/settings/meshSelection',
          'mesh selection requires an enabled runtime particle pool',
        )
      if (!pool && layer.simulation?.stages)
        fail(
          child('/layers', key) + '/simulation/stages',
          'simulation stages require an enabled runtime particle pool',
        )
      if (pool?.path === 'stateless') {
        plans[name] = stateless(p, name, pool, options)
        continue
      }
      if (pool?.path === 'pool') {
        plans[name] = pooled(p, key, name, pool, options)
        continue
      }
      const emitter = p.data?.emitters[key]
      const data = [
        ...new Set([
          ...(emitter?.accesses ?? []),
          ...accesses.filter(
            a => a.kind === 'attribute' && a.pointer.startsWith('/layers/' + key + '/settings/'),
          ),
        ]),
      ]
      const outputs: Record<string, ExecutionPlan> = Object.create(null)
      const motionByTrack: Record<string, MotionPlan> = Object.create(null)
      const capacity = Math.max(1, (counts.get(key) ?? 0) * maxPlays)
      for (const [id, output] of outputsOf(layer.settings)) {
        outputs[id] = planEmitter(
          { ...layer.settings, output },
          {
            ...options,
            capacity,
            curveRows: rows,
            accesses: data,
            material: p.materialPlan?.specs[output.material],
            vertices: options.vertices?.[name + '/' + id] ?? options.vertices?.[name] ?? 4,
          },
        )
      }
      const writable = Object.values(outputs).every(o => o.path === 'compute')
      const routes = new Set<MotionPlan['path']>()
      for (const [track, { rule }] of Object.entries(p.tracks)) {
        if (rule.kind !== 'burst' || rule.layer !== key) continue
        const plan = planMotion(layer.settings, {
          ...options,
          capacity: rule.count,
          accesses: data,
          simulation: layer.simulation ?? emitter,
        })
        const route: MotionPlan =
          !writable && plan.path === 'compute'
            ? Object.freeze({
                path: 'cpu',
                kind: 'reference',
                reason: 'Output is not a writable storage stream',
                birthBytes: 0,
                stateBytes: 0,
              })
            : plan
        motionByTrack[track] = route
        routes.add(route.path)
      }
      const motion = routes.size > 1 ? 'mixed' : routes.has('compute') ? 'compute' : 'cpu'
      for (const [id, out] of Object.entries(outputs)) {
        outputs[id] = Object.freeze({
          ...out,
          stages: Object.freeze({
            ...out.stages,
            motion,
            data: emitter ? ('cpu' as const) : out.stages.data,
          }),
        })
      }
      plans[name] = Object.freeze({
        ...outputs.main,
        ...(pool && { pool }),
        outputs: Object.freeze(outputs),
        motionByTrack: Object.freeze(motionByTrack),
      })
    }
    for (const [name, part] of Object.entries(p.parts)) visit(part.program, prefix + name + '/')
  }
  visit(program, '')
  return Object.freeze(plans)
}

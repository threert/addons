import { DEFAULT_SIMULATION_HZ } from '../timing.ts'
import { check, child, EffectError, fail } from '../error.ts'
import { planMaterialVariants } from '../analysis/material-plan.ts'
import { captureVariantBudget, type MaterialVariantBudget } from '../analysis/variants.ts'
import { checkedLayout } from '../channels/layout.ts'
import { id, record } from '../source.ts'
import type { Channel, CompiledEmitter, EffectProgram } from '../types.ts'
import type { StatelessLayer } from '../stateless/plan.ts'
import { drawTextures, partDependency, statelessSelection } from './stateless.ts'
import {
  captureConcurrency,
  concurrencyContext,
  rankExecutions,
  standardFallback,
  type ConcurrencyPolicy,
  type ConcurrencyDecision,
} from './concurrency.ts'
import { queuePolicies, statelessBatchEligible } from '../stateless/batch.ts'
import { selectVariants, type VariantChoice } from './variant-selection.ts'
import {
  captureChannelBursts,
  channelBurst,
  channelPlan,
  checkedDefinitions,
  validateChannelTargets,
  type GpuChannelBinding,
  type GpuChannelBursts,
} from '../channels/index.ts'
import { attachedPose, planOutputs, poolPoseColumns, type PoolOutputPlan } from './outputs.ts'
export type { PoolOutputPlan } from './outputs.ts'
import type { ExecutionCapabilities, ExecutionMode } from './index.ts'
import { provenance } from './provenance.ts'
import {
  eventStorage,
  eventTiming,
  maxScheduledRows,
  routeUniformBytes,
  timingIssue,
} from './event-schedule.ts'
import { poolStorage, routeBytes, width } from './storage.ts'
import { planInputs, type PoolInputPlan } from './inputs.ts'
import { attachmentOf, type PoolAttachment } from './space.ts'
import { motionColumns, poolMotionIssue } from './pool-motion.ts'
import { planTrajectory, type PoolTrajectory } from './paths.ts'
import {
  defaultPoolSteps,
  motionRows,
  planSurfaces,
  validateSurfaceLayout,
  type GpuSurfaceLayout,
  type MovingLayout,
} from '../surfaces/device.ts'

export interface PoolPolicy {
  /** Required mode rejects a layer that cannot run on the device. */
  readonly mode: 'auto' | 'required'
  /** Evaluate independent bursts in the vertex shader. Defaults to true for
   * auto. Required mode keeps persistent pools unless explicitly enabled. */
  readonly stateless?: boolean
  /** Share compatible analytic draws across plays. Opt-in. */
  readonly batching?: boolean
  /** Estimate execution cost at the expected number of simultaneous plays. */
  readonly concurrency?: ConcurrencyPolicy
  /** For emitters with no authored simulation frequency. Defaults to 120. */
  readonly hz?: number
  /** Combined device storage reservation across a prepared library, in bytes. */
  readonly maxBytes?: number
  /** Simultaneous activations to reserve per host-triggered timeline track. */
  readonly maxActivations?: number
  /** Maximum number of time-varying field sources on a participating play. */
  readonly maxFields?: number
  /** Rows per indexed table or distinct rows per constant table. Defaults to 256. */
  readonly maxTableRows?: number
  /** Event rows per producer. Excess device events are counted and dropped. */
  readonly eventCapacity?: number
  /** Concurrent delayed or repeating activations per route. Defaults to eventCapacity. */
  readonly eventScheduleCapacity?: number
}
export interface PoolExecutionPlan {
  readonly path: 'pool' | 'stateless' | 'standard'
  readonly reason: string
  readonly pointer: string
  /** Trigger tables for a single slot, partitioned by authored burst width. */
  readonly stateless?: readonly StatelessLayer[]
  /** Number of play slots in a shared analytic draw, if enabled. */
  readonly batchSlots?: number
  readonly concurrency?: ConcurrencyDecision
  /** First reason an enabled stateless draw was not selected. */
  readonly statelessIssue?: { readonly pointer: string; readonly reason: string }
  /** One private reservation per concurrent play. */
  readonly slots: number
  readonly capacity: number
  readonly commandCapacity: number
  readonly eventCapacity: number
  /** Dedicated pending and delivery buffers, per receiving layer. */
  readonly eventSchedule?: {
    readonly capacity: number
    readonly routes: number
    readonly ready: number
    readonly storageBytes: number
  }
  readonly maxFields: number
  readonly hz: number
  readonly recordBytes: number
  readonly commandBytes: number
  readonly channels: readonly string[]
  readonly authoredInputs?: PoolInputPlan
  readonly channelBurst?: GpuChannelBinding
  readonly frameAttributes?: true
  readonly outputs: Readonly<Record<string, PoolOutputPlan>>
  /** Simulation, scan, event, command, draw, stage or trigger buffers across slots. */
  readonly storageBytes: number
  /** Commands, fields, stage and draw controls per submission across slots. */
  readonly uploadBytes: number
  /** Parallel groups per scan pass, per play. */
  readonly workgroups: number
  readonly routes: number
  /** Additional workgroups for all inbound event scans and launches. */
  readonly routeWorkgroups: number
  /** Additional workgroups for every iteration of the authored stage sequence. */
  readonly stageWorkgroups: number
  readonly outputWorkgroups: number
  readonly channelWorkgroups: number
  readonly depth?: string
  readonly hostPlane?: string
  readonly movingSurface?: MovingLayout
  readonly skin?: string
  readonly sdf?: string
  /** Shared static volume reservation charged once per independent program. */
  readonly surfaceBytes?: number
  readonly attachment?: PoolAttachment
  readonly trajectory?: PoolTrajectory
}
export type PoolPlans = Readonly<Record<string, PoolExecutionPlan>>
type PoolOptions = {
  variantBudget?: MaterialVariantBudget
  pool: PoolPolicy
  maxPlays: number
  maxParticles?: number
  batchSubmissions?: boolean
  mode?: ExecutionMode
  capabilities: ExecutionCapabilities
  particleMotion?: boolean
  maxTrails?: number
  depthSurfaces?: readonly string[]
  gpuSurfaces?: GpuSurfaceLayout
  gpuChannels?: Readonly<Record<string, Channel>>
  channelBursts?: GpuChannelBursts
}
export const defaultPoolBudget = 128 * 1024 * 1024
export function capturePolicy(policy: PoolPolicy): PoolPolicy {
  record(policy, '/pool', [
    'mode',
    'stateless',
    'batching',
    'concurrency',
    'hz',
    'maxBytes',
    'maxActivations',
    'maxFields',
    'maxTableRows',
    'eventCapacity',
    'eventScheduleCapacity',
  ])
  check(policy.mode === 'auto' || policy.mode === 'required', '/pool/mode', 'expected auto or required')
  if (Object.hasOwn(policy, 'stateless'))
    check(typeof policy.stateless === 'boolean', '/pool/stateless', 'expected a boolean')
  if (Object.hasOwn(policy, 'batching'))
    check(typeof policy.batching === 'boolean', '/pool/batching', 'expected a boolean')
  const concurrency = Object.hasOwn(policy, 'concurrency')
    ? captureConcurrency(policy.concurrency!)
    : undefined
  for (const [key, limit] of [
    ['hz', 4096],
    ['maxBytes', Number.MAX_SAFE_INTEGER],
    ['maxActivations', 10000],
    ['maxFields', 65536],
    ['maxTableRows', 65536],
    ['eventCapacity', 1 << 20],
    ['eventScheduleCapacity', maxScheduledRows],
  ] as const) {
    const n = policy[key]
    if (!Object.hasOwn(policy, key)) continue
    const min = key === 'maxFields' || key === 'maxBytes' ? 0 : 1
    check(
      typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= limit,
      child('/pool', key),
      'expected an integer from ' + min + ' to ' + limit,
    )
  }
  return Object.freeze({ ...policy, ...(concurrency && { concurrency }) })
}

function reservation(
  p: EffectProgram,
  key: string,
  layer: CompiledEmitter,
  options: PoolOptions,
  movingOrigin?: string,
) {
  const { pool: policy, maxPlays: slots, capabilities: c } = options
  const sim = p.simulation?.layers[key],
    data = p.data?.emitters[key]
  const { motion: m } = layer.settings
  const hz = layer.simulation?.hz ?? policy.hz ?? sim?.hz ?? DEFAULT_SIMULATION_HZ
  const base = child('/layers', key),
    simulation = base + '/simulation'
  const pointer = child('/data/emitters', key)
  const signals = [sim?.onBirth, sim?.onDeath, sim?.contact?.signal].filter((s): s is string => !!s)
  const publishers = new Map<string, number>()
  for (const source of Object.values(p.simulation?.layers ?? {})) {
    for (const name of [source.onBirth, source.onDeath, source.contact?.signal]) {
      if (name) publishers.set(name, (publishers.get(name) ?? 0) + 1)
    }
  }
  let capacity = 0,
    commands = 0,
    routes = 0
  const events = policy.eventCapacity ?? 256
  const ids = provenance(p, key)
  const queue = eventStorage(policy.eventScheduleCapacity ?? events, events, ids?.depth ?? 0)
  let scheduled = 0
  let invalid: { pointer: string; reason: string } | undefined
  const active = policy.maxActivations ?? 8
  for (const [track, { rule }] of Object.entries(p.tracks)) {
    if (rule.layer !== key || rule.kind !== 'burst') continue
    const producers = rule.on ? (publishers.get(rule.on) ?? 0) : 0
    const activations = rule.on ? active : 1
    const bounds = p.bounds[track]
    capacity += bounds.particles * activations
    const listener = p.tracks[track]
    if (producers && (listener.startUs || listener.periodUs)) {
      const timing = eventTiming(p, listener)
      invalid ??= timingIssue(listener, timing)
      if (!invalid && timing.lastUs * hz > 0xffffffff * 1e6)
        invalid = {
          pointer: child('/timeline', track) + (listener.periodUs ? '/every' : '/start'),
          reason: 'the final occurrence exceeds the target tick clock',
        }
      scheduled += producers
      // A single update can span a whole series. Its already-expired births
      // can still generate contact/death events before the repair pass.
      if (!invalid) capacity += rule.count * timing.occurrences * queue.ready * producers
    } else capacity += bounds.particles * producers * events
    commands += bounds.batches * activations
    routes += producers
  }
  const subscription = channelBurst(p, key, options.channelBursts, options.gpuChannels)
  capacity = Math.max(1, capacity + (subscription?.capacity ?? 0))
  const commandCapacity = Math.max(1, commands + routes + Number(!!subscription))
  const eventCapacity = signals.length ? events : 0
  const fieldReads =
    sim?.behaviors.some(op => op.kind === 'field') || data?.accesses.some(a => a.kind === 'field')
  const maxFields = fieldReads ? (policy.maxFields ?? 64) : 0
  const targets = new Set(
    sim?.behaviors.flatMap(op =>
      op.kind === 'attract' && 'binding' in op.target ? [op.target.binding] : [],
    ),
  )
  const surfaces = planSurfaces(p, key, options.gpuSurfaces, options.depthSurfaces, c)
  const { sdf, skin, depth, hostPlane, movingSurface, ownedBytes } = surfaces
  const attachment = attachmentOf(layer, movingOrigin)
  const attributes = data?.init.length ?? 0
  const frame = !!data?.update.length && data.updateMode === 'frame'
  const draws = planOutputs(
    p,
    layer.settings,
    base + '/settings',
    capacity,
    c,
    options.particleMotion,
    options.maxTrails,
  )
  const channels = channelPlan(
    p,
    key,
    options.gpuChannels,
    capacity,
    subscription?.binding,
    draws.sharedReads,
  )
  const { plan: authoredInputs, issue: inputIssue } = planInputs(
    data?.accesses,
    !!channels,
    policy.maxTableRows,
  )
  const { trajectory, issue: pathIssue } = planTrajectory(p, layer, base)
  const poseColumns = poolPoseColumns(layer.settings, attachedPose(layer) || !!trajectory)
  const { reads, outputs } = draws
  const {
    stride: recordBytes,
    rangeWords,
    groups: workgroups,
    sizes,
  } = poolStorage({
    capacity,
    commandCapacity,
    eventCapacity,
    maxFields,
    bindings: targets.size + (movingSurface ? motionRows * defaultPoolSteps : Number(!!hostPlane)),
    attributes,
    reads,
    attachment,
    trajectory,
    frame,
    motionColumns: motionColumns(layer.settings, !!trajectory),
    wake: !trajectory && m.sweep?.kind === 'wake',
    authored: true,
    depth: !!depth,
    ids: provenance(p, key, subscription?.binding.track),
    poseColumns,
    channels,
    authoredInputs,
  })
  const commandBytes = rangeWords * 4
  const buffers = Object.values(sizes)
  const stages = sim?.stagePlan
  const scheduleBytes = scheduled * (queue.pendingBytes + queue.readyBytes)
  // Dynamic uniform offsets on the route table use at most 256 bytes per edge.
  const storageBytes =
    slots *
    (buffers.reduce((a, b) => a + b, 0) +
      draws.deviceBytes +
      256 * routes +
      scheduleBytes +
      (stages ? stages.storageBytes + stages.overheadBytes : 0))
  const readWords = (channels?.readWords ?? 0) - (channels?.control ? 4 : 0)
  const uploadBytes =
    slots * (sizes.input - 4 * readWords + draws.uploadedBytes + (stages?.uploadBytes ?? 0) + 16 * scheduled)
  const channelWorkgroups =
    Number(readWords > 0) +
    (subscription ? 2 * Math.ceil(subscription.rows / width) + workgroups + 2 : 0) +
    (channels?.publishWords
      ? (2 * workgroups + 1) * (data?.publish?.on === 'birth' ? 1 + routes + Number(!!subscription) : 1)
      : 0)
  const routeWorkgroups =
    (routes - scheduled) * (2 * Math.ceil(events / width) + workgroups + 2) +
    scheduled * (2 * Math.ceil(queue.ready / width) + workgroups + 3)
  const dispatches =
    stages?.sequence.map(stage => {
      const size = stage.iterate === 'particles' ? capacity : stages.resources[stage.iterate].length
      const groups = Math.ceil(size / 64),
        y = Math.ceil(groups / Math.max(1, c.maxComputeWorkgroupsPerDimension))
      return { stage, groups: Math.ceil(groups / y) * y, y }
    }) ?? []
  const stageWorkgroups = dispatches.reduce((sum, d) => sum + d.groups * d.stage.iterations, 0)
  const cost = {
    slots,
    capacity,
    commandCapacity,
    eventCapacity,
    maxFields,
    hz,
    recordBytes,
    commandBytes,
    storageBytes,
    ...(scheduled && {
      eventSchedule: Object.freeze({
        routes: scheduled,
        capacity: queue.capacity,
        ready: queue.ready,
        storageBytes: slots * scheduleBytes,
      }),
    }),
    ...(frame && { frameAttributes: true as const }),
    ...(authoredInputs && { authoredInputs }),
    outputs,
    outputWorkgroups: draws.workgroups,
    channelWorkgroups,
    channels: channels?.names ?? Object.freeze([]),
    ...(subscription && { channelBurst: subscription.binding }),
    ...(trajectory && { trajectory }),
    ...(hostPlane && { hostPlane }),
    ...(movingSurface && { movingSurface }),
    ...(attachment && { attachment }),
    ...(skin && { skin }),
    ...(sdf && { sdf }),
    ...(ownedBytes && { surfaceBytes: ownedBytes }),
    uploadBytes,
    workgroups,
    routes,
    routeWorkgroups,
    stageWorkgroups,
    ...(depth && { depth }),
  }
  function unsupported(pointer: string, reason: string): PoolExecutionPlan {
    return { ...cost, path: 'standard', pointer, reason }
  }
  if (invalid) return unsupported(invalid.pointer, invalid.reason)
  if (scheduled) {
    if (events > maxScheduledRows)
      return unsupported(
        '/pool/eventCapacity',
        'device schedules support up to ' + maxScheduledRows + ' source events',
      )
    if (
      Math.max(queue.pendingBytes, queue.readyBytes) >
        Math.min(c.maxStorageBufferBindingSize, c.maxBufferSize) ||
      (c.maxUniformBufferBindingSize ?? 65536) < routeUniformBytes ||
      (c.maxComputeWorkgroupStorageSize ?? 16384) < 16 * width ||
      Math.ceil(queue.ready / width) > c.maxComputeWorkgroupsPerDimension
    )
      return unsupported('/pool/device', 'event schedule exceeds device storage, uniform or workgroup limits')
  }
  if (draws.issue) return unsupported(draws.issue.pointer, draws.issue.reason)
  const issue = poolMotionIssue(layer, base) ?? surfaces.issue
  if (issue) return unsupported(issue.pointer, issue.reason)
  if (movingSurface && ids?.cohort)
    return unsupported(
      base + '/simulation/contact/continuous',
      'particle event listeners require birth-relative surface intervals on the standard path',
    )
  const gain = layer.inputs?.gain
  if (typeof gain === 'object' && 'linear' in gain)
    return unsupported(base + '/inputs/gain', 'per-burst ramps require the standard timeline output')
  if (pathIssue) return unsupported(pathIssue.pointer, pathIssue.reason)
  if (data?.publish && !channels)
    return unsupported(pointer + '/publish', 'retained publication requires a registered device channel')
  if (attributes > 32 || reads > 32)
    return unsupported(pointer, 'pool is limited to 32 attributes and 32 material reads')
  if (inputIssue) return unsupported('/pool/maxTableRows', inputIssue)
  if (fieldReads && !maxFields) return unsupported('/pool/maxFields', 'this emitter requires field sources')
  for (const signal of signals) {
    if (p.partListeners[signal]?.length || p.forwarded[signal]?.length)
      return unsupported(child('/signals', signal), 'device events cannot cross a part boundary')
    for (const track of p.listeners[signal] ?? []) {
      const path = child('/timeline', track.key)
      if (track.rule.kind !== 'burst')
        return unsupported(path + '/kind', 'device events require local burst targets')
      const error = timingIssue(track, eventTiming(p, track))
      if (error) return unsupported(error.pointer, error.reason)
      const target = p.layers[track.rule.layer]
      if (target.type !== 'emitter')
        return unsupported(path + '/layer', 'device event target must be an emitter')
      const pos = target.inputs?.position
      if (pos && ('binding' in pos || 'path' in pos))
        return unsupported(
          child('/layers', track.rule.layer) + '/inputs/position',
          'device event targets require a fixed point or event point',
        )
    }
  }
  if (options.mode === 'cpu' || options.mode === 'vertex')
    return unsupported('/mode', 'requested attribute path disables device-owned motion')
  if (!c.webgpu || !c.compute) return unsupported('/pool/device', 'no initialized WebGPU compute device')
  if (
    c.maxStorageBuffersPerShaderStage < (routes ? 8 : subscription ? 7 : 6) ||
    (c.maxBindingsPerBindGroup ?? 1000) < 6 ||
    (c.maxBindGroups ?? 4) < 1
  )
    return unsupported('/pool/device', 'insufficient storage bindings for the pool or event route')
  if (
    routes &&
    ((c.maxBindGroups ?? 4) < 2 || Math.ceil(events / width) > c.maxComputeWorkgroupsPerDimension)
  )
    return unsupported('/pool/device', 'event scan exceeds device dispatch or bind group limits')
  if (
    subscription &&
    ((c.maxBindGroups ?? 4) < 2 || Math.ceil(subscription.rows / width) > c.maxComputeWorkgroupsPerDimension)
  )
    return unsupported('/pool/device', 'channel scan exceeds device dispatch or bind group limits')
  if (
    (c.maxUniformBuffersPerShaderStage ?? 12) < (stages ? 2 : 1) ||
    (c.maxUniformBufferBindingSize ?? 65536) < 16 ||
    (stages && (c.maxDynamicUniformBuffersPerPipelineLayout ?? 8) < 1)
  )
    return unsupported('/pool/device', 'insufficient uniform bindings for the pool or its simulation stages')
  if (
    Math.min(c.maxComputeWorkgroupSizeX, c.maxComputeInvocationsPerWorkgroup) < width ||
    (c.maxComputeWorkgroupStorageSize ?? 16384) < 4 * width ||
    workgroups > c.maxComputeWorkgroupsPerDimension
  )
    return unsupported('/pool/device', 'particle compaction exceeds compute workgroup limits')
  if (!drawTextures(layer.settings, c) || (depth && (c.maxBindGroups ?? 4) < 2))
    return unsupported('/pool/device', 'insufficient texture or bind group limits')
  if (!Number.isSafeInteger(storageBytes) || capacity > 1 << 20 || commandCapacity > 1 << 16)
    return unsupported(base, 'particle or command reservation exceeds pool capacity')
  if (buffers.some(bytes => bytes > Math.min(c.maxStorageBufferBindingSize, c.maxBufferSize)))
    return unsupported('/pool/device', 'particle storage exceeds the device buffer limits')
  if (stages) {
    for (const d of dispatches)
      if (d.y > c.maxComputeWorkgroupsPerDimension)
        return unsupported(d.stage.pointer + '/iterate', 'stage domain exceeds device workgroup limits')
    if (
      Object.values(stages.resources).some(
        r => r.bytesPerBank > Math.min(c.maxStorageBufferBindingSize, c.maxBufferSize),
      )
    )
      return unsupported(simulation + '/stages/resources', 'stage storage exceeds the device buffer limits')
    for (const stage of stages.sequence)
      if (
        stage.storageBindings > c.maxStorageBuffersPerShaderStage ||
        stage.storageBindings + 2 > (c.maxBindingsPerBindGroup ?? 1000)
      )
        return unsupported(stage.pointer, 'insufficient storage bindings for simulation stage')
  }
  return {
    ...cost,
    path: 'pool' as const,
    pointer: base,
    reason: 'device-owned fixed steps and stable compaction shared by independent indirect draws',
  }
}
/** A signal and all of its consumers must share one owner. A host consumer
 * cannot wait for an asynchronous device readback during a synchronous tick. */
function reserve(
  plans: Record<string, PoolExecutionPlan>,
  options: PoolOptions,
  remaining: number,
  alternatives: ReadonlyMap<string, readonly PoolExecutionPlan[]>,
) {
  const members = Object.keys(plans).filter(key => plans[key].routes || plans[key].eventCapacity)
  const routed = members.find(key => plans[key].routes)
  if (routed) {
    const first = plans[routed],
      events = options.pool.eventCapacity ?? 256
    // All edges share a scratch allocation. Charge the first receiving layer.
    const scratch = routeBytes(Math.max(events, ...members.map(key => plans[key].eventSchedule?.ready ?? 0)))
    const table = members.reduce((sum, key) => sum + plans[key].routes * 256, 0)
    const { maxBufferSize, maxStorageBufferBindingSize } = options.capabilities
    const cost = { ...first, storageBytes: first.storageBytes + scratch * first.slots }
    plans[routed] =
      table > maxBufferSize || scratch > Math.min(maxBufferSize, maxStorageBufferBindingSize)
        ? standardFallback(cost, '/pool/device', 'event route table or scan exceeds device storage')
        : cost
  }
  const linked = new Set(members)
  const volumes = new Set<string>()
  for (const key of Object.keys(plans)) {
    const candidate = plans[key]
    if (candidate.path === 'pool' && candidate.storageBytes > remaining) {
      const analytic = alternatives
        .get(key)
        ?.find(plan => plan.path === 'stateless' && plan.storageBytes <= remaining)
      if (analytic) {
        plans[key] = {
          ...analytic,
          pointer: '/pool/maxBytes',
          reason: 'preferred pool exceeds the remaining reservation',
        }
        remaining -= analytic.storageBytes
        continue
      }
    }
    if (candidate.path === 'stateless') {
      if (candidate.storageBytes <= remaining) {
        remaining -= candidate.storageBytes
        continue
      }
      // Several views with disjoint parameter sets can make a trigger
      // record larger than a compact resident pool. Try that option too.
      const statelessIssue = Object.freeze({
        pointer: '/pool/maxBytes',
        reason:
          'trigger tables require ' + candidate.storageBytes + ' bytes, remaining pool budget ' + remaining,
      })
      const original =
        alternatives.get(key)!.find(plan => plan.path === 'pool') ??
        alternatives.get(key)!.find(plan => plan.path === 'standard')!
      plans[key] =
        original.path === 'pool'
          ? { ...original, statelessIssue }
          : standardFallback({ ...original, statelessIssue }, statelessIssue.pointer, statelessIssue.reason)
    }
    if (linked.has(key) && key !== members[0]) continue
    const group = linked.has(key) ? members : [key]
    const failed = group.find(name => plans[name].path === 'standard')
    if (failed !== undefined) {
      const cause = plans[failed]
      for (const name of group)
        if (plans[name].path === 'pool') {
          plans[name] = standardFallback(
            plans[name],
            cause.pointer,
            'device event dependency ' + failed + ': ' + cause.reason,
          )
        }
      continue
    }
    // Layers and concurrent plays borrow the same immutable authored volume.
    // A group that falls back cannot assume ownership of a later group's texture.
    const pending = new Set<string>()
    let bytes = 0
    for (const name of group) {
      const plan = plans[name],
        { sdf, surfaceBytes } = plan
      if (sdf && surfaceBytes) {
        if (volumes.has(sdf) || pending.has(sdf)) plans[name] = { ...plan, surfaceBytes: 0 }
        else {
          pending.add(sdf)
          plans[name] = { ...plan, storageBytes: plan.storageBytes + surfaceBytes }
        }
      }
      bytes += plans[name].storageBytes
    }
    if (bytes > remaining) {
      for (const name of group)
        plans[name] = standardFallback(
          plans[name],
          '/pool/maxBytes',
          'device reservation of ' + bytes + ' bytes exceeds the remaining pool budget',
        )
    } else {
      remaining -= bytes
      for (const sdf of pending) volumes.add(sdf)
    }
  }
  return remaining
}

export function planPools(programs: readonly EffectProgram[], options: PoolOptions) {
  const policy = capturePolicy(options.pool)
  const budget = captureVariantBudget(options.variantBudget)
  const choices: VariantChoice[] = []
  const plans = allocate(programs, options, policy, budget ? choices : undefined)
  if (!budget) return plans
  try {
    planMaterialVariants(programs, budget, plans)
    return plans
  } catch (error) {
    if (!(error instanceof EffectError) || !error.pointer.startsWith('/variantBudget/') || !choices.length)
      throw error
    const fitted = selectVariants(
      programs,
      plans,
      choices,
      budget,
      policy.maxBytes ?? defaultPoolBudget,
      error,
    )
    planMaterialVariants(programs, budget, fitted)
    return fitted
  }
}

function allocate(
  programs: readonly EffectProgram[],
  options: PoolOptions,
  policy: PoolPolicy,
  choices?: VariantChoice[],
) {
  const allowStateless = policy.stateless ?? policy.mode === 'auto'
  check(
    Number.isSafeInteger(options.maxPlays) && options.maxPlays > 0,
    '/maxPlays',
    'expected a positive integer',
  )
  if (policy.concurrency)
    check(
      policy.concurrency.expectedPlays <= options.maxPlays,
      '/pool/concurrency/expectedPlays',
      'expected plays may not exceed maxPlays',
    )
  const { maxTrails } = options
  check(
    maxTrails === undefined ||
      (Number.isSafeInteger(maxTrails) && maxTrails >= 0 && maxTrails * 96 <= 2 ** 20),
    '/maxTrails',
    'expected a nonnegative integer within the trail sample budget',
  )
  if (options.depthSurfaces !== undefined) {
    check(Array.isArray(options.depthSurfaces), '/depthSurfaces', 'expected an array of surface names')
    for (const [i, name] of options.depthSurfaces.entries()) id(name, child('/depthSurfaces', i))
  }
  validateSurfaceLayout(options.gpuSurfaces, options.depthSurfaces)
  let remaining = policy.maxBytes ?? defaultPoolBudget
  const counts = new Map<EffectProgram, number>()
  const moving = new Map<EffectProgram, string>()
  type Dependency = NonNullable<PoolExecutionPlan['statelessIssue']>
  const blocked = new Map<EffectProgram, Dependency>()
  function count(
    p: EffectProgram,
    n: number,
    current: Map<EffectProgram, number>,
    origin?: string,
    dependency?: Dependency,
  ) {
    if (origin && !moving.has(p)) moving.set(p, origin)
    if (dependency && !blocked.has(p)) blocked.set(p, dependency)
    const copies = (current.get(p) ?? 0) + n
    check(
      Number.isSafeInteger(copies),
      '/pool/maxActivations',
      'nested particle reservations exceed integer precision',
    )
    current.set(p, copies)
    for (const part of Object.values(p.parts)) {
      const source = part.rule.origin
      const inherited =
        source === undefined
          ? origin
          : 'binding' in source || 'path' in source
            ? child('/parts', part.key) + '/origin'
            : undefined
      const issue = allowStateless ? partDependency(part) : undefined
      if (issue && !blocked.has(p)) blocked.set(p, issue)
      count(
        part.program,
        n * (part.rule.on ? (policy.maxActivations ?? 8) : 1),
        current,
        inherited,
        dependency ?? issue,
      )
    }
  }
  // maxPlays applies to all top-level plays together. A child referenced by
  // multiple parts needs one slot per concurrent occurrence within each play.
  for (const root of programs) {
    const perPlay = new Map<EffectProgram, number>()
    count(root, 1, perPlay)
    for (const [p, copies] of perPlay) {
      const slots = copies * options.maxPlays
      check(Number.isSafeInteger(slots), '/maxPlays', 'nested play slots exceed integer precision')
      counts.set(p, Math.max(counts.get(p) ?? 0, slots))
    }
  }
  const result = new Map<EffectProgram, PoolPlans>()
  const costs = policy.concurrency ? concurrencyContext(counts, policy.maxActivations) : undefined
  const queues = policy.batching ? (costs?.queues ?? queuePolicies(counts.keys())) : undefined
  const gpuChannels = options.gpuChannels !== undefined ? checkedDefinitions(options.gpuChannels) : undefined
  if (gpuChannels) checkedLayout(gpuChannels, options.capabilities)
  const channelBursts =
    options.channelBursts !== undefined ? captureChannelBursts(options.channelBursts) : undefined
  if (channelBursts) validateChannelTargets(counts.keys(), channelBursts)
  for (const [p, maxPlays] of counts) {
    const plans: Record<string, PoolExecutionPlan> = Object.create(null)
    const select = allowStateless ? statelessSelection(p, options, blocked.get(p)) : undefined
    const originals = new Map<string, PoolExecutionPlan>()
    const alternatives = new Map<string, readonly PoolExecutionPlan[]>()
    const context = { ...options, pool: policy, maxPlays, gpuChannels, channelBursts }
    for (const [key, layer] of Object.entries(p.layers))
      if (layer.type === 'emitter') {
        const original = reservation(p, key, layer, context, moving.get(p))
        plans[key] = select ? select(key, original) : original
        originals.set(key, original)
      }
    if (policy.batching)
      for (const [key, plan] of Object.entries(plans)) {
        if (statelessBatchEligible(p, key, plans, options.capabilities, queues))
          plans[key] = { ...plan, batchSlots: plan.slots }
      }
    for (const [key, original] of originals) {
      const preferred = plans[key]
      const ranked = rankExecutions(p, key, original, preferred, { ...options, pool: policy }, plans, costs)
      // The explicit analytic path still has its original byte-limit fallback.
      alternatives.set(
        key,
        preferred.path === 'stateless' && !ranked.some(r => r.path === original.path)
          ? [...ranked, original]
          : ranked,
      )
    }
    for (const [key, ranked] of alternatives) plans[key] = ranked[0]
    remaining = reserve(plans, options, remaining, alternatives)
    for (const [key, plan] of Object.entries(plans)) {
      if (plan.path === 'standard') {
        const layer = p.layers[key]
        if (layer.type === 'emitter' && layer.settings.meshSelection)
          fail(child('/layers', key) + '/settings/meshSelection', plan.reason)
        if (p.simulation?.layers[key]?.stages) fail(child('/layers', key) + '/simulation/stages', plan.reason)
        if (policy.mode === 'required' || plan.channels.length) fail(plan.pointer, plan.reason)
      }
      Object.freeze(plan)
      // A library cap may replace an automatically preferred standard draw
      // with a device path, never the reverse. Keep host-only failures, byte
      // fallbacks, shared event allocations and explicit routes unchanged.
      const candidates = alternatives.get(key)!
      if (
        choices &&
        policy.mode === 'auto' &&
        policy.stateless !== true &&
        plan === candidates[0] &&
        !plan.routes &&
        !plan.eventCapacity &&
        !plan.surfaceBytes &&
        !plan.channels.length
      ) {
        const ranked = candidates.filter((r, i) => !i || r.path !== 'standard')
        if (ranked.length > 1) choices.push({ program: p, key, ranked })
      }
    }
    result.set(p, Object.freeze(plans))
  }
  return result
}

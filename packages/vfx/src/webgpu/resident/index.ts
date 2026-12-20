import * as T from 'three/webgpu'
import type { DrawFrame, RendererOptions, RenderPlay } from '../contracts.ts'
import type { BurstSample, CompiledEmitter } from '../../types.ts'
import type { Output } from '../../model.ts'
import type { Batch } from '../output.ts'
import { DEFAULT_STEP } from '../../timing.ts'
import { layout, type CurveTable } from '../curves.ts'
import { deviceCapabilities } from '../compute.ts'
import { workgroupSize } from '../../execution/index.ts'
import { planMotion, varyingLife, varyingTransform, type MotionPlan } from '../../execution/resident.ts'
import { createState } from './state/index.ts'
import { createWake } from './wake.ts'
import { createBirth } from './birth.ts'
import { createKernel } from './kernel.ts'
import { createLifetime, type Lifetime, type Selection, type Survivors } from './lifetime.ts'
import { createOrder } from './order.ts'

export interface ResidentTarget {
  row: number
  mainRow: number
  batch: Batch
  first: number
  output: Output
}
export interface ResidentPose {
  origin: T.Vector3
  rotation: T.Quaternion
  scale: number
  axes?: T.Vector3
  affine?: { basis: T.Matrix3 }
}
function counters() {
  return {
    particles: 0,
    outputs: 0,
    analytic: 0,
    persistent: 0,
    dispatches: 0,
    workgroups: 0,
    birthBytes: 0,
    births: 0,
    variable: 0,
    simulated: 0,
    allocated: 0,
    scheduled: 0,
    indexBuilds: 0,
    orderBytes: 0,
    transformBytes: 0,
    hostIndexBytes: 0,
    stateSteps: 0,
    stateResets: 0,
    historyBytes: 0,
    residentBytes: 0,
    warmBytes: 0,
    bursts: 0,
    retired: 0,
    fallbacks: {} as Record<string, number>,
  }
}

function allocate(
  layer: CompiledEmitter,
  count: number,
  plan: MotionPlan,
  table: CurveTable,
  mainRow: number,
) {
  const birth = createBirth(layer, count)
  const state = plan.kind === 'persistent' ? createState(layer.settings, count, table, mainRow) : undefined
  const wake = plan.historyBytes ? createWake() : undefined
  const order = plan.orderBytes ? createOrder(layer.settings, count) : undefined
  let kernel: ReturnType<typeof createKernel> | undefined
  let curvesPending = plan.transformBytes ?? 0
  function transformBytes(targets: readonly ResidentTarget[]) {
    if (!curvesPending || !targets.some(t => varyingTransform(t.output))) return 0
    const bytes = curvesPending
    curvesPending = 0
    return bytes
  }
  function bind(targets: readonly ResidentTarget[], affine = false) {
    if (!kernel?.matches(targets, affine)) {
      kernel?.dispose()
      kernel = createKernel(layer.settings, count, birth.buffer, targets, state, wake, affine, order)
    }
    return kernel
  }
  function dispose() {
    kernel?.dispose()
    state?.dispose()
    wake?.dispose()
    order?.dispose()
    birth.dispose()
  }
  const bytes =
    plan.birthBytes +
    plan.stateBytes +
    (plan.historyBytes ?? 0) +
    (plan.orderBytes ?? 0) +
    (plan.transformBytes ?? 0)
  return { layer, count, birth, state, wake, order, bind, dispose, bytes, transformBytes }
}
type Allocation = ReturnType<typeof allocate>
interface Live {
  readonly resource: Allocation
  readonly index: number
  readonly seed: number
  readonly start: number
  touched: number
}

interface Schedule {
  readonly layer: CompiledEmitter
  readonly seed: number
  readonly count: number
  readonly start: number
  readonly index: number
  readonly schedule: Lifetime
  touched: number
}

const launchKey = (play: RenderPlay, s: BurstSample) => play.id.length + ':' + play.id + s.id

/** One allocation per visible launch. Rebinding an output or
 * growing a pool preserves its birth record and any simulation checkpoint. */
export function createResident(options: RendererOptions, table: CurveTable) {
  const live = new Map<string, Live>(),
    warm = new Map<CompiledEmitter, Allocation>()
  const schedules = new Map<string, Schedule>()
  const marked = new Set<Batch>()
  const limit = options.maxParticles ?? 65536
  let stats = counters(),
    step = 0,
    epoch = 0,
    disposed = false,
    warmed = 0
  let capabilities = deviceCapabilities(options.renderer)
  function begin(frame: DrawFrame) {
    if (disposed) throw Error('Disposed GPU particle pass')
    for (const batch of marked) batch.abandonResident()
    marked.clear()
    step = frame.step
    epoch++
    stats = counters()
    if (!capabilities.compute) capabilities = deviceCapabilities(options.renderer)
  }
  function survivors(
    play: RenderPlay,
    layer: CompiledEmitter,
    s: BurstSample,
    seed: number,
  ): Survivors | undefined {
    const { count, start, index } = s
    if (!varyingLife(layer.settings) || stats.scheduled + count > limit || !capabilities.compute) return
    const key = launchKey(play, s)
    let current = schedules.get(key)
    if (
      !current ||
      current.layer !== layer ||
      current.count !== count ||
      current.seed !== seed ||
      current.start !== start ||
      current.index !== index
    ) {
      const plan = planMotion(layer.settings, {
        capacity: count,
        capabilities,
        mode: options.mode,
        simulation: layer.simulation,
      })
      if (!plan.orderBytes) return
      const schedule = createLifetime(
        layer.settings.lifetime,
        seed ^ layer.salt,
        Math.imul(index, count),
        count,
      )
      current = { layer, count, seed, start, index, schedule, touched: epoch }
      schedules.set(key, current)
      stats.indexBuilds++
    }
    current.touched = epoch
    stats.scheduled += count
    stats.hostIndexBytes += current.schedule.hostBytes
    return { index: current.schedule, alive: current.schedule.alive(play.frame.time - start) }
  }
  function check(layer: CompiledEmitter, count: number, targets: readonly ResidentTarget[], drawn = count) {
    const plan = planMotion(layer.settings, {
      capacity: count,
      capabilities,
      mode: options.mode,
      simulation: layer.simulation,
    })
    if (plan.path === 'cpu') return plan.reason
    if (!targets.length) return 'No active particle output'
    for (const t of targets) {
      if (!t.batch.writable) return 'Pooled output has no writable storage'
      if (
        t.first < 0 ||
        t.first + drawn > t.batch.capacity ||
        t.row < 0 ||
        t.row + layout.length > table.image.image.height
      )
        throw RangeError('Invalid GPU particle range or curve row')
    }
    return plan
  }
  function fallback(reason: string, count: number): false {
    stats.fallbacks[reason] = (stats.fallbacks[reason] ?? 0) + count
    return false
  }
  function submit(
    play: RenderPlay,
    layer: CompiledEmitter,
    s: BurstSample,
    seed: number,
    pose: ResidentPose,
    targets: readonly ResidentTarget[],
    selection?: Selection,
  ) {
    const { count, index, start } = s
    const drawn = selection?.drawn ?? count,
      alive = selection?.alive ?? count
    if (play.frame.data && (!play.program.data || play.program.data.emitters[s.layer]))
      return fallback('Host particle data', drawn)
    const plan = check(layer, count, targets, drawn)
    if (typeof plan === 'string') return fallback(plan, drawn)
    if (stats.allocated + count > limit || !!plan.orderBytes !== !!selection)
      return fallback('Full launch exceeds the resident particle pool', drawn)
    const key = launchKey(play, s)
    let current = live.get(key)
    if (
      current &&
      (current.resource.layer !== layer ||
        current.resource.count !== count ||
        current.seed !== seed ||
        current.start !== start ||
        current.index !== index)
    ) {
      current.resource.dispose()
      live.delete(key)
      current = undefined
      stats.retired++
    }
    if (!current) {
      let resource = warm.get(layer)
      if (resource?.count === count) {
        warm.delete(layer)
        warmed -= count
        resource.state?.reset()
      } else resource = allocate(layer, count, plan, table, targets[0].mainRow)
      try {
        resource.birth.initialize(seed, index)
        if (selection) resource.order!.initialize(selection.index)
      } catch (error) {
        resource.dispose()
        throw error
      }
      current = { resource, index, start, seed, touched: epoch }
      live.set(key, current)
      stats.births += count
      stats.birthBytes += plan.birthBytes
      stats.orderBytes += plan.orderBytes ?? 0
    }
    current.touched = epoch
    const kernel = current.resource.bind(targets, !!pose.affine)
    stats.historyBytes += current.resource.wake?.update(s.history) ?? 0
    const advance = kernel.run(options.renderer!, targets, play.frame.time - start, step, s, pose, selection)
    stats.transformBytes += current.resource.transformBytes(targets)
    for (const t of targets) {
      marked.add(t.batch)
      t.batch.markResident(t.first, drawn)
    }
    if (advance) {
      stats.stateSteps += advance.steps
      if (advance.reset) stats.stateResets++
      stats.persistent += drawn
    } else stats.analytic += drawn
    if (selection) stats.variable += drawn
    stats.particles += drawn
    stats.simulated += alive
    stats.allocated += count
    stats.outputs += drawn * targets.length
    stats.residentBytes += current.resource.bytes
    stats.bursts++
    stats.dispatches++
    stats.workgroups += Math.ceil(alive / workgroupSize)
    return true
  }
  function finish() {
    for (const [key, item] of schedules) if (item.touched !== epoch) schedules.delete(key)
    for (const [key, item] of live)
      if (item.touched !== epoch) {
        item.resource.dispose()
        live.delete(key)
        stats.retired++
      }
    // Keep unused prewarmed kernels through a delayed first launch, but
    // reclaim their reservations under pressure from active effects.
    for (const [layer, resource] of warm) {
      if (warmed + stats.allocated > limit) {
        warmed -= resource.count
        resource.dispose()
        warm.delete(layer)
      } else stats.warmBytes += resource.bytes
    }
    return stats
  }
  // A rejected compute call may have advanced the clock, the device state,
  // both or neither. Release everything touched in this epoch and reconstruct
  // from the same immutable launch inputs on retry, including a zero-dt retry.
  function abort() {
    for (const [key, item] of schedules) if (item.touched === epoch) schedules.delete(key)
    for (const batch of marked) batch.abandonResident()
    marked.clear()
    for (const [key, item] of live)
      if (item.touched === epoch) {
        live.delete(key)
        item.resource.dispose()
      }
  }
  function dispose() {
    if (disposed) return
    disposed = true
    marked.clear()
    for (const item of live.values()) item.resource.dispose()
    schedules.clear()
    live.clear()
    for (const resource of warm.values()) resource.dispose()
    warm.clear()
  }
  function prewarm(layer: CompiledEmitter, targets: readonly ResidentTarget[], count: number) {
    if (!count || warm.has(layer) || warmed + count > limit) return false
    capabilities = deviceCapabilities(options.renderer)
    const plan = check(layer, count, targets)
    if (typeof plan === 'string') return false
    const resource = allocate(layer, count, plan, table, targets[0].mainRow)
    try {
      resource
        .bind(targets)
        .run(
          options.renderer!,
          targets,
          0,
          DEFAULT_STEP,
          { start: 0, tint: [1, 1, 1], gain: 1 },
          { origin: new T.Vector3(), rotation: new T.Quaternion(), scale: 1 },
        )
      resource.transformBytes(targets)
      warm.set(layer, resource)
      warmed += count
      return true
    } catch (error) {
      resource.dispose()
      throw error
    }
  }
  return { begin, submit, finish, abort, fallback, dispose, prewarm, survivors }
}

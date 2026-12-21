import type * as T from 'three/webgpu'
import { check, child } from '../../error.ts'
import { outputsOf } from '../../renderers/index.ts'
import { channelDelivery } from '../channels/step.ts'
import { frameStep, type FrameStep } from '../pool/frame.ts'
import type { BurstSample, EffectProgram, CompiledEmitter, FieldSource, Vec3 } from '../../types.ts'
import type { PoolExecutionPlan } from '../../execution/pool.ts'
import { fitsSegments } from '../../execution/segments.ts'
import { attachedPose, forcePose } from '../../execution/outputs.ts'
import { freeMotion, stationaryAppearance } from '../../execution/pool-motion.ts'
import { provenance, provenanceKey } from '../../execution/provenance.ts'
import type { DeviceFrame } from '../../execution/host.ts'
import type { RendererOptions, RenderPlay } from '../contracts.ts'
import type { StaticResources } from '../assets.ts'
import type { GpuParticleDepthFrame, GpuParticleInputs, GpuParticleSubmission } from '../pool/types.ts'
import { createMaterialPool, drawViews, type AuthoredMaterialPoolOptions } from '../pool-material.ts'
import { backendOf } from '../pool/output.ts'
import { allocationTurn } from '../pool/device.ts'
import { poolStates } from '../pool/state.ts'
import { submitWith, type PoolBatch } from '../pool/submissions.ts'
import { resetTrails, sampleTrails } from '../pool-trails/index.ts'
import { surfaceOptions } from '../sampling/index.ts'
import { hostPlane } from '../../surfaces/static.ts'
import { createSimulationStages, type GpuSimulationStages } from '../stages/index.ts'
import { authored } from './launch.ts'
import { visualClock } from './appearance.ts'
import { activePose, eventTemplate, liveInputs } from './birth.ts'
import { attachment } from '../../execution/space.ts'
import { trajectory } from '../../execution/paths.ts'
import { trajectoryFrame, trailPose, trailFrame } from './paths.ts'
import type { SpacePose, SpaceFrame } from './space.ts'
import { history, type WakeBatch } from '../pool/history.ts'
import { inputLayout, inputSnapshot } from '../../execution/inputs.ts'
import { authoredFrames } from '../../data/sharing.ts'

type Active = () => { play: RenderPlay; frame: DeviceFrame }

export interface PoolOutputEntry {
  visible: boolean
  grant: number
  uploadedBytes: number
  dispatches: number
  workgroups: number
}
export interface PoolEntry {
  play: string
  asset: string
  layer: string
  visible: boolean
  capacity: number
  /** Conservative candidate bound, prior to device-only expiration and compaction. */
  requested: number
  grant: number
  births: number
  dispatches: number
  stageDispatches: number
  uploadedBytes: number
  /** Included in uploadedBytes. Immutable tables only transfer on first bind. */
  authoredBytes?: number
  calls: number
  outputs: Record<string, PoolOutputEntry>
}
export interface SlotSettings {
  index: number
  mesh?: (layer: string, output: string) => T.Mesh<T.BufferGeometry, T.NodeMaterial> | undefined
  assets: StaticResources
  renderer: T.WebGPURenderer
  options: RendererOptions
  signal: AbortSignal
}

function settings(
  p: EffectProgram,
  key: string,
  layer: CompiledEmitter,
  plan: PoolExecutionPlan,
  { assets, options, mesh }: SlotSettings,
  active: Active,
): AuthoredMaterialPoolOptions {
  const { output } = layer.settings
  const views = Object.fromEntries(
    outputsOf(layer.settings).map(([name, output]) => [
      name,
      {
        program: assets.programs.get(output.material)!,
        output,
        mesh: mesh?.(key, name),
        ...(output.shape.kind === 'mesh' && { geometry: assets.meshes.get(output.shape.mesh)! }),
      },
    ]),
  )
  const spec = p.definition.data?.emitters?.[key]
  const updateMode = plan.frameAttributes ? 'frame' : spec?.updateMode
  const subscription = plan.channelBurst
  function subscribe() {
    const { track, ...map } = subscription!
    return {
      ...map,
      burst: () => {
        const { play, frame } = active()
        return eventTemplate(play, frame, layer, p.tracks[track])
      },
    }
  }
  const sim = p.simulation?.layers[key],
    contact = sim?.contact
  const events = [
    ...(sim?.onBirth ? ['birth' as const] : []),
    ...(sim?.onDeath ? ['death' as const] : []),
    ...(contact?.signal ? ['contact' as const] : []),
  ]
  const tracking: Pick<AuthoredMaterialPoolOptions, 'plane' | 'depth' | 'movingSurface' | typeof hostPlane> =
    contact && !plan.sdf ? receiver() : {}
  function receiver() {
    const { surface, signal, continuous, maxSurfaceSpeed, ...response } = contact!
    if (plan.movingSurface) return { movingSurface: { ...plan.movingSurface, ...response } }
    if (plan.depth) return { depth: response }
    if (plan.hostPlane) return { [hostPlane]: response }
    const plane = p.surfaces!.definitions[surface]
    check(plane.kind === 'plane', child('/surfaces', surface), 'expected an authored plane')
    const normal: Vec3 = plane.normal ?? [0, 1, 0],
      origin: Vec3 = plane.origin ?? [0, 0, 0]
    const offset = normal.reduce((a, n, i) => a + n * origin[i], 0) / Math.hypot(...normal)
    return { plane: { ...response, normal, offset } }
  }
  return {
    [drawViews]: views,
    [visualClock]:
      sim || spec || !freeMotion(layer.settings, plan)
        ? undefined
        : stationaryAppearance(layer.settings, plan)
          ? 'stationary'
          : 'flight',
    [attachment]: plan.attachment,
    [trajectory]: plan.trajectory,
    ...(plan.authoredInputs && {
      [inputLayout]: { plan: plan.authoredInputs, tables: p.data!.tables, channels: p.data!.channels },
    }),
    ...(options.maxTrails !== undefined && { maxTrails: options.maxTrails }),
    [forcePose]: attachedPose(layer) || !!plan.trajectory,
    [provenanceKey]: provenance(p, key, subscription?.track),
    [authored]: layer.settings,
    program: assets.programs.get(output.material)!,
    ...(options.particleMotion !== undefined && { particleMotion: options.particleMotion }),
    params: p.definition.params,
    bindings: output.bindings,
    sceneColor: options.sceneColor,
    sampleSceneDepth: options.sampleSceneDepth,
    capacity: plan.capacity,
    hz: plan.hz,
    maxFields: plan.maxFields,
    commandCapacity: plan.commandCapacity,
    eventCapacity: plan.eventCapacity,
    events,
    ...tracking,
    behaviors: sim?.behaviors ?? [],
    ...surfaceOptions(plan, sim, options.gpuSurfaces),
    ...(plan.channels.length > 0 && {
      gpuChannels: options.gpuChannels,
      ...(subscription && { subscribe: subscribe() }),
      ...(spec?.publish && { publish: spec.publish, source: key }),
    }),
    ...(updateMode && { updateMode }),
    fieldTypes: p.data?.fields ?? {},
    ...(spec?.use?.length && { modules: p.definition.data!.modules!, use: spec.use }),
    ...(spec?.attributes && { attributes: spec.attributes }),
    ...(spec?.outputs && { outputs: spec.outputs }),
  }
}

export async function createLayer(
  p: EffectProgram,
  key: string,
  plan: PoolExecutionPlan,
  config: SlotSettings,
  active: Active,
  predecessor?: Promise<unknown>,
) {
  const compiled = p.layers[key],
    path = child('/layers', key)
  check(compiled.type === 'emitter', path, 'expected a compiled emitter')
  const layer = compiled
  const { renderer, signal } = config
  const { device } = backendOf(renderer)
  const options = settings(p, key, layer, plan, config, active)
  const presentation = !!options[visualClock]
  const ordered = { ...options, [allocationTurn]: { predecessor, signal } }
  const pool = await createMaterialPool(renderer, ordered)
  let stages: GpuSimulationStages | undefined
  function dispose() {
    try {
      stages?.dispose()
    } finally {
      pool.dispose()
    }
  }
  try {
    signal.throwIfAborted()
    check(pool.layout.stride === plan.recordBytes, path, 'storage stride disagrees with the execution plan')
    const views = outputsOf(layer.settings).map(([name, output]) => {
      const view = pool.views[name]
      const { mesh, order } = view
      mesh.name = p.definition.id + ' | ' + key + ' | ' + name + ' | device pool'
      mesh.userData.vfx = Object.freeze({
        effect: p.definition.id,
        layer: key,
        output: name,
        material: output.material,
      })
      mesh.visible = false
      return { name, output, mesh, order, drawn: false }
    })
    if (layer.simulation?.stages) {
      stages = await createSimulationStages(
        device,
        pool,
        layer.simulation.stages,
        config.options.stageKernels ?? {},
        path + '/simulation/stages',
      )
    }
    const needs = new Set<string>()
    for (const op of p.simulation?.layers[key]?.behaviors ?? []) if (op.kind === 'field') needs.add(op.field)
    for (const a of p.data?.emitters[key]?.accesses ?? []) if (a.kind === 'field') needs.add(a.name)
    let prior: readonly FieldSource[] | undefined
    let parameters: GpuParticleInputs[typeof authored]
    const trails = views.some(({ output }) => output.shape.kind === 'trail')
    const state = poolStates.get(pool)!
    const independent =
      !trails && !stages && !state.plan.channels && !state.plan.depth && !state.plan.sdf && !state.plan.spawn
    function batchWidth(segments: number, emissions: number) {
      if (!independent || state.channelOwner || state.graphs.size) return 0
      // Count a pending kill as a full launch. Native edits consume space
      // only on the first step, and cannot invalidate the reserved suffix.
      if (segments > 1 && !fitsSegments(plan, segments, emissions + state.commands.queued)) return 0
      return segments + views.length
    }
    const localTrails =
      trails && views.some(({ output: { shape } }) => shape.kind === 'trail' && shape.space === 'local')
    const follow = plan.attachment || localTrails
    let anchor: SpacePose | undefined
    let control: Float32Array | undefined, trailAnchor: SpacePose | undefined
    function pose(play: RenderPlay, frame: DeviceFrame, source: BurstSample | undefined) {
      return follow ? activePose(play, frame, source, plan.attachment, anchor) : undefined
    }
    function inputs(
      frame: DeviceFrame,
      depth: ReadonlyMap<string, GpuParticleDepthFrame>,
      segment: FrameStep,
      current: SpacePose | undefined,
      wakes?: readonly WakeBatch[],
    ) {
      const space = current && {
        previous: anchor ?? current,
        current,
        changed: !!anchor && anchor !== current,
      }
      const track = plan.trajectory && trajectoryFrame(plan.trajectory, frame, control)
      const tail =
        plan.trajectory && localTrails && current
          ? trailFrame(trailPose(frame, plan.trajectory, current), trailAnchor)
          : space
      const live = liveInputs(layer, frame)
      const change = live && (live.tint !== parameters?.tint || live.gain !== parameters?.gain)
      const data =
        needs.size && prior !== frame.fields ? frame.fields.filter(s => needs.has(s.field)) : undefined
      check(!data || data.length <= plan.maxFields, '/data/fields', 'pool field source capacity exceeded')
      const values: GpuParticleInputs = {
        bindings: frame.bindings,
        ...(data && { fields: data }),
        ...(change && { [authored]: live }),
        ...(plan.authoredInputs && { [inputSnapshot]: authoredFrames.get(active().play.frame.data!) }),
        ...(plan.hostPlane && { [hostPlane]: frame.planes?.[plan.hostPlane] }),
        ...(plan.movingSurface && { surfaces: frame.surfaces }),
        ...(plan.attachment && { [attachment]: space }),
        ...(track && { [trajectory]: track }),
        ...(!track && wakes?.length && { [history]: wakes }),
        ...((plan.channels.length > 0 || plan.frameAttributes || plan.eventCapacity || plan.routes) && {
          [frameStep]: segment,
        }),
        ...(plan.channelBurst && { [channelDelivery]: frame.channelDelivery ?? false }),
        ...(plan.depth && { depth: depth.get(plan.depth)! }),
      }
      return {
        values,
        space: tail,
        commit() {
          prior = frame.fields
          parameters = live
          anchor = current
          control = track?.data
          trailAnchor = tail?.current
        },
      }
    }
    function entry(play: RenderPlay): PoolEntry {
      return {
        play: play.id,
        asset: p.definition.id,
        layer: key,
        capacity: pool.capacity,
        visible: false,
        requested: 0,
        grant: 0,
        births: 0,
        dispatches: 0,
        stageDispatches: 0,
        uploadedBytes: 0,
        calls: 0,
        outputs: Object.create(null),
      }
    }
    function submitted(
      stats: PoolEntry,
      step: GpuParticleSubmission,
      space: SpaceFrame | undefined,
      sample?: { time: number; advanced: boolean },
    ) {
      stats.dispatches += step.dispatches
      stats.uploadedBytes += step.uploadedBytes
      if (step.authoredBytes !== undefined)
        stats.authoredBytes = (stats.authoredBytes ?? 0) + step.authoredBytes
      if (stages) {
        const job = stages.update(step.steps / pool.hz)
        stats.stageDispatches += job.dispatches
        stats.dispatches += job.dispatches
        stats.uploadedBytes += job.uploadedBytes
      }
      // Internal submissions split at births or event boundaries. Record one
      // tip per presentation update, even if all GPU work was in an earlier
      // slice and the final slice stays within the same simulation tick.
      if (trails && sample) {
        const job = sampleTrails(pool, step.time, stats.dispatches > 0, sample, space)
        stats.dispatches += job.dispatches
        stats.uploadedBytes += job.uploadedBytes
      }
    }
    let uniforms: { values: DeviceFrame['parameters']; time: number; step: number } | undefined
    function mark(batch: PoolBatch, multiple: boolean) {
      state.mark(batch, multiple)
      if (!multiple) return
      // Between steps use the new pose and table stamps exactly once.
      // Restore the whole input cache on a synchronous encoding failure.
      const before = { prior, parameters, anchor, control, trailAnchor }
      batch.onCancel(() => {
        prior = before.prior
        parameters = before.parameters
        anchor = before.anchor
        control = before.control
        trailAnchor = before.trailAnchor
      })
    }
    function bind(
      values: DeviceFrame['parameters'],
      time: number,
      step: number,
      initial: boolean,
      batch?: PoolBatch,
    ) {
      if (batch) {
        const before = uniforms
        batch.onCancel(() => {
          uniforms = before
          if (before) pool[authored]!(before.values, before.time, before.step, true)
        })
      }
      pool[authored]!(values, time, step, initial)
      uniforms = { values, time, step }
    }
    function draw(
      stats: PoolEntry,
      limit: number,
      enabled: ReadonlySet<string>,
      sortCamera?: T.Camera,
      batch?: PoolBatch,
    ) {
      stats.grant = limit
      for (const view of views) {
        const { name, mesh, order } = view
        const visible = limit > 0 && enabled.has(name)
        const grant = visible ? Math.min(limit, plan.outputs[name].trails ?? limit) : 0
        // New commands are zeroed, and hidden commands need only one clear
        // on transition. An inactive view issues no queue work.
        const frame = { grant, requested: stats.requested, visible, sortCamera, [submitWith]: batch }
        const { dispatches, uploadedBytes, workgroups } =
          visible || view.drawn ? order.update(frame) : { dispatches: 0, uploadedBytes: 0, workgroups: 0 }
        if (batch)
          batch.onCommit(() => {
            view.drawn = mesh.visible = visible
          })
        else view.drawn = mesh.visible = visible
        stats.calls += Number(visible)
        stats.outputs[name] = { visible, grant, dispatches, uploadedBytes, workgroups }
        stats.dispatches += dispatches
        stats.uploadedBytes += uploadedBytes
      }
      stats.visible = stats.calls > 0
    }
    function checkpoint() {
      const saved = {
        prior,
        parameters,
        uniforms,
        anchor,
        control,
        trailAnchor,
        visible: views.map(v => v.mesh.visible),
        drawn: views.map(v => v.drawn),
      }
      const state = {
        key,
        visible: [...saved.visible],
        ...(uniforms && { uniforms: { ...uniforms } }),
        ...(anchor && {
          anchor: {
            basis: [...anchor.basis],
            position: [...anchor.position],
            useDirection: !!anchor.useDirection,
          },
        }),
        ...(control && { controls: [...control] }),
        ...(control &&
          trailAnchor && {
            trailAnchor: { basis: [...trailAnchor.basis], position: [...trailAnchor.position] },
          }),
      }
      return {
        state,
        restore() {
          prior = saved.prior
          anchor = saved.anchor
          control = saved.control
          trailAnchor = saved.trailAnchor
          parameters = saved.parameters
          uniforms = saved.uniforms
          if (uniforms) bind(uniforms.values, uniforms.time, uniforms.step, true)
          for (const [i, view] of views.entries()) {
            view.mesh.visible = saved.visible[i]
            view.drawn = saved.drawn[i]
          }
        },
      }
    }
    function reset() {
      if (!pool.disposed) resetTrails(pool)
      let encoder: GPUCommandEncoder | undefined
      for (const view of views) {
        view.mesh.visible = false
        if (view.drawn && !view.order.disposed && !pool.disposed) {
          encoder ??= device.createCommandEncoder({ label: 'VFX pool | reset views' })
          encoder.clearBuffer(view.order.buffers.indirect)
        }
        view.drawn = false
      }
      if (encoder) device.queue.submit([encoder.finish()])
      uniforms = undefined
      anchor = trailAnchor = control = undefined
      prior = parameters = undefined
      if (!pool.disposed) pool.reset()
      if (stages && !stages.disposed && !pool.disposed) stages.reset()
    }
    return {
      layer,
      key,
      pool,
      plan,
      views,
      stages,
      presentation,
      pose,
      inputs,
      entry,
      submitted,
      bind,
      mark,
      batchWidth,
      draw,
      checkpoint,
      dispose,
      reset,
    }
  } catch (error) {
    dispose()
    throw error
  }
}
export type DeviceLayer = Awaited<ReturnType<typeof createLayer>>

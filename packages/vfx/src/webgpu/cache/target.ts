import { check, child } from '../../error.ts'
import { detached, fields } from '../../diagnostics/json.ts'
import type { GpuParticlePool } from '../pool/types.ts'
import type { CommandClock } from '../pool/commands.ts'
import type { ChannelClock } from '../channels/state.ts'
import { poolStates } from '../pool/state.ts'
import { schedulesOf } from '../events/state.ts'
import { authoredColumns } from '../diagnostics/columns.ts'
import type { BufferSource } from './location.ts'
import { stagesOf, watchStages } from './stages.ts'
import { restored } from './revision.ts'
import type { SimulationCacheTarget } from './types.ts'

export type PoolCollection = Readonly<Record<string, GpuParticlePool>>
export interface LayerClock extends CommandClock {
  readonly stageFrames: readonly number[]
  readonly cursor?: { generation: number; through: number }
}
export interface ArchiveClock {
  readonly channels?: ChannelClock
  readonly layers: Readonly<Record<string, LayerClock>>
}

/** Persist only committed simulation data. The next update rewrites all
 * transient scratch, scan and command tables from its private host checkpoint. */
export function collect(pools: PoolCollection, target?: SimulationCacheTarget) {
  fields(pools, '/cache/layers')
  check(
    Object.keys(pools).length || (target?.device && Object.keys(target.buffers).length),
    '/cache/layers',
    'expected at least one device pool or ribbon slot',
  )
  const seen = new Set<GpuParticlePool>()
  const indices = new Map<GPUBuffer, number>(),
    sources: BufferSource[] = []
  function add(source: BufferSource) {
    const { buffer, pointer } = source
    const prior = indices.get(buffer)
    if (prior !== undefined) return prior
    const copy = GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    check(
      (buffer.usage & copy) === copy,
      pointer,
      'simulation state requires a readable and writable GPU buffer',
    )
    const index = sources.length
    sources.push(source)
    indices.set(buffer, index)
    return index
  }
  let shared: GPUDevice | undefined = target?.device
  const channels = target?.channels
  const layers = Object.entries(pools).map(([name, pool]) => {
    const pointer = child('/layers', name),
      path = child('/cache/layers', name)
    const state = poolStates.get(pool)
    check(name.trim().length && state && !pool.disposed, path, 'expected a live GPU particle pool')
    check(!seen.has(pool), path, 'a pool cannot be registered twice')
    check(target || !state.plan.profile, path, 'use the owning runtime to cache authored particle pools')
    check(
      !state.plan.channels || channels?.owners.active.has(pool),
      path + '/channels',
      'use createChannelCache with every member of the same registry',
    )
    check(!shared || shared === state.device, path, 'all cache layers must share one GPU device')
    shared = state.device
    seen.add(pool)
    const { particles, indirect, events } = pool.buffers
    const header = add({ pointer: pointer + '/pool/stats', kind: 'header', buffer: indirect })
    const records = add({
      pointer: pointer + '/pool/particles',
      layout: pool.layout,
      buffer: particles,
      extra: authoredColumns(state.plan),
    })
    const log = add({
      pointer: pointer + '/events',
      kind: 'event',
      eventCapacity: state.plan.eventCapacity,
      buffer: events,
    })
    for (const [i, { buffer }] of schedulesOf(pool).entries())
      add({ pointer: child(pointer + '/eventSchedule', i), field: 'pending', buffer })

    const stages = stagesOf(pool).map((stage, i) => {
      const at = child(pointer + '/stages', i)
      const faults = add({
        pointer: at + '/diagnostics',
        buffer: stage.faults,
        stageIds: stage.executor.plan.sequence.map(s => s.id),
      })
      const banks = Object.entries(stage.banks).map(([key, list]) => ({
        key,
        allocation: stage.executor.plan.resources[key],
        indices: list.map((buffer, n) =>
          add({ pointer: child(at + '/resources', key) + '/banks/' + n, buffer, field: key }),
        ),
      }))
      return { stage, faults, banks }
    })
    return { name, pool, state, header, records, log, stages, path, graphs: [...state.graphs] }
  })
  for (const [key, buffer] of Object.entries(target?.buffers ?? {})) {
    const drawWords = key.endsWith('/indirect')
      ? buffer.size === 20
        ? ['indexCount', 'instanceCount', 'firstIndex', 'baseVertex', 'firstInstance']
        : ['vertexCount', 'instanceCount', 'firstVertex', 'firstInstance']
      : undefined
    add({
      pointer: key.split('/').reduce((path, k) => child(path, k), '/draw'),
      buffer,
      field: key,
      drawWords,
    })
  }
  const device = shared!
  const banks = channels?.banks.map((buffer, bank) =>
    add({ pointer: '/channels', buffer, bank, rings: channels.rings }),
  )
  const control =
    channels &&
    add({
      pointer: '/channels/clock',
      buffer: channels.control,
      drawWords: ['seconds', 'micros', 'epoch', 'reserved'],
    })

  function validate() {
    check(
      !target || target.valid(),
      channels ? '/cache/channels/members' : '/cache',
      channels ? 'the channel participant set changed' : 'the owning playback has ended',
    )
    if (channels) {
      check(
        !channels.registry.active,
        '/cache/channels/epoch',
        'close the active channel epoch before changing cache state',
      )
      check(
        channels.registry.device === device,
        '/cache/channels',
        'registry and pools must share one GPU device',
      )
      for (const pool of channels.owners.active.keys())
        check(
          seen.has(pool),
          '/cache/channels/members',
          'capture every live producer and consumer on this registry',
        )
    }
    for (const { pool, state, stages, path, graphs } of layers) {
      check(!pool.disposed, path, 'disposed simulation pool')
      const attached = stagesOf(pool)
      check(
        attached.length === stages.length &&
          stages.every(({ stage }, i) => attached[i] === stage && !stage.executor.disposed),
        path + '/stages',
        'the stage configuration changed',
      )
      check(
        state.graphs.size === graphs.length && graphs.every(g => state.graphs.has(g)),
        path + '/events',
        'the event graph changed',
      )
      for (const group of graphs)
        for (const member of group)
          check(seen.has(member), path + '/events', 'capture every connected event pool in one group')
    }
  }
  validate()

  function snapshot(id: number, from?: ArchiveClock) {
    validate()
    const bus = channels?.checkpoint(from?.channels)
    const runtime = target?.checkpoint()
    const all = layers.map(({ state, stages, name, pool }) => {
      const clock = from?.layers[name]
      const cp = state.checkpoint(clock)
      const cursor = channels?.owners.active.get(pool)?.cursor?.checkpoint(clock?.cursor)
      const { frame, tick, issued, elapsed } = cp
      const stageFrames = stages.map(({ stage }, i) => clock?.stageFrames[i] ?? stage.executor.frame)
      const banks = stages.map(({ stage, banks }, i) =>
        banks.map(({ key }) => stage.banks[key].indexOf(stage.front(stageFrames[i], key))),
      )
      return {
        name,
        cp,
        cursor,
        banks,
        info: { frame, tick, issued, elapsed, stageFrames, cursor: cursor?.state },
      }
    })
    const time = bus?.state.time ?? runtime?.time ?? all.reduce((t, row) => Math.max(t, row.info.elapsed), 0)
    const channelEntry = bus && {
      epoch: bus.state.epoch,
      time,
      generation: bus.state.generation,
      bank: bus.state.current,
    }
    const entry = detached({
      id,
      time,
      channels: channelEntry,
      layers: Object.fromEntries(all.map(p => [p.name, p.info])),
    })
    function restore() {
      bus?.restore()
      for (const [i, { cp, cursor, info }] of all.entries()) {
        cp.restore()
        cursor?.restore()
        for (const [j, { stage }] of layers[i].stages.entries()) stage.restore(info.stageFrames[j])
        restored(layers[i].pool)
      }
      runtime?.restore()
    }
    function host() {
      return detached({
        time,
        runtime: runtime?.state,
        channels: bus?.state,
        layers: Object.fromEntries(
          all.map(({ name, cp, info }) => [name, { ...info, remainder: cp.remainder, fields: cp.fields }]),
        ),
      })
    }
    return { entry, all, restore, host }
  }

  function attach(dispose: () => void, beforeStageChange: () => void) {
    validate()
    const unbind = target?.onRelease(dispose)
    const callbacks = layers.map(({ state, pool }) => {
      state.attachments.add(dispose)
      const unsubscribe = watchStages(pool, beforeStageChange)
      return () => {
        unsubscribe()
        state.attachments.delete(dispose)
      }
    })
    return () => {
      unbind?.()
      for (const fn of callbacks) fn()
    }
  }
  function settled() {
    validate()
    // Reject any pending command before copying even the first member.
    for (const { state } of layers) state.checkpoint()
  }
  const excludedLayers =
    target?.excludedLayers ??
    Object.freeze(Object.keys(target?.program?.layers ?? {}).filter(k => !Object.hasOwn(pools, k)))
  const excludedParts = target?.excludedParts ?? Object.freeze(Object.keys(target?.program?.parts ?? {}))
  const registry =
    channels && banks && control !== undefined ? { state: channels, banks, control } : undefined
  const channelBytes = channels?.registry.storageBytes
  return {
    device,
    layers,
    sources,
    snapshot,
    validate,
    settled,
    attach,
    excludedLayers,
    excludedParts,
    registry,
    channelBytes,
  }
}
export type Collection = ReturnType<typeof collect>
export type SavedFrame = ReturnType<Collection['snapshot']>

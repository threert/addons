import { check, child } from '../../error.ts'
import { fields } from '../../diagnostics/json.ts'
import { poolStates } from '../pool/state.ts'
import { states, type ChannelState } from '../channels/state.ts'
import type { GpuChannelDefinitions, GpuChannels } from '../channels/types.ts'
import type { GpuParticlePool } from '../pool/types.ts'
import type { VfxRenderer } from '../renderer.ts'
import { VfxRuntime } from '../runtime.ts'
import { openCache } from './engine.ts'
import { reservePreview } from './runtime.ts'
import type {
  ChannelCacheMembers,
  GpuChannelCache,
  SimulationCacheOptions,
  SimulationCacheTarget,
} from './types.ts'

interface View {
  readonly id: string
  readonly graphics: VfxRenderer
  readonly label: string
  readonly target: SimulationCacheTarget
}

function participants(channels: ChannelState, input: ChannelCacheMembers) {
  const base = '/cache/channels',
    pools: Record<string, GpuParticlePool> = Object.create(null)
  const buffers: Record<string, GPUBuffer> = Object.create(null)
  const seen = new Set<GpuParticlePool>(),
    views: View[] = []
  const excludedLayers: string[] = [],
    excludedParts: string[] = []
  const { owners, registry } = channels,
    version = owners.version
  fields(input, base, ['pools', 'runtimes'])
  const { pools: native = {}, runtimes = {} } = input
  fields(native, base + '/pools')
  fields(runtimes, base + '/runtimes')
  function add(name: string, pool: GpuParticlePool, path: string) {
    check(!seen.has(pool) && !Object.hasOwn(pools, name), path, 'duplicate simulation participant')
    seen.add(pool)
    pools[name] = pool
  }

  // Event-connected peers can share a submission without themselves
  // referencing a channel. Include the entire graph, and no unrelated pool.
  const graph = new Set(owners.active.keys())
  for (const pool of graph)
    for (const group of poolStates.get(pool)!.graphs) for (const member of group) graph.add(member)
  for (const [name, pool] of Object.entries(native)) {
    const path = child(base + '/pools', name)
    check(
      name.trim().length && !name.includes('/'),
      path,
      'expected a nonempty participant name without slashes',
    )
    const state = poolStates.get(pool)
    check(
      state && !pool.disposed && !state.plan.profile,
      path,
      'expected a live native pool, supply authored plays through runtimes',
    )
    check(
      graph.has(pool) &&
        state.device === registry.device &&
        (!state.plan.channels || owners.active.has(pool)),
      path,
      'pool does not belong to this registry or a connected event graph',
    )
    add(name, pool, path)
  }
  const worlds = new Set<VfxRenderer>()
  for (const [name, runtime] of Object.entries(runtimes)) {
    const path = child(base + '/runtimes', name)
    check(name.trim().length && !name.includes('/'), path, 'expected a nonempty runtime name without slashes')
    check(runtime instanceof VfxRuntime && !runtime.disposed, path, 'expected a live VfxRuntime')
    const graphics = runtime.graphics,
      lifecycle = graphics?.lifecycle
    check(
      graphics && lifecycle && !lifecycle.disposed,
      path,
      'expected a loaded runtime with an active channel play',
    )
    check(!worlds.has(graphics), path, 'duplicate runtime participant')
    worlds.add(graphics)
    const selected = [...lifecycle.cacheTargets()].filter(([, target]) =>
      Object.values(target.layers).some(({ pool }) => owners.active.has(pool)),
    )
    check(selected.length, path, 'runtime has no active plays on this channel registry')
    for (const [id, baseTarget] of selected) {
      const target = graphics.ribbons?.cacheTarget?.(id, baseTarget) ?? baseTarget
      const label = name + '/' + id
      views.push({ id, graphics, label, target })
      for (const [key, { pool }] of Object.entries(target.layers)) add(label + '/' + key, pool, path)
      for (const [key, buffer] of Object.entries(target.buffers)) buffers[label + '/' + key] = buffer
      for (const key of target.excludedLayers ?? Object.keys(target.program?.layers ?? {}))
        if (!Object.hasOwn(target.layers, key)) excludedLayers.push(label + '/' + key)
      // The renderer qualifies a child slot with the length and id of its
      // immediate parent, then the triggering event id and authored part key.
      for (const [key, part] of Object.entries(target.program?.parts ?? {})) {
        if (target.excludedParts && !target.excludedParts.includes(key)) continue
        const included = selected.some(
          ([child, target]) =>
            target.program === part.program &&
            child.startsWith(id.length + '@' + id + '/') &&
            child.endsWith('/' + key),
        )
        if (!included) excludedParts.push(label + '/' + key)
      }
    }
  }

  check(owners.active.size, base + '/members', 'expected at least one active channel participant')
  let missingPools = 0,
    missingPlays = 0
  for (const pool of graph)
    if (!seen.has(pool)) {
      if (poolStates.get(pool)?.plan.profile) missingPlays++
      else missingPools++
    }
  check(
    !missingPools && !missingPlays,
    base + '/members',
    'missing ' +
      missingPools +
      ' native and ' +
      missingPlays +
      ' authored pools from this registry or a connected event graph',
  )
  const layers = Object.fromEntries(Object.entries(pools).map(([key, pool]) => [key, { pool }]))
  const target: SimulationCacheTarget = {
    layers,
    buffers,
    channels,
    preview: !!views.length,
    excludedLayers: Object.freeze(excludedLayers),
    excludedParts: Object.freeze(excludedParts),
    valid: () => !registry.disposed && version === owners.version && views.every(v => v.target.valid()),
    checkpoint() {
      const marks = views.map(({ label, target }) => ({ label, mark: target.checkpoint() }))
      const state = Object.fromEntries(marks.map(({ label, mark }) => [label, mark.state]))
      return {
        time: registry.time,
        state,
        restore() {
          for (const { mark } of marks) mark.restore()
        },
      }
    },
    onRelease(release) {
      const detach = views.map(({ target }) => target.onRelease(release))
      return () => {
        for (const unbind of detach) unbind()
      }
    },
  }
  return { pools, views, target }
}

/** One cache owns a complete set of channel participants between closed
 * epochs. Any runtime member turns the whole set into a reversible preview. */
export async function createChannelCache<D extends GpuChannelDefinitions>(
  registry: GpuChannels<D>,
  members: ChannelCacheMembers,
  options: SimulationCacheOptions = {},
): Promise<GpuChannelCache<D>> {
  const path = '/cache/channels'
  const state = states.get(registry)
  check(state && !registry.disposed, path, 'expected a live GPU channel registry')
  check(!registry.active, path + '/epoch', 'close the channel epoch before reserving a cache')
  const { pools, views, target } = participants(state, members)
  const { owners } = state
  let cache: GpuChannelCache<D> | undefined
  const sources = Object.values(pools).map(pool => poolStates.get(pool)!)
  const reservations: ReturnType<typeof reservePreview>[] = []
  const release = owners.claim({
    resume() {
      cache?.resume()
    },
    retire() {
      cache?.dispose()
    },
  })
  let closed = false
  function onClose() {
    if (closed) return
    closed = true
    release()
    for (const source of sources) if (source.channelOwner === owners) source.channelOwner = undefined
    for (const lease of reservations) lease.onClose()
  }
  try {
    check(
      !sources.some(source => source.channelOwner),
      path + '/members',
      'a different cache owns a connected pool',
    )
    for (const source of sources) source.channelOwner = owners
    for (const { graphics, id } of views) reservations.push(reservePreview(graphics, id))
    cache = await openCache<D>(pools, options, { target, onClose })
    check(
      !cache.disposed && target.valid(),
      path + '/members',
      'channel membership changed during cache preparation',
    )
    for (const lease of reservations) lease.bind(cache)
    return cache
  } catch (error) {
    cache?.dispose()
    onClose()
    throw error
  }
}

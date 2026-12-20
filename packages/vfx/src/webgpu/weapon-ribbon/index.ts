import type * as T from 'three/webgpu'
import { check } from '../../error.ts'
import {
  planWeaponRibbons,
  reservedPoolBytes,
  weaponTracks,
  type WeaponRibbonPlan,
} from '../../execution/weapon-ribbons.ts'
import type { PoolPlans } from '../../execution/pool.ts'
import type { EffectProgram } from '../../types.ts'
import type { RendererOptions, RenderPlay } from '../contracts.ts'
import type { SimulationCacheTarget } from '../cache/types.ts'
import type { RibbonRequest } from '../ribbons.ts'
import { deviceCapabilities } from '../compute.ts'
import { indirectBackend } from '../backend.ts'
import { checked } from '../pool/device.ts'
import { releaseDrawResources } from '../release.ts'
import { expandWeaponBounds, queueWeapons, type Tracks } from './history.ts'
import { createWeaponSlot, weaponPipelines, type WeaponSlot } from './device.ts'

interface Owner {
  readonly slot: WeaponSlot
  readonly program: EffectProgram
  readonly leases: Set<() => void>
  readonly requests: RibbonRequest[]
  tracks: Tracks
  time: number
}

function createBank(device: GPUDevice, slots: readonly WeaponSlot[], plan: WeaponRibbonPlan) {
  const owners = new Map<string, Owner>()
  const free = slots.slice().reverse()
  let disposed = false
  function live() {
    check(!disposed, '/pool/ribbons', 'disposed weapon ribbon history')
  }
  function acquire(id: string, program: EffectProgram) {
    live()
    if (!weaponTracks(program, plan.capacity)) return
    const slot = free.at(-1)
    check(slot && !owners.has(id), '/maxPlays', 'no free weapon ribbon play slot')
    free.pop()
    owners.set(id, { slot, program, leases: new Set(), requests: [], tracks: new Map(), time: 0 })
  }
  function stop(id: string) {
    const owner = owners.get(id)
    if (!owner) return
    owners.delete(id)
    const { slot } = owner
    releaseDrawResources([
      ...owner.leases,
      () => {
        slot.clear()
        free.push(slot)
      },
    ])
  }
  function dispose() {
    if (disposed) return
    disposed = true
    const leases = [...owners.values()].flatMap(owner => [...owner.leases])
    owners.clear()
    free.length = 0
    releaseDrawResources([...leases, ...slots])
  }
  function bounds(box: T.Box3, request: RibbonRequest) {
    const { owner, key, program, time, sample } = request
    expandWeaponBounds(box, owners.get(owner)?.tracks.get(key), program, time, sample)
  }

  /** A single queue submission advances all plays. Commit visibility and
   * bounds only after every input has validated and encoding has succeeded. */
  function render(
    plays: readonly RenderPlay[],
    pending: readonly RibbonRequest[],
    granted: Set<string>,
    keep: Set<string>,
  ) {
    live()
    const stats = {
      points: 0,
      pairs: 0,
      histories: 0,
      submitted: 0,
      retained: 0,
      compactions: 0,
      triangles: 0,
      calls: 0,
      dispatches: 0,
      workgroups: 0,
      uploadedBytes: 0,
      bytes: plan.deviceBytes,
    }
    let cmd: GPUCommandEncoder | undefined
    const commits: (() => void)[] = []
    try {
      for (const request of pending)
        if (keep.has(request.key)) {
          const state = owners.get(request.owner)
          check(state, '/pool/ribbons', 'no owning weapon ribbon play')
          state.requests.push(request)
        }
      for (const [id, state] of owners) {
        const { slot, requests } = state
        const time = plays.find(p => p.id === id)?.frame.time ?? state.time
        const view = queueWeapons(slot, state.tracks, requests, granted)
        stats.histories += view.tracks.size
        stats.points += view.points
        stats.pairs += view.pairs
        stats.retained += view.retained
        stats.compactions += view.compactions
        stats.triangles += view.triangles
        stats.submitted += view.submitted
        stats.calls += Number(view.submitted > 0)
        if (requests.length || slot.mesh.visible) {
          cmd ??= device.createCommandEncoder({ label: 'VFX weapon | update' })
          const work = slot.encode(cmd, requests.length)
          stats.uploadedBytes += work.uploadedBytes
          stats.dispatches += work.dispatches
          stats.workgroups += work.workgroups
        }
        commits.push(() => {
          state.time = time
          state.tracks = view.tracks
          slot.mesh.visible = view.submitted > 0
        })
      }
      if (cmd) device.queue.submit([cmd.finish()])
      for (const commit of commits) commit()
      return stats
    } finally {
      for (const state of owners.values()) state.requests.length = 0
    }
  }

  function cacheTarget(id: string, particle?: SimulationCacheTarget): SimulationCacheTarget | undefined {
    const owner = owners.get(id)
    if (!owner) return particle
    const { program, slot } = owner
    const buffers = { ...particle?.buffers }
    for (const [key, b] of Object.entries(slot.buffers)) buffers['weapon/' + key] = b
    const layers = particle?.layers ?? {}
    const excludedLayers = Object.keys(program.layers).filter(k => {
      const layer = program.layers[k]
      return !Object.hasOwn(layers, k) && (layer.type !== 'ribbon' || !!layer.settings)
    })
    function includesOther(p: EffectProgram): boolean {
      return (
        Object.values(p.layers).some(layer => layer.type !== 'ribbon' || !!layer.settings) ||
        Object.values(p.parts).some(child => includesOther(child.program))
      )
    }
    const excludedParts = Object.keys(program.parts).filter(k => includesOther(program.parts[k].program))
    return {
      ...particle,
      device,
      program,
      layers,
      buffers: Object.freeze(buffers),
      excludedLayers: Object.freeze(excludedLayers),
      excludedParts: Object.freeze(excludedParts),
      valid: () => !disposed && owners.get(id) === owner && (!particle || particle.valid()),
      checkpoint() {
        const base = particle?.checkpoint()
        const { time, tracks } = owner,
          visible = slot.mesh.visible
        const state = {
          particles: base?.state,
          ribbons: {
            time,
            visible,
            windows: [...tracks].map(([key, t]) => ({
              key,
              slot: t.slot,
              start: t.start,
              now: t.now,
              points: t.marks.length,
            })),
          },
        }
        return {
          time: base?.time ?? time,
          state,
          restore() {
            base?.restore()
            owner.time = time
            owner.tracks = tracks
            slot.mesh.visible = visible
          },
        }
      },
      onRelease(release) {
        const detach = particle?.onRelease(release)
        owner.leases.add(release)
        return () => {
          detach?.()
          owner.leases.delete(release)
        }
      },
    }
  }
  const bank = { acquire, stop, dispose, bounds, render, cacheTarget, meshes: slots.map(s => s.mesh) }
  const weak = new WeakRef(bank)
  void device.lost.then(() => weak.deref()?.dispose())
  return bank
}
export interface WeaponPreparation {
  readonly plan: WeaponRibbonPlan
  readonly bank?: ReturnType<typeof createBank>
}

export async function prepareWeaponRibbons(
  programs: readonly EffectProgram[],
  options: RendererOptions,
  plans: ReadonlyMap<EffectProgram, PoolPlans> | undefined,
  signal: AbortSignal,
): Promise<WeaponPreparation | undefined> {
  if (!options.pool || !plans) return
  const { pool, mode, maxPlays, maxRibbons, renderer } = options
  const plan = planWeaponRibbons(programs, {
    pool,
    mode,
    maxPlays,
    maxRibbons,
    capabilities: deviceCapabilities(renderer),
    reservedBytes: reservedPoolBytes(plans),
  })
  if (plan.path === 'none') return
  if (plan.path === 'standard') return { plan }
  const backend = renderer && indirectBackend(renderer)
  check(backend, '/pool/device', 'weapon ribbons require WebGPU storage and indirect draws')
  const { device } = backend
  const slots: WeaponSlot[] = []
  try {
    signal.throwIfAborted()
    const kernels = await weaponPipelines(device)
    for (let i = 0; i < plan.slots; i += 8) {
      signal.throwIfAborted()
      await checked(device, () => {
        for (let j = i; j < Math.min(i + 8, plan.slots); j++)
          slots.push(createWeaponSlot(backend, kernels, plan))
      })
    }
    signal.throwIfAborted()
    return { plan, bank: createBank(device, slots, plan) }
  } catch (error) {
    return releaseDrawResources(slots, error)
  }
}

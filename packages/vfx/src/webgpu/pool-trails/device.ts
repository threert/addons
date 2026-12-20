import * as T from 'three/webgpu'
import { check } from '../../error.ts'
import type { EmitterProfile, Output } from '../../model.ts'
import { poolTrailCost, trailFrame } from '../../execution/trails.ts'
import { launchPhase } from '../../execution/pool-motion.ts'
import { indirectBackend } from '../backend.ts'
import { checked } from '../pool/device.ts'
import { pipelineVariants } from '../analysis/pipelines.ts'
import { poolStates } from '../pool/state.ts'
import type { GpuParticlePool } from '../pool/types.ts'
import type { SpaceFrame } from '../lifecycle/space.ts'
import type { PoolOrder, PoolOrderFrame } from '../sorting/pool.ts'
import { inverseBasis, columnLength } from '../multi/pose.ts'
import { releaseDrawResources } from '../release.ts'
import { trailShader } from './shader.ts'

const path = '/pool/trails',
  label = 'VFX trail | '
async function compile(device: GPUDevice, code: string) {
  const module = await checked(device, () => device.createShaderModule({ label: label + 'history', code }))
  const entries = Array.from(
    { length: 6 },
    (_, binding): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: GPUShaderStage.COMPUTE,
      buffer: { type: binding < 2 ? 'read-only-storage' : 'storage' },
    }),
  )
  const group = await checked(device, () =>
    device.createBindGroupLayout({ label: label + 'bindings', entries }),
  )
  const layout = await checked(device, () => device.createPipelineLayout({ bindGroupLayouts: [group] }))
  const programs = await checked(device, () =>
    Promise.all(
      ['expire', 'admit', 'sampleTracks', 'display'].map(entryPoint =>
        device.createComputePipelineAsync({
          label: label + entryPoint,
          layout,
          compute: { module, entryPoint },
        }),
      ),
    ),
  )
  return { group, programs }
}

// The layout and four entry points are fixed. History, directory, grants
// and particle storage remain private to each view.
const variants = pipelineVariants<Awaited<ReturnType<typeof compile>>>(16, 1024 * 1024)
interface Variant {
  code: string
  ready: ReturnType<typeof compile>
}
const cache = new WeakMap<GPUDevice, WeakMap<Output, Variant>>()
function programs(device: GPUDevice, code: string, output: Output) {
  let active = cache.get(device)
  if (!active) {
    active = new WeakMap()
    cache.set(device, active)
    void device.lost.then(() => cache.delete(device))
  }
  const prior = active.get(output)
  if (prior?.code === code) return prior.ready
  const bank = variants(device)
  const ready = bank.find(code) ?? bank.keep(code, compile(device, code))
  active.set(output, { code, ready })
  void ready.catch(() => {
    if (active.get(output)?.ready === ready) active.delete(output)
  })
  return ready
}

type Work = { dispatches: number; uploadedBytes: number; workgroups: number }
type Presentation = { time: number; advanced: boolean }
interface History {
  sample(time: number, dispatched: boolean, presentation: Presentation, space?: SpaceFrame): Work
  reset(): void
}
const groups = new WeakMap<GpuParticlePool, Set<History>>()
export function sampleTrails(
  pool: GpuParticlePool,
  time: number,
  dispatched: boolean,
  presentation: Presentation,
  space?: SpaceFrame,
) {
  const stats = { dispatches: 0, uploadedBytes: 0, workgroups: 0 }
  const group = groups.get(pool)
  if (group)
    for (const history of group) {
      const work = history.sample(time, dispatched, presentation, space)
      stats.dispatches += work.dispatches
      stats.uploadedBytes += work.uploadedBytes
      stats.workgroups += work.workgroups
    }
  return stats
}
export function resetTrails(pool: GpuParticlePool) {
  const group = groups.get(pool)
  if (group) for (const history of group) history.reset()
}

/** Only the common anchor crosses the host boundary. Sampling, expiration,
 * reduction, matching, material values and index allocation stay resident. */
function frameWriter() {
  const data = new Float32Array(4 * trailFrame)
  const basis = new T.Matrix3(),
    inverse = new T.Matrix3()
  return (time: number, space?: SpaceFrame) => {
    data[0] = time
    if (space) {
      data.set(space.current.position, 4)
      basis.fromArray(space.current.basis)
    } else {
      data.fill(0, 4, 8)
      basis.identity()
    }
    inverseBasis(inverse, basis)
    data[2] = columnLength(basis, 0)
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        data[8 + 4 * i + j] = basis.elements[3 * i + j]
        data[20 + 4 * i + j] = inverse.elements[3 * i + j]
      }
    return data
  }
}

export function createTrailOrder(
  renderer: T.WebGPURenderer,
  profile: EmitterProfile,
  o: Output,
  capacity: number,
  maxTrails: number,
  visual = false,
) {
  const backend = indirectBackend(renderer)
  check(renderer?.initialized && backend, path, 'expected a WebGPU renderer')
  const { device } = backend
  const local = o.shape.kind === 'trail' && o.shape.space === 'local'
  const cost = poolTrailCost(capacity, maxTrails)
  const {
    trails,
    buffers: [drawSize, historySize, , directorySize],
  } = cost
  const indirect = new T.IndirectStorageBufferAttribute(new Uint32Array(drawSize / 4), 1)
  const indices = new T.StorageBufferAttribute(new Uint32Array(trails), 1)
  const history = new T.StorageBufferAttribute(historySize / 16, 4)
  indirect.name = label + 'indirect'
  indices.name = label + 'indices'
  history.name = label + 'history'
  let disposed = false,
    pending = false
  let buffers: Readonly<Record<string, GPUBuffer>> | undefined
  let submit: ((frame: PoolOrderFrame) => Work) | undefined
  const cleanup: (() => void)[] = []
  for (const attr of [indirect, indices, history]) {
    cleanup.push(() => {
      if (backend.has(attr) && backend.get(attr).buffer) backend.destroyAttribute(attr)
    })
    cleanup.push(() => attr.dispose())
  }
  function dispose() {
    if (disposed) return
    disposed = true
    buffers = submit = undefined
    releaseDrawResources(cleanup.splice(0).reverse())
  }
  function setup(pool: GpuParticlePool, p: Awaited<ReturnType<typeof compile>>) {
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    const directory = device.createBuffer({ label: label + 'directory', size: directorySize, usage })
    cleanup.push(() => directory.destroy())
    backend!.createIndirectStorageAttribute(indirect)
    backend!.createStorageAttribute(indices)
    backend!.createStorageAttribute(history)
    const args = backend!.get(indirect).buffer
    const tracks = backend!.get(history).buffer
    const order = backend!.get(indices).buffer
    check(args && order && tracks, path, 'missing native storage')
    const persistent = Object.freeze({ indirect: args, indices: order, history: tracks, directory })
    for (const b of Object.values(persistent)) {
      check((b.usage & usage) === usage, path, 'incompatible trail storage')
    }
    const group = device.createBindGroup({
      layout: p.group,
      label: label + 'streams',
      entries: [pool.buffers.particles, pool.buffers.indirect, tracks, directory, order, args].map(
        (buffer, binding) => ({ binding, resource: { buffer } }),
      ),
    })
    const write = frameWriter(),
      grant = new Float32Array(1)
    const n = Math.ceil(trails / 64)
    function sample(time: number, dispatched: boolean, presentation: Presentation, space?: SpaceFrame) {
      if (!dispatched && !(local && space?.changed) && !(visual && presentation.advanced))
        return { dispatches: 0, uploadedBytes: 0, workgroups: 0 }
      const frame = write(visual ? presentation.time : time, local ? space : undefined)
      if (visual) frame[3] = launchPhase(Math.round(presentation.time * 1e6), pool.hz)
      const cmd = device.createCommandEncoder({ label: label + 'sample' })
      const pass = cmd.beginComputePass()
      pass.setBindGroup(0, group)
      for (let i = 0; i < 3; i++) {
        pass.setPipeline(p.programs[i])
        pass.dispatchWorkgroups(i === 1 ? 1 : n)
      }
      pass.end()
      const work = cmd.finish()
      device.queue.writeBuffer(persistent.history, 0, frame)
      device.queue.submit([work])
      return { dispatches: 3, uploadedBytes: frame.byteLength, workgroups: 2 * n + 1 }
    }
    function update(frame: PoolOrderFrame) {
      const limit = frame.visible === false ? 0 : Math.min(frame.grant, trails)
      const cmd = device.createCommandEncoder({ label: label + 'draw strips' })
      if (!limit) cmd.clearBuffer(persistent.indirect)
      else {
        const pass = cmd.beginComputePass()
        pass.setBindGroup(0, group)
        pass.setPipeline(p.programs[3])
        pass.dispatchWorkgroups(1)
        pass.end()
        grant[0] = limit
        device.queue.writeBuffer(persistent.history, 4, grant)
      }
      device.queue.submit([cmd.finish()])
      return { dispatches: Number(!!limit), uploadedBytes: limit ? 4 : 0, workgroups: Number(!!limit) }
    }
    function reset() {
      // Keep the per-slot monotonically increasing sample sequence for
      // velocity. The directory alone owns all live history references.
      const cmd = device.createCommandEncoder({ label: label + 'reset' })
      cmd.clearBuffer(persistent.directory)
      cmd.clearBuffer(persistent.indirect)
      device.queue.submit([cmd.finish()])
    }
    return { persistent, update, sample, reset }
  }
  async function bind(pool: GpuParticlePool) {
    check(!pending && !disposed && !submit, path, 'cannot bind a retired or bound trail view')
    const state = poolStates.get(pool)
    check(
      state && !pool.disposed && state.device === device && pool.capacity === capacity,
      path,
      'expected the matching live pool',
    )
    pending = true
    try {
      const code = trailShader(profile, o, pool.layout, trails, visual ? pool.hz : undefined)
      const compiled = await programs(device, code, o)
      check(!disposed && !pool.disposed, path, 'disposed during compilation')
      const bound = await checked(device, () => setup(pool, compiled))
      check(!disposed && !pool.disposed, path, 'disposed during binding')
      let group = groups.get(pool)
      if (!group) {
        group = new Set()
        groups.set(pool, group)
      }
      group.add(bound)
      state.attachments.add(dispose)
      cleanup.push(() => {
        state.attachments.delete(dispose)
        group.delete(bound)
      })
      buffers = bound.persistent
      submit = bound.update
    } catch (error) {
      return releaseDrawResources([dispose], error)
    } finally {
      pending = false
    }
  }
  const order: PoolOrder = {
    indirect,
    indices,
    cost,
    bind,
    dispose,
    get disposed() {
      return disposed
    },
    get buffers() {
      check(buffers, path, 'unbound trail view')
      return buffers
    },
    update(frame) {
      check(submit, path, 'unbound trail view')
      return submit(frame)
    },
  }
  return { order, indices, history, trails }
}

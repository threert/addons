import * as T from 'three/webgpu'
import { check } from '../../error.ts'
import type { poolTrailCost } from '../../execution/trails.ts'
import { record } from '../../source.ts'
import { sortBlock } from '../../sorting/index.ts'
import {
  mergeStride,
  poolOrderCost,
  poolOrderSchedule,
  selectionSchedule,
  type PoolMeshSelection,
  type PoolOrderPolicy,
} from '../../sorting/pool.ts'
import { indirectBackend } from '../backend.ts'
import { releaseDrawResources } from '../release.ts'
import { checked } from '../pool/device.ts'
import { poolStates } from '../pool/state.ts'
import { batchOf } from '../pool/submissions.ts'
import type { GpuParticlePool } from '../pool/types.ts'
import { sortView } from './index.ts'
import { projectedView } from './pool-view.ts'
import { centerFromState } from './pool-shader.ts'
import { checkOrderLimits, label, orderPrograms } from './pool-program.ts'

/** Internal hook for the authored output's vertex transform. A stride is in
 * vec4 units, and the argument to outputCenter is a base vec4 index. */
export const poolCenter = Symbol('pool output center')
export interface PoolOrderOptions extends PoolOrderPolicy {
  /** Vertex count, or index count when indexed. The first vertex/index is 0. */
  readonly count: number
  readonly [poolCenter]?: (stride: number) => string
}
export interface PoolOrderFrame {
  /** Limit the live prefix before culling and sorting. */
  readonly grant: number
  readonly requested?: number
  readonly visible?: boolean
  /** Required for spatial sorts, projected-size LOD and bounded views. */
  readonly sortCamera?: T.Camera
}
interface Submission {
  dispatches: number
  uploadedBytes: number
  workgroups: number
}
export interface PoolOrder {
  readonly indices?: T.StorageBufferAttribute
  readonly indirect: T.IndirectStorageBufferAttribute
  /** Borrowed persistent outputs. Available after bind. Scratch is private. */
  readonly buffers: Readonly<Record<string, GPUBuffer>>
  readonly cost: ReturnType<typeof poolOrderCost> | ReturnType<typeof poolTrailCost>
  readonly disposed: boolean
  bind(pool: GpuParticlePool): Promise<void>
  update(frame: PoolOrderFrame): Submission
  dispose(): void
}

const path = '/poolOrder'
function cameraInputs(words: Uint32Array, radius: number | undefined, projected: boolean) {
  const data = new Float32Array(words.buffer)
  const frustum = new T.Frustum(),
    clip = new T.Matrix4()
  return (camera: T.Camera | undefined) => {
    if (projected) {
      const { view, scale, perspective } = projectedView(camera)
      data.set(view, 8)
      data[15] = Number(perspective)
      data[words.length - 3] = scale
    } else data.set(sortView(camera), 8)
    if (radius === undefined) return
    const p = '/frame/sortCamera'
    check(
      camera &&
        camera.projectionMatrix instanceof T.Matrix4 &&
        (camera.coordinateSystem === T.WebGPUCoordinateSystem ||
          camera.coordinateSystem === T.WebGLCoordinateSystem),
      p,
      'expected a camera projection for frustum culling',
    )
    clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    const determinant = clip.determinant()
    check(
      Number.isFinite(determinant) && determinant !== 0,
      p,
      'expected a finite invertible view projection',
    )
    frustum.setFromProjectionMatrix(clip, camera.coordinateSystem, camera.reversedDepth)
    data[11] = radius
    for (const [i, plane] of frustum.planes.entries()) {
      plane.normal.toArray(data, 16 + 4 * i)
      data[19 + 4 * i] = plane.constant
    }
    for (let i = 16; i < 40; i++) check(Number.isFinite(data[i]), p, 'expected six finite frustum planes')
  }
}

function scalarField(pool: GpuParticlePool, name: string, at: string) {
  const field = pool.layout.attributes[name]
  check(
    Object.hasOwn(pool.layout.attributes, name) && (field?.type === 'float' || field?.type === 'uint'),
    path + '/' + at + '/attribute',
    'expected a resident float or uint attribute',
  )
  return field
}
function selectionInputs(words: Uint32Array, rule: PoolMeshSelection, pool: GpuParticlePool, pose: boolean) {
  const at = words.length - 8
  if (rule.by === 'attribute') {
    const field = scalarField(pool, rule.attribute, 'selection')
    words.set([Number(field.type === 'uint'), field.offset / 16, rule.index, rule.count], at)
  } else {
    const { thresholds, index, radius } = rule
    words.set([pose ? 3 : 2, 0, index, thresholds.length + 1], at)
    new Float32Array(words.buffer).set(
      [radius, 0, thresholds[index] ?? 0, thresholds[index - 1] ?? 0],
      at + 4,
    )
  }
}

/** Predeclare the Three attributes for a view, then await bind(pool) before
 * rendering. Any number of views can borrow the same read-only pool state. */
export function createPoolOrder(
  renderer: T.WebGPURenderer,
  capacity: number,
  options: PoolOrderOptions,
): PoolOrder {
  record(options as unknown, path, ['count', 'indexed', 'sort', 'radius', 'selection'])
  const { indexed, count, radius, selection: rule, [poolCenter]: custom } = options
  const cost = poolOrderCost(capacity, { indexed, sort: options.sort, radius, selection: rule })
  const selection =
    rule?.by === 'projectedSize' ? { ...rule, thresholds: [...rule.thresholds] } : rule && { ...rule }
  check(
    Number.isSafeInteger(count) && count >= 1 && count <= 0xffff_ffff,
    path + '/count',
    'expected a positive uint count',
  )
  const sort = options.sort && { ...options.sort }
  const backend = indirectBackend(renderer)
  check(renderer?.initialized && backend, path + '/renderer', 'expected an initialized WebGPU renderer')
  const { device } = backend
  checkOrderLimits(device.limits, capacity, cost)
  const [drawSize, configSize, indexSize, scratchSize, stageSize] = cost.buffers
  const compact = !!selection && !sort
  const indirect = new T.IndirectStorageBufferAttribute(new Uint32Array(drawSize / 4), 1)
  indirect.name = indexSize ? label + 'indirect' : 'VFX grant | indirect'
  const indices = indexSize ? new T.StorageBufferAttribute(new Uint32Array(capacity), 1) : undefined
  if (indices) indices.name = label + 'indices'
  let disposed = false,
    pending = false
  let persistent: Readonly<Record<string, GPUBuffer>> | undefined
  let submit: ((frame: PoolOrderFrame, limit: number) => Submission) | undefined
  const cleanup: (() => void)[] = []
  for (const attr of [indirect, indices])
    if (attr) {
      cleanup.push(() => {
        if (backend.has(attr) && backend.get(attr).buffer) backend.destroyAttribute(attr)
      })
      cleanup.push(() => attr.dispose())
    }
  function live() {
    check(!disposed, path, 'draw order has been disposed')
  }
  function dispose() {
    if (disposed) return
    disposed = true
    persistent = submit = undefined
    releaseDrawResources(cleanup.splice(0).reverse())
  }
  function allocate(name: string, size: number, usage: GPUBufferUsageFlags, mappedAtCreation = false) {
    const b = device.createBuffer({
      label: indices ? label + name : 'VFX grant | limit',
      size,
      usage,
      mappedAtCreation,
    })
    cleanup.push(() => b.destroy())
    return b
  }
  function setup(
    pool: GpuParticlePool,
    compiled: Awaited<ReturnType<typeof orderPrograms>>,
    words: Uint32Array<ArrayBuffer>,
  ) {
    const { programs, group } = compiled
    const projected = selection?.by === 'projectedSize'
    const readCamera =
      projected || radius !== undefined || (sort && sort.by !== 'attribute')
        ? cameraInputs(words, radius, projected)
        : undefined
    const control = allocate('config', configSize, GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM)
    backend!.createIndirectStorageAttribute(indirect)
    const args = backend!.get(indirect).buffer
    check(args, path + '/indirect', 'missing native indirect buffer')
    const outputs: Record<string, GPUBuffer> = { indirect: args }
    const resources: GPUBufferBinding[] = [
      { buffer: control },
      { buffer: pool.buffers.indirect, size: 16 },
      { buffer: args },
    ]
    const passes: GPUComputePipeline[] = []
    if (indices) {
      backend!.createStorageAttribute(indices)
      const index = backend!.get(indices).buffer
      check(index, path + '/indices', 'missing native order indices')
      outputs.indices = index
      const scratch = allocate(compact ? 'masks' : 'pairs', scratchSize, GPUBufferUsage.STORAGE)
      resources.push({ buffer: pool.buffers.particles }, { buffer: scratch }, { buffer: index })
    }
    if (stageSize) {
      const stages = allocate('stages', stageSize, GPUBufferUsage.UNIFORM, true)
      const u = new Uint32Array(stages.getMappedRange())
      const { padded } = poolOrderSchedule(capacity)
      for (let span = sortBlock * 2; span <= padded; span *= 2) {
        for (let jump = span / 2; jump >= sortBlock / 2; jump /= 2) {
          u.set([span, jump], (passes.length * mergeStride) / 4)
          passes.push(jump === sortBlock / 2 ? programs[2] : programs[1])
        }
      }
      stages.unmap()
      resources.push({ buffer: stages, size: 8 })
    }
    const bind = device.createBindGroup({
      label: label + 'streams',
      layout: group,
      entries: resources.map((resource, binding) => ({ binding, resource })),
    })
    for (const buffer of Object.values(outputs)) {
      const flags = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
      check((buffer.usage & flags) === flags, path + '/buffers', 'incompatible storage attribute')
    }
    function run(frame: PoolOrderFrame, limit: number) {
      const stats = { dispatches: 0, uploadedBytes: 0, workgroups: 0 }
      const copy = !indices && !indexed && count === 6 && limit === capacity
      if (limit) readCamera?.(frame.sortCamera)
      const batch = batchOf(frame)
      const encoder =
        batch?.command(device, outputs.indirect) ?? device.createCommandEncoder({ label: label + 'update' })
      if (!limit) {
        encoder.clearBuffer(outputs.indirect)
      } else if (copy) {
        // Standard six-vertex quads can use the entire simulator command.
        encoder.copyBufferToBuffer(pool.buffers.indirect, 0, outputs.indirect, 0, 16)
      } else {
        words[0] = limit
        const pass = encoder.beginComputePass({ label: label + 'grant and order' })
        pass.setPipeline(programs[0])
        if (!indices) {
          pass.setBindGroup(0, bind)
          pass.dispatchWorkgroups(1)
          stats.dispatches = stats.workgroups = 1
        } else if (compact) {
          const schedule = selectionSchedule(limit)
          pass.setBindGroup(0, bind)
          pass.dispatchWorkgroups(schedule.blocks)
          if (schedule.blocks > 1) {
            pass.setPipeline(programs[1])
            pass.dispatchWorkgroups(1)
            pass.setPipeline(programs[2])
            pass.dispatchWorkgroups(schedule.blocks)
          }
          stats.dispatches = schedule.dispatches
          stats.workgroups = schedule.workgroups
        } else {
          const schedule = poolOrderSchedule(limit)
          pass.setBindGroup(0, bind, [0])
          pass.dispatchWorkgroups(schedule.tiles)
          for (let i = 0; i < schedule.merges; i++) {
            pass.setPipeline(passes[i])
            pass.setBindGroup(0, bind, [i * mergeStride])
            pass.dispatchWorkgroups(schedule.tiles)
          }
          pass.setPipeline(programs[3])
          pass.setBindGroup(0, bind, [0])
          pass.dispatchWorkgroups(schedule.gather)
          stats.dispatches = schedule.dispatches
          stats.workgroups = schedule.workgroups
        }
        pass.end()
        stats.uploadedBytes = configSize
      }
      const command = batch ? undefined : encoder.finish()
      if (stats.uploadedBytes) device.queue.writeBuffer(control, 0, words)
      if (command) device.queue.submit([command])
      return stats
    }
    return { run, outputs: Object.freeze(outputs) }
  }

  async function bind(pool: GpuParticlePool) {
    live()
    check(!submit && !pending, path + '/pool', 'order is already attached')
    const state = poolStates.get(pool)
    check(
      state && !pool.disposed && state.device === device,
      path + '/pool',
      'expected a live pool from this WebGPU device',
    )
    check(pool.capacity === capacity, path + '/capacity', 'order and pool capacities differ')
    const words = new Uint32Array(configSize / 4)
    words[1] = count
    words[2] = pool.layout.stride / 16
    if (indices) {
      words[4] = sort?.by === 'depth' ? 0 : sort?.by === 'distance' ? 1 : 4
      words[5] = sort?.order === 'ascending' ? 0 : 1
    }
    if (sort?.by === 'attribute') {
      const field = scalarField(pool, sort.attribute, 'sort')
      words[3] = field.offset / 16
      words[4] = field.type === 'uint' ? 3 : 2
    }
    if (selection) selectionInputs(words, selection, pool, !!state.plan.poseColumns)
    pending = true
    try {
      // Pure attribute ordering needs no pose program, even on hinged meshes.
      const spatial = radius !== undefined || (sort && sort.by !== 'attribute')
      const center = indices
        ? spatial && custom
          ? custom(pool.layout.stride / 16)
          : centerFromState
        : undefined
      const compiled = await orderPrograms(device, center, radius !== undefined, !!selection, compact)
      live()
      check(!pool.disposed, path + '/pool', 'pool disposed while compiling a draw order')
      const { run, outputs } = await checked(device, () => setup(pool, compiled, words))
      live()
      check(!pool.disposed, path + '/pool', 'pool disposed while attaching a draw order')
      persistent = outputs
      submit = run
      state.attachments.add(dispose)
      cleanup.push(() => state.attachments.delete(dispose))
    } catch (error) {
      return releaseDrawResources([dispose], error)
    } finally {
      pending = false
    }
  }
  function update(frame: PoolOrderFrame) {
    live()
    check(submit, path + '/pool', 'bind an order before updating')
    record(frame as unknown, '/frame', ['grant', 'requested', 'visible', 'sortCamera'])
    const { grant, requested = capacity, visible = true } = frame
    for (const [key, x] of [
      ['grant', grant],
      ['requested', requested],
    ] as const)
      check(
        Number.isSafeInteger(x) && x >= 0 && x <= capacity,
        '/frame/' + key,
        'expected a count within pool capacity',
      )
    check(typeof visible === 'boolean', '/frame/visible', 'expected a boolean')
    return submit(frame, visible ? Math.min(grant, requested) : 0)
  }

  return Object.freeze({
    indices,
    indirect,
    cost,
    bind,
    update,
    dispose,
    get disposed() {
      return disposed
    },
    get buffers() {
      live()
      check(persistent, path + '/pool', 'bind an order before accessing its GPU buffers')
      return persistent
    },
  })
}

import { checked } from '../pool/device.ts'
import { check } from '../../error.ts'
import { surfaceEntries } from '../sampling/pool.ts'
import { width } from '../pool/plan.ts'
import type { PoolState } from '../pool/state.ts'
import { routeKernel } from './kernel.ts'
import { routeUniformBytes } from '../../execution/event-schedule.ts'
import { writeClock, type FrameStep } from '../pool/frame.ts'
import { scheduler } from './schedule.ts'
import type { ScheduledQueue } from './state.ts'
import { checkGraphLimits, type Edge, type GraphPlan } from './plan.ts'

export async function compileRoute(
  device: GPUDevice,
  group: GPUBindGroupLayout,
  code: string,
  count = 3,
  depth = false,
) {
  const entries = [1, 2, 3].slice(0, count).map(
    (binding): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: GPUShaderStage.COMPUTE,
      buffer: { type: binding === count ? 'uniform' : 'read-only-storage' },
    }),
  )
  if (depth)
    entries.push({ binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth' } })
  const sources = await checked(device, () =>
    device.createBindGroupLayout({
      label: 'VFX events | sources',
      entries,
    }),
  )
  const module = await checked(device, () =>
    device.createShaderModule({ label: 'VFX events | kernel', code }),
  )
  const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error')
  if (errors.length) throw Error(errors.map(m => 'WGSL ' + m.lineNum + ': ' + m.message).join('\n'))
  const stages = ['selectEvents', 'reserveBirths', 'packEvents', 'launchEvents', 'repair']
  const programs = await checked(device, () => {
    const layout = device.createPipelineLayout({ bindGroupLayouts: [group, sources] })
    return Promise.all(
      stages.map(entryPoint =>
        device.createComputePipelineAsync({
          label: 'VFX events | ' + entryPoint,
          layout,
          compute: { module, entryPoint },
        }),
      ),
    )
  })
  return { sources, programs }
}

// A pool bind group layout belongs to one exact shader specialization.
// Repeated play slots can safely reuse the routing pipelines for that layout.
const caches = [false, true].map(() => new WeakMap<GPUBindGroupLayout, ReturnType<typeof compileRoute>>())
function kernels(state: PoolState, scheduled: boolean) {
  const cache = caches[Number(scheduled)]
  const { group } = state,
    previous = cache.get(group)
  if (previous) return previous
  const pending = compileRoute(
    state.device,
    group,
    routeKernel(state.plan, undefined, scheduled),
    3,
    !!(state.plan.provenance?.cohort && state.plan.depth),
  )
  cache.set(group, pending)
  void pending.catch(() => cache.delete(group))
  return pending
}

export async function createEdges(
  device: GPUDevice,
  plan: GraphPlan,
  states: ReadonlyMap<string, PoolState>,
) {
  const { scratch, stride, constants } = checkGraphLimits(plan, device.limits)
  const targets = plan.order.filter(key => plan.nodes.get(key)!.inputs.length)
  const programs = await Promise.all(plan.edges.map(edge => kernels(states.get(edge.target)!, !!edge.queue)))
  const clocks = await Promise.all(plan.edges.map(edge => edge.queue && scheduler(device, edge.queue.words)))
  const owned: GPUBuffer[] = []
  function allocate(size: number, label: string, usage: GPUBufferUsageFlags) {
    const b = device.createBuffer({ label: 'VFX events | ' + label, size, usage })
    owned.push(b)
    return b
  }
  function dispose() {
    for (const buffer of owned) buffer.destroy()
    owned.length = 0
  }
  try {
    return await checked(device, () => {
      const scan = allocate(scratch, 'scan', GPUBufferUsage.STORAGE)
      const routes = allocate(constants, 'routes', GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST)
      const data = new Uint32Array(constants / 4),
        floats = new Float32Array(data.buffer)
      const groups = new Map<string, GPUBindGroup>()
      const inputs: ((texture?: GPUTexture) => GPUBindGroup)[] = []
      const schedules: ScheduledQueue[] = []
      const timers: GPUBindGroup[] = []
      for (const target of targets) {
        const state = states.get(target)!
        const entries = state.resources.map((buffer, binding) => ({
          binding,
          resource: { buffer: binding === 3 ? scan : buffer },
        }))
        groups.set(
          target,
          device.createBindGroup({
            label: 'VFX events | destination',
            layout: state.group,
            entries: [...entries, ...surfaceEntries(state.plan, device)],
          }),
        )
        for (const [ordinal, edge] of plan.nodes.get(target)!.inputs.entries()) {
          const source = states.get(edge.source)!.resources,
            offset = edge.i * stride
          const { sources } = programs[edge.i]
          const uniform = { buffer: routes, offset, size: edge.queue ? routeUniformBytes : 16 }
          let counters = source[4],
            log = source[5]
          if (edge.queue) {
            const { pendingBytes, readyBytes, capacity } = edge.queue
            const timing = edge.timing!
            const pending = allocate(
              pendingBytes,
              'pending',
              GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
            )
            const ready = allocate(readyBytes, 'delivery', GPUBufferUsage.STORAGE)
            schedules.push({ buffer: pending, edge })
            timers[edge.i] = device.createBindGroup({
              label: 'VFX events | schedule',
              layout: clocks[edge.i]!.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: uniform },
                ...[counters, log, pending, ready].map((buffer, i) => ({
                  binding: i + 1,
                  resource: { buffer },
                })),
              ],
            })
            counters = pending
            log = ready
            data.set([edge.sourceCapacity, capacity, timing.occurrences, 0], offset / 4 + 4)
            writeClock(data, offset / 4 + 8, timing.startUs)
            writeClock(data, offset / 4 + 10, timing.periodUs)
          }
          const bind = (view?: GPUTextureView) =>
            device.createBindGroup({
              label: 'VFX events | source',
              layout: sources,
              entries: [
                { binding: 1, resource: { buffer: counters } },
                { binding: 2, resource: { buffer: log } },
                { binding: 3, resource: uniform },
                ...(view ? [{ binding: 0, resource: view }] : []),
              ],
            })
          if (state.plan.provenance?.cohort && state.plan.depth) {
            // A late delivery can already reach the target's first depth
            // collision. Use exactly the same frame as its ordinary advance.
            const textures = new WeakMap<GPUTexture, GPUBindGroup>()
            inputs[edge.i] = texture => {
              check(texture, '/pool/inputs/depth', 'missing the current depth texture and camera')
              let group = textures.get(texture)
              if (!group) {
                group = bind(texture.createView({ dimension: '2d', aspect: 'depth-only', mipLevelCount: 1 }))
                textures.set(texture, group)
              }
              return group
            }
          } else {
            const group = bind()
            inputs[edge.i] = () => group
          }
          data[offset / 4] = ordinal
          data[offset / 4 + 1] = edge.kind | (edge.rows << 3)
          floats[offset / 4 + 2] = edge.inheritVelocity
          floats[offset / 4 + 3] = edge.normalSpeed
        }
      }
      device.queue.writeBuffer(routes, 0, data)
      function upload(edge: Edge, segment: FrameStep | undefined, tick: number, flags: number) {
        const at = (edge.i * stride) / 4 + 12
        if (segment) writeClock(data, at, Math.round(segment.time * 1e6))
        else {
          data[at] = Math.floor(tick / states.get(edge.target)!.plan.hz)
          data[at + 1] = flags >>> 2
        }
        if (segment?.eventStopUs === undefined) data.fill(0xffffffff, at + 2, at + 4)
        else writeClock(data, at + 2, segment.eventStopUs)
        device.queue.writeBuffer(routes, at * 4, data, at, 4)
        return 16
      }
      function encode(encoder: GPUCommandEncoder, edge: Edge, texture?: GPUTexture) {
        const input = inputs[edge.i](texture)
        if (edge.queue) {
          const schedule = encoder.beginComputePass({ label: 'VFX events | schedule' })
          schedule.setPipeline(clocks[edge.i]!)
          schedule.setBindGroup(0, timers[edge.i])
          schedule.dispatchWorkgroups(1)
          schedule.end()
        }
        const pass = encoder.beginComputePass({ label: 'VFX events | ' + edge.source + ' → ' + edge.target })
        pass.setBindGroup(0, groups.get(edge.target)!)
        pass.setBindGroup(1, input)
        const count = Math.ceil(edge.rows / width)
        const stages = programs[edge.i].programs
        const dispatch = [count, 1, count, states.get(edge.target)!.plan.groups, 1]
        for (let i = 0; i < stages.length; i++) {
          pass.setPipeline(stages[i])
          pass.dispatchWorkgroups(dispatch[i])
        }
        pass.end()
        return stages.length + Number(!!edge.queue)
      }
      return { encode, upload, schedules, dispose }
    })
  } catch (error) {
    dispose()
    throw error
  }
}

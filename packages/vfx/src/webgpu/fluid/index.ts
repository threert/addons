import { HalfFloatType, RGBAFormat, Storage3DTexture, type WebGPURenderer } from 'three/webgpu'
import { float, texture3D } from 'three/tsl'
import { check, EffectError, fail } from '../../error.ts'
import { advance, planFluid, type FluidStep } from '../../fluid/plan.ts'
import type { FluidOptions } from '../../fluid/types.ts'
import { textureBackend } from '../backend.ts'
import { checked } from '../pool/device.ts'
import { allocate, pipelines, schedule, validateDevice } from './program.ts'
import type { GpuFluid } from './types.ts'
export type * from './types.ts'

function pack(job: FluidStep, f: Float32Array) {
  f[0] = job.step
  f[1] = job.sources.length
  f[2] = job.obstacles.length
  f[3] = job.burn
  f.set(job.wind, 4)
  f[7] = job.fuelDecay
  f.set(job.decay, 8)
  let at = 12
  for (const s of job.sources) {
    f.set(s.position, at)
    f[at + 3] = s.radius
    f.set(s.velocity ?? [0, 0, 0], at + 4)
    f[at + 8] = s.density ?? 0
    f[at + 9] = s.temperature ?? 0
    f[at + 10] = s.emission ?? 0
    f[at + 11] = s.fuel ?? 0
    at += 12
  }
  for (const o of job.obstacles) {
    f.set(o.min, at)
    f.set(o.max, at + 4)
    at += 8
  }
  return at * 4
}

function watch(device: GPUDevice, fluid: GpuFluid) {
  const ref = new WeakRef(fluid)
  void device.lost.then(() => ref.deref()?.dispose())
}

/** Prepare immutable grid storage once. All frame commands, including
 * optional particle coupling, execute in order on the renderer's queue. */
export async function createGpuFluid(renderer: WebGPURenderer, options: FluidOptions): Promise<GpuFluid> {
  const plan = planFluid(options)
  if (!renderer.initialized) await renderer.init()
  const backend = textureBackend(renderer)
  check(backend, '/fluid/device', 'expected a Three WebGPU renderer')
  const { device } = backend
  validateDevice(plan, device.limits)
  const owned: GPUBuffer[] = []
  const texture = new Storage3DTexture(...plan.resolution)
  texture.name = 'VFX fluid | density temperature emission solid'
  texture.type = HalfFloatType
  texture.format = RGBAFormat
  texture.generateMipmaps = false
  let pending: GPUBuffer | undefined,
    disposed = false,
    frame = 0
  function dispose() {
    if (disposed) return
    disposed = true
    if (pending) pending.destroy()
    pending = undefined
    for (const buffer of owned) buffer.destroy()
    owned.length = 0
    texture.dispose()
  }
  try {
    const programs = await pipelines(device, plan)
    const { volume, solver, controls } = await checked(device, () => {
      renderer.initTexture(texture)
      const volume = backend.get(texture).texture
      check(
        volume &&
          volume.dimension === '3d' &&
          volume.format === 'rgba16float' &&
          (volume.usage & GPUTextureUsage.STORAGE_BINDING) !== 0,
        '/fluid/texture',
        'expected a writable 3D RGBA16F texture',
      )
      const memory = allocate(device, plan, owned)
      const solver = schedule(device, plan, programs, volume, memory)
      return { volume, solver, controls: memory.controls }
    })
    const input = new Float32Array(plan.controlBytes / 4)
    let bank = 0
    function live() {
      check(!disposed, '/fluid', 'disposed GPU fluid')
      check(
        backend!.get(texture).texture === volume,
        '/fluid/texture',
        'the borrowed volume was disposed or replaced',
      )
    }
    const fluid: GpuFluid = {
      plan,
      texture,
      min: plan.min,
      max: plan.max,
      resolution: plan.resolution,
      get frame() {
        return frame
      },
      get disposed() {
        return disposed
      },
      sample(uvw) {
        live()
        return texture3D(texture, uvw).level(float(0))
      },
      update(dt, inputs) {
        live()
        const job = advance(plan, frame, dt, inputs)
        if (!job.substeps) return { frame, substeps: 0, dispatches: 0, uploadedBytes: 0 }
        const uploadedBytes = pack(job, input)
        const encoder = device.createCommandEncoder({ label: 'VFX fluid | update' })
        const next = solver.encode(encoder, job.substeps, bank)
        const commands = encoder.finish()
        device.queue.writeBuffer(controls, 0, input.buffer, 0, uploadedBytes)
        device.queue.submit([commands])
        bank = next
        frame++
        return {
          frame,
          substeps: job.substeps,
          dispatches: plan.stages.dispatches * job.substeps,
          uploadedBytes,
        }
      },
      couple(target, dt, drag = 6) {
        live()
        check(target && typeof target === 'object', '/fluid/pool', 'expected a particle pool or an emitter')
        const authored = 'runtime' in target
        if (authored) {
          const { runtime, handle, layer } = target
          check(
            typeof runtime?.pool === 'function' &&
              (handle?.state === 'playing' || handle?.state === 'draining'),
            '/fluid/handle',
            'expected a live effect',
          )
          const source = handle.program?.layers?.[layer]
          check(
            typeof layer === 'string' && source?.type === 'emitter' && source.simulation,
            '/fluid/layer',
            'expected a simulated emitter',
          )
        }
        const pool = authored ? target.runtime.pool(target.handle, target.layer) : target
        check(pool, '/fluid/pool', 'expected an active resident layer owned by this runtime')
        const dispatches = solver.couple(pool, dt, drag, authored, bank)
        return { frame, dispatches, substeps: 0, uploadedBytes: 16 * dispatches }
      },
      async readSnapshot() {
        live()
        check(!pending, '/fluid/readSnapshot', 'only one diagnostic snapshot may be pending')
        const captured = frame
        const staging = device.createBuffer({
          label: 'VFX fluid | snapshot',
          size: plan.readbackBytes,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        })
        pending = staging
        try {
          const encoder = device.createCommandEncoder({ label: 'VFX fluid | snapshot' })
          let at = 0
          for (const b of solver.output(bank)) {
            encoder.copyBufferToBuffer(b, 0, staging, at, b.size)
            at += b.size
          }
          device.queue.submit([encoder.finish()])
          await staging.mapAsync(GPUMapMode.READ)
          live()
          const data = staging.getMappedRange().slice(0),
            n = plan.cells
          return {
            frame: captured,
            state: new Float32Array(data, 0, 8 * n),
            divergence: new Float32Array(data, 32 * n, n),
            pressure: new Float32Array(data, 36 * n, n),
          }
        } finally {
          if (pending === staging) {
            pending = undefined
            staging.destroy()
          }
        }
      },
      reset() {
        live()
        const encoder = device.createCommandEncoder({ label: 'VFX fluid | reset' })
        for (const buffer of owned) encoder.clearBuffer(buffer)
        solver.encode(encoder, 0, 0)
        device.queue.submit([encoder.finish()])
        bank = 0
        frame = 0
      },
      dispose,
    }
    watch(device, fluid)
    return fluid
  } catch (error) {
    dispose()
    if (error instanceof EffectError) throw error
    fail('/fluid/device', error instanceof Error ? error.message : String(error))
  }
}

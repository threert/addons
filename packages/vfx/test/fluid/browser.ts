import { WebGPURenderer } from 'three/webgpu'
import { createCpuFluid, type FluidOptions } from '../../src/fluid/index.ts'
import { createGpuFluid } from '../../src/webgpu/fluid/index.ts'
import { createParticlePool } from '../../src/webgpu/pool/index.ts'
import { check, near, read } from '../gpu-pool/audit.ts'
import { compare, metrics, options, pulse } from './probe.ts'

async function verify(renderer: WebGPURenderer, device: GPUDevice, settings: FluidOptions) {
  const cpu = createCpuFluid(settings)
  const gpu = await createGpuFluid(renderer, settings)
  const pool = await createParticlePool(device, { capacity: 1 })
  try {
    pool.emit({ count: 1, position: [-0.8, -0.9, 0], velocity: [0, 0, 0], lifetime: 1 })
    pool.update(0)
    const peak = { state: 0, divergence: 0, pressure: 0 }
    let maxFuel = 0
    let maxEmission = 0
    let checked = 0
    const { plan } = gpu
    for (const steps of [1, 2, 1, 3, 4, 3, 2, 1]) {
      const source = pulse(checked).sources![0]
      const inputs = { sources: [settings.combustion ? { ...source, fuel: 3, emission: 0 } : source] }
      const dt = steps / plan.hz
      cpu.update(dt, inputs)
      const report = gpu.update(dt, inputs)
      check(report.dispatches === steps * plan.stages.dispatches, 'Unexpected dispatch count')
      check(report.uploadedBytes === 128, 'Expected only controls, one source and one box')
      const snapshot = await gpu.readSnapshot()
      const delta = compare(cpu.snapshot(), snapshot)
      for (const field of ['state', 'divergence', 'pressure'] as const) {
        peak[field] = Math.max(peak[field], delta[field])
      }
      const { normal, wrongSide, wallGas, emission } = metrics(plan, snapshot)
      check(normal + wrongSide + wallGas === 0, 'Wall leakage')
      maxEmission = Math.max(maxEmission, emission)
      const { state } = snapshot
      for (let i = 0; i < plan.cells; i++) maxFuel = Math.max(maxFuel, state[8 * i + 3])
      // Drag approaches one at this rate. The particle stays at the centre
      // of cell (3,4,5), so its velocity is the mean of the two MAC faces.
      gpu.couple(pool, 1, 1000)
      const row = await read(device, pool, 1)
      const [nx, ny] = plan.resolution
      const index = 3 + nx * (4 + ny * 5)
      const strides = [1, nx, nx * ny]
      for (let k = 0; k < 3; k++) {
        const velocity = 0.5 * (state[8 * index + k] + state[8 * (index - strides[k]) + k])
        near(row[4 + k], velocity, 1e-5)
      }
      checked += steps
    }
    gpu.reset()
    const reset = await gpu.readSnapshot()
    check(reset.frame === 0 && !reset.state.some(Boolean), 'Reset left a stale state bank')
    check(maxEmission > 0, 'Missing emission')
    check(settings.combustion ? maxFuel > 0 : maxFuel === 0, 'Unexpected fuel state')
    return {
      peak,
      maxFuel,
      maxEmission,
      checked,
      bytes: plan.residentBytes,
      dispatches: plan.stages.dispatches,
    }
  } finally {
    pool.dispose()
    gpu.dispose()
  }
}

export async function run() {
  const adapter = await navigator.gpu?.requestAdapter()
  check(adapter && adapter.info.isFallbackAdapter === false, 'Hardware WebGPU required')
  const device = await adapter.requestDevice()
  const errors: string[] = []
  device.onuncapturederror = e => errors.push(e.error.message)
  device.pushErrorScope('validation')
  const renderer = new WebGPURenderer({ device })
  try {
    await renderer.init()
    const baseline = await verify(renderer, device, options)
    const combined = await verify(renderer, device, {
      ...options,
      vorticityConfinement: 3,
      combustion: { burnRate: 4, fuelDissipation: 0.3 },
    })
    await device.queue.onSubmittedWorkDone()
    const validation = await device.popErrorScope()
    if (validation) errors.push(validation.message)
    check(errors.length === 0, errors.join('\n'))
    return {
      hardware: { vendor: adapter.info.vendor, architecture: adapter.info.architecture },
      baseline,
      combined,
    }
  } finally {
    renderer.dispose()
    device.destroy()
  }
}

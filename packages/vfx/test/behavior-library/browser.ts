import {
  evaluateBehavior,
  type BehaviorLibrarySource,
  type BehaviorParticle,
} from '../../src/behaviors/index.ts'
import { createBehaviorLibrary } from '../../src/webgpu/behaviors/index.ts'
import { createParticlePool } from '../../src/webgpu/pool/index.ts'
import { createSimulationStages } from '../../src/webgpu/stages/index.ts'
import { check, read } from '../gpu-pool/audit.ts'

async function compare(device: GPUDevice, source: BehaviorLibrarySource) {
  const library = createBehaviorLibrary(source)
  const count = 71
  const pool = await createParticlePool(device, { capacity: 128 })
  let checked = 0,
    maxDelta = 0
  try {
    for (const [id, program] of Object.entries(library.plan.programs)) {
      pool.reset()
      for (let i = 0; i < count; i++)
        pool.emit({
          count: 1,
          position: [0.65 * Math.sin(i * 0.77), 0.12 * (i % 11), 0.44 * Math.cos(i * 0.21)],
          velocity: [(0.22 * i) / count, 0.39, -0.31],
          lifetime: 3,
        })
      pool.update(0)
      const executor = await createSimulationStages(
        device,
        pool,
        library.bind(id, pool.capacity),
        library.kernels,
      )
      try {
        const stride = pool.layout.stride / 4
        for (const [index, dt] of [0, 1 / 60, 1 / 7, 0.23].entries()) {
          if (index === 2 && program.anchors.length)
            library.setAnchors(device.queue, executor, id, { beacon: [0.7, 1.3, -0.2] })
          if (index === 3) library.setAnchors(device.queue, executor, id, {})
          const before = await read(device, pool, count)
          const particles: BehaviorParticle[] = Array.from({ length: count }, (_, i) => {
            const offset = i * stride
            return {
              position: [before[offset], before[offset + 1], before[offset + 2]],
              velocity: [before[offset + 4], before[offset + 5], before[offset + 6]],
            }
          })
          const expected = evaluateBehavior(
            library.plan,
            id,
            particles,
            dt,
            index === 2 && program.anchors.length ? { beacon: [0.7, 1.3, -0.2] } : {},
          )
          executor.update(dt)
          const after = await read(device, pool, count)
          for (const [slot, sample] of expected.entries()) {
            const at = slot * stride
            for (let axis = 0; axis < 3; axis++) {
              check(before[at + axis] === after[at + axis], 'Position was integrated twice')
              const delta = Math.abs(after[at + axis + 4] - sample.velocity[axis])
              check(
                delta < 0.0001,
                `${id} slot ${slot} step ${index}, axis ${axis}: ${after[at + axis + 4]} vs ${sample.velocity[axis]}`,
              )
              maxDelta = Math.max(maxDelta, delta)
            }
            checked++
          }
        }
        for (const stats of await executor.readDiagnostics())
          check(!stats.invalidValues && !stats.outOfBoundsWrites, JSON.stringify(stats))
      } finally {
        executor.dispose()
      }
    }
    return { checked, maxDelta }
  } finally {
    pool.dispose()
  }
}
export async function run(inputs: BehaviorLibrarySource[]) {
  const adapter = await navigator.gpu?.requestAdapter()
  check(adapter && !adapter.info.isFallbackAdapter, 'Hardware WebGPU required')
  const device = await adapter.requestDevice()
  const errors: string[] = []
  device.onuncapturederror = e => errors.push(e.error.message)
  device.pushErrorScope('validation')
  try {
    const results = []
    for (const source of inputs) results.push(await compare(device, source))
    await device.queue.onSubmittedWorkDone()
    const issue = await device.popErrorScope()
    if (issue) errors.push(issue.message)
    check(!errors.length, errors.join('\n'))
    return { vendor: adapter.info.vendor, architecture: adapter.info.architecture, results }
  } finally {
    device.destroy()
  }
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { fluidSchema } from '@threert/authoring'
import { createCpuFluid, planFluid } from '../../src/index.ts'
import { validateDevice } from '../../src/webgpu/fluid/program.ts'
import { metrics, options, pulse } from './probe.ts'

const small = {
  format: 'threert.fluid/1',
  resolution: [9, 9, 9],
  min: [-0.9, -0.9, -0.9],
  max: [0.9, 0.9, 0.9],
}
const point = { position: [0, 0, 0], radius: 0.14, density: 6, temperature: 3, emission: 1 }
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, a + ' != ' + b)
const rejects = (fn, pointer) => assert.throws(fn, { name: 'EffectError', pointer: '/fluid' + pointer })

test('saved fluid data and runtime agree on bounds, controls and resident bytes', () => {
  const input = structuredClone({ ...options, ...pulse(2), wind: [0, 1, 0.3] })
  const plan = planFluid(fluidSchema.parse(input))
  assert.ok(Object.isFrozen(plan.sources[0].position))
  assert.ok(Object.isFrozen(plan.stages.sequence))
  assert.equal(plan.stages.resources.mask.domain, 'grid3d')
  assert.equal(plan.stages.resources.state.banks, 2)
  assert.equal(plan.stages.resources.pressure.banks, 2)
  assert.equal(plan.stages.dispatches, 29)
  assert.equal(plan.stages.storageBytes, 80 * plan.cells)
  assert.equal(plan.textureBytes, 8 * plan.cells)
  assert.equal(plan.controlBytes, 16 * (3 + 24 + 16))
  assert.equal(plan.residentBytes, 88 * plan.cells + plan.controlBytes + 16)
  assert.equal(plan.readbackBytes, 40 * plan.cells)
  assert.doesNotThrow(() => planFluid({ ...input, budgetBytes: plan.residentBytes }))
  assert.ok(fluidSchema.safeParse({ ...input, budgetBytes: plan.residentBytes }).success)
  const old = plan.sources[0].position[0]
  input.sources[0].position[0] = 2
  assert.equal(plan.sources[0].position[0], old)
  const invalid = [
    [{ format: 'unknown' }, '/format'],
    [{ resolution: [256, 256, 256] }, '/resolution'],
    [{ resolution: [3, 9, 5] }, '/resolution/0'],
    [{ resolution: [9, 9.5, 4] }, '/resolution/1'],
    [{ max: [0, -1.8, 0] }, '/max/1'],
    [{ max: [-1.499999, 1, 1] }, '/max/0'],
    [{ max: [50000, 1, 1] }, '/resolution'],
    [{ pressureIterations: 0 }, '/pressureIterations'],
    [{ pressureIterations: 65 }, '/pressureIterations'],
    [{ maxSubsteps: 17 }, '/maxSubsteps'],
    [{ hz: 0 }, '/hz'],
    [{ maxSources: 0 }, '/sources'],
    [{ maxObstacles: 0 }, '/obstacles'],
    [{ maxSources: 65 }, '/maxSources'],
    [{ budgetBytes: plan.residentBytes - 1 }, '/budgetBytes'],
    [{ obstacles: [{ min: [0, 0, 0], max: [0, 1, 1] }] }, '/obstacles/0/max/0'],
    [{ texture: {} }, '/texture'],
    [{ sources: [{ ...point, velocity: [1, 2, NaN] }] }, '/sources/0/velocity/2'],
    [{ sources: [{ ...point, radius: -1 }] }, '/sources/0/radius'],
    [{ sources: [{ ...point, emission: -1 }] }, '/sources/0/emission'],
    [{ velocityDissipation: -2 }, '/velocityDissipation'],
    [{ weight: Infinity }, '/weight'],
    [{ wind: [0, 1] }, '/wind'],
    [{ sources: [{ ...point, callback: () => 1 }] }, '/sources/0/callback'],
  ]
  for (const [patch, path] of invalid) {
    const data = { ...input, ...patch }
    rejects(() => planFluid(data), path)
    assert.equal(fluidSchema.safeParse(data).success, false, path)
  }
  const { format, ...runtime } = input
  assert(!fluidSchema.safeParse(runtime).success)
  assert.equal(planFluid(runtime).format, format)
})

test('one-cell source obeys exact exponential dissipation and one-frame overrides', () => {
  const cpu = createCpuFluid({
    ...small,
    buoyancy: 0,
    weight: 0,
    sources: [point],
    densityDissipation: 1,
    temperatureDissipation: 2,
    emissionDissipation: 4,
  })
  const { substeps, frame } = cpu.update(1 / 60)
  assert.equal(substeps, 1)
  assert.equal(frame, 1)
  const initial = cpu.snapshot()
  const centre = ((9 ** 3 - 1) / 2) * 8
  near(initial.state[centre + 4], 0.1)
  near(initial.state[centre + 5], 0.05)
  near(initial.state[centre + 6], 1 / 60)
  assert.equal(initial.state.filter(n => n !== 0).length, 3)
  for (let i = 0; i < 10; i++) assert.equal(cpu.update(0.1, { sources: [] }).substeps, 6)
  const later = cpu.snapshot()
  near(later.state[centre + 4], 0.1 * Math.exp(-1))
  near(later.state[centre + 5], 0.05 * Math.exp(-2))
  near(later.state[centre + 6], Math.exp(-4) / 60)
  assert.ok(!later.pressure.some(Boolean))
  cpu.update(1 / 60)
  assert.ok(cpu.snapshot().state[centre + 4] > 0.1)
  initial.state.fill(42)
  assert.equal(cpu.snapshot().state[0], 0)
})

test('cell-centre ties are half-open even when 0.2 cannot be stored exactly', () => {
  const fluid = createCpuFluid(options)
  fluid.update(1 / 60, { obstacles: [{ min: [0.2, -2, -2], max: [0.4, 2, 2] }] })
  const { state } = fluid.snapshot()
  for (let i = 0; i < fluid.plan.cells; i++) assert.equal(state[i * 8 + 7], Number(i % 15 === 8))
})

test('device limits cover both storage banks, staging, and the 3D texture before allocation', () => {
  const plan = planFluid(options)
  const limits = {
    maxTextureDimension3D: 18,
    maxBufferSize: plan.readbackBytes,
    maxStorageBufferBindingSize: plan.cells * 32,
    maxStorageBuffersPerShaderStage: 7,
    maxStorageTexturesPerShaderStage: 1,
    maxBindingsPerBindGroup: 8,
    maxComputeInvocationsPerWorkgroup: 64,
    maxComputeWorkgroupSizeX: 64,
    maxComputeWorkgroupSizeY: 4,
    maxComputeWorkgroupSizeZ: 4,
    maxComputeWorkgroupsPerDimension: 5,
  }
  validateDevice(plan, limits)
  for (const [key, v] of Object.entries(limits))
    rejects(() => validateDevice(plan, { ...limits, [key]: v - 1 }), '/device')
})

test('invalid frames, pause and reset preserve the accepted timeline', () => {
  const fluid = createCpuFluid({ ...small, maxSources: 1, maxSubsteps: 2 })
  const input = pulse(1)
  fluid.update(1 / 30, input)
  const first = fluid.snapshot()
  const control = createCpuFluid(small)
  control.update(1 / 60, input)
  control.update(1 / 60, input)
  assert.deepEqual(control.snapshot().state, first.state)
  for (const dt of [-1, NaN, Infinity, 1 / 20, Number.MIN_VALUE]) rejects(() => fluid.update(dt), '/dt')
  rejects(() => fluid.update(1 / 60, { sources: [point, point] }), '/inputs/sources')
  rejects(() => fluid.update(1 / 60, { obstacles: [{}] }), '/inputs/obstacles/0/min')
  rejects(() => fluid.update(1 / 60, { wind: [0, undefined, 0] }), '/inputs/wind/1')
  rejects(() => fluid.update(0, { pressureIterations: 1 }), '/inputs/pressureIterations')
  assert.equal(fluid.update(0).frame, 1)
  assert.deepEqual(fluid.snapshot(), first)
  fluid.reset()
  assert.equal(fluid.frame, 0)
  assert.ok(!fluid.snapshot().state.some(Boolean))
  fluid.update(1 / 30, input)
  assert.deepEqual(fluid.snapshot(), first)
})

test('staggered pressure projection lowers divergence and smoke cannot cross a one-cell wall', () => {
  const fluid = createCpuFluid(options)
  const coarse = createCpuFluid({ ...options, pressureIterations: 1 })
  coarse.update(1 / 60, pulse(0))
  const reference = metrics(coarse.plan, coarse.snapshot())
  let on
  for (let i = 0; i < 120; i++) {
    fluid.update(1 / 60, i < 36 ? pulse(i) : {})
    if (i % 12 !== 11 && i !== 0) continue
    const q = metrics(fluid.plan, fluid.snapshot())
    if (!i) {
      near(q.pre, reference.pre)
      assert.ok(q.post < reference.post * 0.5)
    }
    assert.equal(q.blocked, 198)
    assert.equal(q.wallGas + q.normal + q.wrongSide, 0)
    assert.ok(q.ratio < 0.15)
    if (i === 35) on = q
    if (i === 119) {
      assert.ok(q.centroid[1] > on.centroid[1] + 0.65)
      assert.ok(q.speed < on.speed * 0.5 && q.speed > 0.1)
      assert.ok(
        q.density < on.density * 0.65 &&
          q.temperature < on.temperature * 0.4 &&
          q.emission < on.emission * 0.1,
      )
    }
  }
  fluid.update(1 / 60, { obstacles: [], sources: [point] })
  assert.equal(metrics(fluid.plan, fluid.snapshot()).blocked, 0)
  fluid.update(1 / 60, { obstacles: [{ min: options.min, max: options.max }] })
  const full = metrics(fluid.plan, fluid.snapshot())
  assert.equal(full.blocked, fluid.plan.cells)
  assert.equal(full.speed + full.wallGas + full.pre + full.post, 0)
})

test('heated air rises with no injected velocity and a dense cold plume sinks', () => {
  const heat = createCpuFluid({ ...small, buoyancy: 12, weight: 0 })
  const cold = createCpuFluid({ ...small, buoyancy: 0, weight: 6 })
  for (const sim of [heat, cold]) {
    for (let i = 0; i < 60; i++) sim.update(1 / 60, { sources: i < 18 ? [{ ...point, radius: 0.42 }] : [] })
  }
  const hot = metrics(heat.plan, heat.snapshot()),
    dense = metrics(cold.plan, cold.snapshot())
  assert.ok(hot.centroid[1] > 0.14 && dense.centroid[1] < -0.14)
  assert.ok(Math.abs(hot.centroid[0]) + Math.abs(dense.centroid[2]) < 1e-5)
})

test('large impulses, thin cells and moving walls remain finite for 480 turbulent steps', () => {
  const sim = createCpuFluid({
    ...small,
    resolution: [7, 6, 5],
    hz: 20,
    pressureIterations: 16,
    min: [-0.07, -0.06, -0.05],
    max: [0.07, 0.06, 0.05],
    buoyancy: 100,
    weight: 100,
    maxVelocity: 20,
  })
  for (let i = 0; i < 80; i++) {
    const a = Math.sin(i * 0.3)
    sim.update(0.3, {
      wind: [1e4 * a, 1, -1e3],
      sources: [{ ...point, velocity: [8e3, -8e3, 300], density: 1e4 }],
      obstacles: [{ min: [0.02 * a, -1, -1], max: [0.02 * a + 0.023, 1, 1] }],
    })
    const m = metrics(sim.plan, sim.snapshot())
    assert.equal(m.normal + m.wallGas, 0)
    assert.ok(m.speed < 80 && m.post <= m.pre + 1e-3)
  }
})

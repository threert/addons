import test from 'node:test'
import assert from 'node:assert/strict'
import { fluidSchema } from '@threert/authoring'
import { createCpuFluid, planFluid } from '../../src/fluid/index.ts'
import { validateDevice } from '../../src/webgpu/fluid/program.ts'
import { metrics, options, pulse } from './probe.ts'

const box = {
  format: 'threert.fluid/1',
  resolution: [5, 5, 5],
  min: [-2.5, -2.5, -2.5],
  max: [2.5, 2.5, 2.5],
  hz: 4,
  buoyancy: 0,
  weight: 0,
  temperatureDissipation: 0,
  densityDissipation: 0,
  emissionDissipation: 0,
}
const fuel = { position: [0, 0, 0], radius: 0.5, fuel: 4 }
const centre = ((5 ** 3 - 1) / 2) * 8
const near = (a, b) => assert.ok(Math.abs(a - b) < 2e-6, `${a} vs ${b}`)

test('authoring and execution agree on optional storage, controls and error locations', () => {
  const definition = { ...box, combustion: {}, sources: [fuel], vorticityConfinement: 3 }
  const base = planFluid(box)
  const burn = planFluid({ ...box, combustion: {} })
  const plan = planFluid(fluidSchema.parse(definition))
  assert.equal(burn.residentBytes, base.residentBytes)
  assert.equal(burn.stages.dispatches, base.stages.dispatches)
  assert.equal(base.stages.resources.curl, undefined)
  assert.equal(plan.residentBytes, base.residentBytes + 16 * base.cells)
  assert.equal(plan.stages.dispatches, base.stages.dispatches + 1)
  assert.equal(plan.stages.resources.curl.banks, 1)
  assert.deepEqual(
    plan.stages.sequence.map(s => s.id),
    ['walls', 'advect', 'confine', 'diverge', 'relax', 'project'],
  )
  assert.equal(plan.combustion.burnRate, 3)
  assert.ok(Object.isFrozen(plan.combustion))
  assert.doesNotThrow(() => planFluid(fluidSchema.parse({ ...definition, budgetBytes: plan.residentBytes })))
  const { combustion, ...unlit } = definition
  for (const [entry, pointer] of [
    [unlit, '/sources/0/fuel'],
    [{ ...definition, budgetBytes: plan.residentBytes - 1 }, '/budgetBytes'],
    [{ ...definition, vorticityConfinement: -1 }, '/vorticityConfinement'],
    [{ ...definition, vorticityConfinement: 1e5 }, '/vorticityConfinement'],
    [{ ...definition, combustion: null }, '/combustion'],
    [{ ...definition, combustion: { burnRate: -1 } }, '/combustion/burnRate'],
    [{ ...definition, combustion: { heatYield: 1e5 } }, '/combustion/heatYield'],
    [{ ...definition, combustion: { smokeYield: Infinity } }, '/combustion/smokeYield'],
    [{ ...definition, combustion: { unrecognized: 0 } }, '/combustion/unrecognized'],
    [{ ...definition, sources: [{ ...fuel, fuel: -1 }] }, '/sources/0/fuel'],
  ]) {
    assert.throws(() => planFluid(entry), { pointer: '/fluid' + pointer })
    assert.equal(fluidSchema.safeParse(entry).success, false)
  }
  const solver = createCpuFluid(box)
  assert.throws(() => solver.update(0.25, { sources: [fuel] }), { pointer: '/fluid/inputs/sources/0/fuel' })
  assert.equal(solver.frame, 0)
  const limits = {
    maxTextureDimension3D: 256,
    maxBufferSize: 1 << 20,
    maxStorageBufferBindingSize: 1 << 20,
    maxStorageBuffersPerShaderStage: 8,
    maxStorageTexturesPerShaderStage: 1,
    maxBindingsPerBindGroup: 9,
    maxComputeInvocationsPerWorkgroup: 64,
    maxComputeWorkgroupSizeX: 64,
    maxComputeWorkgroupSizeY: 4,
    maxComputeWorkgroupSizeZ: 4,
    maxComputeWorkgroupsPerDimension: 64,
  }
  validateDevice(plan, limits)
  for (const name of ['maxStorageBuffersPerShaderStage', 'maxBindingsPerBindGroup']) {
    const low = { ...limits, [name]: limits[name] - 1 }
    validateDevice(base, low)
    assert.throws(() => validateDevice(plan, low), { pointer: '/fluid/device' })
  }
})

test('fuel survives cold transport, burns exponentially on ignition and accounts for all products', () => {
  const settings = {
    ...box,
    combustion: { burnRate: 2, ignitionTemperature: 1, heatYield: 4, smokeYield: 0.25, emissionYield: 3 },
  }
  const sim = createCpuFluid(settings)
  sim.update(0.25, { sources: [fuel] })
  sim.update(0.5)
  const read = () => sim.snapshot().state.slice(centre + 3, centre + 7)
  assert.deepEqual([...read()], [1, 0, 0, 0])
  // At 1.5 units of heat the ignition ramp is halfway to full activation.
  sim.update(0.25, { sources: [{ ...fuel, fuel: 0, temperature: 6 }] })
  const first = 0.5 * (1 - Math.exp(-0.5))
  near(read()[0], 1 - first)
  sim.update(1)
  const [remaining, density, temperature, emission] = read()
  near(remaining, (1 - first) * Math.exp(-2))
  near(density, (1 - remaining) * 0.25)
  near(temperature, 1.5 + (1 - remaining) * 4)
  near(emission, (1 - remaining) * 3)
  sim.reset()
  assert.ok(!sim.snapshot().state.some(Boolean))
})

test('fuel dissipation precedes burning, zero ignition is immediate and yields saturate at the texture limit', () => {
  const passive = createCpuFluid({
    ...box,
    combustion: { fuelDissipation: 2, burnRate: 0, ignitionTemperature: 0 },
  })
  passive.update(0.25, { sources: [fuel] })
  passive.update(1)
  near(passive.snapshot().state[centre + 3], Math.exp(-2))
  const hot = createCpuFluid({
    ...box,
    combustion: {
      ignitionTemperature: 0,
      burnRate: 1e4,
      heatYield: 1e4,
      smokeYield: 1e4,
      emissionYield: 1e4,
    },
  })
  hot.update(0.25, { sources: [{ ...fuel, fuel: 1e4 }] })
  assert.deepEqual([...hot.snapshot().state.slice(centre + 3, centre + 7)], [0, 65504, 65504, 65504])
})

test('confinement retains rotational energy without carrying fuel or smoke through a one-cell wall', () => {
  const energy = []
  for (const vorticityConfinement of [0, 3]) {
    const sim = createCpuFluid({ ...options, vorticityConfinement, combustion: {} })
    for (let step = 0; step < 36; step++) {
      const source = pulse(step).sources[0]
      sim.update(1 / 60, step < 18 ? { sources: [{ ...source, fuel: 2 }] } : {})
    }
    const snapshot = sim.snapshot()
    const { state } = snapshot
    const q = metrics(sim.plan, snapshot)
    assert.ok(q.ratio < 0.15)
    assert.equal(q.wallGas + q.normal + q.wrongSide, 0)
    let rotation = 0
    const [nx, ny, nz] = sim.plan.resolution
    const [dx, dy, dz] = sim.plan.spacing
    for (let i = 0; i < sim.plan.cells; i++) if (i % nx >= 7) assert.equal(state[8 * i + 3], 0)
    // Sum squared curl on the interior grid edges of the source chamber.
    for (let z = 1; z < nz - 1; z++)
      for (let y = 1; y < ny - 1; y++)
        for (let x = 1; x < 6; x++) {
          const i = 8 * (x + nx * (y + ny * z))
          const diff = (stride, component, spacing) =>
            (state[i + 8 * stride + component] - state[i + component]) / spacing
          const wx = diff(nx, 2, dy) - diff(nx * ny, 1, dz)
          const wy = diff(nx * ny, 0, dz) - diff(1, 2, dx)
          const wz = diff(1, 1, dx) - diff(nx, 0, dy)
          rotation += wx ** 2 + wy ** 2 + wz ** 2
        }
    energy.push(rotation)
  }
  assert.ok(energy[1] > 1.1 * energy[0], JSON.stringify(energy))
})

test('large impulses stay finite with moving obstacles and cannot leave fuel in solids', () => {
  const sim = createCpuFluid({
    ...box,
    vorticityConfinement: 1e4,
    maxVelocity: 8,
    combustion: { ignitionTemperature: 0 },
  })
  for (let n = 0; n < 12; n++) {
    const x = (n % 3) - 1
    sim.update(0.5, {
      sources: [{ ...fuel, radius: 2, velocity: [1e4, -1e4, 500], fuel: 1e4 }],
      obstacles: [{ min: [x - 0.4, -1, -2], max: [x + 0.4, 1, 2] }],
    })
    const snapshot = sim.snapshot()
    const m = metrics(sim.plan, snapshot)
    assert.equal(m.wallGas + m.normal, 0)
    assert.ok(m.speed < 32)
    for (let i = 0; i < sim.plan.cells; i++) {
      const value = snapshot.state[8 * i + 3]
      assert.ok(value >= 0 && value <= 65504)
      if (snapshot.state[8 * i + 7]) assert.equal(value, 0)
    }
  }
})

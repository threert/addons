import assert from 'node:assert/strict'
import test from 'node:test'
import { MeshBasicNodeMaterial, type WebGPURenderer } from 'three/webgpu'
import { createIsoSurface } from '../src/surfaces/index.ts'
import {
  extractIsoSurface,
  planIsoSurface,
  type IsoSurfaceData,
  type IsoSurfaceSettings,
} from '../src/cpu.ts'

const grid = { min: [-2, -1, -3], max: [2, 1, 3], resolution: [12, 10, 8] } as const
const near = (actual: number, expected: number, e = 1e-6) =>
  assert.ok(Math.abs(actual - expected) < e, actual + ' vs ' + expected)
function topology(data: IsoSurfaceData, closed: boolean) {
  const { indices, positions, normals, plan } = data
  const vertices = new Set(indices)
  assert.equal(vertices.size, data.activeCells)
  const balance = new Map<string, number>()
  const used = new Map<string, number>()
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [indices[i], indices[i + 1], indices[i + 2]]
    const [a, b, c] = tri.map(id => 3 * id)
    for (let j = 0; j < 3; j++) {
      const x = tri[j],
        y = tri[(j + 1) % 3]
      assert(x !== y && x >= 0 && x < plan.cells)
      const key = Math.min(x, y) + '/' + Math.max(x, y)
      balance.set(key, (balance.get(key) ?? 0) + (x < y ? 1 : -1))
      used.set(key, (used.get(key) ?? 0) + 1)
    }
    const diff = (i: number, j: number) => positions[i + j] - positions[a + j]
    let winding = 0
    for (let k = 0; k < 3; k++) {
      const u = (k + 1) % 3,
        v = (k + 2) % 3
      winding +=
        (diff(b, u) * diff(c, v) - diff(b, v) * diff(c, u)) *
        (normals[a + k] + normals[b + k] + normals[c + k])
    }
    assert(winding > 0, 'Winding agrees with the interpolated normals')
  }
  if (closed) {
    for (const n of used.values()) assert.equal(n, 2)
    for (const sum of balance.values()) assert.equal(sum, 0)
    assert.equal(vertices.size - used.size + indices.length / 3, 2)
  }
}

test('resolution, data shape and worst-case memory are checked before any sampling', () => {
  const dims: [number, number, number] = [12, 10, 8]
  const plan = planIsoSurface({ ...grid, resolution: dims })
  assert(Object.isFrozen(plan) && Object.isFrozen(plan.resolution))
  dims[0] = 200
  assert.deepEqual(plan.resolution, grid.resolution)
  assert.equal(plan.maxIndices, 6 * (13 * 10 * 8 + 12 * 11 * 8 + 12 * 10 * 9))
  assert.equal(plan.storageBytes, 16 * plan.samples + 48 * plan.cells + 4 * plan.maxIndices + 20)
  assert.equal(planIsoSurface(grid, { maxBytes: plan.storageBytes }).storageBytes, plan.storageBytes)
  let reads = 0
  const source = {
    ...grid,
    sample() {
      reads++
      return 0
    },
  }
  for (const settings of [
    { maxBytes: plan.storageBytes - 1 },
    { maxBytes: Infinity },
    { resolution: [512, 512, 512] },
    { level: NaN },
    { level: 1e13 },
    { level: null },
    { channel: 'red' },
    { boundary: 'cap' },
    { resolution: [0, 4, 4] },
    { resolution: [2, 2, 1.5] },
    { resolution: [4, 5] },
    { extra: 4 },
  ])
    assert.throws(() => extractIsoSurface(source, settings as IsoSurfaceSettings), {
      code: 'INVALID_ISOSURFACE',
    })
  assert.throws(
    () =>
      planIsoSurface(grid, {
        get level() {
          reads++
          return 1
        },
      }),
    { path: '/level' },
  )
  assert.throws(() => planIsoSurface({ ...grid, min: [1e9, -1, -1], max: [1e9 + 128, 1, 1] }), {
    path: '/resolution/0',
  })
  assert.equal(reads, 0)
  assert.equal(extractIsoSurface(source).activeCells, 0)
  assert.equal(reads, plan.samples)
})

test('open contours reach the exact sample bounds with opposite density and distance winding', () => {
  for (const k of [0, 1, 2]) {
    const u = (k + 1) % 3,
      v = (k + 2) % 3
    const expected = grid.resolution[u] * grid.resolution[v]
    for (const channel of ['distance', 'density'] as const) {
      const result = extractIsoSurface(
        { ...grid, sample: q => q[k] },
        { boundary: 'open', channel, level: 0.5 },
      )
      assert.equal(result.indices.length, expected * 6)
      assert.equal(result.activeCells, (grid.resolution[u] + 1) * (grid.resolution[v] + 1))
      topology(result, false)
      for (const id of new Set(result.indices)) {
        near(result.positions[id * 3 + k], 0)
        near(result.normals[id * 3 + k], channel === 'distance' ? 1 : -1)
        near(result.fields[id * 4], 0.5)
      }
      for (const j of [u, v]) {
        const xs = Array.from(new Set(result.indices), id => result.positions[id * 3 + j])
        near(Math.min(...xs), grid.min[j])
        near(Math.max(...xs), grid.max[j])
      }
    }
  }
})

test('world-space gradients account for anisotropic voxels and raw tracers stay distinct', () => {
  const data = extractIsoSurface(
    { ...grid, sample: ([u, v, w]) => [u * 4 - 2 + 2 * (v * 2 - 1) + 0.25 * (w * 6 - 3), v, w, 1] },
    { channel: 'distance', boundary: 'open' },
  )
  const dir = [1, 2, 0.25],
    length = Math.hypot(...dir)
  let checked = 0
  for (const id of new Set(data.indices)) {
    const [x, y, z] = data.positions.subarray(id * 3, id * 3 + 3)
    if (Math.abs(x) > 1.99 || Math.abs(y) > 0.99 || Math.abs(z) > 2.99) continue
    for (let k = 0; k < 3; k++) near(data.normals[3 * id + k], dir[k] / length)
    near(data.fields[4 * id + 1], 0.5 + y / 2)
    near(data.fields[4 * id + 2], 0.5 + z / 6)
    near(data.fields[4 * id + 3], 1)
    near(x + 2 * y + z * 0.25, 0, 2e-5)
    checked++
  }
  assert(checked > 40)
})

test('closed contours have consistent paired edges on a sphere and on all six box walls', () => {
  const sphere = extractIsoSurface(
    {
      ...grid,
      resolution: [28, 18, 32],
      sample: ([u, v, w]) => Math.hypot(4 * u - 2, 2 * v - 1, 6 * w - 3) - 0.72,
    },
    { channel: 'distance' },
  )
  topology(sphere, true)
  for (const id of new Set(sphere.indices)) {
    const p = sphere.positions.subarray(id * 3, id * 3 + 3)
    const n = sphere.normals.subarray(id * 3, id * 3 + 3)
    near(Math.hypot(...p), 0.72, 0.025)
    near(Math.hypot(...n), 1)
    assert(n.reduce((sum, value, k) => sum + p[k] * value, 0) / Math.hypot(...p) > 0.978)
  }
  const full = extractIsoSurface({ ...grid, sample: () => 1 })
  topology(full, true)
  assert.equal(full.indices.length, 12 * (12 * 10 + 12 * 8 + 10 * 8))
  assert.equal(extractIsoSurface({ ...grid, sample: () => 1 }, { boundary: 'open' }).indices.length, 0)
})

test('occupied cells mask fluid channels while solid and signed distance remain independently usable', () => {
  const fluid = { ...grid, sample: () => [0.8, 0.4, 0.2, 0.75] as const }
  for (const [channel, level] of [
    ['density', 0.2],
    ['temperature', 0.1],
    ['emission', 0.05],
    ['solid', 0.75],
  ] as const) {
    assert.equal(extractIsoSurface(fluid, { channel, level }).indices.length, 0)
    assert(extractIsoSurface(fluid, { channel, level: level - 0.001 }).indices.length > 0)
  }
  assert.equal(extractIsoSurface({ ...grid, sample: () => NaN }).activeCells, 0)
})

test('alternating signs, stationary saddles and exact ties have bounded finite output', () => {
  const result = extractIsoSurface({
    ...grid,
    sample: ([u, v, w]) => (Math.floor(u * 12) + Math.floor(v * 10) + Math.floor(w * 8)) % 2,
  })
  assert(
    result.indices.length > result.plan.maxIndices * 0.8 && result.indices.length <= result.plan.maxIndices,
  )
  for (const id of new Set(result.indices)) {
    assert(id < result.plan.cells)
    near(Math.hypot(...result.normals.subarray(3 * id, 3 * id + 3)), 1)
    for (let k = 0; k < 3; k++)
      assert(result.positions[id * 3 + k] >= grid.min[k] && result.positions[id * 3 + k] <= grid.max[k])
  }
  const tied = extractIsoSurface({ ...grid, resolution: [5, 6, 7], sample: q => q[0] }, { boundary: 'open' })
  topology(tied, false)
  assert.equal(tied.indices.length, 6 * 6 * 7)
})

test('device preflight rejects unsupported buffers, dead inputs and CPU wireframe conversion', async () => {
  let allocations = 0
  const source = {
    ...grid,
    sample(): never {
      throw new Error('Unexpected sampling')
    },
  }
  const backend = {
    isWebGPUBackend: true,
    createIndexAttribute() {
      allocations++
    },
    device: {
      limits: {
        maxStorageBufferBindingSize: planIsoSurface(grid).largestBufferBytes - 1,
        maxBufferSize: 256 * 1024 * 1024,
        maxStorageBuffersPerShaderStage: 8,
        maxComputeWorkgroupSizeX: 256,
        maxComputeInvocationsPerWorkgroup: 256,
        maxComputeWorkgroupsPerDimension: 65535,
      },
    },
  }
  const renderer = { backend, initialized: true } as unknown as WebGPURenderer
  await assert.rejects(createIsoSurface(renderer, source), /device limits/)
  backend.device.limits.maxStorageBufferBindingSize++
  backend.device.limits.maxStorageBuffersPerShaderStage = 5
  await assert.rejects(createIsoSurface(renderer, source), /device limits/)
  await assert.rejects(createIsoSurface(renderer, { ...source, disposed: true }), /live VolumeField/)
  const material = new MeshBasicNodeMaterial()
  material.wireframe = true
  await assert.rejects(createIsoSurface(renderer, source, { material }), /Wireframe/)
  material.dispose()
  backend.isWebGPUBackend = false
  await assert.rejects(createIsoSurface(renderer, source), /WebGPU/)
  assert.equal(allocations, 0)
})

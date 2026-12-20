import test from 'node:test'
import assert from 'node:assert/strict'
import { pipelines } from '../../src/webgpu/pool/device.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { authored } from '../../src/webgpu/lifecycle/launch.ts'
import { pipelineVariants } from '../../src/webgpu/analysis/pipelines.ts'
import { definition } from '../bindings/fixture.ts'

globalThis.GPUShaderStage ??= { COMPUTE: 4 }
function fixture() {
  const scopes = [],
    entries = [],
    sources = [],
    loss = Promise.withResolvers()
  const device = {
    lost: loss.promise,
    pushErrorScope(kind) {
      scopes.push(kind)
    },
    async popErrorScope() {
      assert(scopes.pop())
      return null
    },
    createBindGroupLayout(d) {
      return d
    },
    createPipelineLayout(d) {
      return d
    },
    createShaderModule({ code }) {
      sources.push(code)
      return {
        async getCompilationInfo() {
          return { messages: [] }
        },
      }
    },
    async createComputePipelineAsync({ compute: { entryPoint } }) {
      entries.push(entryPoint)
      return { entryPoint }
    },
  }
  return { device, entries, sources, scopes, lose: loss.resolve }
}
function plan(startSize = 1, options = {}) {
  const profile = definition().layers.unit.settings
  delete profile.motion.velocity
  return planPool({ capacity: 3, [authored]: { ...profile, startSize }, ...options })
}

test('stage keys separate compact, update, record layout and target device while sharing exact asynchronous jobs', async () => {
  const { device, entries, sources, scopes, lose } = fixture()
  const first = plan()
  const [a, b] = await Promise.all([pipelines(device, first), pipelines(device, plan())])
  assert.equal(sources.length, 1)
  assert.equal(entries.length, 4)
  assert.notEqual(a.group, b.group)
  assert.deepEqual(
    a.programs.map(p => p.entryPoint),
    ['advance', 'offsets', 'compact', 'repair'],
  )
  for (const [i, p] of a.programs.entries()) assert.equal(b.programs[i], p)
  assert.equal(await pipelines(device, first), a)
  const other = await pipelines(device, plan(2))
  assert.deepEqual(entries.slice(4), ['compact'])
  assert.notEqual(a.programs[2], other.programs[2])
  assert.equal(a.programs[0], other.programs[0])
  const slow = await pipelines(device, plan(2, { behaviors: [{ kind: 'drag', rate: 0.5 }] }))
  assert.deepEqual(entries.slice(5), ['advance'])
  assert.equal(slow.programs[2], other.programs[2])
  await pipelines(device, plan(1, { capacity: 4 }))
  assert.equal(entries.length, 10)
  await pipelines(device, plan(1, { eventCapacity: 4 }))
  assert.equal(entries.length, 14)
  assert.equal(scopes.length, 0)
  const isolated = fixture()
  const next = await pipelines(isolated.device, first)
  assert.equal(isolated.entries.length, 4)
  assert.notEqual(next.programs[2], a.programs[2])
  lose()
  await Promise.resolve()
  assert.notEqual(await pipelines(device, first), a)
  assert.equal(entries.length, 18)
})

test('a failed shared job evicts the affected stages, restores scopes and allows immediate retry', async () => {
  const { device, scopes, sources } = fixture()
  const first = plan(),
    create = device.createComputePipelineAsync
  device.createComputePipelineAsync = async d => {
    if (d.compute.entryPoint === 'advance') throw Error('failed advance')
    return create(d)
  }
  const attempts = await Promise.allSettled([pipelines(device, first), pipelines(device, plan())])
  assert(attempts.every(a => a.status === 'rejected' && /failed advance/.test(a.reason.message)))
  assert.equal(scopes.length, 0)
  device.createComputePipelineAsync = create
  assert.equal((await pipelines(device, first)).programs.length, 4)
  assert.equal(sources.length, 2)
  assert.equal(scopes.length, 0)
})

test('LRU rejects oversized keys, respects aggregate bytes and count, and ignores late errors from evicted jobs', async () => {
  const { device } = fixture()
  const bank = pipelineVariants(2, 10)(device)
  const failing = Promise.withResolvers()
  const a = Promise.resolve(1),
    b = Promise.resolve(2),
    c = Promise.resolve(3)
  bank.keep('a', failing.promise)
  bank.keep('b', b)
  bank.keep('c', c)
  assert.equal(bank.find('a'), undefined)
  assert.equal(bank.find('b'), b)
  bank.keep('a', a)
  assert.equal(bank.find('c'), undefined)
  failing.reject(Error('late'))
  await Promise.resolve()
  assert.equal(bank.find('a'), a)
  bank.keep('large', c)
  assert.equal(bank.find('a'), undefined)
  assert.equal(bank.find('b'), undefined)
  assert.equal(bank.keep('excess', a), a)
  assert.equal(bank.find('excess'), undefined)
  assert.equal(bank.find('large'), c)
  assert.throws(() => pipelineVariants(0, 10))
})

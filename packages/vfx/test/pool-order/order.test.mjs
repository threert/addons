import assert from 'node:assert/strict'
import test from 'node:test'
import { poolOrderCost } from '../../src/sorting/pool.ts'
import { checkOrderLimits } from '../../src/webgpu/sorting/pool-program.ts'

const depth = { by: 'depth' }
const raises = (call, pointer) => assert.throws(call, e => e.pointer === '/poolOrder' + pointer)

test('indirect view reservations include scratch storage, dynamic offsets and indexed draw words', () => {
  for (const indexed of [true, false]) {
    const draw = indexed ? 20 : 16
    const direct = poolOrderCost(23, { indexed })
    assert.deepEqual(direct.buffers, [draw, 16])
    assert.equal(direct.deviceBytes, draw + 16)
    assert.equal(direct.workgroups, 1)
    const table = poolOrderCost(129, { indexed, sort: depth })
    assert.deepEqual(table.buffers, [draw, 64, 516, 2048, 264])
    assert.equal(table.deviceBytes, draw + 64 + 516 + 2048 + 264)
    assert.equal(table.dispatches, 4)
    assert.equal(table.workgroups, 9)
    const mask = poolOrderCost(129, { indexed, radius: 0 })
    assert.equal(mask.deviceBytes, table.deviceBytes + 96)
    assert.equal(mask.uploadedBytes, 160)
    assert(Object.isFrozen(mask) && Object.isFrozen(mask.buffers))
  }
})

test('dispatch estimates agree with the actual tile and global merge schedule through one million rows', () => {
  for (const capacity of [1, 64, 65, 127, 128, 129, 255, 256, 257, 1027, 8194, 65536, 1048576]) {
    let padded = 1,
      merges = 0
    while (padded < capacity) padded *= 2
    for (let span = 256; span <= padded; span *= 2) for (let jump = span / 2; jump >= 64; jump >>= 1) merges++
    const cost = poolOrderCost(capacity, { indexed: false, sort: { by: 'attribute', attribute: 'rank' } })
    assert.equal(cost.dispatches, merges + 2)
    assert.equal(cost.workgroups, (1 + merges) * Math.ceil(padded / 128) + Math.ceil(capacity / 64))
    assert.equal(cost.uploadedBytes, 64)
    assert.equal(cost.buffers[3], padded * 8)
    assert.equal(cost.buffers[4], Math.max(0, merges - 1) * 256 + 8)
  }
})

test('invalid output policies identify the offending field', () => {
  const plan = (policy, capacity = 11) => poolOrderCost(capacity, { indexed: false, ...policy })
  for (const n of [0, NaN, Infinity, -1, 1.5, 1048577]) raises(() => plan({}, n), '/capacity')
  raises(() => plan({ indexed: 'true' }), '/indexed')
  raises(() => plan({ 'a~/b': false }), '/a~0~1b')
  for (const radius of [NaN, Infinity, -1, 1e50, '1', null]) raises(() => plan({ radius }), '/radius')
  for (const [sort, suffix] of [
    [null, ''],
    [{}, '/by'],
    [{ by: 'other' }, '/by'],
    [{ by: 'attribute' }, '/attribute'],
    [{ by: 'attribute', attribute: 'bad name' }, '/attribute'],
    [{ ...depth, attribute: 'rank' }, '/attribute'],
    [{ ...depth, order: 'reverse' }, '/order'],
    [{ ...depth, extra: 0 }, '/extra'],
  ])
    raises(() => plan({ sort }), '/sort' + suffix)
})

test('order preflight checks storage, dispatch dimensions, binding counts and dynamic uniform alignment', () => {
  const capacity = 257,
    cost = poolOrderCost(capacity, { indexed: false, sort: depth })
  const caps = {
    maxStorageBuffersPerShaderStage: 5,
    maxBindingsPerBindGroup: 7,
    maxBindGroups: 1,
    maxUniformBuffersPerShaderStage: 2,
    maxUniformBufferBindingSize: 64,
    maxDynamicUniformBuffersPerPipelineLayout: 1,
    minUniformBufferOffsetAlignment: 256,
    maxComputeInvocationsPerWorkgroup: 64,
    maxComputeWorkgroupSizeX: 64,
    maxComputeWorkgroupStorageSize: 1024,
    maxComputeWorkgroupsPerDimension: 5,
    maxBufferSize: 4096,
    maxStorageBufferBindingSize: 4096,
  }
  checkOrderLimits(caps, capacity, cost)
  for (const [key, value] of Object.entries(caps)) {
    const reduced = { ...caps, [key]: key === 'minUniformBufferOffsetAlignment' ? 512 : value - 1 }
    raises(
      () => checkOrderLimits(reduced, capacity, cost),
      key.endsWith('Size') && key.includes('Buffer') && !key.includes('Uniform')
        ? '/device/buffers/3'
        : '/device',
    )
  }
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, EffectError, planExecution } from '../../src/index.ts'
import { PoolCommands } from '../../src/webgpu/pool/commands.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { frameStep } from '../../src/webgpu/pool/frame.ts'
import { authoredColumns } from '../../src/webgpu/diagnostics/columns.ts'
import { frames } from './frames.ts'
import { spec } from '../spec.ts'

const native = {
  capacity: 2,
  hz: 10,
  maxFields: 0,
  commandCapacity: 1,
  attributes: {
    elapsed: { type: 'float', init: 0, update: { add: [{ attribute: 'elapsed' }, { particle: 'delta' }] } },
  },
}
const at = pointer => e => e instanceof EffectError && e.pointer === pointer

test('frame mode is explicit on native pools with no channel registry', () => {
  const fixed = planPool({ ...native, updateMode: 'fixed' })
  assert.deepEqual(fixed.sizes, planPool(native).sizes)
  const frame = planPool({ ...native, updateMode: 'frame' })
  assert.equal(frame.frame, true)
  assert.equal(frame.control, true)
  assert.equal(frame.layout.attributes.elapsed.offset, 112)
  assert.equal(frame.layout.stride, fixed.layout.stride + 16)
  assert.equal(frame.sizes.input, fixed.sizes.input + 16)
  assert.deepEqual(authoredColumns(frame), [{ name: 'frameClock', start: 32, length: 4, integer: true }])
  assert.equal(new PoolCommands(fixed).prepare(0.004, {}).active, false)
  const job = new PoolCommands(frame).prepare(0.004, {})
  assert.equal(job.active, true)
  assert.equal(job.steps, 0)
  assert.deepEqual([...job.data.slice(-2)], [0, 4000])
  for (const mode of ['once', 'tick', 1, null])
    assert.throws(() => planPool({ ...native, updateMode: mode }), at('/pool/updateMode'))
})

test('intermediate submissions initialize with their own time while only the final command advances attributes', () => {
  const p = planPool({
    ...native,
    updateMode: 'frame',
    maxFields: 1,
    fieldTypes: { wind: 'vec3' },
    fields: [
      {
        id: 'wind',
        field: 'wind',
        value: [0, 1, 0],
        position: [0, 0, 0],
        radius: 1,
        start: 4295.01321,
        end: 4295.99,
      },
    ],
  })
  const commands = new PoolCommands(p)
  commands.emit({ count: 1, position: [1, 2, 3], velocity: [0, 0, 0], lifetime: 2 })
  const first = commands.prepare(0.0132105, { [frameStep]: { delta: null, time: 4295.01321 } })
  const c = first.data[8] * 4 - 4
  assert.deepEqual([...first.data.slice(c, c + 4)], [0, 0, 4295, 13210])
  assert.deepEqual([...first.fieldData.slice(-4)], [4295, 13210, 4295, 990000])
  first.commit()
  const last = commands.prepare(0.03, { [frameStep]: { delta: 0.04321, time: 4295.04321 } })
  assert.equal(new Float32Array(last.data.buffer)[c], Math.fround(0.04321))
  assert.deepEqual([...last.data.slice(c + 2, c + 4)], [4295, 43210])
  assert.equal(last.fieldData, undefined)
})

test('the authored default and explicit frame mode reserve the same device clock and no host updates', () => {
  const select = d =>
    planExecution(compileEffect(d, { materials: new Map([['frost', spec('frost')]]), meshes: new Set() }), {
      maxPlays: 1,
      capabilities: { compute: true },
      pool: { mode: 'required' },
    }).mist
  const d = frames()
  const initial = select(d)
  d.data.emitters.mist.updateMode = 'frame'
  const explicit = select(d)
  assert.deepEqual(initial.pool, explicit.pool)
  assert.equal(initial.pool.frameAttributes, true)
  assert.equal(initial.pool.capacity, 68)
  assert.equal(initial.pool.commandCapacity, 4)
  assert.equal(initial.stages.data, 'compute')
  assert.deepEqual(initial.hostAccesses, [])
  d.data.emitters.mist.updateMode = 'fixed'
  const fixed = select(d)
  assert.equal(fixed.pool.frameAttributes, undefined)
  assert.equal(initial.pool.recordBytes, fixed.pool.recordBytes + 16)
  assert.equal(initial.pool.uploadBytes, fixed.pool.uploadBytes + 16)
})

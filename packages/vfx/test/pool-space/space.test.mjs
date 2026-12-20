import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, planExecution } from '../../src/index.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { authored } from '../../src/webgpu/lifecycle/launch.ts'
import { forcePose } from '../../src/execution/outputs.ts'
import { attachment } from '../../src/execution/space.ts'
import { trajectory } from '../../src/execution/paths.ts'
import { createPath } from '../../src/spatial/path.ts'
import { PoolCommands } from '../../src/webgpu/pool/commands.ts'
import { authoredColumns } from '../../src/webgpu/diagnostics/columns.ts'
import { trajectoryFrame } from '../../src/webgpu/lifecycle/paths.ts'
import { cases, plans } from './fixtures.mjs'
import { sockets } from './effect.ts'
import { spec } from '../spec.ts'

test('a bound local pose only adds two columns, two matrices and two translations per play', () => {
  const p = compileEffect(sockets(), { materials: new Map([['frost', spec('frost')]]), meshes: new Set() })
  const o = { maxPlays: 2, pool: { mode: 'required' }, capabilities: { compute: true } }
  const a = planExecution(p, o),
    { local, fixed, mid } = a
  assert.equal(fixed.pool.attachment, undefined)
  assert.equal(mid.pool.attachment, 'socket')
  assert.equal(local.pool.attachment, 'socket')
  assert.equal(local.pool.recordBytes, fixed.pool.recordBytes + 32)
  assert.equal(local.pool.uploadBytes, fixed.pool.uploadBytes + 2 * 128)
  const native = planPool({
    [authored]: p.layers.local.settings,
    [forcePose]: true,
    [attachment]: 'socket',
    capacity: local.pool.capacity,
    commandCapacity: local.pool.commandCapacity,
    eventCapacity: 0,
    maxFields: 0,
  })
  assert.equal(native.layout.stride, local.pool.recordBytes)
  const maxBytes = Object.values(a).reduce((sum, v) => sum + v.pool.storageBytes, 0) - 1
  assert.throws(
    () => planExecution(p, { ...o, pool: { mode: 'required', maxBytes } }),
    e => e.pointer === '/pool/maxBytes',
  )
})

test('directions persist through compaction and variable-length path controls stay ahead of commands', () => {
  const p = compileEffect(sockets(), { materials: new Map([['frost', spec('frost')]]), meshes: new Set() })
  const chosen = planExecution(p, {
    maxPlays: 1,
    capabilities: { compute: true },
    pool: { mode: 'required' },
  })
  const item = chosen.backtrack.pool
  assert.equal(item.attachment, 'oriented')
  const plan = planPool({
    [authored]: p.layers.backtrack.settings,
    [attachment]: item.attachment,
    [trajectory]: item.trajectory,
    capacity: item.capacity,
    commandCapacity: item.commandCapacity,
    eventCapacity: 0,
    maxFields: 0,
  })
  assert.equal(plan.layout.stride, item.recordBytes)
  assert.equal(plan.commandWords * 4, item.commandBytes)
  assert.equal(item.commandBytes, chosen.local.pool.commandBytes + 16)
  const first = authoredColumns(plan).sort((a, b) => a.start - b.start)
  assert.equal(first[0].start, 28)
  assert.deepEqual(
    first.slice(0, 6).map(o => o.name),
    ['eventAxis', 'baseX', 'baseY', 'baseZ', 'pathPoint', 'pathVelocity'],
  )
  const extended = authoredColumns({
    ...plan,
    frame: true,
    authoredInputs: { batch: true },
    provenance: { columns: 2 },
    layout: { stride: plan.layout.stride + 64 },
  }).sort((a, b) => a.start - b.start)
  assert.deepEqual(
    extended.slice(0, 4).map(o => [o.name, o.start, o.length, !!o.integer]),
    [
      ['tableBatch', 28, 4, true],
      ['origin', 32, 8, true],
      ['frameClock', 40, 4, true],
      ['eventAxis', 44, 4, false],
    ],
  )
  const shape = {
    kind: 'bezier',
    from: [0, 0, 0],
    to: [0.2, 1, 1],
    controls: [
      [0.5, 0, 0.5],
      [-0.7, 0.3, 0.2],
    ],
    arcLength: true,
  }
  const curve = createPath(shape)
  const frame = trajectoryFrame(item.trajectory, { paths: { arc: curve } })
  assert.ok(frame.data.length < item.trajectory.words)
  const queue = new PoolCommands(plan)
  const pose = { position: [0, 0, 0], basis: [1, 0, 0, 0, 1, 0, 0, 0, 1], useDirection: true }
  const commands = { [trajectory]: frame, [attachment]: { previous: pose, current: pose, changed: false } }
  queue.emit({
    count: 8,
    position: [1, 2, 3],
    velocity: [0, 0, 0],
    lifetime: 1,
    [authored]: { ordinal: 0, basis: pose.basis, orientation: [0.5, 0.5, -0.5, 0.5] },
  })
  const job = queue.prepare(0, commands)
  const end = 16 + 32 + frame.data.length
  assert.equal(job.data[8] * 4, end)
  assert.equal(job.data.length, end + plan.commandWords)
  assert.deepEqual([...new Float32Array(job.data.buffer, job.data.byteLength - 16, 4)], [0.5, 0.5, -0.5, 0.5])
  job.commit()
  const repeated = trajectoryFrame(item.trajectory, { paths: { arc: createPath(shape) } }, frame.data)
  assert.equal(repeated.changed, false)
  assert.equal(queue.prepare(0, { ...commands, [trajectory]: repeated }).active, false)
})

for (const c of cases)
  test(c.id + ' selects the original authored layers', () => {
    const rows = plans(c).map(p => p.pool)
    assert.equal(rows.length, c.total)
    assert.ok(rows.filter(r => r.path === 'pool').length >= c.min)
    assert.ok(rows.some(r => r.attachment || r.trajectory))
  })

test('moving lines and adaptive cubics reserve control tables and resident motion state', () => {
  const d = sockets()
  d.layers.local.simulation.path = { id: 'bridge', mode: 'distribute', spread: 0.1 }
  const selected = () =>
    planExecution(compileEffect(d, { materials: new Map([['frost', spec('frost')]]), meshes: new Set() }), {
      maxPlays: 1,
      pool: { mode: 'required' },
      capabilities: { compute: true },
    }).local.pool
  const line = selected()
  assert.equal(line.trajectory.words, 16)
  assert.equal(line.trajectory.columns, 5)
  const before = line.uploadBytes
  d.timeline.first.count = 8192
  const large = selected()
  assert.equal(large.uploadBytes, before)
  assert.ok(large.storageBytes > line.storageBytes)
  d.paths.bridge = {
    ...d.paths.bridge,
    kind: 'bezier',
    controls: [
      [-0.3, 0.5, 0],
      [0.7, 1, 0],
    ],
    arcLength: true,
  }
  const curve = selected()
  assert.equal(curve.trajectory.words, 4 * (5 + 256 * 2))
  assert.equal(curve.uploadBytes - large.uploadBytes, 4 * (curve.trajectory.words - line.trajectory.words))
  assert.equal(curve.storageBytes - large.storageBytes, curve.uploadBytes - large.uploadBytes)
})

test('unavailable path modes keep a precise diagnostic without disabling unrelated layers', () => {
  for (const mode of ['spline', 'world']) {
    const d = sockets()
    d.layers.local.simulation.path = { id: 'bridge' }
    if (mode === 'spline')
      d.paths.bridge = {
        kind: 'spline',
        from: [0, 0, 0],
        segments: [
          { kind: 'line', to: [1, 0, 0] },
          { kind: 'line', to: [1, 1, 0] },
        ],
      }
    else d.layers.local.settings.space = 'world'
    const program = compileEffect(d, { materials: new Map([['frost', spec('frost')]]), meshes: new Set() })
    const plan = mode =>
      planExecution(program, { maxPlays: 1, pool: { mode }, capabilities: { compute: true } })
    const auto = plan('auto')
    assert.equal(auto.local.pool.path, 'standard')
    assert.equal(auto.fixed.pool.path, 'pool')
    assert.equal(auto.local.pool.pointer, '/layers/local/simulation/path')
    assert.throws(
      () => plan('required'),
      e => e.pointer === auto.local.pool.pointer,
    )
  }
})

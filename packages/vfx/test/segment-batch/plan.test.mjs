import test from 'node:test'
import assert from 'node:assert/strict'
import { PoolCommands } from '../../src/webgpu/pool/commands.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { PoolBatch } from '../../src/webgpu/pool/submissions.ts'
import { burst } from '../gpu-pool/fixture.ts'
import { groups } from '../project-library/cases.mjs'
import { compileLibrary, snapshotSpec, planLibraryExecution, VfxPlayer } from '../../src/index.ts'
import { materialSpec } from '../fixtures/spec.mjs'
import { fitsSegments, maxCommands } from '../../src/execution/segments.ts'
const group = groups().find(g => g.id === 'main')
const doc = group.docs.find(d => d.id === 'FX_Starblade_Slash')
const meshes = new Set(group.libs.flatMap(l => Object.keys(l.meshes)))
const materials = new Map(
  group.libs.flatMap(l =>
    Object.entries(l.materials).map(([name, item]) => {
      const path = '/materials/' + name
      return [name, snapshotSpec(materialSpec(item, path), path)]
    }),
  ),
)
const [program] = compileLibrary([doc], { meshes, materials }).values()
const options = {
  maxPlays: 32,
  capabilities: { webgpu: true, compute: true },
  pool: { mode: 'auto', eventCapacity: 4096, maxActivations: 1 },
}
const plans = planLibraryExecution([program], options).pools.get(program)
const shape = Object.fromEntries(Object.entries(plans).filter(([, p]) => p.path === 'pool'))

test('original 300 Hz Slash schedule fits the pre-existing command region without rounding births', t => {
  const player = new VfxPlayer(),
    handle = player.play(program)
  t.after(() => player.dispose())
  assert.deepEqual(Object.keys(shape), ['Dust', 'Shards', 'Sparks'])
  assert.deepEqual([shape.Sparks.capacity, shape.Sparks.commandCapacity], [136, 136])
  let previous = 0,
    ordinal = 0,
    maximum = 0
  for (let i = 0; i < 48; i++) {
    player.update(1 / 60)
    let width = 0
    for (const [key, plan] of Object.entries(shape)) {
      const launches = handle.frame.bursts.filter(b => b.layer === key && b.start > previous)
      const times = new Set([handle.time, ...launches.map(b => b.start)])
      assert(fitsSegments(plan, times.size, launches.length))
      width += times.size + Object.keys(plan.outputs).length
      if (key === 'Sparks') {
        assert.equal(launches.length, 5)
        for (const b of launches) {
          assert.equal(b.count, 1)
          assert.equal(Math.round(b.start * 1e6), 3333 * ++ordinal)
        }
      }
    }
    previous = handle.time
    maximum = Math.max(maximum, width * 32)
  }
  assert.equal(ordinal, 240)
  assert.ok(maximum <= maxCommands)
  assert.equal(fitsSegments(shape.Sparks, 121, 120), false)
})

test('the first block and every repeated control fit beside fixed fields and table rows', () => {
  const plan = shape.Sparks
  // 91 * 64 header + 90 * 128 launch controls fit in 17,472 bytes.
  assert(fitsSegments(plan, 91, 90))
  assert(!fitsSegments(plan, 92, 91))
  const withData = {
    ...plan,
    maxFields: 8,
    authoredInputs: { words: 1000 },
    uploadBytes: plan.uploadBytes + plan.slots * (8 * 64 + 4000),
  }
  assert(fitsSegments(withData, 91, 90))
  assert(!fitsSegments(withData, 92, 91))
  for (const override of [
    { stageWorkgroups: 1 },
    { channels: ['trail'] },
    { channelBurst: {} },
    { eventCapacity: 8 },
    { routes: 1 },
    { skin: 'body' },
    { sdf: 'wall' },
    { depth: 'depth' },
    { outputs: { tail: { shape: 'trail' } } },
    { path: 'stateless' },
    { capacity: 1, recordBytes: 176 },
  ])
    assert(!fitsSegments({ ...plan, ...override }, 6, 5), JSON.stringify(override))
  for (const [n, b] of [
    [0, 0],
    [2, 0],
    [NaN, 2],
    [1, -1],
    [3, 1.5],
    [maxCommands, plan.commandCapacity],
  ])
    assert(!fitsSegments(plan, n, b))
})

test('a rejected sequence restores the native command queue, monotonic batch ids and Kahan clock', () => {
  const commands = new PoolCommands(planPool({ capacity: 64, commandCapacity: 16, hz: 120, maxFields: 0 }))
  const first = commands.emit(burst(4))
  commands.prepare(0.010001, {}).commit()
  commands.kill(first, 1)
  const pending = commands.emit(burst(6))
  commands.kill(pending, 2)
  function trial() {
    const rows = []
    for (const dt of [0.003333, 0.003333, 0.003333, 0.001111]) {
      const batch = commands.emit(burst(2))
      const job = commands.prepare(dt, {})
      rows.push([batch, job.frame, job.tick, job.steps, ...job.data])
      job.commit()
    }
    return rows
  }
  const abort = commands.mark(true),
    before = trial()
  assert.equal(commands.queued, 0)
  abort()
  assert.equal(commands.time, 1 / 120)
  assert.equal(commands.queued, 3)
  assert.deepEqual(trial(), before)
  const after = commands.checkpoint()
  assert.equal(after.frame, 5)
  assert.equal(after.issued, pending + 4)
  assert.equal(after.tick, 2)
})

test('queued writes precede every command, including larger later prefixes and a terminal pause', () => {
  const encoded = [],
    observed = []
  const buffer = size => ({ size, bytes: new Uint8Array(size).fill(0xce) })
  const input = buffer(1200),
    scratch = buffer(400)
  const encoder = {
    copyBufferToBuffer(from, a, to, b, length) {
      assert.notEqual(from, to)
      encoded.push(() => to.bytes.set(from.bytes.subarray(a, a + length), b))
    },
    finish() {
      return () => encoded.forEach(fn => fn())
    },
  }
  const device = { createCommandEncoder: () => encoder, queue: { submit: ([execute]) => execute() } }
  const batch = new PoolBatch(device)
  const sequence = batch.segments(device, input, scratch, 1104)
  const lengths = [192, 320, 192, 192, 48]
  for (const [index, length] of lengths.entries()) {
    const active = index !== lengths.length - 1
    const offset = sequence.next(length, active)
    input.bytes.fill(index, offset, offset + length)
    encoded.push(() => {
      const begin = active ? 0 : offset
      observed.push(input.bytes.slice(begin, begin + length))
      scratch.bytes.fill(0xaf)
    })
  }
  assert.equal(observed.length, 0)
  assert.equal(batch.finish(), 4)
  for (const [i, n] of lengths.entries()) assert.deepEqual(observed[i], new Uint8Array(n).fill(i))
  assert(input.bytes.slice(1104).every(n => n === 0xce))
  assert.throws(() => sequence.next(4, true), { pointer: '/pool/batch' })
  for (const [limit, scratchBytes] of [
    [380, 400],
    [700, 180],
  ]) {
    const trial = new PoolBatch(device).segments(device, input, buffer(scratchBytes), limit)
    trial.next(192, true)
    assert.throws(() => trial.next(192, true), { pointer: '/pool/batch' })
  }
})

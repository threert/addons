import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { compileEffect, planExecution, EffectError } from '../../src/index.ts'
import { motionColumns, historyWords, launchPhase, noiseOrigin } from '../../src/execution/pool-motion.ts'
import { motionFields } from '../../src/webgpu/pool/motion.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { directSweep } from '../../src/webgpu/pool/sweep.ts'
import { authored } from '../../src/webgpu/lifecycle/launch.ts'
import { writeHistory } from '../../src/webgpu/pool/history.ts'
import { spec } from '../spec.ts'
import { forces } from './fixture.ts'

const asset = name =>
  JSON.parse(readFileSync(new URL('../fixtures/samples/team/' + name, import.meta.url), 'utf8'))
const game = asset('game.vfx.json'),
  library = asset('library.json')
const assets = {
  materials: new Map(['frost', ...Object.keys(library.materials)].map(k => [k, spec(k)])),
  meshes: new Set(['cube']),
}
const options = { maxPlays: 1, capabilities: { compute: true }, pool: { mode: 'required' } }
const compile = d => compileEffect(d, assets)
const plan = d => planExecution(compile(d), options)
const at = pointer => e => e instanceof EffectError && e.pointer === pointer

test('unchanged game emitters reserve deterministic rows and one history for each wake burst', () => {
  const before = JSON.stringify(game),
    planned = plan(game)
  let capacity = 0,
    wakes = 0,
    bytes = 0
  for (const [key, { pool, stages, hostAccesses }] of Object.entries(planned)) {
    const profile = game.layers[key].settings
    const wake = profile.motion.sweep.kind === 'wake'
    assert.equal(pool.path, 'pool')
    assert.equal(stages.motion, 'compute')
    assert.deepEqual(hostAccesses, [])
    assert.equal(pool.recordBytes, wake ? 336 : 320)
    assert.equal(pool.uploadBytes, 208 + (wake ? 528 : 0) + (pool.attachment === 'socket' ? 128 : 0))
    assert.equal(pool.commandCapacity, 1)
    const fields = motionFields({ profile, motionColumns: motionColumns(profile) })
    assert.equal(fields.at(-1), 'cycle')
    assert.equal(fields.length, wake ? 7 : 6)
    capacity += pool.capacity
    wakes += Number(wake)
    bytes += pool.storageBytes
  }
  assert.equal(Object.keys(planned).length, 9)
  assert.equal(wakes, 3)
  assert.equal(capacity, 21850)
  const bounded = maxBytes =>
    planExecution(compile(game), { ...options, pool: { mode: 'required', maxBytes } })
  assert.throws(() => bounded(bytes - 1), at('/pool/maxBytes'))
  assert.equal(bounded(bytes).FX_Info_BulletTrailGPU.pool.path, 'pool')
  assert.equal(JSON.stringify(game), before)
})

test('iterative profiles share raw and total velocity storage, irrespective of active terms', () => {
  const d = forces(),
    planned = plan(d)
  for (const name of ['orbit', 'lattice', 'drag', 'stopped', 'field', 'still', 'rebound']) {
    const profile = d.layers[name].settings
    const fields = motionFields({ profile, motionColumns: motionColumns(profile) })
    assert.deepEqual(fields, ['localPosition', 'localVelocity', 'rawVelocity'])
    assert.equal(planned[name].pool.recordBytes, 272)
    assert.equal(planned[name].pool.path, 'pool')
  }
  assert.equal(planned.orbit.pool.hz, 60)
  assert.equal(planned.field.pool.hz, 120)
  assert.equal(planned.field.pool.commandCapacity, 4)
  assert.equal(planned.field.pool.capacity, 388)
  delete d.layers.orbit.settings.motion.velocity
  assert.equal(motionColumns(d.layers.orbit.settings), 0)
  assert.equal(plan(d).orbit.pool.recordBytes, 160)
})

test('authoring rejects mixed sweep solvers, invalid periods, world wakes and malformed forces', () => {
  for (const [edit, pointer] of [
    [m => (m.sweep = { kind: 'wake', wobble: 0.25 }), 'motion/sweep'],
    [m => (m.noise.frequency = -1), 'motion/noise/frequency'],
    [
      m => {
        delete m.noise
        m.sweep = { kind: 'wake', wobble: 0.25 }
      },
      'space',
    ],
    [
      m => {
        delete m.noise
        m.sweep = { kind: 'burst', drag: 0.1, wobble: 0, cycle: { period: [0, 1], repeat: true } }
      },
      'motion/sweep/cycle/period',
    ],
  ]) {
    const d = forces()
    edit(d.layers.lattice.settings.motion)
    assert.throws(() => compile(d), at('/layers/lattice/settings/' + pointer))
  }
})

test('the first partial tick retains integer microseconds at 4 kHz and long-running clocks', () => {
  assert.equal(launchPhase(8332, 120), 999840)
  assert.equal(launchPhase(8333, 120), 0)
  assert.equal(launchPhase(8334, 120), 80)
  assert.equal(launchPhase(16666, 120), 999920)
  assert.equal(launchPhase(16667, 120), 40)
  for (const hz of [1, 60, 120, 180, 4096]) {
    const base = Math.floor(0xfffffffc / hz) * 1e6
    for (const start of [base, base + 1, base + 876543, base + 999999]) {
      const ticks = BigInt(start) * BigInt(hz)
      const fraction = Number(ticks % 1000000n)
      assert.equal(launchPhase(start, hz), fraction * 2 >= 2000000 - hz ? 0 : fraction)
    }
  }
  for (const start of [4295.123456, 12345678.987654, 2350034444.1])
    for (const scroll of [-1.1, 0.875, 300.2]) {
      const [base, offset] = noiseOrigin(start, scroll).map(Math.fround)
      assert(Number.isInteger(base))
      const x = start * scroll
      const wrapped = (Math.floor(x) | 0) + (x - Math.floor(x))
      assert(Math.abs(base + offset - wrapped) < 0.00001)
    }
})

test('direct analytic seeks keep fixed-step consumers on their integration path', () => {
  const profile = forces().layers.held.settings
  const direct = extra => directSweep(planPool({ [authored]: profile, capacity: 4, ...extra }))
  assert(direct({}))
  assert(!direct({ eventCapacity: 1, events: ['death'] }))
  assert(!direct({ behaviors: [{ kind: 'drag', rate: 0.3 }] }))
  assert(!direct({ plane: { normal: [0, 1, 0], response: 'rest' } }))
  assert(
    !direct({
      attributes: { steps: { type: 'uint', init: 0, update: { add: [{ attribute: 'steps' }, 1] } } },
    }),
  )
})

test('overflow in folded shader constants rejects before encoding shader source', () => {
  const heavy = forces(),
    motion = heavy.layers.drag.settings.motion
  motion.rotation = [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)]
  motion.gravity = [3e38, 3e38, 0]
  assert.throws(() => plan(heavy), at('/layers/drag/settings/motion/gravity'))
  for (const [edit, key] of [
    [n => (n.frequency = 3e38), 'frequency'],
    [
      n => {
        n.strength = 1
        n.frequency = 1e-40
        n.damping = true
      },
      'strength',
    ],
  ]) {
    const d = forces()
    edit(d.layers.lattice.settings.motion.noise)
    const pointer = '/layers/lattice/settings/motion/noise/' + key
    assert.throws(() => plan(d), at(pointer))
    const selected = planExecution(compile(d), { ...options, pool: { mode: 'auto' } })
    assert.equal(selected.lattice.pool.pointer, pointer)
    assert.equal(selected.lattice.pool.path, 'standard')
    assert.equal(selected.orbit.pool.path, 'pool')
  }
})

test('wake tables sort by native batch, preserve the moving pivot and enforce their fixed reservation', () => {
  const points = Array.from({ length: 32 }, (_, n) => [9 + n, -3 + n * 0.125, 0.75 - n * 0.25])
  const history = { points, step: 1 / 30 }
  const rows = [
    { batch: 8, history },
    { batch: 2, history },
  ]
  const data = new Uint32Array(2 * historyWords)
  const f = new Float32Array(data.buffer)
  const write = records => writeHistory(records, 2, data, f, 0)
  assert.equal(write(rows), 2 * historyWords)
  assert.equal(rows[0].batch, 8)
  assert.deepEqual([...data.slice(0, 2)], [2, 2])
  assert.equal(data[historyWords], 8)
  assert.equal(f[2], 30)
  assert.deepEqual([...f.slice(-4)], [31, 3.875, -7.75, 0])
  for (const records of [
    [...rows, rows[1]],
    [rows[0], rows[0]],
    [{ batch: 1.5, history }],
    [{ batch: 1, history: { ...history, step: 1e-50 } }],
    [{ batch: 1, history: { ...history, points: points.slice(1) } }],
  ])
    assert.throws(() => write(records), at('/pool/history'))
  points[1][1] = Infinity
  assert.throws(() => write(rows), at('/pool/history'))
})

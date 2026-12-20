import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, EffectError, planExecution, VfxPlayer } from '../../src/index.ts'
import { hostPlans } from '../../src/execution/host.ts'
import { planPools } from '../../src/execution/pool.ts'
import { checkedCapabilities } from '../../src/execution/index.ts'
import { authoredFrames } from '../../src/data/sharing.ts'
import { inputWriter } from '../../src/webgpu/pool-inputs/pack.ts'
import { resources } from '../fixtures/samples/resources.mjs'
import moths from '../fixtures/samples/moths/LanternMoths.vfx.json' with { type: 'json' }
import { spec } from '../spec.ts'
import { inputs, rows } from './fixture.ts'

const at = pointer => e => e instanceof EffectError && e.pointer === pointer
const unit = { materials: new Map([['frost', spec('frost', ['gain'])]]), meshes: new Set() }
const options = { maxPlays: 1, capabilities: { compute: true }, pool: { mode: 'required', maxTableRows: 3 } }
const plan = (program, pool = {}) =>
  planExecution(program, { ...options, pool: { ...options.pool, ...pool } })
const pools = program => Object.fromEntries(Object.entries(plan(program)).map(([k, v]) => [k, v.pool]))

test('all LanternMoths layers use a projected palette and one shared retained value per emitter', () => {
  const p = compileEffect(moths, resources)
  const layers = plan(p)
  assert.equal(Object.keys(layers).length, 14)
  let views = 0
  for (const [key, { pool, stages, hostAccesses }] of Object.entries(layers)) {
    const row = moths.data.emitters[key].outputs.tint.row
    const { tables, channels, words, batch } = pool.authoredInputs
    assert.equal(pool.path, 'pool')
    assert.equal(stages.data, 'compute')
    assert.deepEqual(hostAccesses, [])
    assert.equal(pool.frameAttributes, true)
    assert.deepEqual(pool.channels, [])
    assert.equal(pool.channelWorkgroups, 0)
    assert.deepEqual(channels, [{ name: 'song', type: 'float', column: 'beat' }])

    assert.equal(words, typeof row === 'number' ? 8 : 16)
    assert.equal(batch, row === 'batch')
    assert.deepEqual(tables[0].rows, typeof row === 'number' ? [row] : undefined)
    assert.equal(tables[0].capacity, typeof row === 'number' ? 1 : 3)
    assert.ok(Object.isFrozen(tables[0].columns[0]))
    views += Object.keys(pool.outputs).length
  }
  assert.equal(views, 112)
})

test('bounded row-major projection includes the header, uint lanes and sender slots exactly once', () => {
  const p = compileEffect(inputs(), unit)
  const base = plan(p).dots.pool,
    larger = plan(p, { maxTableRows: 7 }).dots.pool
  const { words, tables, channels, batch } = base.authoredInputs
  assert.equal(batch, true)
  assert.equal(base.commandBytes, 144)
  assert.equal(tables[0].stride, 5)
  assert.deepEqual(
    tables[0].columns.map(x => x.name),
    ['id', 'value', 'tint'],
  )
  assert.deepEqual(
    channels.map(c => [c.column, c.source]),
    [
      ['level', undefined],
      ['level', 'lead'],
      ['serial', undefined],
      ['axis', 'lead'],
    ],
  )
  assert.equal(words, 4 * channels.length + 1 + 3 * 5)
  assert.equal(larger.storageBytes - base.storageBytes, 4 * 4 * 5)
  assert.equal(larger.uploadBytes - base.uploadBytes, 4 * 4 * 5)
  assert.equal(plan(p, { maxBytes: base.storageBytes }).dots.pool.path, 'pool')
  assert.throws(() => plan(p, { maxBytes: base.storageBytes - 1 }), at('/pool/maxBytes'))
  for (const maxTableRows of [0, 1.1, 65537, NaN, Infinity, null])
    assert.throws(() => plan(p, { maxTableRows }), at('/pool/maxTableRows'))
  assert.equal(plan(p, { maxTableRows: 65536 }).dots.pool.authoredInputs.tables[0].capacity, 65536)
})

test('sparse fixed rows are compact, while an oversized indexed table fails before playback', () => {
  const d = inputs()
  const emitter = d.data.emitters.dots
  emitter.outputs.tint.row = 500
  const p = compileEffect(d, unit)
  assert.throws(() => plan(p), at('/pool/maxTableRows'))
  assert.equal(plan(p, { mode: 'auto' }).dots.pool.path, 'standard')
  const staticSource = inputs()
  staticSource.data.emitters.dots = { outputs: { tint: { table: 'sequence', column: 'tint', row: 500 } } }
  delete staticSource.layers.dots.settings.output.bindings
  const fixed = compileEffect(staticSource, unit)
  const sparse = plan(fixed, { maxTableRows: 1 }).dots.pool
  assert.equal(sparse.authoredInputs.words, 4)
  assert.deepEqual(sparse.authoredInputs.tables[0].rows, [500])
  const indexed = compileEffect(inputs(), unit)
  const plans = hostPlans(
    new Map([
      [indexed, pools(indexed)],
      [fixed, { dots: sparse }],
    ]),
  )
  const player = new VfxPlayer({ execution: { plans, frames: new WeakMap() } })
  const reference = new VfxPlayer()
  try {
    const data = { data: { tables: { sequence: Array.from({ length: 501 }, (_, i) => rows[i % 3]) } } }
    assert.throws(() => player.play(indexed, data), at('/data/tables/sequence'))
    assert.equal(player.activeCount, 0)
    const h = player.play(fixed, data)
    const control = reference.play(indexed, data)
    player.update(0)
    reference.update(0)
    assert.equal(h.data.stats.particles, 0)
    assert.equal(control.data.stats.particles, 5)
    const payload = inputWriter(sparse.authoredInputs, 64).prepare(authoredFrames.get(h.frame.data))
    assert.equal(payload.bytes, 12)
    assert.deepEqual([...new Float32Array(payload.updates[0].data.buffer)], rows[500 % 3].tint)
  } finally {
    player.dispose()
    reference.dispose()
  }
})

test('immutable snapshots support repeated projections, aborted writes and retained-frame replay', () => {
  const p = compileEffect(inputs(), unit)
  const player = new VfxPlayer()
  const original = structuredClone(rows)
  const h = player.play(p, { data: { tables: { sequence: original } } })
  try {
    original[0].tint[0] = 0
    player.update(0)
    const frame = authoredFrames.get(h.frame.data)
    assert.equal(frame.tables.sequence[0].tint[0], 1)
    assert.ok(Object.isFrozen(frame.tables.sequence[0].tint))
    const layout = pools(p).dots.authoredInputs
    const a = inputWriter(layout, 128),
      b = inputWriter(layout, 64)
    assert.throws(() => a.prepare(), at('/data'))
    const first = a.prepare(frame),
      other = b.prepare(frame)
    assert.equal(first.updates[0].data, other.updates[0].data)
    assert.equal(first.updates[0].offset, 192)
    assert.equal(other.updates[0].offset, 128)
    assert.equal(first.updates[0].data[0], 3)
    assert.equal(first.updates[0].data[1], 0xffffffff)
    first.commit()
    assert.equal(a.prepare(frame), undefined)
    h.data.send('cue', { id: 'x', source: 'lead', data: { serial: 1, level: 1, axis: [1, 2, 3] } })
    player.update(0)
    const update = authoredFrames.get(h.frame.data)
    assert.equal(a.prepare(update).bytes, 64)
    const retry = a.prepare(frame)
    assert.equal(retry.bytes, 128)
    retry.commit()
    a.prepare(update).commit()
    assert.equal(a.prepare(update), undefined)
    assert.equal(a.prepare(frame).bytes, 64)
    a.reset()
    assert.equal(a.prepare(update).bytes, 128)
  } finally {
    player.dispose()
  }
})

test('delayed parts inherit the same indexed row bound before their first activation', () => {
  const child = inputs()
  const parent = {
    id: 'Later',
    parts: { deferred: { effect: child.id, start: 0.1 } },
    data: { tables: child.data.tables },
  }
  const p = compileEffect(parent, { ...unit, effects: new Map([[child.id, child]]) })
  const decisions = planPools([p], { ...options, capabilities: checkedCapabilities({ compute: true }) })
  const plans = hostPlans(decisions)
  const player = new VfxPlayer({ execution: { plans, frames: new WeakMap() } })
  try {
    assert.throws(
      () => player.play(p, { data: { tables: { sequence: [...rows, ...rows] } } }),
      at('/data/tables/sequence'),
    )
    const h = player.play(p, { data: { tables: { sequence: rows } } })
    player.update(0.11)
    const outer = authoredFrames.get(h.frame.data)
    const inner = authoredFrames.get(h.frame.parts[0].frame.data)
    assert.equal(outer.tables.sequence, inner.tables.sequence)
  } finally {
    player.dispose()
  }
})

test('a registered channel leaves its slots on device while table reads stay projected', () => {
  const source = inputs(),
    p = compileEffect(source, unit)
  const device = planExecution(p, { ...options, gpuChannels: source.data.channels }).dots.pool
  assert.deepEqual(device.channels, ['cue'])
  assert.deepEqual(device.authoredInputs.channels, [])
  assert.equal(device.authoredInputs.words, 16)
  assert.equal(device.authoredInputs.tables[0].offset, 0)
  assert.equal(device.channelWorkgroups, 1)
})

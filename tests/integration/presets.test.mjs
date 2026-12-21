import test from 'node:test'
import assert from 'node:assert/strict'
import { searchPresets } from '../../tools/preview/search.ts'
import { presets } from '../../examples/presets/index.ts'
import { defineEffect } from '@threert/vfx/webgpu'

test('preset search returns the exact module and export for every entry', async () => {
  const all = searchPresets('')
  assert.deepEqual(
    all.map(row => row.id),
    presets.map(p => p.id),
  )
  for (const row of all) {
    const module = await import('../../' + row.source)
    const preset = module[row.family].find(item => item.id === row.id)
    assert.equal(
      preset,
      presets.find(item => item.id === row.id),
    )
    assert.equal(row.batch, !!preset.createBatch)
    assert.deepEqual(row.params, preset.params)
    assert.equal(row.duration, preset.duration)
  }
})

test('preset search matches across fields and ranks exact matches first', () => {
  const ids = query => searchPresets(query).map(row => row.id)
  assert.deepEqual(ids('   bEam   lightning '), ['stormTether'])
  assert.deepEqual(ids('black hole'), ['blackHole'])
  assert.deepEqual(ids('trails ice'), ['swordArc'])
  assert.deepEqual(ids('fire unmatched'), [])
  assert.equal(ids('impact')[0], 'impact')
  assert.equal(ids('arc')[0], 'thunderSeal')
})

test('preset batches handle empty, growing and shrinking active sets without stale geometry', () => {
  const row = { seed: 73, time: 0.47, dt: 1 / 60, x: 0, y: 0 }
  const rows = [row, { ...row, x: 2, time: 0.65, seed: 74 }]
  for (const preset of presets) {
    assert.equal(defineEffect(preset).id, preset.id)
    assert.ok(preset.tags.length)
    const batch = preset.createBatch(2, preset.params)
    const { object } = batch
    const { geometry } = object
    try {
      assert.throws(() => batch.update([...rows, row]), RangeError)
      batch.update([])
      assert.equal(object.visible, false, preset.id)
      batch.update([row])
      assert.equal(object.visible, true, preset.id)
      const first = geometry.drawRange.count
      batch.update(rows)
      if (geometry.isInstancedBufferGeometry) assert.ok(geometry.instanceCount >= 2)
      else {
        const count = geometry.drawRange.count
        assert.equal(count, 2 * first)
        const indices = geometry.index.array
        const previousMax = Math.max(...indices.subarray(0, first))
        assert.ok(indices.subarray(first, count).every(i => i > previousMax))
      }
      batch.update([row])
      assert.equal(geometry.drawRange.count, first)
      batch.update([])
      assert.equal(object.visible, false, preset.id)
    } finally {
      batch.dispose()
    }
  }
})

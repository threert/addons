import test from 'node:test'
import assert from 'node:assert/strict'
import { families, presets } from '../fixtures/presets/index.ts'
import { defineEffect } from '@threert/vfx/webgpu'

test('preset families map unique ids to their source modules', async () => {
  assert.equal(new Set(presets.map(p => p.id)).size, presets.length)
  for (const [family, group] of Object.entries(families)) {
    const source = await import('../fixtures/presets/' + family + '.ts')
    assert.equal(source[family], group)
    for (const p of group) assert.ok(presets.includes(p))
  }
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

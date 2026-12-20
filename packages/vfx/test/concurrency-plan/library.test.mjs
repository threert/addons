import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planLibraryExecution } from '../../src/index.ts'
import { fixtures } from '../concurrent-playback/fixtures.mjs'
import { keys, slash } from '../concurrent-playback/settings.ts'

const { programs } = fixtures()
function inspect(id, count, uploadKiB = 1) {
  const program = programs.get(id)
  const options = {
    capabilities: { compute: true },
    maxPlays: count,
    pool: {
      mode: 'auto',
      batching: true,
      maxActivations: 1,
      eventCapacity: 4096,
      concurrency: { expectedPlays: count, weights: { uploadKiB } },
    },
  }
  const { pools } = planLibraryExecution([program], options)
  const layers = pools.get(program)
  const total = { draws: 0, uploadBytes: 0, dispatches: 0 }
  for (const { path, concurrency } of Object.values(layers)) {
    const estimate = concurrency.estimates.find(e => e.path === path)
    assert.equal(estimate.score, concurrency.score)
    for (const key of Object.keys(total)) total[key] += estimate[key]
  }
  return { layers, ...total }
}

test('original 1, 8, 32 and 128 play plans preserve timing and distinguish bandwidth from operation count', () => {
  const before = JSON.stringify([...programs.values()].map(p => p.definition))
  for (const n of [1, 8, 32, 128]) {
    assert.equal(inspect(keys[0], n).draws, 4)
    const normal = inspect(slash, n)
    const bandwidth = inspect(slash, n, 8)
    assert.equal(normal.draws, 2 * n + 6)
    assert.equal(normal.layers.Dust.path, 'pool')
    assert.equal(normal.layers.CutsDark.path, 'stateless')
    assert.equal(normal.layers.Shards.path, 'standard')
    const row = normal.layers.Sparks
    assert.equal(row.path, n === 1 ? 'pool' : 'standard')
    assert.equal(row.concurrency.launchesPerFrame, 1e6 / 3333 / 60)
    assert.equal(row.concurrency.peakSegments, 7)
    assert.equal(bandwidth.layers.Sparks.path, 'pool')
    assert.equal(bandwidth.layers.Shards.path, 'pool')
    assert(bandwidth.uploadBytes < normal.uploadBytes)
    if (n > 1) {
      assert(bandwidth.dispatches > normal.dispatches)
      assert(bandwidth.draws > normal.draws)
    }
  }
  assert.equal(JSON.stringify([...programs.values()].map(p => p.definition)), before)
})

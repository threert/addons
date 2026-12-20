import test from 'node:test'
import assert from 'node:assert/strict'
import { groups, measure } from '../project-library/cases.mjs'

const main = groups().find(g => g.id === 'main')
const reversed = { ...main, entries: main.entries.toReversed(), docs: main.docs.toReversed() }
const pool = { mode: 'auto', eventCapacity: 4096, maxActivations: 1 }

test('the original main library keeps analytic groups at every measured tier', () => {
  // Same inputs as capabilities comparison, without rewriting its evidence.
  const tiers = [
    [31, 4, 102332000],
    [48, 27, 102265740],
    [64, 43, 102229972],
    [80, 60, 102172468],
    [90, 70, 102162608],
    [91, 71, 102162040],
    [96, 71, 102162040],
  ]
  for (const [cap, count, bytes] of tiers) {
    const limit = Math.min(91, cap)
    const together = { pipelines: cap, shaders: cap, shadersPerFamily: cap - 1, pipelinesPerFamily: cap - 1 }
    for (const [library, budget] of [
      [main, { pipelines: cap }],
      [reversed, together],
    ]) {
      const r = measure(library, pool, budget)
      assert.deepEqual(
        [r.pipelines, r.shaders, r.stateless, r.resident, r.bytes],
        [limit, limit, count, 188 - count, bytes],
      )
      assert(r.results.every(item => !item.fallback.length))
    }
  }
  for (const library of [main, reversed]) {
    assert.throws(() => measure(library, pool, { pipelines: 30 }), {
      pointer: '/variantBudget/pipelines',
      expected: /requested 31 pipelines, budget is 30/,
    })
    assert.throws(() => measure(library, { ...pool, stateless: true }, { pipelines: 90 }), {
      pointer: '/variantBudget/pipelines',
      expected: /requested 91 pipelines, budget is 90/,
    })
    assert.equal(measure(library, { ...pool, stateless: false }, { pipelines: 31 }).stateless, 0)
  }
})

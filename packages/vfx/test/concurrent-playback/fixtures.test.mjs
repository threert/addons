import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixtures } from './fixtures.mjs'
import { count, dt, keys, modes, player, scenes, settings, slash, steps } from './settings.ts'
import { planLibraryExecution } from '../../src/index.ts'

const { options, programs } = fixtures()
test('original emitter schedules, queue order and per-frame spark cadence', () => {
  assert.deepEqual(
    options.docs.map(doc => doc.id),
    keys,
  )
  assert.deepEqual(
    options.docs.map(doc => Object.keys(options.render[doc.id]).length),
    [4, 8],
  )
  for (const doc of options.docs) {
    assert.equal(doc.layers.lamp0.type, 'light')
    const layers = Object.entries(options.render[doc.id])
    assert.deepEqual(
      layers.filter(([, m]) => m.queue === 3000).map(([k]) => k),
      doc.id === slash ? ['Dust', 'CutsDark'] : [],
    )
    for (const [, m] of layers) assert.equal(m.blend, m.queue === 3000 ? 'over' : 'add')
  }
  const rule = programs.get(slash).tracks.Sparks
  assert.equal(rule.rule.count, 1)
  assert.equal(rule.rule.every, 1 / 300)
  assert.equal(rule.startUs, rule.periodUs)
  const births = step => Math.floor(Math.round(step * dt * 1e6) / rule.periodUs)
  for (let i = steps; i < count + 2 * steps; i++) assert.equal(births(i + 1) - births(i), 5)
})

test('same unique origins, count, seeds and concurrency limit on all four paths', () => {
  for (const scene of scenes) {
    const placements = Array.from({ length: count }, (_, i) => player(scene, i))
    assert.equal(new Set(placements.map(p => p.origin.join(','))).size, count)
    assert.deepEqual(
      placements.map(p => p.seed),
      Array.from({ length: 32 }, (_, i) => 773 + i),
    )
  }
  for (const mode of modes) {
    const profile = settings(mode)
    assert.equal(profile.maxPlays, 32)
    assert.equal(profile.pool.batching, mode === 'planned' || mode === 'batched')
    assert.equal(profile.batchSubmissions === false, mode === 'separate')
    assert.equal(profile.pool.concurrency?.expectedPlays, mode === 'planned' ? 32 : undefined)
  }
})

test('no cross-layer merge of the premultiplied Dust and CutsDark surfaces', () => {
  for (const [id, program] of programs) {
    const before = JSON.stringify(program.definition)
    for (const mode of modes) {
      const { pools } = planLibraryExecution([program], {
        ...settings(mode),
        capabilities: { webgpu: true, compute: true },
      })
      const plans = pools.get(program)
      assert.deepEqual(Object.keys(plans).sort(), Object.keys(options.render[id]).sort())
      const merging = mode === 'batched' || mode === 'planned'
      const shared = Object.entries(plans)
        .filter(([, p]) => p.batchSlots)
        .map(([k]) => k)
        .sort()
      const eligible =
        id === slash ? ['Cuts', 'CutsWide', 'Whirl', 'WhirlInner'] : Object.keys(options.render[id]).sort()
      assert.deepEqual(shared, merging ? eligible : [])
      for (const k of shared) {
        assert.equal(options.render[id][k].blend, 'add')
        assert.equal(plans[k].path, 'stateless')
        assert.equal(plans[k].batchSlots, count)
      }
      if (id === slash) {
        assert.equal(plans.Dust.path, 'pool')
        assert.equal(plans.CutsDark.path, 'stateless')
      }
      if (mode !== 'planned') {
        assert.equal(Object.values(plans).filter(p => p.path === 'stateless').length, id === slash ? 5 : 4)
        assert.equal(Object.values(plans).filter(p => p.path === 'pool').length, id === slash ? 3 : 0)
      } else {
        for (const p of Object.values(plans)) {
          const { expectedPlays, score, estimates } = p.concurrency
          assert.equal(expectedPlays, count)
          assert.equal(score, estimates[0].score)
          assert.equal(p.path, estimates[0].path)
        }
        if (id === slash) {
          assert.equal(plans.Shards.path, 'standard')
          assert.equal(plans.Sparks.path, 'standard')
        }
      }
    }
    assert.equal(JSON.stringify(program.definition), before)
  }
})

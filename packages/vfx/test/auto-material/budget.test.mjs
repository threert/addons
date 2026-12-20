import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { link, report } from '@threert/authoring/link'
import { forecast } from './fixture.mjs'

test('crystal, solver mist and lamp retain the same three routes under all material budgets', () => {
  for (const n of [3, 2, 1]) {
    const r = forecast('auto', n)
    const { shield, mist } = r.effects.CrystalGuard.execution
    assert.equal(shield.pool.path, 'stateless')
    assert.equal(mist.pool.path, 'pool')
    assert.equal(r.materials.Crystal.scattering.lobes, n)
    assert.equal(r.variants.pipelines, 2)
  }
})

test('authoring projects the effective library budget before deriving per-effect diagnostics', () => {
  const source = JSON.parse(
    readFileSync(new URL('../bsdf-glass/Crystal.library.json', import.meta.url), 'utf8'),
  )
  const guard = source.effects[0]
  guard.layers.mist.simulation = { hz: 120, behaviors: [{ kind: 'drag', rate: 0.72 }] }
  guard.timeline.late = { kind: 'burst', layer: 'shield', start: 1.6, count: 2 }
  const library = link(source, { materials: new Map(), meshes: new Set(['CrystalPlate']) })
  const device = {
    pool: { mode: 'auto' },
    capabilities: { compute: true },
    materialBudget: { each: { lobes: 1 } },
  }
  const original = report(library, { device })
  assert.equal(original.variants.pipelines, 3)
  const capped = report(library, { device: { ...device, variantBudget: { pipelines: 2 } } })
  const chosen = capped.effects.CrystalGuard.execution.shield.pool
  assert.equal(capped.variants.pipelines, 2)
  assert.equal(chosen.path, 'pool')
  assert.equal(chosen.statelessIssue.pointer, '/variantBudget/pipelines')
  assert.equal(capped.materials.Crystal.scattering.lobes, 1)
  assert.throws(() => report(library, { device: { ...device, variantBudget: { pipelines: 1 } } }), {
    pointer: '/variantBudget/pipelines',
  })
  assert.deepEqual(report(library, { device }), original)
})

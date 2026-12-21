import assert from 'node:assert/strict'
import test from 'node:test'
import { resources } from '../fixtures/samples/resources.mjs'
import duet from '../fixtures/samples/sword/duet.vfx.json' with { type: 'json' }
import impact from '../fixtures/samples/sword/impact.vfx.json' with { type: 'json' }
import profile from './sword.json' with { type: 'json' }
import {
  affectedMaterialVariants,
  compareMaterialVariants,
  prepareVariantBuild,
  compileVariantBuild,
  variantBuildReport,
  planMaterialVariants,
} from '../../src/index.ts'
function sword(device) {
  const selection = prepareVariantBuild([duet, impact], profile, device?.capabilities)
  const roots = [...compileVariantBuild(selection, resources).values()]
  return {
    build: variantBuildReport(selection, resources.materials.keys()),
    reports: roots.map(p => p.definition),
    variants: planMaterialVariants(roots),
  }
}
test('paired swords project checks a shared nested effect in both device tiers from the documented profile', () => {
  const compact = sword(),
    full = sword({ capabilities: { compute: true, maxTextureDimension2D: 8192 } })
  assert.equal(full.build.tier, 'Full')
  assert.equal(compact.build.tier, 'Compact')
  for (const { build, reports, variants } of [compact, full]) {
    assert.deepEqual(build.effects, ['pairedSwords', 'swordImpact'])
    assert.deepEqual(
      reports.map(r => r.id),
      ['pairedSwords'],
    )
    assert.equal(variants.uses, 4)
    assert.equal(variants.parts.length, 2)
    assert(variants.groups.every(g => g.sites.every(site => site.effect === 'swordImpact')))
  }
  assert.equal(compact.build.substitutions.length, 2)
  assert.equal(full.build.substitutions.length, 0)
  assert.equal(compact.build.pruned.materials.length - full.build.pruned.materials.length, 2)
  assert.deepEqual([compact.variants.materials, compact.variants.pipelines], [2, 3])
  assert.deepEqual([full.variants.materials, full.variants.pipelines], [4, 4])
  assert.equal(compareMaterialVariants(full.variants, compact.variants).pipelineGrowth, -1)
  const change = affectedMaterialVariants(
    [{ id: 'Swords', variants: compact.variants }],
    [{ kind: 'material', id: 'M_FX_Sword_Shard' }],
  )
  assert.deepEqual(change[0].effects, ['pairedSwords', 'swordImpact'])
  assert.equal(change[0].sites.length, 3)
})

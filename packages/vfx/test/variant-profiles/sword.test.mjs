import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { affectedMaterialVariants, compareMaterialVariants } from '../../src/index.ts'

function sword(device) {
  const cwd = fileURLToPath(new URL('../../', import.meta.url))
  const r = spawnSync(
    process.execPath,
    [
      'check.mjs',
      '--library',
      'test/fixtures/samples/resources.json',
      '--variant-profile',
      'test/variant-profiles/sword.json',
      ...(device ? ['--device', '-'] : []),
      'test/fixtures/samples/sword/duet.vfx.json',
      'test/fixtures/samples/sword/impact.vfx.json',
    ],
    { cwd, encoding: 'utf8', input: JSON.stringify(device) },
  )
  assert.equal(r.status, 0, r.stderr || r.stdout.slice(0, 400))
  return JSON.parse(r.stdout)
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

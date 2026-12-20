import assert from 'node:assert/strict'
import test from 'node:test'
import {
  captureVariantProfile,
  compileVariantBuild,
  planMaterialVariants,
  prepareVariantBuild,
  variantBudgets,
  variantBuildReport,
} from '../../src/index.ts'
import { definition, program } from '../bindings/fixture.ts'
import { group, sceneAssets } from '../pool-lod/fixture.ts'

const root = { id: 'Root', finish: 'idle', parts: { a: { effect: 'Leaf' }, b: { effect: 'Leaf' } } }
const leaf = {
  ...definition(
    4,
    { material: 'High', shape: { kind: 'sprite' } },
    { body: { material: 'Accessory', shape: { kind: 'mesh', mesh: 'Gem' } } },
  ),
  id: 'Leaf',
}
const other = {
  ...definition(1, { material: 'Ignored', shape: { kind: 'mesh', mesh: 'IgnoredMesh' } }),
  id: 'Unused',
}
const docs = [leaf, root, other]
const ids = ['High', 'Low', 'Accessory', 'Ignored']
const registry = {
  materials: new Map(ids.map(id => [id, program(id).spec])),
  meshes: new Set(['Gem', 'IgnoredMesh']),
}
const large = { id: 'Large', requires: { compute: true, maxTextureDimension2D: 8192 } }
const small = {
  id: 'Small',
  materials: { High: 'Low' },
  variantBudget: { pipelines: 2, materials: 2 },
  shaderBudget: { wgslBytes: 8192 },
}
const profile = { entries: ['Root'], tiers: [large, small] }

test('reachability follows parts once, remaps only a detached snapshot and keeps children private', () => {
  const frozen = captureVariantProfile(profile)
  assert(Object.isFrozen(frozen.tiers[1].materials))
  assert(!Object.isFrozen(small.materials))
  const build = prepareVariantBuild(docs, profile)
  assert(Object.isFrozen(build.definitions[1].layers.unit.settings.output))
  assert.deepEqual(build.entries, ['Root'])
  assert.deepEqual(build.effects, ['Root', 'Leaf'])
  assert.deepEqual(build.materials, ['Accessory', 'Low'])
  assert.deepEqual(build.meshes, ['Gem'])
  assert.deepEqual(build.checks[0].missing, [{ key: 'compute', required: true, available: false }])
  assert.deepEqual(build.substitutions, [
    { effect: 'Leaf', pointer: '/layers/unit/settings/output/material', from: 'High', to: 'Low' },
  ])
  assert.equal(leaf.layers.unit.settings.output.material, 'High')
  const report = variantBuildReport(build, registry.materials.keys())
  assert.deepEqual(report.pruned, { effects: ['Unused'], materials: ['High', 'Ignored'] })
  assert(!('definitions' in report))
  const effects = compileVariantBuild(build, registry)
  assert.deepEqual([...effects.keys()], ['Root'])
  const p = effects.get('Root')
  assert.equal(p.parts.a.program, p.parts.b.program)
  const variants = planMaterialVariants([p], build.variantBudget)
  assert.deepEqual(variants.groups.flatMap(g => g.materials).sort(), build.materials)
  assert.equal(variants.uses, 2)
  assert.equal(variants.parts.length, 2)
  const nested = prepareVariantBuild(docs, { entries: ['Root', 'Unused'] }, undefined, 'Root')
  assert.deepEqual(nested.effects, ['Root', 'Leaf'])
  assert.deepEqual(prepareVariantBuild(docs, { entries: ['Root'] }).materials, ['Accessory', 'High'])
  assert.throws(() => prepareVariantBuild(docs, profile, undefined, 'Leaf'), { pointer: '/target' })
  assert.throws(() => prepareVariantBuild(docs, { entries: ['Root', 'Missing'] }, undefined, 'Root'), {
    pointer: '/variantProfile/entries/1',
  })
})

test('limits are minimum requirements, preferred tier wins ties and a pin must fit', () => {
  const caps = { compute: true, maxTextureDimension2D: 8192 }
  const selected = prepareVariantBuild(docs, profile, caps)
  assert.equal(selected.tier, 'Large')
  assert.deepEqual(selected.substitutions, [])
  assert.equal(prepareVariantBuild(docs, { ...profile, tier: 'Small' }, caps).tier, 'Small')
  const short = { ...caps, maxTextureDimension2D: 8191 }
  const fallback = prepareVariantBuild(docs, profile, short)
  assert.equal(fallback.tier, 'Small')
  assert.deepEqual(fallback.checks[0].missing, [
    { key: 'maxTextureDimension2D', required: 8192, available: 8191 },
  ])
  for (const [config, at] of [
    [{ ...profile, tier: 'Large' }, 'tier'],
    [{ tiers: [large] }, 'tiers'],
  ])
    assert.throws(
      () => prepareVariantBuild(docs, config, short),
      e =>
        e.pointer === '/variantProfile/' + at &&
        e.message.includes('maxTextureDimension2D >= 8192, available 8191'),
    )
  assert.throws(() => prepareVariantBuild(docs, profile, { webgpu: false }), {
    pointer: '/variantProfile/device',
  })
  assert.throws(() => prepareVariantBuild(docs, profile, { maxTextureDimensions: 4 }), {
    pointer: '/capabilities/maxTextureDimensions',
  })
  assert.throws(() => prepareVariantBuild(docs, profile, { compute: 1 }), { pointer: '/capabilities' })
  assert.deepEqual(variantBudgets(fallback, { pipelines: 1, shaders: 5 }, { wgslBytes: 10000, modules: 2 }), {
    variantBudget: { materials: 2, pipelines: 1, shaders: 5 },
    shaderBudget: { wgslBytes: 8192, modules: 2 },
  })
  assert.throws(() => variantBudgets(fallback, { materials: -1 }), { pointer: '/variantBudget/materials' })
  assert.throws(() => variantBudgets(fallback, undefined, { unknown: 1 }), {
    pointer: '/shaderBudget/unknown',
  })
})

test('all tiers are validated even when a preferred tier wins', () => {
  const at = changes => ({ tiers: [large, { id: 'Backup', ...changes }] })
  for (const [config, p] of [
    [null, ''],
    [{}, ''],
    [{ entries: null }, '/entries'],
    [{ entries: [] }, '/entries'],
    [{ entries: ['Root', 'Root'] }, '/entries/1'],
    [{ entries: ['A/B'] }, '/entries/0'],
    [{ entries: ['Root'], tier: 'x' }, '/tier'],
    [{ tiers: [] }, '/tiers'],
    [at({ id: 'Large' }), '/tiers/1/id'],
    [at({ id: 'toString' }), '/tiers/1/id'],
    [at({ requires: { compute: 1 } }), '/tiers/1/requires/compute'],
    [at({ requires: { maxTextureDimension2D: 1.5 } }), '/tiers/1/requires/maxTextureDimension2D'],
    [at({ requires: { 'max/~Wrong': 1 } }), '/tiers/1/requires/max~1~0Wrong'],
    [at({ materials: { A: 'B', B: 'A' } }), '/tiers/1/materials/A'],
    [at({ materials: { A: 'B', B: 'C' } }), '/tiers/1/materials/A'],
    [at({ materials: { A: 'toString' } }), '/tiers/1/materials/A'],
    [at({ materials: { A: 'A' } }), '/tiers/1/materials/A'],
    [at({ variantBudget: { pipelines: -1 } }), '/tiers/1/variantBudget/pipelines'],
    [at({ shaderBudget: { pipelines: '1' } }), '/tiers/1/shaderBudget/pipelines'],
    [at({ shaderBudget: { texture: 0 } }), '/tiers/1/shaderBudget/texture'],
  ])
    assert.throws(() => captureVariantProfile(config), { pointer: '/variantProfile' + p })
  assert.equal(captureVariantProfile(), undefined)
})

test('broken references, cycles and missing replacements fail at their source', () => {
  assert.throws(() => prepareVariantBuild([root], profile), { pointer: '/effects/Root/parts/a/effect' })
  assert.throws(() => prepareVariantBuild([root, root], profile), { pointer: '/effects/1/id' })
  assert.throws(() => prepareVariantBuild([leaf], profile), { pointer: '/variantProfile/entries/0' })
  const cycle = { id: 'Leaf', parts: { back: { effect: 'Root' } } }
  assert.throws(() => prepareVariantBuild([root, cycle], profile), {
    pointer: '/effects/Leaf/parts/back/effect',
  })
  const missing = prepareVariantBuild(docs, {
    entries: ['Root'],
    tiers: [{ id: 'A', materials: { High: 'Missing' } }],
  })
  assert.throws(() => compileVariantBuild(missing, registry), {
    pointer: '/variantProfile/tiers/0/materials/High',
  })
  const unknown = prepareVariantBuild(docs, {
    entries: ['Root'],
    tiers: [{ id: 'A', materials: { Absent: 'Missing' } }],
  })
  assert.equal(compileVariantBuild(unknown, registry).size, 1)
})

test('every selected mesh is reachable and indexed views share their read path with sorted meshes', t => {
  const { assets, dispose } = sceneAssets()
  t.after(dispose)
  for (const lod of [false, true]) {
    const doc = group(lod)
    const build = prepareVariantBuild([doc, other], { entries: [doc.id] })
    assert.deepEqual(build.meshes, ['low', 'main', 'medium'])
    const root = compileVariantBuild(build, assets.resources).get(doc.id)
    const report = planMaterialVariants(
      [root],
      undefined,
      new Map([[root, { unit: { pool: { path: 'pool' } } }]]),
    )
    assert.equal(report.shaders, 1)
    assert.equal(report.costs.sortedUses, 2)
    const sites = report.groups[0].sites
    assert.deepEqual(sites.map(row => row.mesh).sort(), build.meshes)
    assert(sites.every(row => row.selection === (lod ? 'projectedSize' : 'attribute')))
  }
})
test('a device tier can only tighten per-material limits and keeps the final material id', () => {
  const tier = {
    ...small,
    materialBudget: {
      each: { draws: 3, pipelines: 8 },
      materials: {
        Low: { drawsPerTarget: 1, wgslBytes: 4096 },
        Accessory: { draws: 1 },
      },
    },
  }
  const build = prepareVariantBuild(docs, { entries: ['Root'], tiers: [tier] })
  const caps = {
    each: { draws: 5, pipelines: 2 },
    materials: { Low: { drawsPerTarget: 4, wgslBytes: 2048, modules: 2 } },
  }
  const before = structuredClone(caps)
  const { materialBudget } = variantBudgets(build, undefined, undefined, caps)
  assert.deepEqual(materialBudget, {
    each: { draws: 3, pipelines: 2 },
    materials: {
      Low: { drawsPerTarget: 1, wgslBytes: 2048, modules: 2 },
      Accessory: { draws: 1 },
    },
  })
  assert(Object.isFrozen(materialBudget.materials.Low))
  assert.deepEqual(caps, before)
  assert(!Object.isFrozen(caps.materials.Low))
  assert.deepEqual(variantBuildReport(build).materialBudget, tier.materialBudget)
  tier.materialBudget.materials.Low.drawsPerTarget = -1
  assert.throws(() => captureVariantProfile({ tiers: [large, tier] }), {
    pointer: '/variantProfile/tiers/1/materialBudget/materials/Low/drawsPerTarget',
  })
})

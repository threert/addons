import test from 'node:test'
import assert from 'node:assert/strict'
import { link, report } from '@threert/authoring/link'
import { createMaterialLibrary } from '@threert/materials/programs'
import { prepareLibrary, selectLibrary } from '../../../../examples/foundry/host.ts'
import { fixture, tier, profile } from './cases.mjs'

test('one nested mask updates both lighting models, without invalidating the independent plate', () => {
  const d = fixture()
  const lib = createMaterialLibrary(d.materials, d.materialAssets)
  const { Inlay, Mark, Plain } = lib.programs
  for (const p of [Inlay, Mark]) assert.deepEqual(p.spec.dependencies, ['Orbit', 'Phase'])
  assert.equal(Inlay.lobeCount, 2)
  const same = lib.replaceAssets(structuredClone(d.materialAssets))
  assert.deepEqual(same.changed, [])
  assert.equal(same.programs.Inlay, Inlay)
  const missing = { ...d.materialAssets }
  delete missing.Orbit
  assert.throws(() => lib.replaceAssets(missing), { path: '/materials/Inlay/source/imports/orbit/asset' })
  const first = Inlay.withMaxLobes(1)
  d.materialAssets.Phase.nodes.scale.parameters.scale = [1.23, 1.35]
  d.materials.Inlay.source.base.roughness = 0.87
  const current = lib.replaceAssets(d.materialAssets)
  assert.deepEqual(current.changed, ['Inlay', 'Mark'])
  assert.equal(current.programs.Plain, Plain)
  assert.equal(current.programs.Inlay.source.base.roughness, 0.36)
  assert.equal(first.spec.variant, Inlay.withMaxLobes(1).spec.variant)
  assert.notEqual(current.programs.Inlay.withMaxLobes(1).spec.variant, first.spec.variant)
  assert.notEqual(Mark.spec.variant, current.programs.Mark.spec.variant)
})
test('tier selection and runtime preparation use identical dependency and shader identities', () => {
  const d = fixture(),
    linked = link(d)
  const selection = selectLibrary(d, tier, profile.capabilities)
  const programs = prepareLibrary(d).programs
  const full = programs.find(p => p.spec.id === 'Inlay')
  const offline = report(linked, { device: profile, variantProfile: tier })
  d.materialAssets.Orbit.nodes.outer.parameters.radius = 0.37
  const kept = selection.prepare().programs
  assert.deepEqual(kept.map(p => p.spec.id).sort(), ['Inlay', 'Mark'])
  for (const { spec } of kept) {
    assert.equal(spec.variant, offline.materials[spec.id].variant)
    assert.deepEqual(spec.dependencies, ['Orbit', 'Phase'])
  }
  assert.equal(full.withMaxLobes(1).spec.variant, offline.materials.Inlay.variant)
  assert.equal(offline.materials.Inlay.scattering.lobes, 1)
  assert(offline.variants.dependencies.every(x => x.assets.join() === 'Orbit,Phase'))
})
test('variant identity captures batched slot width and projected host choices are not failures', () => {
  const l = link(fixture())
  const run = device => report(l, { device, variantProfile: tier })
  const auto = { ...profile, pool: { mode: 'auto', batching: true } }
  const standard = run(profile),
    batch = run(auto)
  const group = r => r.variants.groups.map(g => g.shaderKey)
  assert.notDeepEqual(group(batch), group(run({ ...auto, maxPlays: 4 })))
  assert.notDeepEqual(group(batch), group(run({ ...auto, pool: { mode: 'auto' } })))
  for (const key of Object.keys(standard.effects)) {
    const { pool } = standard.effects[key].execution.plate
    assert(pool.concurrency && pool.concurrency.estimates.length >= 2)
    assert.equal(pool.path, 'standard')
    assert.equal(pool.pointer, '/pool/concurrency')
    assert(!(standard.diagnostics?.[key] ?? []).some(issue => issue.code === 'pool-fallback'))
    assert.equal(batch.effects[key].execution.plate.pool.batchSlots, 8)
  }
  for (const bad of [{ batchSubmissions: 1 }, { maxParticles: -1 }, { maxParticles: (1 << 20) + 1 }]) {
    assert.throws(() => run({ ...profile, ...bad }), { pointer: '/' + Object.keys(bad)[0] })
  }
})

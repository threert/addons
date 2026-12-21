import assert from 'node:assert/strict'
import test from 'node:test'
import { bindingSchemaFor, report } from '@threert/authoring/link'
import { document, device, specs, source, effects, materialAssets, compile } from './files.mjs'
import { selectLibrary } from '../../../../examples/foundry/host.ts'
import { planLibraryExecution, planExecution } from '../../src/index.ts'
import { librarySchema } from '@threert/authoring'

test('The typed library retains transitive dependencies and vertex data', () => {
  const linked = report(compile(document))
  assert.deepEqual(linked.materials.Alloy.dependencies, ['Brand', 'Coverage', 'Pigment'])
  assert.equal(linked.materials.Alloy.requirements.customVaryings, 1)
  assert.equal(linked.materials.Alloy.render.displacement, 0.18)
  assert.equal(linked.effects.Tempered.execution.unit.pool.path, 'pool')
  assert.equal(linked.executionProfile.capabilities.compute, true)
  const partial = { materials: source.materials, effects: [{ id: 'Pending' }] }
  const hints = bindingSchemaFor(
    { ...partial, materialAssets },
    { bindings: 'Alloy', output: 'pool', poolGeometry: 'mesh' },
  )
  assert.deepEqual(Object.keys(hints.shape).sort(), ['age', 'coverage', 'paint'])
  assert.equal(specs.Alloy.parameters.age.stage, 'both')
})
test('unresolved links point into their owner', () => {
  const incomplete = structuredClone(document)
  incomplete.materials.Alloy.source.imports.brand.asset = 'Missing'
  assert.throws(
    () => compile(incomplete),
    e => e.issues.some(i => i.path.join('/') === 'materials/Alloy/source/imports/brand/asset'),
  )
  const nested = structuredClone(materialAssets)
  nested.Brand.imports.mask.asset = 'Missing'
  const parsed = librarySchema.safeParse({ ...source, materialAssets: nested })
  assert(!parsed.success)
  assert.deepEqual(parsed.error.issues[0].path, ['materialAssets', 'Brand', 'imports', 'mask', 'asset'])
  const bad = structuredClone(document)
  bad.materials.Alloy.source.nodes.raise.b = { param: 'missing' }
  assert.throws(
    () => compile(bad),
    err => err.issues?.some(i => i.path.join('/').startsWith('materials/Alloy/source/nodes/raise/b')),
  )
})
test('a simple tier needs no material texture table and selection captures mutable input before preparation', () => {
  const d = structuredClone(document),
    profile = structuredClone(device)
  const selection = selectLibrary(d, profile, { webgpu: true, compute: false })
  profile.tiers[1].materials.Ember = 'Ember'
  d.materials.Spark = { source: {} }
  assert.equal(selection.build.tier, 'simple')
  assert.deepEqual(selection.build.pruned, { effects: ['Cold'], materials: ['Alloy', 'Ember'] })
  const { programs } = selection.prepare()
  assert.deepEqual(programs.map(p => p.spec.id).sort(), ['Plain', 'Spark'])
  assert(programs.every(p => !p.spec.textures))
  const detail = selectLibrary(document, device, { webgpu: true, compute: true })
  assert.equal(detail.build.tier, 'detail')
  assert.throws(() => detail.prepare())
})
const options = { capabilities: { webgpu: true, compute: true }, pool: { mode: 'auto' } }
test('the complete library spends a shared budget once before reporting its material variants', () => {
  const [a, b] = effects.values()
  const first = planExecution(a, options).unit.pool
  const limit = { ...options, pool: { mode: 'auto', maxBytes: first.storageBytes } }
  assert.equal(first.path, 'pool')
  assert.equal(planExecution(b, limit).unit.pool.path, 'pool')
  const whole = planLibraryExecution([a, b], limit)
  assert.equal(whole.roots.get(a).unit.pool.path, 'pool')
  assert.equal(whole.roots.get(b).unit.pool.path, 'standard')
  assert.equal(whole.pools.get(b).unit, whole.roots.get(b).unit.pool)
  assert.throws(() => planLibraryExecution([a, b], { ...limit, pool: { ...limit.pool, mode: 'required' } }), {
    pointer: '/pool/maxBytes',
  })
})
test('offline selection and runtime placement use identical roots, substitutions and budgets', () => {
  const deploy = (model, profile) => report(compile(), { device: model, variantProfile: profile })
  for (const tier of ['simple', 'detail']) {
    const profile = { ...device, tier }
    const result = deploy(options, profile)
    const build = selectLibrary(document, profile, options.capabilities).build
    assert.deepEqual(result.build, build)
    assert.deepEqual(Object.keys(result.materials).sort(), build.materials)
    assert.deepEqual(Object.keys(result.effects), ['Tempered'])
    assert.equal(result.effects.Tempered.execution.unit.pool.path, 'pool')
    assert.deepEqual(result.executionProfile, options)
  }
  const denied = (model, profile, pointer) =>
    assert.throws(
      () => deploy(model, profile),
      err => err.pointer === pointer || err.issues?.some(i => '/' + i.path.join('/') === pointer),
    )
  denied({ ...options, unknown: 2 }, device, '/execution/unknown')
  denied({ ...options, variantBudget: { shaders: 0 } }, device, '/variantBudget/shaders')
  denied(options, { ...device, tier: 'absent' }, '/variantProfile/tier')
  denied(
    options,
    { ...device, tiers: [{ id: 'strict', variantBudget: { shaders: 0 } }] },
    '/variantBudget/shaders',
  )
  const limited = { capabilities: { webgpu: true, compute: false } }
  denied(limited, { ...device, tier: 'detail' }, '/variantProfile/tier')
  denied(limited, device, '/layers/unit/settings/meshSelection')
})

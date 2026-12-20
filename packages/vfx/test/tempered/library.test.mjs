import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  here,
  document,
  device,
  ids,
  meshes,
  specs,
  source,
  effects,
  materialAssets,
  compile,
} from './files.mjs'
import { selectLibrary } from '../../../../examples/foundry/host.ts'
import { planLibraryExecution, planExecution } from '../../src/index.ts'
import { librarySchema } from '@threert/authoring'

const root = fileURLToPath(new URL('../../', import.meta.url))
const toFile = (path, doc) => {
  writeFileSync(path, JSON.stringify(doc))
  return path
}
const tools = fileURLToPath(import.meta.resolve('@threert/authoring/link'))
const assets = ids.flatMap(k => ['--material-asset', k + '=' + join(here, 'assets', k + '.json')])
const flags = meshes.flatMap(k => ['--mesh', k])
const cli = (input, ...args) =>
  spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', tools, '-', ...args], {
    cwd: root,
    input: JSON.stringify(input),
    encoding: 'utf8',
  })
function ok(proc) {
  assert.equal(proc.status, 0, proc.stderr || proc.stdout.slice(0, 500))
  return JSON.parse(proc.stdout)
}
function pointer(proc) {
  assert.notEqual(proc.status, 0)
  return JSON.parse(proc.stderr || proc.stdout).errors[0].pointer
}
test('file imports and portable bundles retain transitive dependencies and typed vertex data', () => {
  const combined = ok(cli(source, ...assets, ...flags, '--bundle'))
  assert.deepEqual(combined, document)
  const linked = ok(cli(combined, ...flags))
  assert.deepEqual(linked.materials.Alloy.dependencies, ['Brand', 'Coverage', 'Pigment'])
  assert.equal(linked.materials.Alloy.requirements.customVaryings, 1)
  assert.equal(linked.materials.Alloy.render.displacement, 0.18)
  assert.equal(linked.effects.Tempered.execution.unit.pool.path, 'pool')
  assert.equal(linked.executionProfile.capabilities.compute, true)
  const partial = { materials: source.materials, effects: [{ id: 'Pending' }] }
  const hints = ok(
    cli(partial, ...assets, '--bindings', 'Alloy', '--output', 'pool', '--pool-geometry', 'mesh'),
  )
  assert.deepEqual(Object.keys(hints.properties).sort(), ['age', 'coverage', 'paint'])
  assert.equal(specs.Alloy.parameters.age.stage, 'both')
})
test('inline definitions cannot be replaced by paths and unresolved links point into their owner', () => {
  assert.equal(pointer(cli(document, ...assets, ...flags)), '/material-asset/0')
  assert.equal(pointer(cli(source, '--material-asset', 'invalid/path=x')), '/material-asset/0')
  assert.equal(
    pointer(cli(source, '--material-asset', 'MyAsset=./test/does-not-exist.json')),
    '/materialAssets/MyAsset',
  )
  assert.equal(
    pointer(cli(source, ...assets.slice(0, 4), ...flags)),
    '/materialAssets/Brand/imports/mask/asset',
  )
  const incomplete = structuredClone(document)
  incomplete.materials.Alloy.source.imports.brand.asset = 'Missing'
  assert.equal(pointer(cli(incomplete, ...flags)), '/materials/Alloy/source/imports/brand/asset')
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
test('offline selection and runtime placement use identical roots, substitutions and budgets', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'threert-library-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const files = document.effects.map(d => toFile(join(tmp, d.id + '.json'), d))
  const library = toFile(join(tmp, 'resources.json'), {
    materials: specs,
    globals: document.globals,
    meshes: Object.fromEntries(meshes.map(k => [k, {}])),
  })
  const run = (profile, ...extra) => {
    const selected = toFile(join(tmp, 'variants.json'), profile)
    const host = toFile(join(tmp, 'host.json'), options)
    return spawnSync(
      process.execPath,
      [
        'check.mjs',
        '--plan',
        '--device',
        host,
        '--library',
        library,
        '--variant-profile',
        selected,
        ...extra,
        ...files,
      ],
      { cwd: root, encoding: 'utf8' },
    )
  }
  for (const tier of ['simple', 'detail']) {
    const profile = { ...device, tier }
    const got = ok(run(profile))
    assert.deepEqual(got.build, selectLibrary(document, profile, options.capabilities).build)
    assert.deepEqual(
      got.reports.map(r => r.id),
      ['Tempered'],
    )
    assert.deepEqual(got.reports[0].resources.materials.slice().sort(), got.build.materials)
    assert.equal(got.reports[0].estimate.emitters.unit.pool.path, 'pool')
    assert.deepEqual(got.variants, got.reports[0].explanation.variants)
  }
  const denied = run(device, '--target', 'Cold')
  assert.notEqual(denied.status, 0)
  assert.equal(JSON.parse(denied.stderr).pointer, '/target')
  const budget = run({ ...device, tiers: [{ id: 'small', variantBudget: { shaders: 0 } }] })
  assert.equal(budget.status, 1)
  const report = JSON.parse(budget.stdout)
  assert.equal(report.pointer, '/variantBudget/shaders')
  assert(!report.variants && !report.build && report.reports.every(r => !r.estimate))
})
test('authoring accepts the same device and tier inputs without splitting the library into files', t => {
  const temp = mkdtempSync(join(tmpdir(), 'threert-profile-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const deploy = (model, profile) =>
    cli(
      source,
      ...assets,
      ...flags,
      '--device',
      toFile(join(temp, 'model.json'), model),
      '--variant-profile',
      toFile(join(temp, 'tiers.json'), profile),
    )
  for (const tier of ['simple', 'detail']) {
    const profile = { ...device, tier }
    const result = ok(deploy(options, profile))
    const build = selectLibrary(document, profile, options.capabilities).build
    assert.deepEqual(result.build, build)
    assert.deepEqual(Object.keys(result.materials).sort(), build.materials)
    assert.deepEqual(Object.keys(result.effects), ['Tempered'])
    assert.equal(result.effects.Tempered.execution.unit.pool.path, 'pool')
    assert.deepEqual(result.executionProfile, options)
  }
  assert.equal(pointer(deploy({ ...options, unknown: 2 }, device)), '/execution/unknown')
  assert.equal(
    pointer(deploy({ ...options, variantBudget: { shaders: 0 } }, device)),
    '/variantBudget/shaders',
  )
  assert.equal(pointer(deploy(options, { ...device, tier: 'absent' })), '/variantProfile/tier')
  assert.equal(
    pointer(deploy(options, { ...device, tiers: [{ id: 'strict', variantBudget: { shaders: 0 } }] })),
    '/variantBudget/shaders',
  )
  assert.equal(
    pointer(deploy({ capabilities: { webgpu: true, compute: false } }, { ...device, tier: 'detail' })),
    '/variantProfile/tier',
  )
  assert.equal(
    pointer(deploy({ capabilities: { webgpu: true, compute: false } }, device)),
    '/layers/unit/settings/meshSelection',
  )
})

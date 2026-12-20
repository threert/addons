import assert from 'node:assert/strict'
import test from 'node:test'
import {
  blendStates,
  compileLibrary,
  explainEffect,
  inspectMaterialVariants,
  planMaterialVariants,
  variantBudgetKeys,
} from '../../src/index.ts'
import { createProgramResources, createRenderer } from '../../src/webgpu/index.ts'
import { definition, probe, program } from '../bindings/fixture.ts'

const { spec } = program()
const resources = { materials: new Map([[spec.id, spec]]), meshes: new Set(['Quad']) }
const request = { spec, output: 'sprite' }
const image = id => ({ id, kind: 'texture', owner: 'library', description: id })

test('resident views trace independent geometry, sort reads and source paths over one emitter', () => {
  const doc = definition(5, probe(), {
    near: { ...probe(), sort: { by: 'depth' } },
    streak: { ...probe(), shape: { kind: 'stretched', length: 0.2, speed: 0.1 } },
    body: { ...probe(), shape: { kind: 'mesh', mesh: 'Quad' } },
  })
  const effects = [...compileLibrary([doc], resources).values()]
  const selected = new Map([[effects[0], { unit: { pool: { path: 'pool' } } }]])
  const report = planMaterialVariants(effects, undefined, selected)
  assert.deepEqual([report.uses, report.materials, report.shaders, report.pipelines], [4, 1, 4, 4])
  assert.deepEqual(report.groups.map(g => g.geometry).sort(), ['mesh', 'sprite', 'sprite', 'stretched'])
  assert.ok(report.groups.every(g => g.output === 'pool' && g.cost.transparent))
  const sites = report.groups.flatMap(g => g.sites)
  assert.deepEqual(
    sites.find(s => s.sorted),
    {
      effect: doc.id,
      layer: 'unit',
      output: 'near',
      material: 'Probe',
      instances: 5,
      sorted: true,
      pointer: '/layers/unit/settings/outputs/near',
    },
  )
  assert.equal(sites.find(s => s.output === 'main').pointer, '/layers/unit/settings/output')
  assert.equal(report.costs.instances, 20)
  assert.equal(report.costs.transparentInstances, 20)
  assert.equal(report.costs.sortedUses, 1)
  assert.ok(Object.isFrozen(sites[0]) && Object.isFrozen(report.costs.families[0]))
  assert.equal(planMaterialVariants(effects).shaders, 3)
  assert.throws(
    () => planMaterialVariants(effects, { sortedUses: 0 }, selected),
    e =>
      e.pointer === '/variantBudget/sortedUses' &&
      e.message.includes('ProbeLaunch /layers/unit/settings/outputs/near'),
  )
  assert.throws(() => explainEffect(effects[0], { variantBudget: { transparentInstances: 19 } }), {
    pointer: '/variantBudget/transparentInstances',
  })
})

test('mesh-only stream declarations work on resident meshes and reject incompatible geometry', () => {
  const mesh = {
    spec: {
      ...spec,
      requirements: {
        outputs: ['mesh'],
        semantics: ['meshUV'],
        attributes: ['uv1'],
        streams: [{ attribute: 'uv1', stage: 'both', type: 'vec3' }],
      },
    },
    output: 'pool',
    poolGeometry: 'mesh',
  }
  assert.equal(inspectMaterialVariants([mesh]).groups[0].cost.meshStreamBytesPerVertex, 12)
  assert.throws(() => inspectMaterialVariants([{ ...mesh, poolGeometry: 'sprite' }]), {
    pointer: '/uses/0/output',
  })
  assert.throws(() => inspectMaterialVariants([{ ...mesh, poolGeometry: 'trail' }]), {
    pointer: '/uses/0/output',
  })
  assert.throws(() => inspectMaterialVariants([{ ...mesh, poolGeometry: 'ribbon' }]), {
    pointer: '/uses/0/poolGeometry',
  })
  assert.throws(() => inspectMaterialVariants([{ ...request, sorted: 'yes' }]), { pointer: '/uses/0/sorted' })
})

test('texture aliases count named slots once each and ignore image identities while preserving layout', () => {
  function slot(resource, colorSpace = 'srgb') {
    return { resource, colorSpace, type: 'texture2d', stage: 'fragment' }
  }
  const pair = (a, b, color) => ({
    ...request,
    spec: {
      ...spec,
      textures: { tint: slot(a, color), edge: slot(b) },
      render: { ...spec.render, resources: [image('white')] },
    },
  })
  const use = pair('white', 'white')
  const report = inspectMaterialVariants([use, pair('blue', 'red'), pair('blue', 'red', 'linear-srgb')])
  assert.equal(report.shaders, 2)
  assert.equal(report.costs.texturesPerShader, 3)
  assert.ok(report.groups.every(g => !g.shaderKey.includes('white') && g.cost.textures === 3))
  assert.ok(!Object.isFrozen(use.spec.textures), 'caller-owned texture metadata was frozen')
  assert.throws(() => inspectMaterialVariants([use], { texturesPerShader: 2 }), {
    pointer: '/variantBudget/texturesPerShader',
  })
})

test('every static cap accepts equality and identifies its own exceeding counter', () => {
  const base = {
    ...spec,
    render: { ...spec.render, resources: [image('uv')] },
    requirements: { ...spec.requirements, sceneDepth: true },
  }
  const uses = [
    { ...request, spec: base, sorted: true },
    { ...request, spec: { ...base, id: 'Custom', variant: 'extra' } },
  ]
  const report = inspectMaterialVariants(uses)
  for (const key of variantBudgetKeys) {
    const count = report[key] ?? report.costs[key]
    assert(count > 0, key)
    assert.deepEqual(inspectMaterialVariants(uses, { [key]: count }), report)
    for (const value of [count - 1, -1, 0.5, NaN, Infinity, 2 ** 54, null, '1']) {
      assert.throws(() => inspectMaterialVariants(uses, { [key]: value }), {
        pointer: '/variantBudget/' + key,
      })
    }
  }
  assert.throws(() => inspectMaterialVariants(uses, new Map()), { pointer: '/variantBudget' })
  assert.throws(() => inspectMaterialVariants(uses, { 'not/a~limit': 5 }), {
    pointer: '/variantBudget/not~1a~0limit',
  })
})

test('renderer guards stop expensive material factories before prewarm', () => {
  let called = 0
  const assets = createProgramResources([
    {
      ...program(),
      create() {
        called++
        throw Error('unexpected factory')
      },
    },
  ])
  try {
    const effects = [...compileLibrary([definition(11)], assets.resources).values()]
    assert.throws(() => createRenderer(assets, effects, { variantBudget: { transparentInstances: 10 } }), {
      pointer: '/variantBudget/transparentInstances',
    })
    assert.equal(called, 0)
  } finally {
    assets.dispose()
  }
})

test('summing otherwise valid per-track limits never rounds the aggregate instance cost', () => {
  const doc = definition(Number.MAX_SAFE_INTEGER, probe(), { again: probe() })
  const programs = [...compileLibrary([doc], resources).values()]
  assert.throws(() => planMaterialVariants(programs), { pointer: '/layers/unit/settings/outputs/again' })
})

test('large catalogs have order-independent aggregate and per-family counts', () => {
  const catalog = Array.from({ length: 4096 }, (_, i) => ({
    ...request,
    spec: {
      ...spec,
      id: 'Look' + i,
      family: 'Family' + (i % 4),
      variant: 'feature' + ((i >> 2) & 15),
      render: { ...spec.render, blend: i & 64 ? blendStates.additive : blendStates.straight },
    },
  }))
  const report = inspectMaterialVariants(catalog)
  assert.deepEqual([report.uses, report.materials, report.shaders, report.pipelines], [4096, 4096, 64, 128])
  assert.equal(report.costs.shadersPerFamily, 16)
  assert.equal(report.costs.pipelinesPerFamily, 32)
  assert.ok(
    report.costs.families.every(
      f => f.uses === 1024 && f.materials === 1024 && f.shaders === 16 && f.pipelines === 32,
    ),
  )
  assert.deepEqual(inspectMaterialVariants(catalog.reverse()), report)
})

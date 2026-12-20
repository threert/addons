import assert from 'node:assert/strict'
import test from 'node:test'
import {
  blendStates,
  compileLibrary,
  inspectMaterialVariants,
  planMaterialVariants,
} from '../../src/index.ts'
import { createProgramResources, createRenderer } from '../../src/webgpu/index.ts'
import { program, definition, probe } from '../bindings/fixture.ts'

const { spec } = program()
const request = { spec, output: 'sprite' }
const change = overrides => ({ ...request, spec: { ...spec, render: { ...spec.render, ...overrides } } })
const totals = uses => {
  const { shaders, pipelines } = inspectMaterialVariants(uses)
  return [shaders, pipelines]
}
test('variant identity excludes ids, queues, displacement bounds, texture names and numeric uniforms', () => {
  const green = { ...request, bindings: { amount: 0.12, color: [0, 1, 0] } }
  const blue = { ...change({ queue: 1330, displacement: 8 }), bindings: { color: [0, 0, 1], amount: 0.87 } }
  blue.spec.id = 'Other'
  blue.spec.parameters = { ...spec.parameters, amount: { ...spec.parameters.amount, default: 0.2 } }
  blue.spec.requirements = { ...spec.requirements, semantics: [...spec.requirements.semantics].reverse() }
  const result = inspectMaterialVariants([green, blue])
  assert.deepEqual(result, inspectMaterialVariants([blue, green]))
  assert.deepEqual(totals([green, blue]), [1, 1])
  assert.equal(result.uses, 2)
  assert.equal(result.materials, 2)
  assert.deepEqual(result.groups[0].materials, ['Other', 'Probe'])
  assert.ok(Object.isFrozen(result.groups[0].materials))
  const map = id => change({ resources: [{ id, owner: 'library', kind: 'texture', description: 'map' }] })
  assert.deepEqual(totals([map('a'), map('b'), request]), [2, 2])
})
test('separate alpha equations, comparisons, masks and culling split fixed states', () => {
  const b = blendStates.straight
  const list = [
    request,
    change({ blend: { color: b.color, alpha: b.color } }),
    change({ blend: blendStates.premultiplied }),
    change({ depthTest: false }),
    change({ depthTest: 'greater' }),
    change({ side: 'back' }),
    change({ depthWrite: true }),
    change({ depthBias: { units: 1, factor: 0 } }),
    change({ colorWrite: false }),
  ]
  assert.deepEqual(totals(list), [1, list.length])
  assert.deepEqual(
    totals([
      request,
      change({
        blend: {
          alpha: { ...b.alpha },
          color: { dstFactor: b.color.dstFactor, srcFactor: b.color.srcFactor, operation: b.color.operation },
        },
      }),
    ]),
    [1, 1],
  )
})
test('shader family, static features, topology, binding layout and clocks are distinct', () => {
  const bind = amount => ({ ...request, bindings: { amount } })
  const list = [
    request,
    { ...request, spec: { ...spec, family: 'Other' } },
    { ...request, spec: { ...spec, variant: 'Other' } },
    { ...request, output: 'mesh' },
    { ...request, output: 'pool' },
    bind(1),
    bind({ param: 'p' }),
    bind({ particle: 'phase' }),
    bind({
      curve: [
        [0, 0],
        [1, 1],
      ],
    }),
    bind({
      curve: [
        [0, 0],
        [1, 1],
      ],
      sample: 'stepStart',
    }),
  ]
  assert.deepEqual(totals(list), [list.length, list.length])
  assert.deepEqual(totals([bind({ param: 'p' }), bind({ particle: 'age' }), bind({ param: 'q' })]), [1, 1])
  assert.throws(() => totals([bind(1), { ...request, output: 'trail' }]), { pointer: '/uses/1/output' })
  assert.throws(() => totals([{ ...request, bindings: { 'bad/name': 1 } }]), {
    pointer: '/uses/0/bindings/bad~1name',
  })
})
test('offline plans and live budgets include the resolved child library exactly once', async () => {
  const { resources } = await import('../fixtures/samples/resources.mjs')
  const { readFileSync } = await import('node:fs')
  const docs = ['impact', 'duet'].map(file =>
    JSON.parse(readFileSync(new URL('../fixtures/samples/sword/' + file + '.vfx.json', import.meta.url))),
  )
  const lib = compileLibrary(docs, resources)
  const report = planMaterialVariants([lib.get('pairedSwords')])
  assert.deepEqual(report, planMaterialVariants([...lib.values()]))
  assert.ok(report.uses > 1 && report.materials > 0 && report.pipelines >= report.shaders)
  assert.throws(() => planMaterialVariants([...lib.values()], { shaders: report.shaders - 1 }), {
    pointer: '/variantBudget/shaders',
  })
  assert.throws(() => inspectMaterialVariants([], { shaders: NaN }), { pointer: '/variantBudget/shaders' })
  assert.throws(() => inspectMaterialVariants([], { draws: 2 }), { pointer: '/variantBudget/draws' })
})
test('an over-budget library fails before any material factory runs', () => {
  let creations = 0
  const assets = createProgramResources([
    {
      ...program(),
      create() {
        creations++
        throw Error('unexpected GPU allocation')
      },
    },
  ])
  try {
    const docs = [definition(1, probe(), { flat: { material: spec.id, shape: { kind: 'sprite' } } })]
    const effects = [...compileLibrary(docs, assets.resources).values()]
    assert.equal(planMaterialVariants(effects).pipelines, 2)
    assert.throws(() => createRenderer(assets, effects, { variantBudget: { pipelines: 1 } }), {
      pointer: '/variantBudget/pipelines',
    })
    assert.equal(creations, 0)
  } finally {
    assets.dispose()
  }
})
test('pool constants, live play parameters and per-particle storage require different interfaces', () => {
  const bind = amount => ({ ...request, output: 'pool', bindings: { amount } })
  assert.deepEqual(
    totals([
      bind(1),
      bind(0.75),
      bind({ param: 'level' }),
      bind({ param: 'mix' }),
      bind({ particle: 'age' }),
    ]),
    [3, 3],
  )
  const curve = bind({
    curve: [
      [0, 0.25],
      [1, 1],
    ],
  })
  const range = max => ({
    ...curve,
    spec: { ...spec, parameters: { ...spec.parameters, amount: { ...spec.parameters.amount, max } } },
  })
  assert.deepEqual(totals([curve, range(4)]), [1, 1])
  assert.deepEqual(totals([curve, range(undefined)]), [2, 2])
})
test('raw mesh streams and packed pool lanes participate in the shader interface', () => {
  const mesh = streams => ({
    spec: { ...spec, requirements: { ...spec.requirements, outputs: ['mesh'], streams } },
    output: 'mesh',
  })
  const pos = { attribute: 'position', stage: 'fragment', type: 'vec3' }
  const uv = { attribute: 'uv1', stage: 'vertex', type: 'vec4' }
  assert.deepEqual(totals([mesh([pos, uv]), mesh([uv, pos])]), [1, 1])
  assert.deepEqual(
    totals([mesh([pos, uv]), mesh([pos, { ...uv, type: 'vec2' }]), mesh([pos, { ...uv, stage: 'both' }])]),
    [3, 3],
  )
  const packed = components => ({
    spec: {
      ...spec,
      parameters: { group: { ...spec.parameters.amount, type: 'vec4', default: [0, 0, 0, 0] } },
    },
    output: 'pool',
    bindings: { group: { components } },
  })
  const a = { param: 'a' },
    b = { param: 'b' },
    particle = { particle: 'age' }
  assert.deepEqual(
    totals([
      packed([a, 0, 0, 0]),
      packed([b, 0.5, 0, 0]),
      packed([0, a, 0, 0]),
      packed([a, particle, 0, 0]),
      packed([b, 0, particle, 0]),
      packed([particle, 0, 0, 0]),
    ]),
    [4, 4],
  )
})
test('residency affects the pipeline budget even for two uses of the same material', () => {
  const assets = createProgramResources([program()])
  try {
    const a = definition(1, probe()),
      b = { ...a, id: 'Second' }
    const effects = [...compileLibrary([a, b], assets.resources).values()]
    assert.equal(planMaterialVariants(effects).pipelines, 1)
    for (const decision of [{ path: 'pool' }, { path: 'compute', pool: { path: 'pool' } }]) {
      const plans = new Map([[effects[0], { unit: decision }]])
      const report = planMaterialVariants(effects, undefined, plans)
      assert.deepEqual(report.groups.map(g => g.output).sort(), ['pool', 'sprite'])
      assert.throws(() => planMaterialVariants(effects, { pipelines: 1 }, plans), {
        pointer: '/variantBudget/pipelines',
      })
    }
  } finally {
    assets.dispose()
  }
})

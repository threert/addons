import test from 'node:test'
import assert from 'node:assert/strict'
import { capturePolicy } from '../../src/execution/pool.ts'
import {
  compileLibrary,
  blendStates,
  materialRenderState,
  compileEffect,
  planLibraryExecution,
  planMaterialVariants,
} from '../../src/index.ts'
import { particle } from '../execution/fixture.ts'
import { spec } from '../spec.ts'
import { reservedPoolBytes } from '../../src/execution/weapon-ribbons.ts'
const standard = {
  ...spec('frost'),
  render: materialRenderState({ blend: blendStates.additive, coverage: 'alpha', depthWrite: false }),
}
const mat = { materials: new Map([['frost', standard]]), meshes: new Set() }
const options = { capabilities: { webgpu: true, compute: true }, maxPlays: 1 }
function doc(counts, id = 'Glint') {
  const layers = {},
    timeline = {}
  for (const [key, count] of Object.entries(counts)) {
    layers[key] = {
      type: 'emitter',
      settings: particle(),
      ...(key.startsWith('fixed') && { simulation: { behaviors: [{ kind: 'drag', rate: 0.2 }] } }),
    }
    for (const [i, n] of [count].flat().entries())
      timeline[key + i] = { kind: 'burst', layer: key, count: n, start: 0.1 * i }
  }
  return { id, finish: 'manual', layers, timeline }
}
function run(input, budget, pool = {}, extra = {}) {
  const list = Array.isArray(input) ? input : [compileEffect(input, mat)]
  const { pools } = planLibraryExecution(list, {
    ...options,
    ...extra,
    pool: { mode: 'auto', ...pool },
    variantBudget: budget,
  })
  const variants = planMaterialVariants(list, budget, pools)
  return { pools, variants, rows: pools.get(list[0]), bytes: reservedPoolBytes(pools) }
}

const selected = r =>
  Object.keys(r.rows)
    .filter(k => r.rows[k].path === 'stateless')
    .sort()

test('shared shader and fixed state cost only one logical pipeline, even with a late owner', () => {
  for (const input of [
    { fixed: 2, third: 7, a: 4, b: 4 },
    { b: 4, a: 4, third: 7, fixed: 2 },
  ]) {
    const data = doc(input)
    const before = structuredClone(data)
    const full = run(data)
    assert.equal(full.variants.pipelines, 3)
    const tight = run(data, { pipelines: 2 })
    assert.deepEqual(selected(tight), ['a', 'b'])
    assert.equal(tight.variants.groups.find(g => g.output === 'stateless').uses, 2)
    const { third, fixed } = tight.rows
    assert(Object.isFrozen(third) && Object.isFrozen(third.statelessIssue))
    assert.equal(third.path, 'pool')
    assert.equal(third.statelessIssue.pointer, '/variantBudget/pipelines')
    assert.match(third.statelessIssue.reason, /requested 3 pipelines, budget is 2/)
    assert.equal(fixed.statelessIssue.pointer, '/layers/fixed/simulation/behaviors')
    assert.deepEqual(selected(run(data, { pipelines: 1 })), [])
    assert.deepEqual(data, before)
  }
  // One large launch avoids more workgroups than two small ones combined.
  const high = run(doc({ fixed: 2, third: 4096, a: 4, b: 4 }), { pipelines: 2 })
  assert.deepEqual(selected(high), ['third'])
  assert(Object.values(high.rows).every(r => r.path !== 'standard'))
})

test('charge every view and burst width, preserve shader and family limits and select atomically', () => {
  const d = doc({ fixed: 2, multi: [7, 9], single: 4 })
  d.layers.multi.settings.outputs = { halo: { shape: { kind: 'sprite' }, material: 'frost' } }
  const all = run(d)
  assert.equal(all.variants.pipelines, 4)
  assert.equal(all.variants.costs.transparentUses, 6)
  const narrow = run(d, { transparentUses: 4, pipelines: 3 })
  assert.deepEqual(selected(narrow), ['single'])
  assert.equal(narrow.rows.multi.pointer, '/variantBudget/pipelines')
  assert.equal(run(d, { transparentUses: 5 }).rows.multi.pointer, '/variantBudget/transparentUses')
  assert.equal(narrow.variants.costs.transparentUses, 4)
  assert.equal(narrow.variants.costs.transparentInstances, 38)
  for (const key of ['shaders', 'pipelines', 'shadersPerFamily', 'pipelinesPerFamily']) {
    const mixed = run(d, { [key]: 3 })
    assert.deepEqual(selected(mixed), ['multi'])
    assert.equal(mixed.rows.single.pointer, '/variantBudget/' + key)
    assert.equal(mixed.rows.multi.stateless.length, 2)
    assert.equal(mixed.variants.pipelines, 3)
  }
  for (const [key, n] of [
    ['shaders', 0],
    ['materials', 0],
    ['transparentUses', 3],
    ['transparentInstances', 37],
  ])
    assert.throws(() => run(d, { [key]: n }), { pointer: '/variantBudget/' + key })
})

test('byte and pipeline caps are enforced together, without moving GPU owners to the host', () => {
  const d = doc({ a: 4, b: 4, c: 130, fixed: 1 }),
    budget = { pipelines: 2 }
  const ample = run(d, budget)
  assert.deepEqual(selected(ample), ['a', 'b'])
  const exact = run(d, budget, { maxBytes: 4096 })
  assert.deepEqual(selected(exact), ['c'])
  assert.equal(exact.bytes, 4096)
  assert.throws(() => run(d, budget, { maxBytes: 4095 }), { pointer: '/variantBudget/pipelines' })
  for (const mode of ['auto', 'required']) {
    assert.throws(() => run(d, budget, { mode, stateless: true }), { pointer: '/variantBudget/pipelines' })
    assert.equal(selected(run(d, budget, { mode, stateless: false })).length, 0)
  }
})

test('shared child slots carry weight, compiled identity disambiguates duplicate effect names', () => {
  const child = doc({ pulse: 2 }, 'Child')
  const parent = {
    id: 'Parent',
    parts: { left: { effect: 'Child' }, right: { effect: 'Child', origin: [1, 2, 0] } },
  }
  const source = compileLibrary([child, parent, doc({ fixed: 1, late: 20 }, 'Other')], mat)
  const roots = [...source.values()]
  const lease = planLibraryExecution(roots, {
    ...options,
    pool: { mode: 'auto' },
    variantBudget: { pipelines: 2 },
  })
  const shared = lease.pools.get(source.get('Child')).pulse
  assert.equal(shared.path, 'stateless')
  assert.equal(shared.slots, 2)
  assert.equal(lease.pools.get(source.get('Other')).late.path, 'pool')
  for (const key of ['left/pulse', 'right/pulse'])
    assert.equal(lease.roots.get(source.get('Parent'))[key].pool, shared)
  assert.deepEqual(
    planMaterialVariants(roots, undefined, lease.pools),
    planMaterialVariants(roots, undefined, lease.roots),
  )

  const fixed = compileEffect(doc({ fixed: 2 }, 'Keeper'), mat)
  const a = compileEffect(doc({ a: 4 }), mat),
    b = compileEffect(doc({ a: 4096 }), mat)
  for (const list of [
    [fixed, a, b],
    [b, fixed, a],
    [a, b, a, fixed],
  ]) {
    const capped = run(list, { pipelines: 2 })
    assert.equal(capped.pools.get(b).a.path, 'stateless')
    assert.equal(capped.pools.get(a).a.path, 'pool')
    assert.equal(capped.variants.uses, 3)
  }
})

test('a hard cap can keep an ordinary cost winner on the GPU, never force a protected host draw', () => {
  const d = doc({ a: 4, b: 4, c: 7, fixed: 2 }),
    device = { maxPlays: 8 }
  const pool = { concurrency: { expectedPlays: 8 } }
  const preferred = run(d, undefined, pool, device)
  assert.equal(preferred.rows.a.path, 'standard')
  assert.equal(preferred.rows.fixed.path, 'pool')
  const fitted = run(d, { pipelines: 1 }, pool, device)
  assert.equal(fitted.variants.pipelines, 1)
  assert(Object.values(fitted.rows).every(r => r.path === 'pool'))
  assert.equal(fitted.rows.a.pointer, '/variantBudget/pipelines')
  for (const { path, concurrency: c } of Object.values(fitted.rows)) {
    assert.equal(c.score, c.estimates.find(e => e.path === path).score)
    assert(Object.isFrozen(c) && Object.isFrozen(c.estimates))
  }
  const batched = run(d, { pipelines: 2 }, { ...pool, batching: true }, device)
  assert.deepEqual(selected(batched), ['a', 'b'])
  for (const row of Object.values(batched.rows)) {
    assert.equal(row.batchSlots, row.path === 'stateless' ? 8 : undefined)
    assert.notEqual(row.path, 'standard')
  }
  const ordinary = run(d, { pipelines: 2 }, {}, device)
  assert.deepEqual(selected(ordinary), selected(batched))
  assert.notDeepEqual(
    ordinary.variants.groups.map(g => g.shaderKey),
    batched.variants.groups.map(g => g.shaderKey),
  )
  for (const batching of [undefined, 0, 1, {}, null, 'yes'])
    assert.throws(() => capturePolicy({ mode: 'auto', batching }), { pointer: '/pool/batching' })
  assert.throws(() => run(d, undefined, pool, { maxPlays: 7 }), {
    pointer: '/pool/concurrency/expectedPlays',
  })
})

test('mandatory analytic-only owners survive a variant cap and never pay with host emulation', () => {
  const d = doc({ fixed: 1, solo: 4, flexible: 5 })
  d.layers.solo.inputs = {
    gain: {
      linear: [
        [0, 0],
        [1, 1],
      ],
    },
  }
  const result = run(d, { pipelines: 2 })
  assert.deepEqual(selected(result), ['solo'])
  assert.equal(result.rows.flexible.path, 'pool')
  assert.throws(() => run(d, { pipelines: 1 }), { pointer: '/variantBudget/pipelines' })
})

test('a common shader can have two distinct render states with independent budget limits', () => {
  const alternate = { ...standard, id: 'rim', render: { ...standard.render, side: 'double' } }
  const m = { ...mat, materials: new Map([...mat.materials, ['rim', alternate]]) }
  const source = doc({ fixed: 2, double: 4, single: 6 })
  for (const key of ['fixed', 'double'])
    source.layers[key].settings.outputs = { rim: { shape: { kind: 'sprite' }, material: 'rim' } }
  const p = compileEffect(source, m)
  const full = run([p])
  assert.equal(full.variants.pipelines, 5)
  assert.equal(full.variants.shaders, 3)
  const limited = run([p], { shaders: 2, pipelines: 3, materials: 2 })
  assert.deepEqual(selected(limited), ['single'])
  assert.equal(limited.variants.pipelines, 3)
  assert.equal(limited.variants.shaders, 2)
  assert.throws(() => run([p], { materials: 1 }), { pointer: '/variantBudget/materials' })
  assert.throws(() => run([p], { pipelines: 1 }), { pointer: '/variantBudget/pipelines' })
})

test('all caps match exhaustive evaluation of shared pipelines, mixed widths and independent steady costs', () => {
  const p = compileEffect(doc({ fixed: 1, a: 2, b: 2, c: [2, 5], d: [5, 7], e: 8, f: 400 }), mat)
  const direct = run([p]),
    base = run([p], undefined, { stateless: false })
  const keys = selected(direct)
  const tables = []
  function work(rows) {
    return Object.values(rows).reduce(
      (n, r) => n + (r.path === 'pool' ? r.slots * (2 * r.workgroups + 2 + r.outputWorkgroups) : 0),
      0,
    )
  }
  for (let mask = 0; mask < 2 ** keys.length; mask++) {
    const rows = { ...base.rows }
    for (const [i, name] of keys.entries()) if (mask & (1 << i)) rows[name] = direct.rows[name]
    const pools = new Map([[p, rows]]),
      report = planMaterialVariants([p], undefined, pools)
    tables.push({
      work: work(rows),
      bytes: reservedPoolBytes(pools),
      pipelines: report.pipelines,
      transparentUses: report.costs.transparentUses,
    })
  }
  for (let pipelines = 1; pipelines <= direct.variants.pipelines; pipelines++) {
    for (const transparentUses of [7, 8, 9])
      for (const maxBytes of [10000, base.bytes]) {
        const legal = tables.filter(
          t => t.pipelines <= pipelines && t.transparentUses <= transparentUses && t.bytes <= maxBytes,
        )
        const fit = () => run([p], { pipelines, transparentUses }, { maxBytes })
        if (!legal.length) {
          assert.throws(fit, { pointer: /^\/variantBudget\// })
          continue
        }
        const best = fit()
        assert.equal(work(best.rows), Math.min(...legal.map(t => t.work)))
        assert(best.bytes <= maxBytes)
        assert(Object.values(best.rows).every(r => r.path !== 'standard'))
      }
  }
})

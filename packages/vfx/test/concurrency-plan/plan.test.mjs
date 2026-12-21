import assert from 'node:assert/strict'
import test from 'node:test'
import { explainEffect } from '../../src/diagnostics/explain.ts'
import { reservedPoolBytes } from '../../src/execution/weapon-ribbons.ts'
import { maxCommands } from '../../src/execution/segments.ts'
import { compileEffect, compileLibrary } from '../../src/compiler.ts'
import { blendStates, materialRenderState, planMaterialVariants } from '../../src/index.ts'
import { planExecution, planLibraryExecution } from '../../src/execution/index.ts'
import { capturePolicy } from '../../src/execution/pool.ts'
import { particle } from '../execution/fixture.ts'
import { spec } from '../spec.ts'
import { stages } from '../stages/fixture.ts'
import { strips } from '../pool-trails/effect.ts'
const mat = (name, queue, blend = blendStates.additive) => ({
  ...spec(name),
  render: materialRenderState({
    coverage: 'alpha',
    queue,
    depthWrite: false,
    blend,
  }),
})
const resources = {
  materials: new Map([
    ['frost', mat('frost', 3100)],
    ['mask', mat('mask', 3000, blendStates.premultiplied)],
    ['rim', mat('rim', 3000)],
  ]),
  meshes: new Set(),
}
function definition(count = 1, every = 0) {
  const settings = particle()
  settings.startSize = 0.3
  settings.motion.speed = [0.2, 1]
  return {
    id: 'Volley',
    layers: { spark: { type: 'emitter', settings } },
    timeline: {
      hit: { kind: 'burst', layer: 'spark', count, ...(every && { every, start: every }) },
    },
  }
}
function schedule(rate = 300) {
  const d = definition(1, 1 / rate)
  d.layers.spark.settings.lifetime = [0.2, 0.45]
  d.layers.spark.settings.motion.velocity = {
    linear: [0, 1, 0],
    orbital: [0, 0.1, 0],
    center: [0, 0, 0],
    radial: 0.1,
    multiplier: 1,
  }
  return d
}
const run = (doc, expectedPlays = 32, pool = {}, options = {}) =>
  planExecution(compileEffect(doc, resources), {
    capabilities: { compute: true },
    maxPlays: 32,
    ...options,
    pool: { mode: 'auto', concurrency: { expectedPlays }, ...pool },
  }).spark.pool
const direct = (plan, path) => plan.concurrency.estimates.find(e => e.path === path)

const rejected = pointer => ({ pointer: '/pool/concurrency' + pointer })
test('concurrency is explicit, bounded by prepared plays and frozen independently of caller options', () => {
  const base = { mode: 'auto' }
  const policy = { expectedPlays: 4, frameHz: 90, weights: { draw: 0.125, submit: 0 } }
  const frozen = capturePolicy({ ...base, concurrency: policy })
  policy.expectedPlays = 31
  policy.weights.draw = 999
  assert.deepEqual(frozen.concurrency, { expectedPlays: 4, frameHz: 90, weights: { draw: 0.125, submit: 0 } })
  assert(Object.isFrozen(frozen.concurrency) && Object.isFrozen(frozen.concurrency.weights))
  assert.deepEqual(capturePolicy(base), base)
  const p = compileEffect(definition(2), resources)
  const free = planExecution(p, { pool: base, capabilities: { compute: true }, maxPlays: 32 }).spark.pool
  assert.equal(free.path, 'stateless')
  assert(!('concurrency' in free))
  for (const [value, pointer] of [
    [null, ''],
    [false, ''],
    [{}, '/expectedPlays'],
    [{ expectedPlays: 1, bad: 1 }, '/bad'],
    [{ expectedPlays: 1, weights: [] }, '/weights'],
    [{ expectedPlays: 1, weights: { draw: 1, 'bad/name': 2 } }, '/weights/bad~1name'],
    [{ expectedPlays: 1, weights: { draw: 0, dispatch: 0, submit: 0, uploadKiB: 0 } }, '/weights'],
  ])
    assert.throws(() => capturePolicy({ ...base, concurrency: value }), rejected(pointer))
  for (const value of [0, -1, NaN, Infinity, 0.5, null, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => capturePolicy({ ...base, concurrency: { expectedPlays: value } }),
      rejected('/expectedPlays'),
    )
    assert.throws(
      () => capturePolicy({ ...base, concurrency: { expectedPlays: 2, frameHz: value } }),
      rejected('/frameHz'),
    )
  }
  for (const value of [-1, NaN, Infinity, null, '1'])
    for (const field of ['draw', 'submit', 'dispatch', 'uploadKiB'])
      assert.throws(
        () => capturePolicy({ ...base, concurrency: { expectedPlays: 2, weights: { [field]: value } } }),
        rejected('/weights/' + field),
      )
  assert.throws(() => run(definition(), 33), rejected('/expectedPlays'))
})

test('same tiny launch keeps one analytic draw then switches above a concurrency threshold', () => {
  const doc = definition(4),
    copy = structuredClone(doc)
  const one = run(doc, 1),
    many = run(doc),
    merged = run(doc, 32, { batching: true })
  assert.deepEqual([one.path, many.path, merged.path], ['stateless', 'standard', 'stateless'])
  assert.equal(many.pointer, '/pool/concurrency')
  assert.equal(direct(many, 'standard').draws, 1)
  assert.equal(direct(many, 'standard').uploadBytes, 4 * 32 * 96)
  assert.equal(direct(many, 'stateless').draws, 32)
  assert.equal(direct(merged, 'stateless').draws, 1)
  assert.equal(direct(merged, 'stateless').uploadBytes, direct(many, 'stateless').uploadBytes + 16 * 32)
  assert.equal(direct(one, 'pool').submissions, 2)
  for (const plan of [one, many, merged]) {
    const { estimates, weights, score } = plan.concurrency
    assert.equal(score, estimates[0].score)
    assert.equal(plan.path, estimates[0].path)
    assert.deepEqual(
      estimates,
      [...estimates].sort((a, b) => a.score - b.score),
    )
    for (const e of estimates) {
      assert.equal(
        e.score,
        e.draws * weights.draw +
          e.submissions * weights.submit +
          e.dispatches * weights.dispatch +
          (e.uploadBytes * weights.uploadKiB) / 1024,
      )
      assert(Object.isFrozen(e))
    }
    assert(Object.isFrozen(estimates) && Object.isFrozen(weights) && Object.isFrozen(plan.concurrency))
  }
  assert.deepEqual(doc, copy)
  assert.deepEqual(run(doc).concurrency, many.concurrency)
})

test('upload pressure, high-frequency launches and disabled segment batching affect distinct counters', () => {
  const doc = schedule()
  const one = run(doc, 1),
    many = run(doc)
  assert.equal(one.path, 'pool')
  assert.equal(many.path, 'standard')
  const kept = run(doc, 32, { concurrency: { expectedPlays: 32, weights: { uploadKiB: 4 } } })
  assert.equal(kept.path, 'pool')
  assert(direct(many, 'standard').uploadBytes > direct(many, 'pool').uploadBytes * 5)
  assert.equal(direct(many, 'pool').submissions, 1)
  const isolated = run(doc, 32, {}, { batchSubmissions: false })
  assert(direct(isolated, 'pool').submissions > 32 * 5)
  assert.equal(direct(isolated, 'pool').dispatches, direct(many, 'pool').dispatches)
  const fast = run(doc, 32, { concurrency: { expectedPlays: 32, frameHz: 120 } })
  assert(direct(fast, 'pool').dispatches < direct(many, 'pool').dispatches)
  assert(direct(fast, 'pool').uploadBytes < direct(many, 'pool').uploadBytes)
  assert.equal(direct(fast, 'standard').uploadBytes, direct(many, 'standard').uploadBytes)
  const crowded = run(doc, 128, {}, { maxPlays: 128 })
  assert(direct(crowded, 'pool').submissions >= Math.ceil((128 * 7) / maxCommands))
  const short = schedule()
  short.layers.spark.settings.lifetime = 0.01
  assert(direct(run(short), 'pool').submissions > 1)
})

test('shared birth times use one boundary and a stage sibling disables slot packing', () => {
  const d = schedule()
  const before = direct(run(d), 'pool')
  d.timeline.twin = { ...d.timeline.hit }
  const together = run(d)
  assert.equal(together.concurrency.peakSegments, 7)
  assert.equal(direct(together, 'pool').dispatches, before.dispatches)
  assert(direct(together, 'pool').uploadBytes > before.uploadBytes)
  d.layers.control = { type: 'emitter', settings: particle(), simulation: { stages } }
  d.timeline.init = { kind: 'burst', layer: 'control', count: 1 }
  const separate = direct(run(d), 'pool')
  assert(separate.submissions > 32)
  assert.equal(separate.submissions, direct(run(d, 32, {}, { batchSubmissions: false }), 'pool').submissions)
})

test('availability, ordering, required mode and explicit stateless settings take precedence over scoring', () => {
  const doc = definition()
  const protectedPlans = [
    run(doc, 32, { mode: 'required' }),
    run(doc, 32, { stateless: true }),
    run(doc, 32, {}, { particleMotion: true }),
    run(doc, 32, {}, { mode: 'compute' }),
    run(doc, 32, {}, { maxParticles: 31 }),
    run(doc, 32, {}, { capabilities: { compute: true, maxVertexAttributes: 6 } }),
    run(doc, 32, {}, { capabilities: { compute: true, maxBufferSize: 2048 } }),
  ]
  const ordered = definition()
  ordered.layers.spark.settings.output.sort = { by: 'depth' }
  protectedPlans.push(run(ordered))
  const attached = definition()
  attached.signals = { launch: {} }
  attached.timeline.hit.on = 'launch'
  protectedPlans.push(run(attached))
  const state = definition()
  state.data = { emitters: { spark: { attributes: { heat: { type: 'float', init: 0.5 } } } } }
  protectedPlans.push(run(state))
  const alpha = definition()
  alpha.layers.spark.settings.output.material = 'mask'
  protectedPlans.push(run(alpha))
  const explicit = run(doc, 32, { stateless: true })
  assert.equal(explicit.path, 'stateless')
  assert.equal(protectedPlans[0].path, 'pool')
  for (const plan of protectedPlans) {
    assert.notEqual(plan.path, 'standard', plan.reason)
    assert.equal(direct(plan, 'standard'), undefined)
    assert.ok(plan.concurrency.standardIssue)
  }
  const host = run(doc, 32, {}, { mode: 'cpu' })
  assert.equal(host.path, 'standard')
  assert.equal(host.pointer, '/mode')
  assert.equal(host.concurrency, undefined)
})

test('the complete library protects a noncommutative queue even through an independently compiled peer', () => {
  const a = definition(),
    b = definition()
  a.layers.spark.settings.output.material = 'rim'
  b.layers.spark.settings.output.material = 'mask'
  b.id = 'Mask'
  assert.equal(run(a).path, 'standard')
  const library = compileLibrary([a, b], resources)
  const options = {
    maxPlays: 32,
    pool: { mode: 'auto', concurrency: { expectedPlays: 32 } },
    capabilities: { compute: true },
  }
  for (const roots of [[...library.values()], [...library.values()].reverse()]) {
    const planned = planLibraryExecution(roots, options)
    for (const p of roots) {
      const entry = planned.pools.get(p).spark
      assert.equal(entry.path, 'stateless')
      assert.equal(direct(entry, 'standard'), undefined)
    }
  }
})

test('events, stage dispatch and per-particle strips keep their device owners', () => {
  const event = definition()
  event.signals = { born: { point: 'point3', normal: 'direction3' } }
  event.layers.spark.simulation = { onBirth: 'born' }
  event.layers.child = { type: 'emitter', settings: particle(), inputs: { position: { event: 'point' } } }
  event.timeline.listen = { kind: 'burst', layer: 'child', count: 2, on: 'born' }
  const inputs = {
    maxPlays: 32,
    pool: { mode: 'auto', eventCapacity: 16, concurrency: { expectedPlays: 32 } },
    capabilities: { compute: true },
  }
  const plans = planExecution(compileEffect(event, resources), inputs)
  assert.equal(plans.spark.pool.eventCapacity, 16)
  assert.equal(plans.child.pool.routes, 1)
  const custom = definition()
  custom.layers.spark.simulation = { stages }
  const staged = run(custom)
  assert(staged.stageWorkgroups > 0)
  const trails = definition()
  trails.layers.spark.settings.output.shape = structuredClone(strips().top)
  const trail = run(trails)
  assert(trail.outputs.main.trails > 0)
  for (const owner of [plans.spark.pool, plans.child.pool, staged, trail]) {
    assert.equal(owner.path, 'pool')
    assert(!direct(owner, 'standard'))
  }
})

test('byte exhaustion reports the selected path score or omits an unavailable ordinary estimate', () => {
  const policy = {
    maxBytes: 1,
    stateless: false,
    concurrency: { expectedPlays: 32, weights: { uploadKiB: 10000 } },
  }
  const doc = schedule()
  const fallback = run(doc, 32, policy)
  assert.equal(fallback.path, 'standard')
  assert.equal(fallback.pointer, '/pool/maxBytes')
  assert.equal(fallback.concurrency.estimates[0].path, 'pool')
  assert.equal(fallback.concurrency.score, direct(fallback, 'standard').score)
  assert.equal(fallback.concurrency.reason, fallback.reason)
  assert(Object.isFrozen(fallback.concurrency))
  doc.layers.spark.settings.output.material = 'mask'
  const protectedPlan = run(doc, 32, policy)
  assert.equal(protectedPlan.path, 'standard')
  assert.equal(protectedPlan.pointer, '/pool/maxBytes')
  assert.equal(protectedPlan.concurrency, undefined)
})

test('an unchanged score retains the original feature-first path', () => {
  const cfg = {
    concurrency: { expectedPlays: 1, weights: { draw: 1, submit: 0, dispatch: 0, uploadKiB: 0 } },
  }
  const a = run(definition(), 1, cfg)
  assert.equal(a.path, 'stateless')
  assert.deepEqual(
    a.concurrency.estimates.map(item => item.score),
    [1, 1, 1],
  )
  assert.equal(run(schedule(), 1, cfg).path, 'pool')
})

test('an independently enabled launch width adds a draw and still shares the CPU instance stream', () => {
  const doc = definition(2)
  doc.timeline.extra = { kind: 'burst', layer: 'spark', count: 5, start: 0.13 }
  const decision = run(doc, 32, { batching: true })
  assert.equal(direct(decision, 'stateless').draws, 2)
  assert.equal(direct(run(doc, 32, { batching: false }), 'stateless').draws, 64)
  assert.equal(direct(decision, 'standard').draws, 1)
  assert.equal(direct(decision, 'standard').uploadBytes, 32 * 7 * 96)
})

test('child placement multiplicity affects scoring, storage budgets only include actual GPU paths', () => {
  const child = definition(2)
  const parent = { id: 'Dual', parts: { a: { effect: child.id }, b: { effect: child.id, start: 0.05 } } }
  const library = compileLibrary([parent, child], resources)
  const roots = [library.get('Dual')]
  const options = {
    maxPlays: 16,
    pool: { mode: 'auto', concurrency: { expectedPlays: 8 } },
    capabilities: { compute: true },
  }
  const planned = planLibraryExecution(roots, options)
  const row = planned.pools.get(library.get('Volley')).spark
  assert.equal(row.slots, 32)
  assert.equal(row.concurrency.instances, 16)
  assert.equal(row.path, 'standard')
  assert.equal(reservedPoolBytes(planned.pools), 0)
  assert.equal(planned.roots.get(roots[0])['a/spark'].pool, row)
  assert.equal(planned.roots.get(roots[0])['b/spark'].pool, row)
  const limited = planLibraryExecution(roots, { ...options, maxParticles: 31 })
  const guarded = limited.pools.get(library.get('Volley')).spark
  assert.equal(guarded.path, 'stateless')
  assert.equal(reservedPoolBytes(limited.pools), guarded.storageBytes)
})

test('joint pipeline and transparent-use limits select a minimum-score legal routing', () => {
  const doc = definition(2)
  doc.layers.spark.simulation = { behaviors: [{ kind: 'drag', rate: 0.2 }] }
  const others = { a: [2], b: [3, 4], c: [40], d: [4], e: [250], f: [350] }
  for (const [key, counts] of Object.entries(others)) {
    doc.layers[key] = { type: 'emitter', settings: particle() }
    for (const [i, count] of counts.entries())
      doc.timeline[key + i] = { kind: 'burst', layer: key, count, start: i * 0.13 }
  }
  const program = compileEffect(doc, resources)
  for (const batching of [false, true])
    for (const uploadKiB of [1, 10]) {
      const options = { maxPlays: 8, capabilities: { compute: true } }
      const concurrency = { expectedPlays: 8, weights: { uploadKiB } }
      const plan = (extra = {}, variantBudget) =>
        planLibraryExecution([program], {
          ...options,
          pool: { mode: 'auto', batching, ...extra },
          variantBudget,
        }).pools.get(program)
      const initial = plan({ concurrency }),
        analytic = plan(),
        resident = plan({ stateless: false })
      const keys = Object.keys(initial),
        tables = []
      function enumerate(i, rows, score) {
        if (i === keys.length) {
          const report = planMaterialVariants([program], undefined, new Map([[program, rows]]))
          tables.push({ score, pipelines: report.pipelines, transparentUses: report.costs.transparentUses })
          return
        }
        const key = keys[i],
          preferred = initial[key]
        for (const { path, score: cost } of preferred.concurrency.estimates) {
          // Budget fitting can keep an ordinary preference on the GPU, never force a host migration.
          if (path === 'standard' && preferred.path !== 'standard') continue
          const candidate = path === 'pool' ? resident[key] : path === 'stateless' ? analytic[key] : preferred
          assert.equal(candidate.path, path)
          enumerate(i + 1, { ...rows, [key]: candidate }, score + cost)
        }
      }
      enumerate(0, {}, 0)
      for (let pipelines = 1; pipelines <= 7; pipelines++)
        for (const transparentUses of [7, 8]) {
          const legal = tables.filter(t => t.pipelines <= pipelines && t.transparentUses <= transparentUses)
          const fit = () => plan({ concurrency }, { pipelines, transparentUses })
          if (!legal.length) {
            assert.throws(fit, { pointer: /^\/variantBudget\// })
            continue
          }
          const actual = Object.values(fit()).reduce((n, row) => n + row.concurrency.score, 0)
          assert(Math.abs(actual - Math.min(...legal.map(t => t.score))) < 1e-6)
        }
    }
})

test('offline reports reproduce the chosen path without advertising a device failure', () => {
  const p = compileEffect(definition(), resources)
  const config = {
    maxPlays: 32,
    pool: { mode: 'auto', concurrency: { expectedPlays: 32 } },
    capabilities: { compute: true },
  }
  const planned = planExecution(p, config).spark
  const report = explainEffect(p, config)
  assert.equal(report.ok, true)
  assert.equal(planned.pool.path, 'standard')
  assert(!report.issues.some(issue => issue.code === 'pool-fallback'))
  assert.deepEqual(
    JSON.parse(JSON.stringify(report.effects[0].layers[0].pool.concurrency)),
    JSON.parse(JSON.stringify(planned.pool.concurrency)),
  )
})

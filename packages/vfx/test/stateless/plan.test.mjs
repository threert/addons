import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileEffect } from '../../src/compiler.ts'
import { VfxPlayer } from '../../src/player.ts'
import { planStateless } from '../../src/stateless/index.ts'
import { ParameterCollection } from '../../src/collection.generated.ts'
import { validateGlobals } from '../../src/parameters.ts'
import { captureTriggers, clock, refreshTriggers, visitBursts } from '../../src/stateless/clock.ts'
import { particle } from '../execution/fixture.ts'
import { spec } from '../spec.ts'

function source() {
  const settings = particle()
  settings.lifetime = [0.15, 0.25]
  settings.output.bindings = { gain: { param: 'pulse' } }
  settings.outputs = { halo: { shape: { kind: 'stretched', length: 2, speed: 0.25 }, material: 'frost' } }
  return {
    id: 'Field',
    duration: 2,
    params: { pulse: { type: 'float', unit: 'ratio', range: [0, 1], default: 0.5, read: 'live' } },
    layers: { spark: { type: 'emitter', settings } },
    timeline: {
      wave: { kind: 'burst', layer: 'spark', count: 8, start: 0.012345, every: 0.1, duration: 0.61 },
      pop: { kind: 'burst', layer: 'spark', count: 8, start: 0.25 },
      ping: { kind: 'burst', layer: 'spark', count: 4, start: 0.5 },
    },
  }
}
const compile = doc =>
  compileEffect(doc, { materials: new Map([['frost', spec('frost', ['gain'])]]), meshes: new Set() })
const at = ptr => error => error.name === 'EffectError' && error.pointer === ptr

test('batch width groups draw outputs and resource ceilings are independent', () => {
  const p = compile(source())
  const plan = planStateless(p, { maxPlays: 16 })
  assert.ok(plan.ok && Object.isFrozen(plan.layers[0]))
  assert.deepEqual(
    plan.layers.map(g => [g.key, g.count, g.bursts, g.stride]),
    [
      ['spark', 8, 64, 8],
      ['spark', 4, 16, 8],
    ],
  )
  assert.deepEqual(plan.cost, {
    maxPlays: 16,
    particles: 576,
    bursts: 80,
    draws: 4,
    bytes: 10240,
    dispatches: 0,
    ticks: 0,
    bytesPerParticle: 0,
  })
  const low = planStateless(p, {
    maxPlays: 16,
    maxBytes: 10239,
    maxBursts: 79,
    maxParticles: 575,
    maxDraws: 3,
  })
  assert.equal(low.ok, false)
  assert.deepEqual(
    low.reasons.map(r => r.pointer).sort(),
    ['maxBursts', 'maxBytes', 'maxDraws', 'maxParticles'].map(key => '/stateless/' + key),
  )
  for (const n of [NaN, Infinity, -1, 0.5, 0, 65537])
    assert.throws(() => planStateless(p, { maxPlays: n }), at('/stateless/maxPlays'))
  assert.throws(() => planStateless(p, { bogus: 2 }), at('/stateless/bogus'))
  const large = source()
  for (const rule of Object.values(large.timeline)) rule.count *= 1024
  const bigger = planStateless(compile(large), { maxPlays: 16 })
  assert.equal(bigger.cost.bytes, plan.cost.bytes)
  assert.equal(bigger.cost.particles, 1024 * plan.cost.particles)
})

test('constant-time seek matches the scheduler at birth, release and lifetime boundaries', () => {
  const p = compile(source())
  const player = new VfxPlayer()
  try {
    const instance = player.play(p)
    let last = 0
    for (const now of [
      0, 12344, 12345, 112345, 212345, 250000, 262344, 262345, 500000, 612345, 712345, 862345, 1999999,
      2000000,
    ]) {
      player.update((now - last) * 1e-6)
      last = now
      const expected = instance.frame.bursts.map(b => [Math.round(b.start * 1e6), b.index])
      const actual = []
      visitBursts(p.start, now, p.durationUs, (birth, index) => actual.push([birth, index]))
      assert.deepEqual(actual, expected, 'microseconds ' + now)
    }
  } finally {
    player.dispose()
  }
  const t = { ...p.tracks.wave, durationUs: Infinity },
    n = 4294967301
  for (const i of [n, n + 77, 3, n]) {
    const found = []
    visitBursts([t], t.startUs + i * t.periodUs, Infinity, (_, index) => found.push(index))
    assert.deepEqual(found, [i - 2, i - 1, i])
  }
})

test('trigger inputs are value snapshots and malformed batches fail at a stable pointer', () => {
  const p = compile(source()),
    origin = [2, 3, 4],
    parameters = { pulse: 0.75 }
  const rows = captureTriggers(p, 2, [{ origin, parameters, start: 4294.96375, seed: 0xffffffff }, {}])
  origin[0] = 9
  parameters.pulse = 0.125
  assert.deepEqual(rows[0].origin, [2, 3, 4])
  assert.equal(rows[0].values.pulse, 0.75)
  assert.equal(rows[0].startUs, 4294963750)
  assert.equal(rows[1].values.pulse, 0.5)
  for (const [obj, key] of [
    [{ start: -1 }, 'start'],
    [{ seed: 2 ** 32 }, 'seed'],
    [{ origin: [1, 2] }, 'origin'],
    [{ scale: 0 }, 'scale'],
    [{ quaternion: [0, 1, 2, 3] }, 'quaternion'],
    [{ parameters: { pulse: 2 } }, 'parameters/pulse'],
    [{ parameters: { t: 0.1 } }, 'parameters/t'],
    [{ layers: {} }, 'layers'],
  ])
    assert.throws(() => captureTriggers(p, 1, [obj]), at('/triggers/0/' + key))
  assert.throws(() => captureTriggers(p, 1, [{}, {}]), at('/triggers'))
  for (const seconds of [-1, Number.MAX_SAFE_INTEGER, NaN, Infinity])
    assert.throws(() => clock(seconds), at('/time'))
})

test('unsupported layers, sorting, signal routing and state return all offending source paths', () => {
  const d = source()
  d.signals = { go: {} }
  d.timeline.pop.on = 'go'
  d.layers.spark.settings.output.sort = { by: 'depth' }
  d.layers.spark.settings.motion.noise = { strength: 0.2, frequency: 1, scroll: 0.5, damping: true }
  d.layers.light = { type: 'light', settings: { color: [1, 1, 1], intensity: 1, radius: 1 } }
  d.timeline.lamp = { kind: 'window', layer: 'light', duration: 1 }
  const plan = planStateless(compile(d))
  assert.equal(plan.ok, false)
  assert.deepEqual(
    plan.reasons.map(r => r.pointer),
    [
      '/timeline/pop/on',
      '/layers/spark/settings/motion/noise',
      '/layers/spark/settings/output/sort',
      '/layers/light/type',
    ],
  )
})

test('bindings, data stores and computed material inputs get explicit fallback reasons', () => {
  const d = source()
  d.bindings = { arm: { type: 'point3', space: 'world', missing: 'freeze' } }
  d.layers.spark.inputs = { position: { binding: 'arm' } }
  d.data = { emitters: { spark: { attributes: { w: { type: 'float', init: 0.5 } } } } }
  d.layers.spark.settings.output.bindings = { gain: { attribute: 'w' } }
  const plan = planStateless(compile(d))
  assert.equal(plan.ok, false)
  assert.deepEqual(
    plan.reasons.map(r => r.pointer),
    [
      '/bindings/arm',
      '/data',
      '/layers/spark/inputs/position',
      '/layers/spark/settings/output/bindings/gain',
    ],
  )
})

test('hidden outputs and repetitions beyond the deadline reserve no rows', () => {
  const d = source()
  d.layers.spark.settings.outputs.halo.visible = false
  d.timeline.ping = { ...d.timeline.ping, count: 8, start: 1.99, every: 0.125, duration: 0.75 }
  const p = planStateless(compile(d))
  assert.ok(p.ok)
  assert.deepEqual(
    p.layers.map(g => g.outputs),
    [['main']],
  )
  assert.equal(p.cost.draws, 1)
  assert.equal(p.cost.particles, 40)
  d.layers.spark.settings.output.visible = false
  assert.equal(planStateless(compile(d)).reasons[0].code, 'empty')
})
test('live appearance follows a single pinned snapshot, explicit and once values stay local', () => {
  const doc = source()
  const { read, ...definition } = doc.params.pulse
  const globals = new ParameterCollection({ intensity: definition })
  doc.params.pulse.global = 'intensity'
  doc.params.fixed = { ...doc.params.pulse, read: 'once' }
  const p = compile(doc)
  const plan = planStateless(p, { maxPlays: 2 })
  assert(plan.ok)
  assert.deepEqual(plan.globals, ['intensity'])
  assert.throws(() => validateGlobals(p), at('/params/pulse/global'))
  assert.throws(() => captureTriggers(p, 1, [{}]), at('/params/pulse/global'))
  validateGlobals(p, globals)
  const rows = captureTriggers(p, 2, [{}, { parameters: { pulse: 0.49 } }], globals.snapshot())
  globals.set('intensity', 0.73)
  const next = refreshTriggers(p, rows, globals.snapshot())
  assert.deepEqual(
    next.map(t => [t.values.pulse, t.values.fixed]),
    [
      [0.73, 0.5],
      [0.49, 0.5],
    ],
  )
  assert.equal(rows[0].values.pulse, 0.5)
  assert.equal(next[1], rows[1])
  globals.reset('intensity')
  assert.equal(refreshTriggers(p, next, globals.snapshot())[0].values.pulse, 0.5)
})

test('only a mixed independent burst timeline yields disjoint keepLayers candidates', () => {
  const doc = source()
  doc.layers.heavy = structuredClone(doc.layers.spark)
  doc.layers.heavy.settings.motion.limit = { speed: 5, drag: 1, dampen: 0.1, bySize: false, bySpeed: false }
  doc.timeline.fire = { kind: 'burst', layer: 'heavy', count: 3 }
  const planned = planStateless(compile(doc))
  assert.equal(planned.ok, false)
  assert.deepEqual(planned.partition, { stateless: ['spark'], runtime: ['heavy'] })
  assert(Object.isFrozen(planned.partition.runtime))
  doc.signals = { cue: {} }
  doc.timeline.fire.on = 'cue'
  assert.equal(planStateless(compile(doc)).partition, undefined)
  assert.equal(planStateless(compile(source())).partition, undefined)
})

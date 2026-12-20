import test from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, Group } from 'three/webgpu'
import {
  compileEffect,
  EffectError,
  explainError,
  PerformanceController,
  VfxPlayer,
} from '../../src/index.ts'
import { VfxDiagnostics, readPoolSnapshot } from '../../src/webgpu/diagnostics/index.ts'
import { createRenderer } from '../../src/webgpu/renderer.ts'
import { createProgramResources } from '../../src/webgpu/program.ts'
import { definition, program, probe } from '../bindings/fixture.ts'

function open(t, source = definition(8), options = {}, effects = new Map()) {
  const assets = createProgramResources([program()])
  const p = compileEffect(source, { ...assets.resources, effects })
  const owner = new Group()
  const graphics = createRenderer(assets, [p], { mode: 'cpu' })
  owner.add(graphics.root)
  const player = new VfxPlayer()
  const handle = player.play(p)
  const diag = new VfxDiagnostics(options)
  const id = 'actor/~1'
  const context = { generation: 3, dt: 0, views: new Map([[id, { handle }]]), root: owner }
  t.after(() => {
    player.dispose()
    graphics.dispose()
    assets.dispose()
  })
  function draw(extra = {}, dt = 0) {
    return diag.draw(
      graphics,
      { clock: handle.time + dt, step: 1 / 60, ...extra },
      () => {
        player.update(dt)
        return player.activeCount ? [{ id, program: p, frame: handle.frame }] : []
      },
      { ...context, dt },
    )
  }
  return { diag, owner, graphics, handle, draw }
}
const roundtrip = v => JSON.parse(JSON.stringify(v))
const has = (diagnostics, code) => diagnostics.latest.issues.some(i => i.code === code)

test('failure reports never retain, freeze or coerce host error properties', () => {
  let reads = 0
  const host = {
    data: { value: 1 },
    toString() {
      reads++
      throw Error('coercion')
    },
  }
  const plain = Error('original')
  plain.message = host
  const badPointer = new EffectError('/frame/step', 'invalid step')
  badPointer.pointer = host
  const badMessage = new EffectError('/layers/source', 'invalid layer')
  badMessage.expected = host
  const aggregate = new AggregateError([plain, badPointer, badMessage, 'last'], 'outer')
  aggregate.message = host
  aggregate.errors.map = () => {
    reads++
    return [host]
  }
  const report = explainError(aggregate)
  assert.equal(report.code, 'multiple-failures')
  assert.equal(report.causes.length, 4)
  assert.equal(report.causes[3].message, 'last')
  for (const row of [report, ...report.causes]) {
    assert.equal(typeof row.message, 'string')
    assert.equal(typeof row.pointer, 'string')
    assert(Object.isFrozen(row))
  }
  assert(Object.isFrozen(report.causes))
  assert(!Object.isFrozen(host) && !Object.isFrozen(host.data) && !Object.isFrozen(aggregate.errors))
  assert.equal(reads, 0)
  assert.deepEqual(report, roundtrip(report))
})

test('an unreadable thrown value never masks the producer or turns a successful draw into a failure', t => {
  const { diag, graphics, handle, draw } = open(t)
  let reads = 0
  function deny() {
    reads++
    throw Error('accessor invoked')
  }
  const message = Object.defineProperty(Error('hidden'), 'message', { get: deny })
  const expected = Object.defineProperty(new EffectError('/frame', 'hidden'), 'expected', { get: deny })
  const errors = Object.defineProperty(new AggregateError([], 'hidden'), 'errors', { get: deny })
  const prototype = new Proxy(Error(), {
    getPrototypeOf() {
      throw Error('prototype unavailable')
    },
  })
  const descriptor = new Proxy(Error(), {
    getOwnPropertyDescriptor() {
      throw Error('descriptor unavailable')
    },
  })
  const cyclic = new Proxy(
    {},
    {
      getPrototypeOf() {
        return cyclic
      },
    },
  )
  const revoked = Proxy.revocable(Error(), {})
  revoked.revoke()
  const frame = { clock: 0, step: 1 / 60 }
  for (const thrown of [message, expected, errors, prototype, descriptor, cyclic, revoked.proxy]) {
    let caught
    try {
      diag.draw(graphics, frame, () => {
        throw thrown
      })
    } catch (error) {
      caught = error
    }
    assert.equal(caught, thrown)
    assert.equal(graphics.quality.trace, false)
    const last = diag.report().failures.at(-1)
    assert.equal(last.phase, 'update')
    assert.equal(last.error.code, 'runtime-error')
    assert.equal(typeof last.error.message, 'string')
  }
  const views = {
    get() {
      throw revoked.proxy
    },
  }
  const stats = diag.draw(graphics, frame, [{ id: 'actor', program: handle.program, frame: handle.frame }], {
    views,
  })
  assert.equal(stats.plays, 1)
  assert.equal(diag.report().failures.at(-1).phase, 'snapshot')
  assert.equal(reads, 0)
  draw({}, 0.1)
  assert.equal(diag.latest.plays[0].frame.time, 0.1)
  assert.deepEqual(diag.report(), roundtrip(diag.report()))
})

test('cyclic aggregate errors preserve readable siblings and terminate repeated or oversized cause lists', () => {
  const a = new AggregateError([], 'first'),
    b = new AggregateError([a], 'second')
  const valid = new EffectError('/layers/ember/settings/output/material', 'missing program')
  a.errors.push(b, null, valid, b)
  Object.defineProperty(a.errors, '1', {
    get() {
      throw Error('invalid cause')
    },
  })
  const report = explainError(a)
  const [cycle, denied, linked, repeated] = report.causes
  assert.equal(cycle.causes[0].message, 'first')
  assert.equal(cycle.causes[0].code, 'runtime-error')
  assert.equal(denied.code, 'runtime-error')
  assert.equal(linked.code, 'material-link')
  assert.equal(linked.layer, 'ember')
  assert.deepEqual(repeated, cycle)
  assert.deepEqual(report, roundtrip(report))
  let deep = a
  for (let i = 0; i < 1000; i++) deep = new AggregateError([deep], 'nested')
  assert.match(JSON.stringify(explainError(deep)), /causes omitted/)
  const sparse = new AggregateError([], 'sparse')
  sparse.errors.length = 1_000_000
  const { causes } = explainError(sparse)
  assert.equal(causes.at(-1).count + causes.length - 1, sparse.errors.length)
  assert.match(causes.at(-1).message, /causes omitted/)
})

test('inspect actual draws, preserve callback counts, distinguish masks, frustum, grant, hidden parent and retirement', t => {
  const source = definition(8, probe(), { second: probe(), off: { ...probe(), visible: false } })
  const { draw, diag, graphics, owner } = open(t, source, { history: 4 })
  let layers = 0,
    outputs = 0
  const s = draw(
    {
      budget: 3,
      visible() {
        layers++
        return true
      },
      outputVisible(_id, _layer, name) {
        outputs++
        return name === 'main'
      },
    },
    0.2,
  )
  const first = diag.latest
  assert.equal(first.drawState, 'batches-ready')
  assert.equal(first.pixels, 'unverified')
  assert.equal(layers, 1)
  assert.equal(outputs, 2)
  assert.equal(s.visible, 3)
  assert.equal(first.layers[0].granted, 3)
  assert.equal(first.budgets.requests[0].budgeted, 5)
  assert.equal(first.layers[0].outputs[1].masked, true)
  assert(first.issues.some(i => i.code === 'hidden-output' && i.output === 'off'))
  assert(has(diag, 'budget') && has(diag, 'output-mask'))
  assert.equal(first.plays[0].state, 'playing')
  assert.equal(first.batches[0].plan.path, 'cpu')
  assert.equal(first.batches[0].geometry.attributes.fxCenter.width, 4)
  assert.equal(first.batches[0].geometry.attributes.uv.width, 2)
  assert.equal(graphics.quality.trace, false)
  assert.equal(first.variants.materials, 1)
  draw({
    visible: () => false,
    outputVisible() {
      throw Error('mask called twice')
    },
  })
  assert(has(diag, 'layer-mask'))
  const camera = new PerspectiveCamera(60, 1, 0.01, 20)
  camera.position.set(0, 0, -10)
  draw({ quality: 'adaptive', views: [camera] })
  assert(has(diag, 'culled'))
  assert.equal(diag.latest.layers[0].culled, 8)
  camera.position.z = 50
  camera.far = 100
  camera.updateProjectionMatrix()
  draw({ quality: 'adaptive', views: [camera] })
  assert(has(diag, 'thinned'))
  owner.visible = false
  draw()
  assert(has(diag, 'hidden-root'))
  assert.equal(diag.latest.drawState, 'root-hidden')
  owner.visible = true
  draw({}, 1)
  assert(has(diag, 'no-play'))
  assert.equal(diag.latest.drawState, 'empty')
  assert.equal(first.plays[0].frame.time, 0.2)
  assert.equal(diag.report().frames.length, 4)
  assert.equal(diag.report().evicted.frames, 2)
  assert.equal(diag.report().failures.length, 0)
  assert.deepEqual(diag.report(), roundtrip(diag.report()))
  const sequence = diag.nextSequence
  diag.clear()
  assert.equal(diag.nextSequence, sequence)
  assert.equal(diag.latest, undefined)
  assert.equal(diag.report().evicted.frames, 0)
})

test('nested activation, light-only windows and child grants retain the correct parent and child ids', t => {
  const child = definition(12)
  child.layers.lamp = { type: 'light', settings: { color: [1, 1, 1], radius: 0.2, intensity: 2 } }
  child.timeline.illuminate = { kind: 'window', layer: 'lamp', duration: 0.8 }
  const root = {
    id: 'Preview',
    signals: { go: {} },
    parts: { scheduled: { effect: child.id, start: 0.25 }, triggered: { effect: child.id, on: 'go' } },
  }
  const { draw, diag, handle } = open(t, root, {}, new Map([[child.id, child]]))
  draw({}, 0.1)
  assert.equal(diag.latest.drawState, 'empty')
  assert(diag.latest.issues.some(i => i.code === 'before-start' && i.pointer === '/parts/scheduled/start'))
  assert(diag.latest.issues.some(i => i.code === 'waiting-signal' && i.pointer === '/parts/triggered/on'))
  draw({ budget: 0 }, 0.2)
  assert.equal(diag.latest.drawState, 'lights-only')
  const lamp = diag.latest.layers.find(l => l.layer === 'lamp')
  assert.equal(lamp.granted, 1)
  assert.equal(lamp.effect, child.id)
  assert.equal(lamp.play, '8@actor/~1/' + diag.latest.plays[0].frame.parts[0].id)
  assert(diag.latest.issues.some(i => i.play === lamp.play && i.code === 'budget' && i.count === 12))
  handle.sendEvent('go', { id: 'fire' })
  draw({ visible: (id, layer) => layer !== 'unit' || id === lamp.play }, 0.1)
  assert.equal(diag.latest.layers.filter(l => l.layer === 'lamp' && l.granted === 1).length, 2)
  assert(diag.latest.issues.some(i => i.play !== lamp.play && i.code === 'layer-mask'))
  assert(!has(diag, 'waiting-signal'))
  assert.deepEqual(diag.latest, roundtrip(diag.latest))
})

test('late sample attaches to its own grant, keeping previously returned snapshots immutable', t => {
  const { draw, diag } = open(t, definition(12), { history: 2 })
  const c = new PerformanceController({ targetCpuMs: 5, degradeAfter: 1, budgets: { particles: 4 } })
  const first = c.plan([{ id: 'game' }])
  draw({ performance: first.grants.game })
  const snapshot = diag.latest
  assert.equal(snapshot.layers[0].granted, 4)
  c.observe({ frame: first.frame, cpuMs: 9 })
  const second = c.plan([{ id: 'game' }])
  draw({ performance: second.grants.game })
  assert.equal(diag.attachTiming({ frame: first.frame, gpuMs: 2, cpuMs: 9 }), true)
  assert.equal(diag.attachTiming({ frame: first.frame, gpuMs: 4 }), false)
  assert.equal(diag.attachPerformance(second.stats), true)
  assert.equal(diag.latest.performance.bottleneck, 'cpu')
  assert.equal(diag.latest.performance.decision, 'degrade')
  assert.equal(diag.latest.layers[0].granted, 3)
  assert.equal(snapshot.timing, undefined)
  assert.equal(diag.report().frames[0].timing.gpuMs, 2)
  const third = c.plan([{ id: 'game' }])
  draw({ performance: third.grants.game })
  assert.equal(diag.attachTiming({ frame: first.frame, gpuMs: 2 }), false)
  assert.deepEqual(diag.report(), roundtrip(diag.report()))
})

test('late telemetry rejects an ambiguous frame number after the host reuses a grant', t => {
  const { draw, diag } = open(t)
  const plan = new PerformanceController({ targetCpuMs: 5 }).plan([{ id: 'preview' }])
  for (let i = 0; i < 2; i++) draw({ performance: plan.grants.preview })
  assert.equal(diag.attachTiming({ frame: plan.frame, cpuMs: 2 }), false)
  assert.equal(diag.attachPerformance(plan.stats), false)
  assert(diag.report().frames.every(f => f.timing === undefined && f.performance === undefined))
})

test('an observer failure is recorded without changing the successful draw or retrying the producer', t => {
  const { diag, graphics, handle, draw } = open(t, definition(2))
  draw({}, 0.1)
  const before = diag.latest
  const stale = {
    get() {
      throw new EffectError('/plays/id', 'retired view')
    },
  }
  let calls = 0
  const stats = diag.draw(
    graphics,
    { clock: 0.1, step: 0.01 },
    () => {
      calls++
      return [{ id: 'actor', program: handle.program, frame: handle.frame }]
    },
    { views: stale },
  )
  assert.equal(calls, 1)
  assert.equal(stats.visible, 2)
  assert.equal(diag.latest, before)
  const [failure] = diag.report().failures
  assert.equal(failure.phase, 'snapshot')
  assert.equal(failure.afterSequence, 2)
  assert.equal(failure.error.pointer, '/plays/id')
  assert.equal(graphics.quality.trace, false)
  draw({}, 0.1)
  assert.equal(diag.latest.sequence, 3)
})

test('strict settings and failure history, no simulation advance on rejected draw', async t => {
  function rejects(fn, path) {
    assert.throws(fn, e => e instanceof EffectError && e.pointer === path)
  }
  rejects(() => new VfxDiagnostics({ history: 0 }), '/diagnostics/history')
  rejects(() => new VfxDiagnostics({ samples: -1 }), '/diagnostics/samples')
  rejects(() => new VfxDiagnostics({ fps: false }), '/diagnostics/fps')
  const { diag, graphics, draw, handle } = open(t, definition(2), { history: 1 })
  rejects(() => diag.attachTiming({ frame: 1, cpuMs: NaN }), '/timing/cpuMs')
  rejects(() => diag.attachTiming({ frame: 1, gpuMs: 4, queueMs: 8 }), '/timing/queueMs')
  rejects(() => diag.attachTiming({ frame: 1, wat: 4 }), '/timing/wat')
  rejects(() => diag.attachPerformance({ frame: 1 }), '/performance/level')
  await assert.rejects(readPoolSnapshot(null), e => e.pointer === '/diagnostics/pool')
  assert.throws(() => draw({ budget: -1 }, 0.5))
  assert.equal(handle.time, 0)
  assert.equal(diag.report().failures[0].phase, 'draw')
  const thrown = new EffectError('/events/replay', 'bad event')
  assert.throws(
    () =>
      diag.draw(graphics, { clock: 0, step: 0.1 }, () => {
        throw thrown
      }),
    e => e === thrown,
  )
  assert.equal(graphics.quality.trace, false)
  assert.equal(diag.report().failures[0].phase, 'update')
  assert.equal(diag.report().failures[0].error.pointer, '/events/replay')
  assert.equal(diag.report().evicted.failures, 1)
  draw({}, 0.1)
  assert.equal(diag.latest.sequence, 1)
  assert.equal(diag.latest.generation, 3)
  assert.equal(diag.latest.plays[0].frame.time, 0.1)
})

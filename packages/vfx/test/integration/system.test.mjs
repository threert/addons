import { spec as surface } from '../spec.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileEffect, compileLibrary, planExecution, sampleHistory, VfxPlayer } from '../../src/index.ts'
import { HistoryCursor } from '../../src/history.ts'
import { particle } from '../execution/fixture.ts'

const material = 'dust',
  shape = { kind: 'sprite' },
  output = { shape, material }
const assets = {
  materials: new Map([
    [material, surface(material, [])],
    ['ink', surface('ink', ['gain'])],
  ]),
  meshes: new Set(['cell']),
}
const schema = { point: 'point3', normal: 'direction3' }
const binding = { type: 'point3', space: 'world', missing: 'freeze' }
const launch = (layer = 'a', count = 1) => ({ layer, count, kind: 'burst' })
const emitter = (life = 1, simulation) => ({
  type: 'emitter',
  settings: { ...particle(), output: { ...output }, lifetime: life },
  ...(simulation && { simulation }),
})
function play(t, d, options = {}, lib = assets) {
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  const program = compileEffect(d, lib)
  const h = player.play(program, options)
  return { h, program, player }
}
const near = (a, b, eps = 1e-8) => assert(Math.abs(a - b) < eps, `${a} outside ${b} ± ${eps}`)
const fail = pointer => e => e.pointer === pointer

test('a child and a forwarded parent can use the same layer, track and death signal at the same time', t => {
  const alarm = {
    layers: { a: emitter(0.1, { onDeath: 'hit' }) },
    signals: { hit: schema },
    timeline: { a: launch() },
  }
  for (const simulated of [false, true]) {
    const child = structuredClone({ ...alarm, id: 'Child' })
    child.layers.reply = simulated
      ? emitter(0.1, {})
      : { type: 'light', settings: { color: [1, 1, 1], radius: 0.2, intensity: 2 } }
    child.timeline.reply = simulated
      ? { ...launch('reply'), on: 'hit' }
      : { layer: 'reply', kind: 'window', duration: 0.1, on: 'hit' }
    const parent = { ...alarm, id: 'Parent', parts: { sub: { effect: child.id, signals: { hit: 'hit' } } } }
    const { h, player } = play(t, parent, {}, { ...assets, effects: new Map([[child.id, child]]) })
    player.update(0)
    player.update(0.1)
    const frame = h.frame.parts[0].frame
    const replies = simulated ? frame.bursts : frame.lights
    assert.equal(replies.length, 2)
    assert.equal(new Set(replies.map(e => e.id)).size, 2)
    assert.equal(new Set(replies.map(e => e.eventId)).size, 2)
    assert.equal(h.subEmissions.active, 1)
    player.update(0)
    assert.equal(h.subEmissions.active, 1)
    player.update(0.1)
    assert.equal(h.subEmissions.active, 0)
    assert.equal(h.eventStats.retained, 0)
  }
})

test('draining preserves the live admission count and stops new host events', t => {
  const d = {
    id: 'Quota',
    finish: 'idle',
    signals: { hit: schema },
    layers: { a: emitter(0.4, { onBirth: 'hit', onDeath: 'hit' }), b: emitter(0.75) },
    timeline: { a: launch('a', 2), b: { ...launch('b'), on: 'hit' } },
  }
  const { h, player } = play(t, d, { maxSubEmissions: 3 })
  player.update(0.2)
  assert.equal(h.subEmissions.active, 2)
  h.stop('drain', 2)
  assert.equal(h.subEmissions.active, 2)
  assert.throws(() => h.sendEvent('hit', { id: 'external' }), fail('/state'))
  player.update(0.2)
  assert.equal(h.frame.bursts.length, 3)
  assert.deepEqual(h.subEmissions, { active: 3, peak: 3, admitted: 3, dropped: 1, capacity: 3 })
  player.update(0.4)
  assert.equal(h.subEmissions.active, 1)
  player.update(0.4)
  assert.equal(h.subEmissions.active, 0)
  assert.equal(h.state, 'stopped')
})
const programWithModules = () => ({
  id: 'Shared',
  bindings: { left: binding, right: binding },
  layers: Object.fromEntries(
    ['left', 'right'].map(name => {
      const e = emitter(2)
      e.inputs = { position: { binding: name } }
      e.settings.motion.velocity = {
        linear: [1, 0, 0],
        orbital: [0, 0, 0],
        center: [0, 0, 0],
        radial: 0,
        multiplier: 1,
      }
      e.settings.outputs = { lamp: { ...output, gain: { attribute: 'energy', base: 1, scale: 5 } } }
      return [name, e]
    }),
  ),
  timeline: { l: launch('left'), r: launch('right') },
  data: {
    fields: { heat: 'float' },
    modules: {
      response: { attributes: { energy: { type: 'float', init: 0.2, update: { field: 'heat' } } } },
      afterglow: {
        attributes: {
          last: { type: 'float', init: { attribute: 'energy' }, update: { attribute: 'energy' } },
        },
      },
    },
    emitters: {
      left: { use: [{ module: 'response' }, { module: 'afterglow' }] },
      right: { use: [{ module: 'afterglow' }, { module: 'response' }] },
    },
  },
})

test('two modules share definitions, resolve later reads, and maintain independent rows at moving positions', t => {
  const d = programWithModules()
  const { h, program, player } = play(t, d, {
    bindings: { left: [0, 0, 0], right: [4, 0, 0] },
    data: { fields: [{ id: 'spot', field: 'heat', position: [0.5, 0, 0], radius: 0.05, value: 1 }] },
  })
  const stages = planExecution(program, { mode: 'compute', capabilities: { compute: true } })
  assert.deepEqual(Object.keys(program.simulation.layers), ['left', 'right'])
  for (const stage of Object.values(stages)) {
    assert(
      stage.hostAccesses.some(a => a.pointer === '/data/modules/response/attributes/energy/update/field'),
    )
    assert.equal(stage.stages.data, 'cpu')
    assert.equal(stage.outputs.lamp.stages.motion, 'cpu')
  }
  player.update(0.5)
  const first = h.frame,
    read = (f, i) => f.data.particle(f.bursts[i], 0)
  near(read(first, 0).attributes.energy, 1)
  near(read(first, 0).attributes.last, 0.2)
  near(read(first, 1).attributes.energy, 0)
  player.update(0.5)
  near(read(h.frame, 0).attributes.energy, 0)
  near(read(h.frame, 0).attributes.last, 1)
  near(read(first, 0).attributes.energy, 1)
  assert.equal(h.data.stats.attributes, 4)
  h.dispose()
  assert.equal(h.data.stats.attributes, 0)
})

test('module errors point to the declaration or consumer that can fix the problem', () => {
  for (const [mutate, pointer] of [
    [d => d.data.emitters.left.use.push({ module: 'lost' }), '/data/emitters/left/use/2/module'],
    [d => d.data.emitters.left.use.push({ module: 'response' }), '/data/emitters/left/use/2'],
    [
      d => (d.data.emitters.right.attributes = { energy: { type: 'float', init: 1 } }),
      '/data/emitters/right/attributes/energy',
    ],
    [
      d => (d.data.modules.response.attributes.energy.update = { field: 'none' }),
      '/data/modules/response/attributes/energy/update/field',
    ],
    [
      d => (d.layers.right.settings.outputs.lamp.gain.attribute = 'missing'),
      '/layers/right/settings/outputs/lamp/gain/attribute',
    ],
  ]) {
    const d = programWithModules()
    mutate(d)
    assert.throws(() => compileEffect(d, assets), fail(pointer))
  }
})

test('motion uses the count of a burst while renderer allocations include simultaneous plays and outputs', () => {
  const a = emitter(2),
    b = emitter(2)
  a.settings.outputs = { shell: { material: 'ink', shape: { kind: 'mesh', mesh: 'cell' } } }
  a.settings.motion.speed = [1, 2]
  b.settings.motion.speed = [1, 2]
  b.settings.outputs = { heat: { material: 'ink', shape, bindings: { gain: { field: 'fire' } } } }
  const p = compileEffect(
    {
      id: 'Plan',
      layers: { a, b },
      data: { fields: { fire: 'float' } },
      timeline: { dense: launch('a', 8000), small: launch('a', 1), senses: launch('b', 8000) },
    },
    assets,
  )
  const { a: plan, b: sensor } = planExecution(p, {
    maxPlays: 2,
    vertices: { 'a/shell': 97 },
    capabilities: { compute: true },
  })
  assert.deepEqual(p.resources, { fields: ['fire'], materials: ['dust', 'ink'], meshes: ['cell'] })
  assert.equal(plan.cost.capacity, 16002)
  assert.equal(plan.outputs.shell.cost.vertices, 97)
  assert.equal(plan.stages.motion, 'mixed')
  assert.equal(plan.motionByTrack.small.path, 'cpu')
  assert.equal(plan.motionByTrack.dense.path, 'compute')
  assert.equal(plan.motionByTrack.dense.birthBytes, 8000 * 80)
  assert.equal(sensor.stages.motion, 'cpu')
  assert.equal(sensor.outputs.heat.stages.bindings, 'cpu')
  assert.equal(sensor.outputs.main.stages.bindings, 'none')
  assert.equal(planExecution(p, { mode: 'cpu' }).a.stages.motion, 'cpu')
})
test('32 world anchors remain bounded across jitter, large clock jumps and repeated frame reads', () => {
  for (const hz of [30, 60, 100, 144, 480]) {
    const cursor = new HistoryCursor()
    const pos = t => Object.freeze([3 + t * 2, t - 2, 4 - t * 5])
    const original = cursor.push(0, pos(0))
    let frame
    for (let i = 1; i <= 2 * hz; i++) {
      const t = Math.round((i / hz) * 1e6) / 1e6
      frame = cursor.push(t, pos(t))
      assert.equal(frame, cursor.push(t, pos(t)))
    }
    assert.equal(frame.points.length, 32)
    assert.deepEqual(original.points.at(-1), pos(0))
    assert(Object.isFrozen(original.points) && Object.isFrozen(frame.points.at(-1)))
    for (const dt of [-1, 0, 1 / 60, 1 / 30, 0.199, 0.3, 0.9, 1, 2]) {
      const expected = pos(2 - Math.max(0, Math.min(31 / 30, dt)))
      const value = sampleHistory(frame, dt)
      for (let i = 0; i < 3; i++) near(value[i], expected[i])
    }
    near(frame.extent, (Math.sqrt(30) * 31) / 30)
    frame = cursor.push(86400, pos(86400))
    near(frame.points[31][0], pos(86400 - 31 / 30)[0])
  }
})

test('wake sampling is isolated by burst and freezes the live anchor on drain', t => {
  const a = emitter(2)
  a.inputs = { position: { binding: 'target' } }
  a.settings.space = 'local'
  a.settings.motion.sweep = { kind: 'wake', wobble: 0, cycle: { period: [0.7, 0.95], repeat: true } }
  const d = {
    id: 'Wake',
    layers: { a },
    bindings: { target: binding },
    timeline: { main: { ...launch(), every: 0.5, duration: 1 } },
  }
  let x = 0
  const { h, player } = play(t, d, { bindings: { target: () => [x, 0, 0] } })
  player.update(0)
  x = 5
  player.update(0.5)
  const [first, second] = h.frame.bursts
  near(sampleHistory(first.history, 0.5)[0], 0)
  near(sampleHistory(second.history, 0.5)[0], 5)
  assert.notEqual(first.history, second.history)
  h.stop('drain')
  x = 20
  player.update(0.25)
  near(sampleHistory(h.frame.bursts[0].history, 0.2)[0], 5)
  near(sampleHistory(first.history, 0.2)[0], 3)
  const invalid = structuredClone(d)
  invalid.layers.a.settings.space = 'world'
  assert.throws(() => compileEffect(invalid, assets), fail('/layers/a/settings/space'))
  player.update(3)
  assert.equal(h.state, 'stopped')
})
test('a delayed child borrows parent geometry with the correct world clock', t => {
  const child = {
    id: 'LocalDust',
    surfaces: { floor: { kind: 'host', dynamic: true } },
    layers: { light: { type: 'mesh', settings: { shape: 'ring', surface: 'floor' } } },
    timeline: { pulse: { layer: 'light', kind: 'window', duration: 0.7 } },
  }
  const d = {
    id: 'WorldDust',
    surfaces: { floor: { kind: 'host', dynamic: true } },
    finish: 'idle',
    parts: { dust: { effect: child.id, start: 0.4 } },
  }
  const lib = compileLibrary([child, d], assets)
  const parent = lib.get('WorldDust')
  const calls = []
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  const h = player.play(parent, {
    surfaces: {
      floor: t => {
        calls.push(t)
        return { kind: 'plane', origin: [0, t, 0] }
      },
    },
  })
  player.update(0.6)
  const f = h.frame.parts[0].frame
  assert.equal(f.surfaces.time, 0.2)
  near(f.surfaces.height('floor', 1, 2).position[1], 0.6)
  assert.deepEqual(calls, [0.6])
  player.update(0.2)
  near(h.frame.parts[0].frame.surfaces.height('floor', 0, 0).position[1], 0.8)
  near(f.surfaces.height('floor', 0, 0).position[1], 0.6)
  player.update(0.5)
  assert.equal(h.state, 'stopped')
  const invalid = structuredClone(d)
  delete invalid.surfaces
  assert.throws(
    () => compileEffect(invalid, { ...assets, effects: new Map([[child.id, child]]) }),
    fail('/parts/dust/effect/surfaces/floor'),
  )
})
test('a late particle event starts bounded reactions without reopening an unbounded stream or holding manual parts', t => {
  const main = {
    id: 'Released',
    signals: { hit: schema },
    layers: {
      a: emitter(0.3, { onDeath: 'hit' }),
      b: emitter(0.1),
      marker: { type: 'mesh', settings: { shape: 'ring' } },
    },
    timeline: {
      a: launch(),
      repeated: { ...launch('b'), on: 'hit', every: 0.05 },
      held: { kind: 'window', layer: 'marker', on: 'hit' },
      finite: { kind: 'window', layer: 'marker', on: 'hit', duration: 0.25 },
    },
    parts: { cascade: { on: 'hit', effect: 'Second' } },
  }
  const second = {
    id: 'Second',
    finish: 'manual',
    layers: { a: emitter(0.12), b: emitter(0.12) },
    timeline: { launched: launch(), loop: { ...launch('b'), every: 0.02 } },
  }
  const library = { ...assets, effects: new Map([[second.id, second]]) }
  for (const afterStop of [true, false]) {
    const { player, h } = play(t, main, {}, library)
    player.update(0.12)
    if (afterStop) h.stop('drain')
    player.update(0.2)
    assert.equal(h.frame.meshes.length, afterStop ? 1 : 2)
    assert.equal(h.frame.bursts.length, afterStop ? 0 : 1)
    assert.equal(h.frame.parts.length, 1)
    assert.equal(h.frame.parts[0].frame.bursts.length, afterStop ? 1 : 3)
    if (!afterStop) h.stop('drain')
    player.update(0.5)
    assert.equal(h.state, 'stopped')
    assert.equal(h.subEmissions.active, 0)
  }
})

test('a forwarded particle event reaches a still-draining child with a finite time window', t => {
  const main = {
    id: 'Source',
    signals: { hit: schema },
    layers: { a: emitter(0.3, { onDeath: 'hit' }) },
    timeline: { a: launch() },
    parts: { sub: { effect: 'Listener', signals: { hit: 'ring' } } },
  }
  const sub = {
    id: 'Listener',
    signals: { ring: schema },
    layers: { a: emitter(0.65), mark: { type: 'mesh', inputs: { position: { event: 'point' } } } },
    timeline: { a: launch(), ring: { kind: 'window', layer: 'mark', duration: 0.24, on: 'ring' } },
  }
  const { player, h } = play(t, main, {}, { ...assets, effects: new Map([[sub.id, sub]]) })
  player.update(0.12)
  h.stop('drain')
  player.update(0.25)
  assert.equal(h.frame.parts[0].state, 'draining')
  assert.equal(h.frame.parts[0].frame.meshes.length, 1)
  assert.equal(h.subEmissions.active, 1)
  player.update(0.2)
  assert.equal(h.frame.parts[0].frame.meshes.length, 0)
  assert.equal(h.subEmissions.active, 0)
  player.update(0.2)
  assert.equal(h.state, 'stopped')
})

test('a particle signal cannot require a host-only occurrence ID to open or close a pair, including through parts', () => {
  const d = {
    id: 'Parent',
    signals: { hit: schema, stop: schema },
    layers: { a: emitter(0.3, { onDeath: 'hit' }), b: emitter(0.1) },
    timeline: { a: launch(), repeat: { ...launch('b'), on: 'hit', every: 0.1, until: 'stop' } },
  }
  assert.throws(() => compileEffect(d, assets), fail('/timeline/repeat/until'))
  const sub = {
    id: 'Respond',
    signals: { go: schema, end: schema },
    layers: { a: emitter(0.1) },
    timeline: { repeat: { ...launch(), on: 'go', every: 0.1, until: 'end' } },
  }
  delete d.timeline.repeat
  delete d.layers.b
  const lib = { ...assets, effects: new Map([[sub.id, sub]]) }
  d.parts = { chain: { effect: sub.id, on: 'hit', until: 'stop' } }
  assert.throws(() => compileEffect(d, lib), fail('/parts/chain/until'))
  for (const signals of [
    { hit: 'go', stop: 'end' },
    { stop: 'go', hit: 'end' },
  ]) {
    d.parts = { chain: { effect: sub.id, signals } }
    assert.throws(() => compileEffect(d, lib), fail('/parts/chain/signals/hit'))
  }
  const pass = {
    id: 'Pass',
    signals: { go: schema, end: schema },
    parts: { next: { effect: sub.id, signals: { go: 'go', end: 'end' } } },
  }
  lib.effects.set(pass.id, pass)
  d.parts = { chain: { effect: pass.id, signals: { hit: 'go', stop: 'end' } } }
  assert.throws(() => compileEffect(d, lib), fail('/parts/chain/signals/hit'))
})

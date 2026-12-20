import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, EffectError, planExecution, VfxPlayer } from '../../src/index.ts'
import { hostPlan, hostPlans } from '../../src/execution/host.ts'
import { capturePolicy, planPools } from '../../src/execution/pool.ts'
import { checkedCapabilities } from '../../src/execution/index.ts'
import { provenance, provenanceKey } from '../../src/execution/provenance.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { authored } from '../../src/webgpu/lifecycle/launch.ts'
import { spec } from '../spec.ts'
import { particle } from '../execution/fixture.ts'
import { chain, showers } from './effect.ts'

const materials = new Map([['frost', spec('frost', ['power', 'bias', 'gain'])]])
const compile = (effect = showers(), children = []) =>
  compileEffect(effect, {
    materials,
    meshes: new Set(),
    effects: new Map(children.map(source => [source.id, source])),
  })
const at = pointer => error => error instanceof EffectError && error.pointer === pointer
const options = { maxPlays: 2, capabilities: { compute: true }, pool: { mode: 'required' } }

test('the scheduler and the planner agree on burst identity, fixed storage and full-capacity commands', () => {
  const source = compile()
  const { spray, core } = planExecution(source, options)
  for (const plan of [spray, core]) {
    assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.pool) && Object.isFrozen(plan.cost))
    assert.equal(plan.path, 'compute')
    assert.equal(plan.pool.path, 'pool')
    assert.equal(plan.stages.motion, 'compute')
    assert.equal(plan.stages.attributes, 'vertex')
    assert.equal(plan.cost.sharedInstanceBytes, 0)
    assert.equal(plan.cost.storageBytes, plan.pool.storageBytes)
    assert.equal(plan.cost.uploadBytes, plan.pool.uploadBytes)
    assert.deepEqual(plan.hostAccesses, [])
    assert.equal(plan.cost.workgroups, 10) // Eight simulation groups and two independent draw grants.
  }
  assert.equal(spray.stages.data, 'compute')
  assert.equal(spray.pool.slots, 2)
  assert.equal(spray.pool.capacity, 28)
  assert.equal(spray.pool.commandCapacity, 4)
  assert.equal(spray.pool.recordBytes, 192)
  assert.equal(spray.pool.uploadBytes, 9344 + 2 * 16)
  assert.equal(spray.pool.storageBytes, 31400)
  assert.equal(spray.cost.capacity, 56)
  assert.equal(spray.motionByTrack.stream.birthBytes, 128)
  assert.equal(core.pool.capacity, 8)
  assert.equal(core.pool.commandCapacity, 8)
  const base = planExecution(source)
  assert.equal(base.spray.pool, undefined)
  assert.ok(base.spray.hostAccesses.length > 0)
  const tuned = planExecution(source, {
    ...options,
    pool: { mode: 'required', hz: 60, maxFields: 2, maxActivations: 3 },
  })
  assert.equal(tuned.core.pool.capacity, 3)
  assert.equal(tuned.core.pool.hz, 60)
  assert.equal(tuned.spray.pool.hz, 120)
  assert.equal(tuned.spray.pool.maxFields, 2)
})

test('policy capture rejects unknown and out-of-range members before scheduling', () => {
  const input = { mode: 'auto', maxFields: 0, maxBytes: 0 }
  const captured = capturePolicy(input)
  input.mode = 'required'
  assert.equal(captured.mode, 'auto')
  assert.ok(Object.isFrozen(captured))
  for (const [key, value] of [
    ['mode', 'yes'],
    ['hz', 0],
    ['maxFields', 65537],
    ['eventCapacity', 0],
    ['maxBytes', undefined],
    ['maxBytes', Infinity],
    ['maxActivations', 1.5],
    ['extra', false],
  ]) {
    assert.throws(() => capturePolicy({ mode: 'auto', [key]: value }), at('/pool/' + key))
  }
  const source = compile()
  assert.throws(() => planExecution(source, { ...options, mode: 'unknown' }), /execution mode/)
  assert.throws(() => planExecution(source, { ...options, depthSurfaces: 'wall' }), at('/depthSurfaces'))
  assert.throws(() => planExecution(source, { ...options, depthSurfaces: [''] }), at('/depthSurfaces/0'))
  for (const mode of ['cpu', 'vertex']) {
    assert.throws(() => planExecution(source, { ...options, mode }), at('/mode'))
    const plan = planExecution(source, { ...options, mode, pool: { mode: 'auto' } }).spray
    assert.equal(plan.pool.path, 'standard')
    assert.equal(plan.path, mode)
  }
  assert.throws(
    () => planExecution(source, { ...options, pool: { mode: 'required', maxFields: 0 } }),
    at('/pool/maxFields'),
  )
})

test('insufficient storage or compute support is explicit and automatic fallback is local', () => {
  const source = compile()
  for (const caps of [
    { compute: false },
    { maxStorageBuffersPerShaderStage: 5 },
    { maxComputeWorkgroupSizeX: 64 },
    { maxComputeInvocationsPerWorkgroup: 64 },
    { maxComputeWorkgroupStorageSize: 511 },
    { maxStorageBufferBindingSize: 3500 },
  ]) {
    const args = { ...options, capabilities: { compute: true, ...caps } }
    assert.throws(() => planExecution(source, args), at('/pool/device'))
    const plan = planExecution(source, { ...args, pool: { mode: 'auto' } }).spray
    assert.equal(plan.pool.path, 'standard')
    assert.equal(plan.pool.pointer, '/pool/device')
    assert.ok(plan.pool.reason.length)
  }
  const bytes = planExecution(source, options).spray.pool.storageBytes
  const chosen = planExecution(source, { ...options, pool: { mode: 'auto', maxBytes: bytes } })
  assert.equal(chosen.spray.pool.path, 'pool')
  assert.equal(chosen.core.pool.pointer, '/pool/maxBytes')
  const smaller = planExecution(source, { ...options, pool: { mode: 'auto', maxBytes: bytes - 1 } })
  assert.equal(smaller.spray.pool.pointer, '/pool/maxBytes')
  assert.equal(smaller.core.pool.path, 'pool')
  const second = compile()
  const pair = planPools([source, second], {
    ...options,
    pool: { mode: 'auto', maxBytes: bytes },
    capabilities: checkedCapabilities(options.capabilities),
  })
  assert.equal(pair.get(source).spray.path, 'pool')
  assert.equal(pair.get(second).spray.path, 'standard')
})

test('single and multiple transformed, sorted and stretched outputs stay resident', () => {
  const shape = '/layers/spray/settings/'
  for (const [edit, pointer] of [
    [s => (s.output.shape = { kind: 'stretched', length: 1, speed: 0.5 }), shape + 'output/shape/kind'],
    [s => (s.output.sort = { by: 'depth' }), shape + 'output/sort'],
    [s => (s.output.offset = [0.1, 0, 0]), shape + 'output/offset'],
    [s => (s.outputs = { extra: { shape: { kind: 'sprite' }, material: 'frost' } }), shape + 'outputs'],
  ]) {
    const doc = showers()
    edit(doc.layers.spray.settings)
    const source = compile(doc)
    for (const mode of ['auto', 'required']) {
      const plan = planExecution(source, { ...options, pool: { mode } })
      assert.equal(plan.spray.pool.path, 'pool', pointer)
      assert.equal(plan.core.pool.path, 'pool')
      assert.equal(plan.spray.stages.motion, 'compute')
    }
  }
})

test('coherent noise can run alongside fixed attributes and a field', () => {
  const doc = showers()
  doc.layers.spray.settings.motion.noise = { strength: 0.1, frequency: 1, scroll: 0, damping: false }
  const { spray } = planExecution(compile(doc), options)
  assert.equal(spray.pool.path, 'pool')
})

test('frame updates reserve one clock per particle and one shared submission timestamp', () => {
  const doc = showers()
  const fixed = planExecution(compile(doc), options).spray.pool
  delete doc.data.emitters.spray.updateMode
  const frame = planExecution(compile(doc), options).spray.pool
  assert.equal(frame.path, 'pool')
  assert.equal(frame.frameAttributes, true)
  assert.equal(frame.recordBytes, fixed.recordBytes + 16)
  assert.equal(frame.uploadBytes, fixed.uploadBytes + 16 * frame.slots)
  assert.equal(frame.storageBytes, fixed.storageBytes + 16 * frame.slots * (1 + 2 * frame.capacity))
})

test('unsupported gain and attribute budgets preserve the standard execution path', () => {
  for (const [edit, pointer] of [
    [
      (_, e) =>
        (e.layers.spray.inputs.gain = {
          linear: [
            [0, 0.1],
            [1, 1],
          ],
        }),
      '/layers/spray/inputs/gain',
    ],
    [
      (_, e) => {
        for (let i = 0; i < 32; i++)
          e.data.emitters.spray.attributes['extra' + i] = { type: 'float', init: i }
      },
      '/data/emitters/spray',
    ],
  ]) {
    const doc = showers()
    edit(doc.layers.spray.settings, doc)
    const source = compile(doc)
    const plan = planExecution(source, { ...options, pool: { mode: 'auto' } })
    assert.equal(plan.spray.pool.path, 'standard')
    assert.equal(plan.spray.pool.pointer, pointer)
    assert.equal(plan.core.pool.path, 'pool')
    assert.equal(plan.spray.stages.motion, 'cpu')
    assert.throws(() => planExecution(source, options), at(pointer))
  }
})

test('event edges reserve one shared scan and reject incomplete device ownership', () => {
  const source = compile(chain())
  const args = { ...options, pool: { mode: 'auto', eventCapacity: 8 } }
  const { rocket, flash, embers } = planExecution(source, args)
  assert.equal(rocket.pool.eventCapacity, 8)
  assert.equal(flash.pool.capacity, 32)
  assert.equal(embers.pool.capacity, 48)
  assert.equal(flash.pool.routes, 1)
  assert.equal(embers.pool.routeWorkgroups, 5)
  assert.equal(flash.cost.workgroups, 20)
  assert.equal(rocket.pool.commandBytes, 144)
  assert.equal(flash.pool.commandBytes, 128)
  assert.equal(flash.pool.recordBytes, 176)
  const allocation = n => 2 * (2 * n * 176 + 4 * (n + 1) + 64 + 64 + 64 + 128 * 9 + 16 + 16 + 256)
  assert.equal(flash.pool.storageBytes, allocation(32) + 2 * 4 * (2 * 8 + 1 + 1))
  assert.equal(embers.pool.storageBytes, allocation(48))
  const sum = [rocket, flash, embers].reduce((n, l) => n + l.cost.storageBytes, 0)
  for (const maxBytes of [sum, sum - 1]) {
    const limited = planExecution(source, { ...args, pool: { ...args.pool, maxBytes } })
    for (const plan of Object.values(limited))
      assert.equal(plan.pool.path, maxBytes === sum ? 'pool' : 'standard')
  }
  for (const edit of [
    { maxBindGroups: 1 },
    { maxStorageBuffersPerShaderStage: 7 },
    { maxUniformBuffersPerShaderStage: 0 },
    { maxUniformBufferBindingSize: 15 },
  ]) {
    const plans = planExecution(source, { ...args, capabilities: { compute: true, ...edit } })
    for (const plan of Object.values(plans)) assert.equal(plan.pool.pointer, '/pool/device')
  }
  const delayed = chain()
  delayed.timeline.spray.start = 0.1
  const program = compile(delayed)
  assert.equal(planExecution(program, options).embers.pool.eventSchedule.capacity, 256)
  assert.ok(Object.values(planExecution(program, args)).every(plan => plan.pool.path === 'pool'))
  delayed.timeline.spray.every = 0.2
  const unbounded = compile(delayed)
  assert.throws(() => planExecution(unbounded, options), at('/timeline/spray/every'))
  assert.ok(Object.values(planExecution(unbounded, args)).every(plan => plan.pool.path === 'standard'))
})

test('companion frame owns commands and live fields while public play identity stays unchanged', t => {
  const source = compile()
  const host = hostPlan(source, new Set(['spray']), new Set())
  const frames = new WeakMap()
  const player = new VfxPlayer({ execution: { plans: new Map([[source, host]]), frames } })
  t.after(() => player.dispose())
  const field = { id: 'a', field: 'wind', position: [1, 2, 3], radius: 4, value: [0.5, 0, 0] }
  const handle = player.play(source, { data: { fields: [field] } })
  field.position[2] = 42
  player.update(0.25)
  assert.equal(handle.program, source)
  assert.equal(handle.frame.simulation, undefined)
  assert.equal(handle.data.stats.particles, 0)
  const first = frames.get(handle.frame)
  assert.deepEqual(
    first.bursts.map(b => [b.start, b.index, b.count]),
    [
      [0, 0, 7],
      [0.1, 1, 7],
      [0.2, 2, 7],
    ],
  )
  assert.ok(Object.isFrozen(first.fields) && Object.isFrozen(first.fields[0]))
  assert.deepEqual(first.fields[0].position, [1, 2, 3])
  handle.setParameter('power', 0.25)
  player.update(0)
  assert.equal(frames.get(handle.frame).parameters.power, 0.25)
  assert.equal(frames.get(handle.frame).fields, first.fields)
  handle.data.setFields([])
  player.update(0.05)
  assert.equal(frames.get(handle.frame).bursts.length, 4)
  assert.deepEqual(frames.get(handle.frame).fields, [])
  assert.equal(first.fields.length, 1)
})

test('part slots share one program and map volume epochs onto each child clock', t => {
  const child = showers()
  const parent = compile(
    {
      id: 'Score',
      parts: { a: { effect: child.id }, b: { effect: child.id, start: 0.25 } },
      data: { fields: { wind: 'vec3' } },
    },
    [child],
  )
  const program = parent.parts.a.program
  assert.equal(parent.parts.b.program, program)
  const planned = planExecution(parent, options)
  assert.equal(planned['a/spray'].pool.slots, 4)
  assert.equal(planned['b/spray'].pool, planned['a/spray'].pool)
  const frames = new WeakMap(),
    host = hostPlan(program, new Set(['spray', 'core']), new Set())
  const player = new VfxPlayer({ execution: { plans: new Map([[program, host]]), frames } })
  t.after(() => player.dispose())
  const field = {
    id: 'a',
    field: 'wind',
    position: [0, 0, 0],
    velocity: [2, 0, 0],
    start: 0.125,
    end: 1,
    radius: 4,
    value: [1, 0, 0],
  }
  const handle = player.play(parent, { data: { fields: [field] } })
  player.update(0.5)
  const [a, b] = handle.frame.parts.map(part => frames.get(part.frame))
  assert.equal(a.fields[0].start, 0.125)
  assert.equal(b.fields[0].start, 0)
  assert.equal(b.fields[0].end, 0.75)
  assert.deepEqual(b.fields[0].position, [0.25, 0, 0])
  assert.equal(a.bursts.length, 4)
  assert.equal(b.bursts.length, 3)
  handle.data.setFields([])
  player.update(0)
  assert.ok(handle.frame.parts.every(part => !frames.get(part.frame).fields.length))
})

function depth(id, sorted = false) {
  const settings = particle()
  if (sorted) {
    settings.output.sort = { by: 'depth' }
    settings.motion.noise = { strength: 0.1, frequency: 1, scroll: 0, damping: false }
  }
  return {
    id,
    surfaces: { wall: { kind: 'host', dynamic: true } },
    layers: {
      rain: {
        type: 'emitter',
        settings,
        ...(sorted && {
          inputs: {
            gain: {
              linear: [
                [0, 0.2],
                [1, 1],
              ],
            },
          },
        }),
        simulation: { contact: { surface: 'wall', response: 'bounce' } },
      },
    },
    timeline: { fall: { kind: 'burst', layer: 'rain', count: 2 } },
  }
}
function project(program, t) {
  const plans = planPools([program], {
    ...options,
    pool: { mode: 'auto' },
    depthSurfaces: ['wall'],
    capabilities: checkedCapabilities(options.capabilities),
  })
  const hosts = hostPlans(plans),
    frames = new WeakMap()
  const player = new VfxPlayer({ execution: { plans: hosts, frames } })
  t.after(() => player.dispose())
  return { plans, hosts, frames, player }
}

test('host depth references survive mixed ownership on the same emitter program', t => {
  const doc = depth('SharedSurface')
  doc.layers.sorted = depth('Sorted', true).layers.rain
  doc.timeline.sorted = { kind: 'burst', layer: 'sorted', count: 1 }
  const p = compile(doc)
  const { plans, hosts, player } = project(p, t)
  assert.equal(plans.get(p).rain.path, 'pool')
  assert.equal(plans.get(p).sorted.path, 'standard')
  assert.equal(hosts.get(p).program.surfaces.definitions.wall.kind, 'host')
  assert.throws(() => player.play(p), at('/surfaces/wall'))
  const h = player.play(p, { surfaces: { wall: () => ({ kind: 'plane' }) } })
  player.update(0.1)
  const sorted = h.frame.bursts.find(b => b.layer === 'sorted')
  assert.ok(h.frame.simulation.particle(sorted, 0))
})

test('CPU surface requirements propagate from descendants, including across a pool-free parent', t => {
  const child = depth('Rain'),
    cpu = depth('Reference', true)
  const middle = { id: 'Middle', parts: { rain: { effect: child.id } }, surfaces: child.surfaces }
  const root = { id: 'Root', parts: { middle: { effect: middle.id } }, surfaces: child.surfaces }
  const p = compile(root, [middle, child])
  const { player, hosts } = project(p, t)
  assert.equal(hosts.get(p).program.surfaces.definitions.wall, undefined)
  const handle = player.play(p)
  player.update(0.1)
  assert.equal(handle.frame.parts[0].frame.parts[0].frame.simulation, undefined)
  root.parts.reference = { effect: cpu.id }
  const q = compile(root, [middle, child, cpu])
  const mixed = project(q, t)
  assert.throws(() => mixed.player.play(q), at('/surfaces/wall'))
  const both = mixed.player.play(q, { surfaces: { wall: () => ({ kind: 'plane' }) } })
  mixed.player.update(0.1)
  assert.ok(both.frame.parts.find(part => part.key === 'reference').frame.simulation)
})

test('an inherited moving part origin travels through intermediate parts until a fixed override', () => {
  const child = showers()
  child.layers.spray.settings.space = 'local'
  const middle = { id: 'Middle', parts: { spray: { effect: child.id } }, data: { fields: { wind: 'vec3' } } }
  const root = {
    id: 'Root',
    bindings: { hand: { type: 'point3', space: 'world', missing: 'freeze' } },
    parts: { hand: { effect: middle.id, origin: { binding: 'hand' } } },
  }
  const p = compile(root, [middle, child])
  const selected = planExecution(p, { ...options, pool: { mode: 'auto' } })
  assert.equal(selected['hand/spray/spray'].pool.attachment, 'origin')
  assert.equal(selected['hand/spray/spray'].pool.path, 'pool')
  assert.equal(selected['hand/spray/core'].pool.path, 'pool')
  assert.equal(selected['hand/spray/core'].pool.attachment, undefined)
  assert.equal(planExecution(p, options)['hand/spray/spray'].pool.attachment, 'origin')
  assert.throws(() => planExecution(p, { ...options, mode: 'cpu' }), at('/mode'))
  middle.parts.spray.origin = [1, 2, 3]
  const fixed = planExecution(compile(root, [middle, child]), options)
  assert.equal(fixed['hand/spray/spray'].pool.path, 'pool')
  assert.equal(fixed['hand/spray/spray'].pool.attachment, undefined)
  assert.equal(selected['hand/spray/spray'].pool.recordBytes, fixed['hand/spray/spray'].pool.recordBytes + 16)
})

test('nested event identities use identical strides and command words in the allocator and planner', () => {
  const doc = chain()
  doc.signals.cascade = { point: 'point3', normal: 'direction3' }
  doc.layers.flash.simulation.onDeath = 'cascade'
  doc.timeline.reaction = { kind: 'burst', on: 'cascade', layer: 'embers', count: 2 }
  const p = compile(doc)
  const args = { ...options, pool: { mode: 'required', eventCapacity: 6 } }
  const chosen = planExecution(p, args)
  let sum = 0
  for (const [key, layer] of Object.entries(p.layers)) {
    const { pool } = chosen[key],
      ids = provenance(p, key)
    const actual = planPool({
      [authored]: layer.settings,
      [provenanceKey]: ids,
      capacity: pool.capacity,
      commandCapacity: pool.commandCapacity,
      eventCapacity: pool.eventCapacity,
      maxFields: pool.maxFields,
    })
    assert.equal(pool.recordBytes, actual.layout.stride)
    assert.equal(pool.commandBytes, 4 * actual.commandWords)
    assert.equal(pool.uploadBytes, (actual.sizes.input + 16) * pool.slots)
    sum += Object.values(actual.sizes).reduce((s, n) => s + n, 0) + 16 + 16
  }
  assert.equal(provenance(p, 'rocket').depth, 2)
  // One descendant hash and the high and low parts of the source clock.
  assert.equal(provenance(p, 'rocket').extraEventWords, 3)
  const routeBytes = 4 * (2 * 6 + 1 + 1) + 3 * 256
  assert.equal(
    Object.values(chosen).reduce((s, l) => s + l.pool.storageBytes, 0),
    options.maxPlays * (sum + routeBytes),
  )
})

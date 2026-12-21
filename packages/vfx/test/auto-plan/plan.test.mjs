import test from 'node:test'
import assert from 'node:assert/strict'
import {
  compileEffect,
  compileLibrary,
  planExecution,
  planLibraryExecution,
  planStateless,
  VfxPlayer,
} from '../../src/index.ts'
import { capturePolicy, planPools } from '../../src/execution/pool.ts'
import { checkedCapabilities } from '../../src/execution/index.ts'
import { reservedPoolBytes } from '../../src/execution/weapon-ribbons.ts'
import { particle } from '../execution/fixture.ts'
import { inputs } from '../pool-inputs/fixture.ts'
import { spec } from '../spec.ts'

const resources = { materials: new Map([['frost', spec('frost', ['gain'])]]), meshes: new Set() }
const device = { webgpu: true, compute: true }
const auto = { mode: 'auto' }
const required = { mode: 'required' }
const both = { ...required, stateless: true }
const compile = doc => compileEffect(doc, resources)
const plan = (p, pool = auto, extra = {}) => planExecution(p, { pool, capabilities: device, ...extra })
const raw = (p, caps = {}, pool = auto, maxPlays = 1) =>
  planPools([p], {
    pool,
    maxPlays,
    capabilities: checkedCapabilities({ ...device, ...caps }),
  }).get(p).spark
const power = { type: 'float', unit: 'ratio', range: [0, 1], default: 0.5, read: 'live' }
const binding = { type: 'point3', space: 'world', missing: 'freeze' }

function source(id = 'Field') {
  return {
    id,
    finish: 'manual',
    layers: { spark: { type: 'emitter', settings: particle() } },
    timeline: { flash: { kind: 'burst', layer: 'spark', count: 4 } },
  }
}

function grouped() {
  const d = source()
  d.params = { power }
  const emitter = d.layers.spark.settings
  emitter.lifetime = 0.25
  emitter.output.bindings = { gain: { param: 'power' } }
  emitter.outputs = {
    halo: { shape: { kind: 'sprite' }, material: 'frost', bindings: { gain: { param: 'power' } } },
  }
  d.timeline.stream = { kind: 'burst', layer: 'spark', count: 8, start: 0.012345, every: 0.1, duration: 0.61 }
  d.timeline.finale = { kind: 'burst', layer: 'spark', count: 8, start: 0.18 }
  return d
}

test('policy defaults, validated switches, forced execution modes and required fallback', () => {
  const p = compile(source())
  for (const input of [null, 0, 1, 'yes', {}, [], undefined]) {
    assert.throws(() => capturePolicy({ ...auto, stateless: input }), { pointer: '/pool/stateless' })
  }
  const input = { ...auto, stateless: false },
    captured = capturePolicy(input)
  input.stateless = true
  assert(Object.isFrozen(captured))
  for (const [policy, path] of [
    [auto, 'stateless'],
    [captured, 'pool'],
    [required, 'pool'],
    [both, 'stateless'],
  ]) {
    assert.equal(plan(p, policy).spark.pool.path, path)
  }
  for (const mode of ['cpu', 'vertex', 'compute']) {
    const decision = plan(p, auto, { mode }).spark.pool
    assert.equal(decision.path, mode === 'compute' ? 'pool' : 'standard')
    assert.equal(decision.statelessIssue.pointer, '/mode')
  }
  const motion = plan(p, auto, { particleMotion: true }).spark.pool
  assert.equal(motion.path, 'pool')
  assert.equal(motion.statelessIssue.pointer, '/particleMotion')
  assert.equal(raw(p, { compute: false }).path, 'standard')
  assert.equal(raw(p, { maxBindGroups: 0 }).path, 'standard')
  assert.throws(() => raw(p, { webgpu: false }, both), { pointer: '/pool/device' })
  assert.throws(() => plan(p, { ...both, maxBytes: 0 }), { pointer: '/pool/maxBytes' })
  const denied = plan(p, { ...auto, maxBytes: 0 }).spark.pool
  assert.equal(denied.path, 'standard')
  assert.equal(denied.stateless, undefined)
  assert.equal(denied.statelessIssue.pointer, '/pool/maxBytes')
})

test('one table per count and slot preserves the compiled tracks, material ports and actual integration grid', () => {
  const d = grouped(),
    p = compile(d)
  const spark = plan(p, { ...auto, hz: 90 }, { maxPlays: 3 }).spark,
    choice = spark.pool
  assert.equal(choice.path, 'stateless')
  assert.equal(choice.hz, 90)
  assert.equal(choice.capacity, 36)
  assert.equal(choice.slots, 3)
  assert.equal(choice.commandCapacity, 5)
  assert.equal(choice.commandBytes, 8 * 16)
  assert.equal(choice.recordBytes, 0)
  assert.equal(choice.storageBytes, 5 * 8 * 16 * 3)
  assert.equal(choice.uploadBytes, choice.storageBytes)
  assert.equal(choice.workgroups, 0)
  assert.equal(spark.stages.motion, 'vertex')
  assert.equal(spark.cost.sharedInstanceBytes, 0)
  assert.equal(spark.cost.capacity, 108)
  assert.equal(spark.motionByTrack.stream.birthBytes, 128)
  assert.deepEqual(
    choice.stateless.map(g => [g.key, g.count, g.bursts, g.particles, g.hz]),
    [
      ['spark', 4, 1, 4, 90],
      ['spark', 8, 4, 32, 90],
    ],
  )
  for (const group of choice.stateless) {
    assert.strictEqual(group.emitter, p.layers.spark)
    for (const track of group.tracks) assert.strictEqual(track, p.tracks[track.key])
    assert(Object.isFrozen(group) && Object.isFrozen(group.tracks) && Object.isFrozen(choice.stateless))
    assert.deepEqual(group.parameters, ['power'])
    assert.deepEqual(group.outputs, ['main', 'halo'])
    assert.equal(group.stride, 8)
  }
  const serialized = JSON.parse(JSON.stringify(choice))
  assert.equal(serialized.stateless.length, 2)
  assert(!('emitter' in serialized.stateless[0]) && !('tracks' in serialized.stateless[0]))
  d.layers.spark.simulation = { hz: 73 }
  const authored = plan(compile(d), { ...both, hz: 90 }).spark.pool
  assert(authored.stateless.every(g => g.hz === 73))
  const manual = planStateless(p, { maxPlays: 3 })
  assert.equal(choice.storageBytes, manual.cost.bytes)
  assert.equal(choice.capacity * choice.slots, manual.cost.particles)
})

test('only visible outputs are charged, independent windows stay on their own timeline', () => {
  const d = grouped()
  d.layers.spark.settings.output.visible = false
  d.layers.heavy = {
    type: 'emitter',
    settings: particle(),
    simulation: { behaviors: [{ kind: 'drag', rate: 0.25 }] },
  }
  d.timeline.second = { kind: 'burst', layer: 'heavy', count: 2 }
  d.layers.light = { type: 'light', settings: { color: [1, 1, 1], intensity: 1, radius: 1 } }
  d.timeline.glow = { kind: 'window', layer: 'light', duration: 0.5 }
  d.layers.shape = { type: 'mesh' }
  d.timeline.panel = { kind: 'window', layer: 'shape', duration: 0.6 }
  const p = compile(d)
  assert.deepEqual(planStateless(p).partition, { stateless: ['spark'], runtime: ['heavy', 'light', 'shape'] })
  const result = plan(p, both)
  assert.deepEqual(Object.keys(result), ['spark', 'heavy'])
  assert.deepEqual(Object.keys(result.spark.outputs), ['halo'])
  assert(result.spark.pool.stateless.every(g => g.outputs.join() === 'halo'))
  assert.equal(result.heavy.pool.path, 'pool')
  assert.equal(result.heavy.pool.statelessIssue.pointer, '/layers/heavy/simulation/behaviors')
  d.layers.spark.settings.outputs.halo.visible = false
  assert.equal(plan(compile(d)).spark.pool.path, 'pool')
  d.layers.spark.settings.outputs.halo.visible = true
  d.timeline.glow.on = 'cue'
  d.signals = { cue: {} }
  const linked = compile(d)
  assert.equal(planStateless(linked).partition, undefined)
  assert.equal(plan(linked).spark.pool.statelessIssue.pointer, '/timeline/glow/on')
})

test('per-table limits differ from the library byte ceiling, and never require compute scratch', () => {
  const p = compile(grouped())
  // The largest group needs 4 records * 128 bytes, followed by a separate
  // group of one record. Each slot has its own two buffers.
  const exact = {
    maxStorageBufferBindingSize: 512,
    maxBufferSize: 512,
    maxStorageBuffersPerShaderStage: 1,
    maxComputeWorkgroupSizeX: 0,
    maxComputeWorkgroupStorageSize: 0,
  }
  const first = raw(p, exact, both, 3)
  assert.equal(first.path, 'stateless')
  assert.equal(first.storageBytes, 1920)
  for (const limits of [
    { maxBufferSize: 511 },
    { maxStorageBufferBindingSize: 511 },
    { maxStorageBuffersPerShaderStage: 0 },
    { maxUniformBufferBindingSize: 15 },
    { maxUniformBuffersPerShaderStage: 0 },
    { maxBindGroups: 0 },
    { maxBindingsPerBindGroup: 0 },
    { maxBindGroups: 1, maxBindingsPerBindGroup: 2 },
    { maxTextureDimension2D: 16 },
    { maxSampledTexturesPerShaderStage: 0 },
  ]) {
    const fallback = raw(p, { ...exact, ...limits })
    assert.equal(fallback.path, 'standard')
    assert.equal(fallback.statelessIssue.pointer, '/pool/device')
    assert.throws(() => raw(p, { ...exact, ...limits }, both), { pointer: '/pool/device' })
  }
  const d = source()
  d.layers.spark.settings.output.bindings = {
    gain: {
      curve: [
        [0, 0],
        [1, 1],
      ],
    },
  }
  const animated = compile(d)
  assert.equal(raw(animated, { maxSampledTexturesPerShaderStage: 1 }).path, 'standard')
  assert.equal(raw(animated, { maxSampledTexturesPerShaderStage: 2 }).path, 'stateless')
  for (const restriction of [
    { maxVertexAttributes: 2 },
    { maxVertexBuffers: 2 },
    { maxVertexBufferArrayStride: 11 },
    { maxInterStageShaderVariables: 5 },
  ]) {
    const fallback = raw(p, restriction)
    assert.equal(fallback.path, 'standard')
    assert.equal(fallback.statelessIssue.pointer, '/layers/spark/settings/output/material')
  }
})

test('pool and trigger buffers consume a shared deterministic library budget exactly once', () => {
  const a = compile(grouped()),
    b = source('Other')
  b.layers.spark.simulation = { behaviors: [{ kind: 'drag', rate: 0.1 }] }
  const c = compile(b)
  const run = (pool, programs = [a, c]) =>
    planLibraryExecution(programs, { pool, maxPlays: 2, capabilities: device }).pools
  const full = run(both)
  const one = full.get(a).spark,
    two = full.get(c).spark
  assert.equal(one.path, 'stateless')
  assert.equal(two.path, 'pool')
  const maxBytes = one.storageBytes + two.storageBytes
  assert.equal(reservedPoolBytes(full), maxBytes)
  assert.equal(reservedPoolBytes(run({ ...both, maxBytes })), maxBytes)
  assert.throws(() => run({ ...both, maxBytes: maxBytes - 1 }), { pointer: '/pool/maxBytes' })
  const short = run({ ...auto, maxBytes: maxBytes - 1 })
  assert.equal(short.get(c).spark.path, 'standard')
  assert.equal(short.get(c).spark.pointer, '/pool/maxBytes')
  assert.equal(reservedPoolBytes(short), one.storageBytes)
  const reversed = run({ ...auto, maxBytes: maxBytes - 1 }, [c, a])
  assert.equal(reversed.get(a).spark.path, 'standard')
  assert.equal(reversed.get(a).spark.statelessIssue.pointer, '/pool/maxBytes')
  assert.equal(reservedPoolBytes(reversed), two.storageBytes)
})

test('a one-particle draw with many independent ports can fall back to a smaller resident pool', () => {
  const d = source(),
    settings = d.layers.spark.settings
  const ports = Array.from({ length: 20 }, (_, i) => 'gain' + i)
  const materials = new Map([['frost', spec('frost', ports)]])
  d.params = {}
  d.timeline.flash.count = 1
  function output(i) {
    const bindings = {}
    for (const name of ports) {
      const param = 'p' + i + name
      d.params[param] = power
      bindings[name] = { param }
    }
    return { material: 'frost', shape: { kind: 'sprite' }, bindings }
  }
  settings.output = output(0)
  settings.outputs = { halo: output(1), tile: output(2) }
  const p = compileEffect(d, { ...resources, materials })
  const native = plan(p, required).spark.pool,
    wide = plan(p, both).spark.pool
  assert.equal(wide.path, 'stateless')
  assert.equal(wide.storageBytes, (7 + 60) * 16)
  assert(native.storageBytes < wide.storageBytes)
  const constrained = plan(p, { ...both, maxBytes: native.storageBytes }).spark.pool
  assert.equal(constrained.path, 'pool')
  assert.equal(constrained.storageBytes, native.storageBytes)
  assert.equal(constrained.statelessIssue.pointer, '/pool/maxBytes')
  assert.throws(() => plan(p, { ...both, maxBytes: native.storageBytes - 1 }), { pointer: '/pool/maxBytes' })
})

test('emitter limits reject excess groups, particles and batch counts before allocation', () => {
  const d = source()
  d.timeline.flash.count = 1 << 20
  assert.equal(raw(compile(d)).path, 'stateless')
  d.timeline.flash.count++
  assert.equal(raw(compile(d)).statelessIssue.pointer, '/stateless/maxParticles')
  const many = source()
  many.timeline = Object.fromEntries(
    Array.from({ length: 129 }, (_, i) => ['p' + i, { ...many.timeline.flash, count: i + 1 }]),
  )
  const plan = raw(compile(many))
  assert.equal(plan.path, 'pool')
  assert.equal(plan.statelessIssue.pointer, '/stateless/maxDraws')
  const dense = source()
  dense.timeline = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => ['p' + i, { ...dense.timeline.flash, every: 0.0001, duration: 1 }]),
  )
  assert.equal(raw(compile(dense)).statelessIssue.pointer, '/stateless/maxBursts')
  assert.equal(raw(compile(source()), {}, auto, 65537).statelessIssue.pointer, '/maxPlays')
})

test('shared data protects sibling layers while an independent emitter can share a bound play', () => {
  const d = inputs()
  const free = source()
  Object.assign(d.layers, free.layers)
  Object.assign(d.timeline, free.timeline)
  const p = compile(d)
  for (const gpuChannels of [undefined, d.data.channels]) {
    const result = plan(p, auto, { gpuChannels })
    assert.equal(result.spark.pool.path, 'pool')
    assert.equal(result.spark.pool.statelessIssue.pointer, '/data')
    assert.equal(result.dots.pool.path, 'pool')
    assert.equal(planStateless(p).partition, undefined)
  }
  free.bindings = { anchor: binding }
  free.layers.follower = {
    type: 'emitter',
    settings: particle(),
    inputs: { position: { binding: 'anchor' } },
  }
  free.timeline.follow = { kind: 'burst', layer: 'follower', count: 2 }
  const program = compile(free)
  const pair = plan(program)
  assert.equal(pair.spark.pool.path, 'stateless')
  assert.equal(pair.spark.pool.statelessIssue, undefined)
  assert.equal(pair.follower.pool.statelessIssue.pointer, '/layers/follower/inputs/position')
  assert.equal(pair.follower.pool.path, 'pool')
  const manual = planStateless(program)
  assert.equal(manual.ok, false)
  assert.equal(manual.partition, undefined)
  assert.ok(manual.reasons.some(r => r.pointer === '/bindings/anchor'))
})

test('fixed parents and repeated child references share reservations without changing the original program', () => {
  const parent = source('Parent'),
    child = source('Child')
  child.params = { power }
  child.layers.spark.inputs = { gain: { param: 'power' } }
  parent.parts = {
    early: { effect: 'Child', origin: [1, 2, 3], parameters: { power: 0.75 } },
    late: { effect: 'Child', start: 0.05, parameters: { power: 0.125 } },
  }
  const library = compileLibrary([parent, child], resources)
  const p = library.get(parent.id),
    c = library.get(child.id)
  assert.equal(p.parts.early.program, c)
  assert.equal(p.parts.late.program, c)
  assert.equal(planStateless(p).ok, false)
  const { roots, pools } = planLibraryExecution([p, c], { pool: both, capabilities: device, maxPlays: 2 })
  assert.equal(pools.get(p).spark.path, 'stateless')
  assert.equal(pools.get(c).spark.path, 'stateless')
  assert.equal(pools.get(p).spark.slots, 2)
  assert.equal(pools.get(c).spark.slots, 4)
  assert.equal(roots.get(p)['early/spark'].pool, roots.get(c).spark.pool)
  assert.equal(roots.get(p)['late/spark'].pool, roots.get(c).spark.pool)
  assert.equal(reservedPoolBytes(pools), 6 * 112)
  assert.throws(
    () => planLibraryExecution([p], { pool: auto, capabilities: device, maxPlays: Number.MAX_SAFE_INTEGER }),
    { pointer: '/maxPlays' },
  )
})

test('the player resolves changing part origins for world and local bursts before the draw', t => {
  const parent = source('Parent'),
    child = source('Child')
  child.layers.local = { type: 'emitter', settings: particle() }
  child.layers.local.settings.space = 'local'
  for (const key of ['spark', 'local']) {
    child.timeline[key] = { kind: 'burst', layer: key, count: 2, every: 0.1, duration: 0.5 }
  }
  delete child.timeline.flash
  parent.bindings = { hand: binding }
  parent.signals = { pulse: { point: 'point3' }, stop: {} }
  parent.parts = {
    follow: { effect: child.id, origin: { binding: 'hand' }, until: 'stop', stop: 'kill' },
    fired: { effect: child.id, origin: { event: 'point' }, on: 'pulse' },
  }
  const library = compileLibrary([parent, child], resources)
  const p = library.get(parent.id),
    c = library.get(child.id)
  const { pools } = planLibraryExecution([p, c], {
    pool: { ...both, maxActivations: 3 },
    capabilities: device,
    maxPlays: 2,
  })
  assert.equal(pools.get(p).spark.path, 'pool')
  for (const group of Object.values(pools.get(c))) {
    assert.equal(group.path, 'stateless')
    assert.equal(group.slots, 8)
  }
  let x = 1
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  const h = player.play(p, { bindings: { hand: () => [x, 2, 0] } })
  const points = (key, layer) =>
    h.frame.parts
      .find(part => part.key === key)
      .frame.bursts.filter(b => b.layer === layer)
      .map(b => {
        assert.equal(b.transform, undefined)
        return b.position[0]
      })
  h.sendEvent('pulse', { id: 'signal', time: 0.05, data: { point: [9, 0, 0] } })
  player.update(0)
  x = 2
  player.update(0.1)
  assert.deepEqual(points('follow', 'spark'), [1, 2])
  assert.deepEqual(points('follow', 'local'), [2, 2])
  assert.deepEqual(points('fired', 'spark'), [9])
  x = 3
  player.update(0.1)
  assert.deepEqual(points('follow', 'spark'), [1, 2, 3])
  assert.deepEqual(points('follow', 'local'), [3, 3, 3])
  assert.deepEqual(points('fired', 'local'), [9, 9])
  h.sendEvent('stop', { id: 'end' })
  player.update(0)
  assert.deepEqual(
    h.frame.parts.map(v => v.key),
    ['fired'],
  )
})

test('one caller forwarding poses, signals or dynamic parameters protects a shared compiled child', () => {
  for (const field of ['bindings', 'signals', 'parameters']) {
    const parent = source('Parent'),
      child = source('Child')
    const link = { effect: child.id }
    parent.parts = { mapped: link }
    if (field === 'bindings') {
      parent.bindings = { hand: binding }
      child.bindings = { socket: binding }
      child.layers.spark.inputs = { position: { binding: 'socket' } }
      link.bindings = { socket: { binding: 'hand' } }
    } else if (field === 'signals') {
      parent.signals = { open: {} }
      child.signals = { go: {} }
      child.timeline.flash.on = 'go'
      link.signals = { open: 'go' }
    } else {
      parent.params = { input: power }
      child.params = { gain: power }
      child.layers.spark.inputs = { gain: { param: 'gain' } }
      link.parameters = { gain: { param: 'input' } }
    }
    const library = compileLibrary([child, parent], resources)
    const p = library.get(parent.id),
      c = library.get(child.id)
    for (const programs of [
      [p, c],
      [c, p],
    ]) {
      const { pools } = planLibraryExecution(programs, { pool: auto, capabilities: device })
      for (const program of programs) {
        const decision = pools.get(program).spark
        assert.equal(decision.path, 'pool')
        assert(decision.statelessIssue.pointer.startsWith('/parts/mapped/' + field))
      }
    }
  }
})

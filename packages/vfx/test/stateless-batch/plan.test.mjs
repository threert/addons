import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blendStates, compileEffect, compileLibrary, planLibraryExecution } from '../../src/index.ts'
import { checkedCapabilities } from '../../src/execution/index.ts'
import { planPools } from '../../src/execution/pool.ts'
import { statelessBatchEligible, reorderable } from '../../src/stateless/batch.ts'
import { materialSpec } from '../fixtures/spec.mjs'
import { createProgramResources } from '../../src/webgpu/program.ts'
import { groups } from '../project-library/cases.mjs'
import { embers, ink } from '../stateless/fixture.ts'

const caps = checkedCapabilities({ webgpu: true, compute: true })
function fixture(options = {}) {
  const m = ink(),
    other = ink()
  other.spec = { ...other.spec, id: 'veil', render: { ...other.spec.render, ...options.overrides } }
  const doc = embers(16, true)
  if (options.neighbour) {
    const e = structuredClone(doc.layers.fire)
    e.settings.output.material = 'veil'
    if (options.hidden) e.settings.output.visible = false
    doc.layers.peer = e
    doc.timeline.peer = { ...doc.timeline.fire, layer: 'peer' }
  }
  if (options.mixed) doc.timeline.accent = { kind: 'burst', layer: 'fire', count: 19 }
  const assets = createProgramResources([m, other])
  const program = compileEffect(doc, assets.resources)
  assets.dispose()
  function select(maxPlays = 7, batching = true) {
    const pool = { mode: 'auto', ...(batching !== null && { batching }) }
    return planPools([program], { maxPlays, pool, capabilities: caps }).get(program)
  }
  return { program, select, plan: select() }
}

test('only pose and simulation consumers stay dependent on a moving trajectory binding', () => {
  const doc = embers(16, true)
  const hand = offset => ({ binding: 'hand', offset })
  doc.bindings = { hand: { type: 'point3', space: 'world', missing: 'freeze' } }
  doc.paths = {
    route: {
      kind: 'spline',
      from: hand([0, 0, 0]),
      segments: [{ kind: 'bezier', to: hand([3, 0, 0]), controls: [hand([1, 1, 0]), hand([2, -1, 0])] }],
    },
  }
  const add = (name, inputs, simulation) => {
    const layer = structuredClone(doc.layers.fire)
    layer.settings.space = 'local'
    if (inputs) layer.inputs = inputs
    if (simulation) layer.simulation = simulation
    doc.layers[name] = layer
    doc.timeline[name] = { ...doc.timeline.fire, layer: name }
  }
  add('traveler', null, { path: { id: 'route' } })
  add('socket', { position: hand([0, 1, 0]) })
  add('sample', { position: { path: 'route', at: 0.5 } })
  add('attracted', null, { behaviors: [{ kind: 'attract', target: { binding: 'hand' }, strength: 1 }] })
  const program = compileEffect(doc, { materials: new Map([['frost', ink().spec]]), meshes: new Set() })
  for (const maxPlays of [8, 32]) {
    const pool = { mode: 'auto', batching: true, concurrency: { expectedPlays: maxPlays } }
    const row = planPools([program], { pool, maxPlays, capabilities: caps }).get(program)
    assert.equal(row.fire.path, 'stateless')
    assert.equal(row.fire.batchSlots, maxPlays)
    assert.equal(row.fire.storageBytes, maxPlays * row.fire.commandBytes)
    assert.equal(row.traveler.path, 'standard')
    assert.equal(row.traveler.statelessIssue.pointer, '/layers/traveler/simulation/path')
    for (const name of ['socket', 'sample', 'attracted']) {
      assert.equal(row[name].path, 'pool')
      assert.equal(row[name].batchSlots, undefined)
      assert.equal(
        row[name].statelessIssue.pointer,
        '/layers/' + name + (name === 'attracted' ? '/simulation/behaviors' : '/inputs/position'),
      )
    }
  }
})

test('batch opt-in preserves the original storage ceiling and degrades to separate draws', () => {
  const { program, select, plan } = fixture()
  assert.equal(select(7, false).fire.batchSlots, undefined)
  assert.equal(select(7, null).fire.batchSlots, undefined)
  assert.equal(select(1).fire.batchSlots, undefined)
  assert.equal(select(128).fire.batchSlots, 128)
  assert.equal(select(129).fire.batchSlots, undefined)
  assert.equal(plan.fire.batchSlots, 7)
  assert.equal(plan.fire.storageBytes, select(7, false).fire.storageBytes)
  assert.equal(fixture({ mixed: true }).plan.fire.batchSlots, 7)
  for (const limits of [
    { maxStorageBufferBindingSize: 895 },
    { maxBufferSize: 895 },
    { maxUniformBuffersPerShaderStage: 3 },
    { maxBindingsPerBindGroup: 7 },
    { maxUniformBufferBindingSize: 111 },
  ]) {
    assert.equal(statelessBatchEligible(program, 'fire', plan, limits), false)
  }
  assert.equal(
    statelessBatchEligible(program, 'fire', plan, {
      maxStorageBufferBindingSize: 896,
      maxUniformBufferBindingSize: 112,
    }),
    true,
  )
})

test('RGB, alpha and depth writes all constrain reordering in the same queue', () => {
  for (const overrides of [
    { blend: blendStates.premultiplied },
    { depthWrite: true },
    { blend: { color: blendStates.additive.color, alpha: blendStates.straight.alpha } },
  ]) {
    const { program, plan } = fixture({ neighbour: true, overrides })
    assert.equal(plan.fire.path, 'stateless')
    assert.equal(reorderable(program, 'fire'), false)
    assert.equal(plan.fire.batchSlots, undefined)
    assert.equal(plan.peer.batchSlots, undefined)
    assert.equal(
      fixture({ neighbour: true, overrides: { ...overrides, queue: 3001 } }).plan.fire.batchSlots,
      7,
    )
    assert.equal(fixture({ neighbour: true, overrides, hidden: true }).plan.fire.batchSlots, 7)
  }
})

test('project GroundArc groups four layers and Slash keeps overlapping dark cuts separate', () => {
  const g = groups().find(g => g.id === 'main')
  const docs = g.docs.filter(d => /^FX_Starblade_(GroundArc|Slash)$/.test(d.id))
  const lib = g.libs[0],
    materials = new Map(Object.entries(lib.materials).map(([key, m]) => [key, materialSpec(m, key)]))
  const list = [...compileLibrary(docs, { materials, meshes: new Set(Object.keys(lib.meshes)) }).values()]
  const plans = batching =>
    planLibraryExecution(list, { maxPlays: 32, capabilities: caps, pool: { mode: 'auto', batching } }).pools
  const before = plans(false),
    after = plans(true)
  assert.equal(after.size, 2)
  for (const [program, rows] of after) {
    const slash = program.definition.id.endsWith('Slash')
    assert.deepEqual(
      Object.keys(rows).filter(k => rows[k].batchSlots === 32),
      slash ? ['WhirlInner', 'Cuts', 'Whirl', 'CutsWide'] : ['Arcs', 'Cracks', 'GroundGlow', 'Sparks'],
    )
    for (const [key, row] of Object.entries(rows)) {
      const previous = before.get(program)[key]
      assert.equal(row.path, previous.path)
      assert.equal(row.storageBytes, previous.storageBytes)
      assert.equal(row.hz, previous.hz)
    }
    if (slash) {
      assert.equal(rows.CutsDark.path, 'stateless')
      assert.equal(rows.Dust.path, 'pool')
      assert.equal(rows.Sparks.path, 'pool')
      assert.equal(program.tracks.Sparks.periodUs, 3333)
    }
  }
})

const weighted = {
  color: { operation: 'add', srcFactor: 'src-alpha', dstFactor: 'one' },
  alpha: blendStates.straight.alpha,
}

test('source-weighted color permits coverage alpha or additive alpha only within one family', () => {
  for (const alpha of [weighted.alpha, blendStates.additive.alpha, weighted.color]) {
    const blend = { ...weighted, alpha }
    assert.equal(fixture({ neighbour: true, overrides: { blend, queue: 3005 } }).plan.peer.batchSlots, 7)
  }
  for (const blend of [
    { ...weighted, color: { ...weighted.color, srcFactor: 'dst-alpha' } },
    { ...weighted, color: { ...weighted.color, operation: 'subtract' } },
    { ...weighted, alpha: { ...weighted.alpha, dstFactor: 'dst-alpha' } },
    { ...weighted, alpha: { ...weighted.alpha, srcFactor: 'src-alpha' } },
    blendStates.straight,
    'opaque',
  ]) {
    assert.equal(
      fixture({ neighbour: true, overrides: { blend, queue: 3005 } }).plan.peer.batchSlots,
      undefined,
    )
  }
  const mixed = fixture({ mixed: true })
  assert.equal(
    statelessBatchEligible(mixed.program, 'fire', mixed.plan, { maxUniformBufferBindingSize: 223 }),
    false,
  )
  assert.equal(
    statelessBatchEligible(mixed.program, 'fire', mixed.plan, { maxUniformBufferBindingSize: 224 }),
    true,
  )
})

test('all roots and their nested outputs share the same queue barrier', () => {
  const make = (id, blend, options = {}) => {
    const program = ink()
    program.spec = {
      ...program.spec,
      render: { ...program.spec.render, blend, queue: 3100, ...options.render },
    }
    const source = embers(4, true)
    source.id = id
    if (options.sort) source.layers.fire.settings.output.sort = { by: 'depth' }
    const assets = createProgramResources([program])
    try {
      return compileEffect(source, assets.resources)
    } finally {
      assets.dispose()
    }
  }
  const a = make('A', weighted)
  const plan = roots =>
    planPools(roots, { maxPlays: 3, pool: { mode: 'auto', batching: true }, capabilities: caps })
  const compatible = make('B', { ...weighted, color: blendStates.additive.color })
  assert.equal(plan([a, compatible]).get(a).fire.batchSlots, 3)
  for (const b of [
    make('B', blendStates.additive),
    make('B', blendStates.straight),
    make('B', weighted, { render: { depthWrite: true } }),
    make('B', weighted, { sort: true }),
  ]) {
    for (const roots of [
      [a, b],
      [b, a],
    ]) {
      const plans = plan(roots)
      assert.equal(plans.get(a).fire.batchSlots, undefined)
      assert.equal(plans.get(b).fire.batchSlots, undefined)
    }
  }
  const child = make('B', blendStates.straight)
  const parent = compileEffect(
    { id: 'Wrapper', parts: { one: { effect: 'B' } } },
    {
      effects: new Map([['B', child.definition]]),
      materials: new Map(Object.entries(child.materialPlan.specs)),
    },
  )
  assert.equal(plan([a, parent]).get(a).fire.batchSlots, undefined)
  const isolated = make('C', blendStates.straight, { render: { queue: 3101 } })
  assert.equal(plan([a, isolated]).get(a).fire.batchSlots, 3)
})

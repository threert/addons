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

test('batch opt-in preserves the original storage ceiling and degrades to separate draws', () => {
  const { program, select, plan } = fixture()
  assert.equal(select(7, false).fire.batchSlots, undefined)
  assert.equal(select(7, null).fire.batchSlots, undefined)
  assert.equal(select(1).fire.batchSlots, undefined)
  assert.equal(select(128).fire.batchSlots, 128)
  assert.equal(select(129).fire.batchSlots, undefined)
  assert.equal(plan.fire.batchSlots, 7)
  assert.equal(plan.fire.storageBytes, select(7, false).fire.storageBytes)
  assert.equal(fixture({ mixed: true }).plan.fire.batchSlots, undefined)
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

import assert from 'node:assert/strict'
import test from 'node:test'
import { float } from 'three/tsl'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { createMaterialPool } from '@threert/vfx/webgpu/runtime'
import { createProgramResources, createRenderer } from '@threert/vfx/webgpu'
import { atlas } from '../../src/webgpu/bindings/atlas.ts'
import { describe, resolveDefaults } from '../../src/webgpu/bindings/layout.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { Reference } from '../gpu-pool/cpu-model.ts'
import { effect, geometry, inst, meshOutput, program } from './fixture.ts'

function setup(t, d = effect(3)) {
  const panel = geometry()
  const assets = createProgramResources([program()], new Map([['Panel', panel]]))
  const compiled = compileEffect(d, assets.resources),
    player = new VfxPlayer()
  const fx = createRenderer(assets, [compiled], { mode: 'cpu' })
  const [{ batch }] = fx.particles.groups.values()
  t.after(() => {
    player.dispose()
    fx.dispose()
    assets.dispose()
    panel.dispose()
  })
  const draw = (plays, options = {}) =>
    fx.draw(
      plays.map((play, i) => ({ id: 'id' + i, program: compiled, frame: play.frame })),
      { step: 0, clock: 1, ...options },
    )
  return { compiled, player, batch, draw }
}
const rows = (batch, n) => Array.from(batch.sidecar.data.slice(0, 4 * n))

test('static vec4 values, omitted sibling defaults and varying packing retain w', t => {
  const material = program()
  const fixed = describe(material, { material: 'DataMesh', bindings: { inst: [0.75, 0.125, 0.375, 0.25] } })
  const fallback = describe(material, { material: 'DataMesh' })
  const layouts = resolveDefaults([fixed, fallback])
  assert.deepEqual(layouts[1].inputs[0].values, inst.default)
  const table = atlas({ first: 0, layouts }, 8192)
  t.after(() => table.dispose())
  assert.equal(table.varyingComponents, 2)
  assert.equal(table.components, 0)
  assert.equal(table.tables.length, 1)
  const stored = table.tables[0].image.data
  assert.deepEqual(
    [0, 1, 2, 3].map(i => stored[i * 17 * 4 + 2]),
    [0.75, 0.25, 0.25, 0.5],
  )
  const graph = table.graph(float(0), float(0))
  for (const stage of [graph.vertex, graph.fragment]) assert.equal(stage.inst.nodes.length, 4)
})

test('the low-level pool reference evaluates packed lanes into one storage slot and validates before allocation', async () => {
  const components = [
    { particle: 'age' },
    { particle: 'index' },
    { component: [{ particle: 'tint' }, 2] },
    { mul: [0.25, { particle: 'gain' }] },
  ]
  const source = { capacity: 8, materialInputs: { inst: { type: 'vec4', components } } }
  const reference = new Reference(source)
  reference.emit(1, {
    count: 3,
    position: [0, 0, 0],
    velocity: [0, 0, 0],
    lifetime: 1,
    tint: [1, 0.75, 0.5],
    gain: 2,
  })
  reference.advance(30, {})
  assert.equal(reference.plan.layout.stride, 128)
  assert.deepEqual(reference.plan.layout.inputs.inst, { type: 'vec4', offset: 112 })
  const data = reference.bytes()
  for (let i = 0; i < 3; i++) assert.deepEqual([...data.slice(32 * i + 28, 32 * i + 32)], [0.25, i, 0.5, 0.5])
  for (const [bad, path] of [
    [[1, 2, 3], '/components'],
    [[1, 2, 3, { particle: 'position' }], '/components/3'],
  ]) {
    const binding = { type: 'vec4', components: bad }
    assert.throws(() => planPool({ capacity: 4, materialInputs: { inst: binding } }), {
      pointer: '/pool/materialInputs/inst' + path,
    })
  }
  const sprite = program()
  sprite.spec.requirements = { outputs: ['sprite'], attributes: ['position'], semantics: [] }
  await assert.rejects(
    createMaterialPool(null, {
      program: sprite,
      capacity: 4,
      bindings: { inst: { components: [0, 0.25, 0.5, { attribute: 'unknown' }] } },
    }),
    { pointer: '/pool/bindings/inst/components/3/attribute' },
  )
})

test('live parameters, attributes, tables and clocks follow the correct output and play after compaction', t => {
  const d = effect(3)
  d.data.tables = { series: { a: 'float' } }
  d.layers.unit.settings.outputs = {
    twin: {
      ...meshOutput(),
      bindings: {
        inst: {
          components: [{ table: 'series', column: 'a' }, 0.125, { param: 'progress' }, { particle: 'index' }],
        },
      },
    },
  }
  const { compiled, player, batch, draw } = setup(t, d)
  assert.deepEqual(compiled.materialPlan.parameters, ['progress'])
  assert(
    compiled.data.accesses.some(
      a => a.pointer === '/layers/unit/settings/outputs/twin/bindings/inst/components/0/table',
    ),
  )
  const start = (level, values) =>
    player.play(compiled, {
      parameters: { progress: level },
      data: { tables: { series: values.map(a => ({ a })) } },
    })
  const a = start(0.125, [0.25, 0.5, 0.75])
  player.update(0.25)
  const b = start(0.875, [0.5, 0.75, 0.25])
  player.update(0.125)
  const old = a.frame
  const instance = (frame, i) => frame.data.particle(frame.bursts[0], i).materials.main.inst
  assert.deepEqual(instance(a.frame, 2), [0.125, 0.375, 0.625, 1])
  assert(Object.isFrozen(instance(a.frame, 2)))
  const result = draw([a, b])
  assert.equal(result.materialBindings.bytes, 12 * 16)
  assert.equal(result.calls, 1)
  a.setParameter('progress', 0.5)
  player.update(0)
  assert.deepEqual(instance(old, 2), [0.125, 0.375, 0.625, 1])
  assert.deepEqual(instance(a.frame, 2), [0.5, 0.375, 0.625, 1])
  const only = name => ({ outputVisible: (_play, _layer, output) => output === name })
  draw([b, a], only('main'))
  assert.deepEqual(
    rows(batch, 6),
    [
      0.875, 0.125, 0.375, 1, 0.875, 0.125, 0.5, 1, 0.875, 0.125, 0.625, 1, 0.5, 0.375, 0.375, 1, 0.5, 0.375,
      0.5, 1, 0.5, 0.375, 0.625, 1,
    ],
  )
  draw([a, b], only('twin'))
  assert.deepEqual(
    rows(batch, 6),
    [
      0.25, 0.125, 0.5, 0, 0.5, 0.125, 0.5, 1, 0.75, 0.125, 0.5, 1, 0.5, 0.125, 0.875, 0, 0.75, 0.125, 0.875,
      1, 0.25, 0.125, 0.875, 1,
    ],
  )
  assert.equal(draw([a, b], only('twin')).materialBindings.uploadedBytes, 0)
  // Simulate the device consuming all pending updates since both outputs were active.
  batch.mesh.onAfterRender()
  batch.sidecar.invalidate()
  assert.equal(draw([a, b], only('twin')).materialBindings.uploadedBytes, 6 * 16)
})

test('one bad fourth lane aborts the draw and the next draw refreshes all live rows', t => {
  const { compiled, player, batch, draw } = setup(t)
  const h = player.play(compiled)
  player.update(0.25)
  draw([h])
  const data = h.frame.data
  for (const input of [
    [1, 2, 3],
    [1, 2, 3, NaN],
  ]) {
    const frame = {
      ...h.frame,
      data: {
        ...data,
        particle(...args) {
          const sample = data.particle(...args)
          return args[1] === 2 ? { ...sample, materials: { main: { inst: input } } } : sample
        },
      },
    }
    assert.throws(() => draw([{ frame }]), /material input inst/)
    assert(!batch.mesh.visible)
    assert.equal(draw([h]).materialBindings.uploadedBytes, 48)
    assert.deepEqual(rows(batch, 3), [0.25, 0.25, 0.375, 1, 0.25, 0.25, 0.5, 1, 0.25, 0.25, 0.625, 1])
  }
})

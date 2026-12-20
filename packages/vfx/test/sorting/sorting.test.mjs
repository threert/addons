import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three/webgpu'
import { compileEffect, EffectError, planEmitter, stableParticleOrder, VfxPlayer } from '../../src/index.ts'
import { createRenderer } from '../../src/webgpu/renderer.ts'
import { camera, colors, definition, layered, opacity, paint, resources, samples } from './fixture.ts'

function setup(t, source, input = {}, options = {}, panel) {
  const assets = resources(panel),
    player = new VfxPlayer()
  t.after(() => assets.dispose())
  const program = compileEffect(source, assets.resources)
  const fx = createRenderer(assets, [program], { mode: 'cpu', ...options })
  t.after(() => {
    player.dispose()
    fx.dispose()
  })
  const play = player.play(program, input)
  player.update(0.2)
  const first = {
    id: 'A',
    program,
    get frame() {
      return play.frame
    },
  }
  const draw = (frame = {}, plays = [first]) => fx.draw(plays, { clock: 2, step: 0.01, ...frame })
  const groups = [...fx.particles.groups.values()]
  return { draw, first, fx, play, program, player, groups, batch: groups[0].batch }
}
function ids(batch, count) {
  return Array.from({ length: count }, (_, i) => batch.data[i * 24 + 20] / 4)
}
const errorAt = pointer => e => e instanceof EffectError && e.pointer === pointer

test('stable radix reference preserves signed zeros, negative floats and full-width uints', () => {
  for (const keys of [
    Float32Array.of(0, -0, -1, 1, -1, 0, 1, 2 ** -140, -(2 ** -140), 2 ** 120),
    Uint32Array.of(0xffff_ffff, 0, 0xffff_fffe, 1, 0xffff_ffff, 0, 1, 0x8000_0000, 0x7fff_ffff),
    Float32Array.from({ length: 10007 }, (_, i) => (Math.sin(i * 37) * 15) | 0).subarray(3),
    new Uint32Array(0),
  ]) {
    const before = keys.slice()
    for (const order of ['ascending', 'descending']) {
      const expected = Array.from(keys.keys()).sort(
        (i, j) => (order === 'ascending' ? 1 : -1) * (keys[i] - keys[j]) || i - j,
      )
      assert.deepEqual([...stableParticleOrder(keys, order)], expected)
      if (order === 'descending') assert.deepEqual([...stableParticleOrder(keys)], expected)
    }
    assert.deepEqual(keys, before)
  }
  for (const value of [NaN, Infinity, -Infinity])
    assert.throws(() => stableParticleOrder(Float32Array.of(1, value)), /Non-finite/)
  assert.throws(() => stableParticleOrder([1, 2]), /Float32Array/)
  assert.throws(() => stableParticleOrder(Uint32Array.of(3, 1), 'reverse'), /order/)
})

test('structural and linked sort failures include the precise output pointer', t => {
  const assets = resources()
  t.after(() => assets.dispose())
  for (const [sort, suffix] of [
    [null, ''],
    [{}, '/by'],
    [{ by: 'age' }, '/by'],
    [{ by: 'attribute' }, '/attribute'],
    [{ by: 'depth', attribute: 'extra' }, '/attribute'],
    [{ by: 'distance', order: 'far' }, '/order'],
    [{ by: 'depth', epsilon: 1 }, '/epsilon'],
    [{ by: 'attribute', attribute: 'missing' }, '/attribute'],
  ]) {
    const source = definition(paint(0), { branch: { ...paint(1), sort } })
    assert.throws(
      () => compileEffect(source, assets.resources),
      errorAt('/layers/unit/settings/outputs/branch/sort' + suffix),
    )
  }
  const { source } = samples(3, 'float')
  source.data.emitters.unit.attributes.rank = { type: 'vec3', init: [1, 0, 0] }
  assert.throws(
    () => compileEffect(source, assets.resources),
    errorAt('/layers/unit/settings/output/sort/attribute'),
  )
  const trail = paint(0, { by: 'depth' })
  trail.shape = {
    kind: 'trail',
    lifetime: 1,
    minVertexDistance: 0,
    space: 'world',
    dieWithParticles: true,
    sizeAffectsWidth: false,
    inheritParticleColor: true,
    width: [[0, 1]],
  }
  assert.throws(
    () => compileEffect(definition(trail), assets.resources),
    errorAt('/layers/unit/settings/output/sort'),
  )
})

test('camera and named outputs use transformed centers, preserve tie order and recover after a failed draw', t => {
  const { draw, batch, groups } = setup(t, layered({ by: 'depth' }))
  assert.equal(groups.length, 1)
  assert.equal(draw({ outputVisible: () => false }).sorting.groups, 0)
  assert.throws(() => draw(), errorAt('/frame/sortCamera'))
  assert.equal(batch.mesh.visible, false)
  const front = camera(),
    back = camera(-4)
  const first = draw({ views: [front, back] })
  assert.deepEqual(ids(batch, 3), [1, 2, 0])
  assert.deepEqual(
    first.batches[0].outputs.map(o => o.first),
    [0, 1, 2],
  )
  assert.equal(first.sorting.cpu, 3)
  assert.equal(first.sorting.groups, 1)
  assert.equal(first.sorting.compute, 0)
  const scale = batch.mesh.geometry.getAttribute('fxScale')
  assert.deepEqual([scale.getX(0), scale.getX(1), scale.getX(2)], [opacity[1], opacity[2], opacity[0]])
  draw({ views: [front, back], sortCamera: back })
  assert.deepEqual(ids(batch, 3), [0, 1, 2])
  const singular = new T.OrthographicCamera()
  singular.scale.x = 0
  assert.throws(() => draw({ sortCamera: singular }), errorAt('/frame/sortCamera'))
  assert.throws(() => draw({ sortCamera: {} }), errorAt('/frame/sortCamera'))
  const filtered = draw({ sortCamera: front, outputVisible: (_p, _l, o) => o !== 'green' })
  assert.equal(filtered.sorting.cpu, 2)
  assert.deepEqual(ids(batch, 2), [2, 0])
})

test('distance and view depth differ off axis, including an orthographic camera under a parent', t => {
  const eye = new T.OrthographicCamera(-10, 10, 10, -10, 0.1, 100),
    parent = new T.Group()
  parent.add(eye)
  parent.position.z = 4
  for (const [by, order, expected] of [
    ['depth', 'descending', [1, 2, 0]],
    ['depth', 'ascending', [0, 1, 2]],
    ['distance', 'descending', [0, 1, 2]],
    ['distance', 'ascending', [1, 2, 0]],
  ]) {
    const source = layered({ by, order })
    source.layers.unit.settings.output.offset = [5, 0, 0.5]
    const { batch, draw } = setup(t, source, {}, { mode: 'vertex' })
    draw({ sortCamera: eye })
    assert.deepEqual(ids(batch, 3), expected)
  }
})

test('an explicit camera refreshes static rig matrices and removes stale eye transforms', t => {
  const { draw, batch } = setup(t, layered({ by: 'depth' }))
  const eye = camera(),
    parent = new T.Group(),
    rig = new T.Group()
  parent.add(rig)
  rig.add(eye)
  eye.matrixAutoUpdate = rig.matrixAutoUpdate = false
  draw({ sortCamera: eye })
  assert.deepEqual(ids(batch, 3), [1, 2, 0])
  parent.rotation.y = Math.PI
  draw({ sortCamera: eye })
  assert.deepEqual(ids(batch, 3), [0, 1, 2])
  assert.ok(eye.matrixWorld.elements[14] < 0)
})

test('visibility and budget select logical particles before sorting every host and material component', t => {
  const panel = new T.PlaneGeometry()
  t.after(() => panel.dispose())
  for (const [type, order] of [
    ['uint', 'ascending'],
    ['float', 'descending'],
  ]) {
    const shape =
      type === 'uint' ? { kind: 'stretched', length: 1, speed: 0 } : { kind: 'mesh', mesh: 'Panel' }
    const { source, input, items } = samples(515, type, order, shape)
    const { draw, program, batch, first } = setup(t, source, input, { maxParticles: 515 }, panel)
    assert.equal(program.layers.unit.settings.output.sort.attribute, 'rank')
    for (const budget of [515, 131, 1, 515]) {
      const stats = draw({ budget })
      const expected = Array.from({ length: budget }, (_, i) => Math.floor(((i + 0.5) * 515) / budget))
      expected.sort((a, b) => (order === 'ascending' ? 1 : -1) * (items[a].rank - items[b].rank) || a - b)
      assert.equal(stats.sorting.cpu, budget)
      assert.equal(stats.visible, budget)
      assert.equal(stats.submitted, budget)
      for (const [j, i] of expected.entries()) {
        assert.equal(batch.data[24 * j] * 8192, i)
        assert.deepEqual(Array.from(batch.sidecar.data.subarray(3 * j, 3 * j + 3)), colors[i % 3])
      }
    }
    const bad = { ...first, frame: { ...first.frame, data: undefined } }
    assert.throws(() => draw({}, [bad]), /missing or invalid particle sort attribute/)
    assert.equal(draw().sorting.cpu, 515)
  }
})

test('module remaps expose their scalar sort read with its linked name and output pointer', t => {
  const { source, input } = samples(3, 'uint')
  source.data.modules = { keys: { attributes: { ordinal: { type: 'uint', init: { particle: 'index' } } } } }
  const emitter = source.data.emitters.unit
  delete emitter.attributes
  emitter.use = [{ module: 'keys', map: { ordinal: 'rank' } }]
  const { draw, program, batch } = setup(t, source, input)
  const accesses = program.data.emitters.unit.accesses.filter(a => a.pointer.endsWith('/sort/attribute'))
  assert.deepEqual(accesses, [
    {
      pointer: '/layers/unit/settings/output/sort/attribute',
      phase: 'output',
      kind: 'attribute',
      lifetime: 'particle',
      mode: 'read',
      type: 'uint',
      name: 'rank',
    },
  ])
  draw()
  assert.deepEqual(
    [batch.data[0], batch.data[24], batch.data[48]].map(x => x * 8192),
    [2, 1, 0],
  )
})

test('compatible plays share a permutation, independent policies start a fresh draw run', t => {
  const depth = { by: 'depth' }
  const source = definition(paint(0, depth), {
    same: paint(1, { ...depth, order: 'descending' }),
    reverse: paint(2, { ...depth, order: 'ascending' }),
    again: paint(0, depth),
    unsorted: paint(2),
  })
  const { draw, first, groups } = setup(t, source)
  assert.equal(groups.length, 4)
  const other = {
    ...first,
    id: 'B',
    frame: { ...first.frame, bursts: first.frame.bursts.map(s => ({ ...s, position: [0, 0, -10] })) },
  }
  const stats = draw({ sortCamera: camera() }, [first, other])
  assert.equal(stats.calls, 4)
  assert.equal(stats.sorting.groups, 3)
  assert.equal(stats.sorting.cpu, 8)
  assert.deepEqual(ids(groups[0].batch, 4), [1, 0, 1, 0])
  const z = ({ batch }) =>
    Array.from({ length: batch.mesh.geometry.instanceCount }, (_, i) => batch.data[24 * i + 2])
  assert.deepEqual(groups.map(z), [
    [-10.5, -9.5, -0.5, 0.5],
    [-0.5, -10.5],
    [-9.5, 0.5],
    [-0.5, -10.5],
  ])
})

test('planner reports sort storage and dispatches or an explicit CPU path when compute limits are insufficient', () => {
  const profile = layered({ by: 'depth' }).layers.unit.settings
  const plan = capabilities =>
    planEmitter(profile, { capacity: 257, vertices: 4, capabilities: { compute: true, ...capabilities } })
  const native = plan({})
  assert.equal(native.path, 'compute')
  assert.equal(native.stages.sort, 'compute')
  assert.equal(native.cost.sort.uploadedBytes, 48)
  assert.equal(native.cost.sort.dispatches, 7)
  assert.equal(native.cost.sort.workgroups, 29)
  for (const limited of [{ maxStorageBuffersPerShaderStage: 4 }, { maxComputeWorkgroupStorageSize: 1024 }]) {
    const host = plan(limited)
    assert.equal(host.stages.sort, 'cpu')
    assert.match(host.rejected.compute, /sorting/)
    assert.equal(host.cost.sort, undefined)
  }
})

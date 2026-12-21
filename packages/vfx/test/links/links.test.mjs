import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three/webgpu'
import {
  anchor,
  createAnchorRuntime,
  createAnchorRibbon,
  orderLinkedLayers,
} from '../../src/webgpu/links/index.ts'

function close(actual, expected, tol = 1e-6) {
  assert.equal(actual.length, expected.length)
  actual.forEach((v, i) => assert(Math.abs(v - expected[i]) < tol, actual + ' != ' + expected))
}

test('layer dependencies are checked before callbacks and multiple anchors share one prerequisite', () => {
  let reads = 0
  const tip = anchor('blade', () => {
    reads++
    return [0, 1, 0]
  })
  const layers = [
    { id: 'spark', dependsOn: ['trail', 'blade'] },
    { id: 'trail', dependsOn: [tip, anchor('blade'), tip] },
    { id: 'blade', dependsOn: ['hilt'] },
    { id: 'hilt' },
  ]
  const sorted = orderLinkedLayers(layers)
  assert(Object.isFrozen(sorted))
  assert.deepEqual(
    sorted.map(x => x.id),
    ['hilt', 'blade', 'trail', 'spark'],
  )
  assert.equal(sorted[0], layers[3])
  assert.equal(reads, 0)
  assert.throws(
    () => orderLinkedLayers(layers.slice(0, 3)),
    e => e.pointer === '/layers/2/dependsOn/0' && /missing/.test(e.message),
  )
  assert.throws(() => orderLinkedLayers([...layers, layers[1]]), /duplicate/)
  assert.throws(() => orderLinkedLayers([{ id: 'a', dependsOn: ['a'] }]), /a -> a/)
  assert.throws(
    () =>
      orderLinkedLayers([
        { id: 'sink', dependsOn: ['a'] },
        { id: 'a', dependsOn: ['b'] },
        { id: 'b', dependsOn: [anchor('a')] },
      ]),
    /a -> b -> a/,
  )
  assert.equal(
    orderLinkedLayers(
      Array.from({ length: 8000 }, (_, n) => ({ id: 'a' + n, dependsOn: n === 7999 ? [] : ['a' + (n + 1)] })),
    )[0].id,
    'a7999',
  )
})

test('local offsets track animated CPU instances through a transformed hierarchy once per frame', () => {
  const root = new T.Group(),
    mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 2)
  root.add(mesh)
  root.position.set(4, 5, 6)
  root.rotation.z = Math.PI / 2
  mesh.scale.set(2, 3, 1)
  mesh.position.x = 1
  mesh.setMatrixAt(1, new T.Matrix4().makeRotationZ(Math.PI / 2).setPosition(2, 0, 0))
  let calls = 0
  const tip = anchor(
    'blade',
    (time, instance) => {
      calls++
      assert.equal(instance, 1)
      return new T.Vector3(1 + time, 0, 0)
    },
    1,
  )
  const rig = createAnchorRuntime()
  assert.throws(() => rig.sample(tip), /missing anchor/)
  rig.register('blade', mesh)
  const first = rig.sample(tip)
  assert.equal(first.cut, true)
  close(first.position, [1, 10, 6])
  assert.equal(rig.sample(tip), first)
  assert.equal(calls, 1)
  assert(Object.isFrozen(first) && Object.isFrozen(first.position))
  rig.begin(0.25)
  root.position.z += 1
  const next = rig.sample(tip)
  close(next.position, [0.25, 10, 7])
  close(next.velocity, [-3, 0, 4])
  close(next.direction, [-0.6, 0, 0.8])
  close([next.speed], [5])
  assert.equal(next.cut, false)
  rig.begin(0.5)
  mesh.count = 1
  assert.throws(() => rig.sample(tip), /instance index out of range/)
  mesh.count = 2
  assert(rig.sample(tip).cut)
  rig.dispose()
  mesh.geometry.dispose()
  mesh.material.dispose()
  mesh.dispose()
})

test('cuts discard displacement across teleports, resets, replacement and time reversal', () => {
  const rig = createAnchorRuntime({ teleportDistance: 1 })
  const blade = new T.Object3D()
  const offset = [0, 0.5, 0]
  const tip = anchor('blade', offset)
  offset[1] = 100
  rig.register('blade', blade)
  close(rig.sample(tip).position, [0, 0.5, 0])
  rig.begin(0.1)
  blade.position.x = 1
  assert.equal(rig.sample(tip).speed, 10)
  rig.begin(0.2)
  blade.position.x = 8
  const teleport = rig.sample(tip)
  assert.equal(teleport.cut, true)
  assert.equal(teleport.speed, 0)
  close(teleport.direction, [0, 0, 0])
  rig.begin(0.4)
  blade.position.x = 8.5
  close([rig.sample(tip).speed], [2.5])
  rig.begin(0.4)
  assert.equal(rig.sample(tip).speed, 0)
  rig.begin(0.2)
  assert(rig.sample(tip).cut)
  rig.register('blade', new T.Group())
  assert(rig.sample(tip).cut)
  rig.reset()
  assert(rig.sample(tip).cut)
  assert.throws(() => rig.sample(anchor('blade', [0, 0, 0], 0)), /InstancedMesh/)
  assert.throws(() => rig.sample(anchor('blade', () => [NaN, 0, 0])), /coordinates/)
  const recursive = anchor('blade', () => rig.sample(recursive).position)
  assert.throws(() => rig.sample(recursive), /cyclic/)
  rig.dispose()
  rig.dispose()
  assert(rig.disposed)
  assert.throws(() => rig.sample(tip), /disposed/)
})

test('ribbon follows world history with age taper, finite capacity, cuts and single-owner disposal', () => {
  const rig = createAnchorRuntime({ teleportDistance: 2 })
  const blade = new T.Group(),
    tip = anchor('blade', [0, 1, 0])
  rig.register('blade', blade)
  const ribbon = createAnchorRibbon(tip, {
    maxSamples: 8,
    duration: 1,
    width: 0.4,
    color: [2, 1, 0],
    tailColor: [0, 0, 1],
  })
  const parent = new T.Group()
  parent.position.x = 100
  parent.add(ribbon.mesh)
  parent.updateMatrixWorld(true)
  assert(ribbon.mesh.matrixWorld.equals(new T.Matrix4()))
  const { geometry, material } = ribbon.mesh
  const step = (t, x) => {
    rig.begin(t)
    blade.position.x = x
    ribbon.update(rig.sample(tip))
    assert(ribbon.size <= 8)
  }
  step(0, 0)
  assert(!ribbon.mesh.visible)
  step(0.5, 0.5)
  assert(ribbon.mesh.visible)
  assert.equal(geometry.drawRange.count, 6)
  const span = geometry.getAttribute('span'),
    color = geometry.getAttribute('stripTint')
  close([span.getW(1), span.getW(3)], [0.1, 0.2])
  close([color.getX(0), color.getZ(0), color.getW(0)], [1, 0.5, 0.5])
  close([color.getX(3), color.getZ(3), color.getW(3)], [2, 0, 1])
  step(0.5, 0.55)
  assert.equal(ribbon.size, 2)
  for (let i = 51; i <= 175; i++) step(i / 100, i / 100)
  close([geometry.getAttribute('position').getX(0), span.getW(1)], [0.75, 0])
  assert.equal(geometry.drawRange.count, (ribbon.size - 1) * 6)
  step(2, 10)
  assert(!ribbon.mesh.visible)
  assert.equal(ribbon.size, 1)
  step(2.5, 11)
  step(3, 11)
  step(3.5, 11)
  assert(!ribbon.mesh.visible)
  ribbon.reset()
  assert.equal(ribbon.size, 0)
  let freed = 0
  geometry.addEventListener('dispose', () => freed++)
  material.addEventListener('dispose', () => freed++)
  ribbon.dispose()
  ribbon.dispose()
  assert(ribbon.disposed)
  assert.equal(freed, 2)
  assert.equal(ribbon.mesh.parent, null)
  assert.throws(() => ribbon.reset(), /disposed/)
  rig.dispose()
})

test('minimum history and invalid link or ribbon options', () => {
  const tip = anchor('blade')
  const ribbon = createAnchorRibbon(tip, { maxSamples: 2, additive: false })
  for (let i = 0; i < 30; i++) ribbon.update({ time: i / 60, position: [i, 0, 0], cut: false })
  assert.equal(ribbon.size, 2)
  assert.equal(ribbon.mesh.material.blending, T.NormalBlending)
  ribbon.dispose()
  for (const opts of [
    { maxSamples: 1 },
    { maxSamples: 1025 },
    { color: [1, -1, 1] },
    { duration: 0 },
    { opacity: 2 },
    { width: NaN },
  ]) {
    assert.throws(() => createAnchorRibbon(tip, opts), /ribbon/)
  }
  assert.throws(() => anchor('blade', [0, 0, 0], -1), /instance/)
  assert.throws(() => anchor('blade', [0, Infinity, 0]), /coordinates/)
  assert.throws(() => createAnchorRuntime({ teleportDistance: 0 }), /distance/)
})

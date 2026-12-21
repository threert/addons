import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three/webgpu'
import { defineMotion } from '../../src/webgpu/motion/index.ts'

function near(a, b, e = 1e-6) {
  assert.equal(a.length, b.length)
  for (let i = 0; i < a.length; i++) assert(Math.abs(a[i] - b[i]) < e, `${a} vs ${b}`)
}
const instances = n => new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicNodeMaterial(), n)

test('an absolute mesh channels XYZ radians and quaternion into a manual matrix and detached offsets', () => {
  const root = new T.Group(),
    mesh = new T.Mesh()
  root.scale.set(3, 2, 1)
  root.position.x = 7
  mesh.matrixAutoUpdate = false
  root.add(mesh)
  const params = { gain: 2 }
  const source = defineMotion({
    sample({ time, params, dt, index, count, seed }, target) {
      assert.equal(index, 0)
      assert.equal(count, 1)
      assert.equal(seed, 9)
      target.position.set(time * params.gain, dt, 0)
      target.rotation.z = Math.PI / 2
      target.scale.set(2, 4, 1)
    },
  })
  const player = source.bind(mesh, { seed: 9, params })
  const read = player.anchor(0, [1, 0, 0])
  const original = read()
  near(original.position, [7, 4, 0])
  params.gain = 4
  player.update(0.25)
  near(read().position, [10, 4.5, 0])
  near(original.position, [7, 4, 0])
  assert.equal(read().segment, original.segment)
  player.seek(0.125)
  assert(read().segment > original.segment)
  near(read().position, [8.5, 4, 0])
  assert.throws(() => source.bind(mesh), /unbound/)
  player.dispose()
  player.dispose()
  assert.throws(read, /disposed/)
  const next = defineMotion({
    sample(_, o) {
      o.quaternion.set(0, 0, 2, 2)
    },
  }).bind(mesh)
  near(mesh.quaternion.toArray(), [0, 0, Math.SQRT1_2, Math.SQRT1_2])
  near(mesh.matrix.elements, new T.Matrix4().makeRotationZ(Math.PI / 2).elements)
  next.dispose()
})

test('one batched instance write per sample, active prefix only, exact parent shear and stable streams', () => {
  const mesh = instances(6),
    other = instances(5)
  mesh.count = 5
  mesh.position.set(3, 4, 5)
  mesh.rotation.y = 0.8
  mesh.scale.set(1, 2, 3)
  const parent = new T.Group()
  parent.scale.set(2, 3, 1)
  parent.add(mesh)
  const definition = defineMotion({
    sample({ time, index, random, count }, o) {
      assert.equal(count, 5)
      o.position.set(index + time, random(0), random(1))
      o.rotation.set(0.2, 0.3, index)
      o.scale.set(2, 0.25, 1)
    },
  })
  const untouched = mesh.instanceMatrix.array.slice(80)
  const initial = mesh.instanceMatrix.version
  const a = definition.bind(mesh, { seed: 419 })
  const b = definition.bind(other, { seed: 419 })
  mesh.computeBoundingSphere()
  a.seek(10)
  b.seek(10)
  assert.equal(mesh.boundingSphere, null)
  assert.equal(mesh.instanceMatrix.version - initial, 2)
  assert.deepEqual(mesh.instanceMatrix.array.slice(0, 80), other.instanceMatrix.array)
  assert.deepEqual(mesh.instanceMatrix.array.slice(80), untouched)
  assert.notEqual(mesh.instanceMatrix.array[13], mesh.instanceMatrix.array[29])
  const m = new T.Matrix4()
  mesh.getMatrixAt(4, m)
  mesh.updateWorldMatrix(true, false)
  const expected = new T.Vector3(0.2, 0.17, 0.9).applyMatrix4(m).applyMatrix4(mesh.matrixWorld)
  near(a.anchor(4, [0.2, 0.17, 0.9])().position, expected.toArray())
  assert.throws(() => a.anchor(5), /index/)
  mesh.count = 4
  assert.throws(() => a.update(1), /resizing/)
  a.dispose()
  b.dispose()
})

test('deterministic fixed ticks, incremental seeks and private per-instance state', () => {
  const left = instances(4),
    right = instances(4)
  let created = 0,
    steps = 0
  const params = { g: 1 }
  const source = defineMotion({
    simulate: {
      hz: 120,
      maxSteps: 120,
      create({ index, time, random }) {
        created++
        assert.equal(time, 0)
        return { x: index, y: random(), v: 0 }
      },
      step(s, { index, dt, time, step, params }) {
        steps++
        assert.equal(s.x, index)
        assert.equal(dt, 1 / 120)
        assert.equal(time, step / 120)
        s.v += params.g * dt
        s.y += s.v * dt
      },
    },
    sample({ alpha, step }, o, s) {
      o.position.set(s.x, s.y, step + alpha)
    },
  })
  const a = source.bind(left, { params }),
    b = source.bind(right, { params })
  assert.equal(created, 8)
  for (let i = 0; i < 60; i++) a.update(1 / 60)
  b.seek(1)
  assert.equal(created, 8)
  assert.equal(steps, 8 * 120)
  assert.deepEqual(left.instanceMatrix.array, right.instanceMatrix.array)
  b.seek(1.004)
  assert.equal(steps, 8 * 120)
  near([right.instanceMatrix.array[14]], [120.48], 1e-5)
  const original = right.instanceMatrix.array.slice()
  assert.throws(() => b.seek(4), /budget/)
  assert.equal(b.time, 1.004)
  assert.deepEqual(right.instanceMatrix.array, original)
  b.seek(0.5)
  assert.equal(created, 12)
  b.seek(1)
  assert.deepEqual(left.instanceMatrix.array, right.instanceMatrix.array)
  params.g = 2
  b.reset()
  b.seek(1)
  assert.notDeepEqual(left.instanceMatrix.array, right.instanceMatrix.array)
  a.dispose()
  b.dispose()
})

test('a failed sample never partially commits, a failed integrator requires reset', () => {
  const mesh = instances(3)
  let invalid = false
  const player = defineMotion({
    sample({ index, time }, o) {
      o.position.set(time, index, invalid && index === 2 ? NaN : 0)
    },
  }).bind(mesh)
  const before = mesh.instanceMatrix.array.slice()
  invalid = true
  assert.throws(() => player.seek(1), /finite/)
  assert.equal(player.time, 0)
  assert.deepEqual(before, mesh.instanceMatrix.array)
  assert.throws(() => player.update(-1), /nonnegative/)
  player.dispose()
  const solver = defineMotion({
    simulate: {
      hz: 10,
      create: () => ({ x: 0 }),
      step(s) {
        s.x++
        if (invalid) throw new Error('bad step')
      },
    },
    sample(_, o, s) {
      o.position.x = s.x
    },
  }).bind(mesh)
  assert.throws(() => solver.update(0.1), /bad step/)
  assert.throws(() => solver.update(0.1), /reset/)
  invalid = false
  solver.reset()
  solver.update(0.1)
  assert.equal(mesh.instanceMatrix.array[12], 1)
  solver.dispose()
})

test('invalid callback contracts and unsupported GPU binding fail without retaining a mesh', () => {
  const mesh = new T.Mesh()
  assert.throws(() => defineMotion({ sample() {}, gpu() {} }), /GPU/)
  assert.throws(() => defineMotion({ sample() {}, simulate: { hz: 0, create() {}, step() {} } }), /integer/)
  assert.throws(() => defineMotion({ gpu: () => ({}) }).bind(mesh), /node material/)
  for (const sample of [
    (_, o) => o.quaternion.set(0, 0, 0, 0),
    (_, o) => o.quaternion.set(0, 1, Infinity, 1),
    (_, o) => o.scale.setScalar(NaN),
    (_, o) => o.position.set(0, 1, Infinity),
    async () => {},
    () => ({ position: [1, 2, 3] }),
  ])
    assert.throws(() => defineMotion({ sample }).bind(mesh))
  const sample = defineMotion({ sample() {} })
  assert.throws(() => sample.bind(mesh, { params: { gain: NaN } }), /finite/)
  assert.throws(() => sample.bind(mesh, { seed: -1 }), /seed/)
  sample.bind(mesh).dispose()
})

test('a long run of fractional updates lands on the same exact tick as an absolute seek', () => {
  const mesh = new T.Mesh()
  const player = defineMotion({
    simulate: {
      hz: 120,
      maxSteps: 10000,
      create: () => ({ ticks: 0 }),
      step: s => {
        s.ticks++
      },
    },
    sample({ alpha }, o, state) {
      o.position.set(state.ticks, alpha, 0)
    },
  }).bind(mesh)
  for (let i = 0; i < 3600; i++) player.update(1 / 60)
  assert.equal(player.time, 60)
  near(mesh.position.toArray(), [7200, 0, 0])
  player.reset()
  player.seek(60)
  near(mesh.position.toArray(), [7200, 0, 0])
  player.dispose()
})

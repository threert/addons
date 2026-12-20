import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three/webgpu'
import { VfxRuntime, threeBinding } from '../../src/webgpu/index.ts'
import { encodeMesh, matrixTag } from '../../src/webgpu/multi/affine.ts'
import { definition, resources } from '../multi/fixture.ts'
import { basic, measure, mock } from './probe.mjs'

function near(actual, expected, epsilon = 2e-6) {
  assert.equal(actual.length, expected.length)
  for (let i = 0; i < expected.length; i++) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) <= epsilon * Math.max(1, Math.abs(expected[i])),
      'entry ' + i + ' expected ' + expected[i] + ' got ' + actual[i],
    )
  }
}
function columns(row) {
  if (row[11] === matrixTag) return [...row.slice(4, 7), ...row.slice(8, 11), ...row.slice(12, 15)]
  const q = new T.Quaternion().fromArray(row, 8).normalize(),
    s = new T.Vector3().fromArray(row, 12)
  return new T.Matrix3().setFromMatrix4(new T.Matrix4().makeRotationFromQuaternion(q).scale(s)).elements
}
function attach(d) {
  d.bindings = { joint: { type: 'point3', space: 'world', missing: 'freeze' } }
  d.layers.unit.inputs = { position: { binding: 'joint' } }
}
function bone() {
  const parent = new T.Group(),
    child = new T.Bone()
  parent.scale.set(2, 1, 0.75)
  child.rotation.z = Math.PI / 4
  parent.add(child)
  return child
}

test('mesh columns round-trip without corrupting either phase, tint, atlas or play clock', () => {
  const row = new Float32Array(24)
  for (const kind of ['orthogonal', 'sheared', 'reflected', 'collapsed']) {
    for (let i = 0; i < 64; i++) {
      const m = new T.Matrix4().makeRotationFromEuler(new T.Euler(i * 0.29, i * 0.57, i * 0.41))
      m.scale(new T.Vector3(kind === 'reflected' ? -1 : 1, 0.25 + i / 32, kind === 'collapsed' ? 0 : 1.25))
      if (kind === 'sheared') m.multiply(new T.Matrix4().makeShear(0.25, 0.1, 0.05, 0, 0.37, -0.12))
      const basis = new T.Matrix3().setFromMatrix4(m)
      for (let j = 0; j < row.length; j++) row[j] = j + 0.125
      const old = row.slice()
      encodeMesh(row, basis)
      assert.equal(row[11] === matrixTag, kind !== 'orthogonal')
      near(columns(row), basis.elements)
      for (const j of [0, 1, 2, 3, 7, 15, 16, 17, 18, 19, 20, 21, 22, 23]) assert.equal(row[j], old[j])
      if (kind === 'orthogonal') near(row.slice(4, 7), old.slice(4, 7))
    }
  }
  assert.throws(() => encodeMesh(row, new T.Matrix3().multiplyScalar(1e40)), RangeError)
})

test('binding-local and motion-local offsets agree under a sheared bone', () => {
  for (const channel of ['binding', 'motion']) {
    const child = bone(),
      d = basic(1)
    attach(d)
    const motion = d.layers.unit.settings.motion
    delete motion.velocity
    if (channel === 'motion') motion.position = [0, 1, 0]
    else d.layers.unit.inputs.position.offset = [0, 1, 0]
    measure(d, {}, { bindings: { joint: threeBinding(child) } }, ({ player, draw, batches }) => {
      for (const angle of [Math.PI / 4, 0.93, -0.14]) {
        child.rotation.z = angle
        player.update(0.05)
        draw()
        const expected = new T.Vector3(0, 1, 0).applyMatrix4(child.matrixWorld)
        near(batches()[0].data.slice(0, 3), expected.toArray())
      }
    })
  }
})

test('the right wing root remains on its pivot while its parent stretches and reflects', () => {
  const d = definition()
  attach(d)
  for (const scale of [
    [1, 1, 1],
    [2, 1, 1],
    [-1, 2, 1],
    [0, 2, 1],
  ]) {
    const bindings = { joint: { position: [0, 0, 0], scale, rotation: [0, 0, 0, 1] } }
    measure(d, {}, { bindings }, ({ player, draw, batches }) => {
      for (let step = 0; step < 3; step++) {
        player.update(0.25)
        draw()
        const body = batches().find(b => b.mesh.name === 'Shell | mesh').data,
          right = body.slice(48, 72)
        const root = new T.Vector3()
          .fromArray(right)
          .addScaledVector(new T.Vector3().fromArray(columns(right)), -0.5)
        near(root.toArray(), [body[0] + 0.15 * scale[0], body[1] + 0.18 * scale[1], body[2]])
      }
    })
  }
})

test('distributed curved paths orient each sheared bone and mesh at its own tangent', () => {
  const d = basic(5),
    socket = bone(),
    layer = d.layers.unit
  attach(d)
  d.paths = {
    route: {
      kind: 'bezier',
      from: [-1, 0, -6],
      to: [3, 2, -4],
      controls: [
        [1, 2, -6],
        [1, -1, -2],
      ],
      arcLength: true,
    },
  }
  layer.simulation = { path: { id: 'route', mode: 'distribute', stretchX: 0.75 } }
  delete layer.settings.motion.velocity
  layer.settings.motion.position = [0.11, 0.17, -0.2]
  const part = (layer.settings.output = {
    material: 'Shell',
    shape: { kind: 'mesh', mesh: 'Panel' },
    offset: [0.14, -0.19, 0.16],
    scale: [0.4, 0.3, 0.5],
    rotation: [0.2, 0.1, 0.3],
  })
  measure(d, {}, { bindings: { joint: threeBinding(socket) } }, ({ player, h, draw, batches }) => {
    for (const angle of [0.34, 0.81]) {
      socket.rotation.z = angle
      player.update(0.15)
      const stats = draw(),
        path = h.frame.paths.route
      assert.equal(stats.simulationSamples, 5)
      assert.equal(stats.motionSamples, 0)
      assert.equal(stats.submitted, 5)
      for (let i = 0; i < 5; i++) {
        const row = batches()[0].data.slice(24 * i, 24 * i + 24)
        const frame = path.sample(i / 4)
        const basis = new T.Matrix4()
          .makeRotationFromQuaternion(new T.Quaternion(...frame.rotation))
          .multiply(socket.matrixWorld.clone().setPosition(0, 0, 0))
        const center = new T.Vector3(0.11, 0.17, 0.2)
          .add(new T.Vector3(...part.offset))
          .applyMatrix4(basis)
          .add(new T.Vector3(...frame.position))
        const world = basis
          .multiply(new T.Matrix4().makeRotationFromEuler(new T.Euler(...part.rotation)))
          .scale(new T.Vector3((0.4 * 0.75 * path.length) / 4, 0.3, 0.5))
        near(row.slice(0, 3), center.toArray())
        near(columns(row), new T.Matrix3().setFromMatrix4(world).elements)
      }
    }
  })
})

test('runtime snapshots the same play quaternion for simulated and analytic layers', async () => {
  const d = basic(1),
    twin = (d.layers.sim = structuredClone(d.layers.unit))
  twin.simulation = { behaviors: [{ kind: 'force', value: [0, 0, 0] }] }
  d.timeline.sim = { kind: 'burst', layer: 'sim', count: 1 }
  const world = new VfxRuntime(mock, { mode: 'cpu' }),
    assets = resources()
  try {
    await world.replace([d], { assets, camera: new T.PerspectiveCamera() })
    const quaternion = [0, 0, 0, 1]
    world.play(d.id, { quaternion })
    const positions = () => {
      const row = [...world.graphics.particles.groups.values()][0].batch.data
      return [row[0], row[24]]
    }
    world.update(0.2)
    near(positions(), [0.2, 0.2])
    quaternion[2] = 1
    quaternion[3] = 0
    world.update(0.1)
    near(positions(), [0.3, 0.3])
  } finally {
    await world.dispose()
    assets.dispose()
  }
})

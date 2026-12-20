import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as T from 'three/webgpu'
import { QualityFrame } from '../../src/quality/index.ts'

class ReverseCamera extends T.PerspectiveCamera {
  get reversedDepth() {
    return true
  }
}
const adaptive = { quality: 'adaptive' }
function camera(system = T.WebGPUCoordinateSystem, reversed = false) {
  const Camera = reversed ? ReverseCamera : T.PerspectiveCamera
  const c = new Camera(90, 1, 1, 100)
  c.coordinateSystem = system
  c.updateProjectionMatrix()
  return c
}

for (const [name, system, reversed] of [
  ['WebGL', T.WebGLCoordinateSystem, false],
  ['WebGPU', T.WebGPUCoordinateSystem, false],
  ['WebGPU reversed depth', T.WebGPUCoordinateSystem, true],
]) {
  test(name + ' preserves tangent spheres on all clip planes', () => {
    const q = new QualityFrame()
    q.begin([camera(system, reversed)], adaptive)
    const d = (...args) => q.distance(...args)
    assert.equal(d(0, 0, -5, 1), 4)
    assert.equal(d(0, 0, 1, 2), 0)
    for (const [x, y, z, r] of [
      [0, 0, -0.5, 0.5],
      [0, 0, -101, 1],
      [5 + Math.SQRT2, 0, -5, 1],
      [-5 - Math.SQRT2, 0, -5, 1],
      [0, 5 + Math.SQRT2, -5, 1],
      [0, -5 - Math.SQRT2, -5, 1],
    ]) {
      assert.ok(Number.isFinite(d(x, y, z, r)), [x, y, z, r].join(','))
      assert.equal(d(x, y, z, r - 0.1), Infinity, [x, y, z, r].join(','))
    }
    assert.equal(d(0, 0, 5), Infinity)
    assert.equal(d(0, 0, -0.9), Infinity)
    assert.equal(d(0, 0, -105), Infinity)
  })
}

test('the camera union ranks candidates by their nearest contributing view, independently of order', () => {
  const q = new QualityFrame()
  const a = camera(),
    b = camera()
  b.position.z = 50
  const opts = { quality: 'adaptive', budgets: { meshes: 1 } }
  for (const views of [
    [a, b],
    [b, a],
  ]) {
    q.begin(views, opts)
    // Nearest eye is 2 units behind the sphere and faces the wrong direction.
    assert.equal(q.distance(0, 0, 2, 1), 47)
    assert.equal(q.distance(0, 0, -5, 1), 4)
    assert.equal(q.distance(0, 0, 53, 1), Infinity)
    const far = { id: 'a', kind: 'meshes', count: 1, bounds: { center: [0, 0, 2], radius: 1 } }
    const near = { id: 'z', kind: 'meshes', count: 1, bounds: { center: new T.Vector3(0, 0, -5), radius: 1 } }
    q.request(far)
    q.request(near)
    q.request({ ...far, id: 'off', priority: 100, bounds: { center: [0, 0, 53], radius: 1 } })
    const {
      byKind: { meshes },
    } = q.resolve()
    assert.equal(meshes.requested, 3)
    assert.equal(meshes.culled, 1)
    assert.equal(meshes.budgeted, 1)
    assert.equal(q.grant('z'), 1)
    assert.equal(q.grant('a'), 0)
    assert.equal(q.grant('off'), 0)
  }
  q.begin([a], opts)
  assert.equal(q.distance(0, 0, 2), Infinity)
  assert.equal(q.resources.views, 1)
  assert.equal(q.resources.viewCapacity, 2)
  q.begin([], { ...opts, views: [b] })
  assert.equal(q.distance(0, 0, 2), 0)
  q.begin(undefined, { ...opts, views: [b] })
  assert.equal(q.distance(0, 0, 2), 48)
})

test('parented camera snapshots update between frames and retain custom sub-frusta', () => {
  const rig = new T.Group(),
    left = camera(),
    right = camera()
  rig.position.set(20, 3, 0)
  rig.rotation.y = Math.PI / 2
  left.position.x = 1
  left.setViewOffset(200, 100, 0, 0, 100, 100)
  right.position.x = 1
  right.setViewOffset(200, 100, 100, 0, 100, 100)
  rig.add(left, right)
  const q = new QualityFrame()
  q.begin([left], adaptive)
  // Rig rotates local negative Z onto negative X, local negative X onto positive Z.
  assert.equal(q.distance(15, 3, 2), Math.sqrt(34))
  assert.equal(q.distance(15, 3, -4), Infinity)
  q.begin([left, right], adaptive)
  assert.equal(q.distance(15, 3, -4), Math.sqrt(34))
  rig.position.x = 0
  assert.equal(q.distance(15, 3, 2), Math.sqrt(34))
  q.begin([left, right], adaptive)
  assert.equal(q.distance(15, 3, 2), Infinity)
  assert.equal(q.distance(-5, 3, 2), Math.sqrt(34))
})

test('candidate and whole-window culls consume no draw slots or distance thinning', () => {
  const q = new QualityFrame()
  q.begin([camera()], { ...adaptive, budget: 5, budgets: { arcs: 2 } })
  assert.equal(q.probe('particles', 0, 0, 10, 1, 197), Infinity)
  assert.equal(q.visible('particles', 0, 0, 10, 1), false)
  assert.equal(q.visible('particles', 0, 0, -2, 1), true)
  const distance = q.probe('particles', 0, 0, -26, 1, 8)
  assert.equal(distance, 25)
  q.request({ id: 'point', kind: 'particles', count: 1 })
  q.request({ id: 'layer', kind: 'particles', count: 8, distance, importance: 'detail' })
  q.request({ id: 'out', kind: 'arcs', count: 500, priority: 10, bounds: { center: [0, 0, 10], radius: 2 } })
  q.request({ id: 'unbounded', kind: 'arcs', count: 2, priority: 1 })
  const stats = q.resolve()
  assert.equal(q.grant('point'), 1)
  assert.equal(q.grant('layer'), 4)
  assert.equal(q.grant('unbounded'), 2)
  assert.deepEqual(stats.byKind.particles, {
    requested: 207,
    visible: 9,
    drawn: 5,
    budgeted: 4,
    thinned: 4,
    culled: 198,
    primary: 1,
    primaryDrawn: 1,
  })
  assert.deepEqual(stats.byKind.arcs, {
    requested: 502,
    visible: 2,
    drawn: 2,
    budgeted: 0,
    thinned: 0,
    culled: 500,
    primary: 2,
    primaryDrawn: 2,
  })
})

test('a camera with a fixed local matrix follows its moving parent', () => {
  const q = new QualityFrame(),
    rig = new T.Group(),
    pivot = new T.Group(),
    view = camera()
  rig.add(pivot)
  pivot.add(view)
  pivot.position.x = 5
  pivot.updateMatrix()
  pivot.matrixAutoUpdate = false
  view.updateMatrix()
  view.matrixAutoUpdate = false
  q.begin([view], adaptive)
  assert.equal(q.distance(5, 0, -4), 4)
  rig.position.x = 100
  q.begin([view], adaptive)
  assert.equal(q.distance(105, 0, -4), 4)
  assert.equal(q.distance(5, 0, -4), Infinity)
  pivot.matrixWorldAutoUpdate = false
  pivot.matrixWorld.makeTranslation(30, 0, 0)
  q.begin([view], adaptive)
  assert.equal(q.distance(30, 0, -4), 4)
})

test('no view or full mode leaves offscreen work eligible, malformed spheres fail early', () => {
  const q = new QualityFrame()
  q.begin([camera()])
  assert.equal(q.distance(0, 0, 6, 1), 5)
  q.begin([], adaptive)
  assert.equal(q.distance(0, 0, 6, 1), 0)
  assert.throws(() => q.distance(NaN, 0, 0, 0), RangeError)
  assert.throws(() => q.distance(0, 0, Infinity, 0), RangeError)
  assert.throws(() => q.distance(0, 0, 0, -1), RangeError)
  q.begin([camera()])
  assert.equal(q.distance(Number.MAX_VALUE, 0, 0), Number.MAX_VALUE)
  const broken = camera()
  broken.position.set(NaN, 0, 0)
  assert.throws(() => q.begin([camera(), broken], adaptive), /non-finite/i)
  assert.equal(q.resources.views, 0)
  assert.throws(() => q.begin({}, adaptive), TypeError)
})

test('thousands of displaced edge samples retain every sphere with an interior visible point', () => {
  const q = new QualityFrame()
  const viewer = camera()
  viewer.position.set(1e5, -250, 90)
  viewer.rotation.set(0.125, -0.6, 0.2)
  viewer.setViewOffset(1920, 1080, 320, 150, 1100, 820)
  q.begin([viewer], adaptive)
  const p = new T.Vector3(),
    axis = new T.Vector3()
  for (let i = 1; i <= 4000; i++) {
    // Generate known-visible NDC points and move each corresponding sphere
    // centre by one full radius, including grazing contacts at x/y/z limits.
    p.set(i % 2 ? 1 : -1, Math.sin(1.3 * i), (i % 101) / 100).unproject(viewer)
    axis.set(Math.sin(i), Math.cos(i), Math.sin(0.7 * i)).normalize()
    const radius = (i % 37) * 0.075
    p.addScaledVector(axis, radius)
    assert.ok(Number.isFinite(q.distance(p.x, p.y, p.z, radius)), 'sample ' + i)
  }
})

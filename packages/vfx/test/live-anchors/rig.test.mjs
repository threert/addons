import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three/webgpu'
import { VfxPlayer, compileEffect, compileLibrary } from '../../src/index.ts'
import { HistoryCursor } from '../../src/history.ts'
import { transformPoint, worldTransform } from '../../src/spatial/transform.ts'
import { anchorTrail, createLiveAnchors, weaponAnchors } from '../../src/webgpu/anchors/index.ts'
import { createPath } from '../../src/spatial/path.ts'
import { sword } from '../weapon-ribbon/effect.ts'
import { arena } from './arena.mjs'

const O = [0, 0, 0],
  X = [1, 0, 0]
const close = (a, b, eps = 1e-8) => assert(Math.abs(a - b) < eps, a + ' vs ' + b)
const same = (a, b, eps) => a.forEach((v, i) => close(v, b[i], eps))
const error = pointer => e => e.pointer === pointer
const asMatrix = o => new T.Matrix4().compose(o.position, o.quaternion, o.scale)
const pair = o => weaponAnchors(o, { grip: O, tip: X })

test('parent-local slerp preserves rigid blade length and shared resolver snapshots', () => {
  const hand = new T.Bone(),
    weapon = new T.Object3D(),
    socket = new T.Bone()
  hand.add(weapon)
  weapon.add(socket)
  socket.position.x = 1
  let calls = 0
  const rig = createLiveAnchors({
    ...pair(() => {
      calls++
      return weapon
    }),
    child: socket,
  })
  const original = rig.current
  hand.rotation.z = Math.PI
  hand.position.y = 2
  rig.capture(1)
  assert.equal(calls, 2)
  const half = rig.sample(0.5)
  same(half.poses.tip.position, [0, 2, 0])
  same(half.poses.child.position, [0, 2, 0])
  same(half.poses.grip.position, [0, 1, 0])
  same(original.poses.tip.position, X)
  assert(Object.isFrozen(half.poses.tip.position))
  hand.position.x = 100
  same(rig.sample(2).poses.tip.position, [-1, 2, 0])
  assert.equal(rig.bindings.tip(), original.poses.tip)
  const steps = []
  const value = rig.advanceTo(1, (dt, f) => {
    steps.push(dt)
    assert.equal(rig.bindings.tip(), f.poses.tip)
    return f.time
  })
  assert.equal(value, 1)
  assert.equal(steps.length, 32)
  close(
    steps.reduce((a, b) => a + b),
    1,
  )
  assert.equal(calls, 2)
})

test('nonuniform parents, reflection, zero scale and a manually supplied sheared world matrix remain affine', () => {
  const a = new T.Group(),
    b = new T.Bone(),
    c = new T.Object3D()
  a.add(b)
  b.add(c)
  a.scale.set(-2, 0.741, 1.27)
  a.rotation.set(0.07, 0.21, -0.4)
  b.position.set(0.2, -0.4, 0.6)
  c.position.z = -0.2
  const rig = createLiveAnchors(pair(c))
  b.rotation.y = Math.PI
  rig.capture(0.2)
  const expected = new T.Vector3(...X).applyMatrix4(
    asMatrix(a)
      .multiply(
        new T.Matrix4().compose(
          b.position,
          new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), Math.PI / 2),
          b.scale,
        ),
      )
      .multiply(asMatrix(c)),
  )
  same(rig.sample(0.1).poses.tip.position, expected.toArray())
  a.scale.x = 0
  rig.capture(0.3)
  same(
    transformPoint(rig.sample(0.3).poses.grip, X),
    new T.Vector3(...X).applyMatrix4(asMatrix(a).multiply(asMatrix(b)).multiply(asMatrix(c))).toArray(),
  )
  b.matrixWorldAutoUpdate = false
  b.matrixWorld.set(1, 0.3, 0, 4, 0.1, 1.2, 0, 3, 0, 0, 0, 2, 0, 0, 0, 1)
  const captured = rig.capture(0.4)
  same(captured.poses.tip.position, [5, 3.1, 2])
  assert.equal(captured.poses.grip.segment, 1)
  b.matrixWorld.makeTranslation(1, 2, 3)
  c.matrixAutoUpdate = false
  c.matrix.makeTranslation(2, 0, 0)
  same(rig.capture(0.5).poses.tip.position, [4, 2, 3])
  assert(rig.sample(0.45).poses.tip.position.every(Number.isFinite))
})

test('equal-time pose correction, explicit cuts, independent blades and reparenting never bridge a discontinuity', () => {
  const l = new T.Group(),
    r = new T.Group(),
    other = new T.Group()
  const rig = createLiveAnchors({ ...pair(l), other: r }, { teleportDistance: 2 })
  l.position.x = 0.4
  rig.advance(0.1, () => {})
  l.position.x = 0.9
  const corrected = rig.advance(0, (dt, f) => {
    assert.equal(dt, 0)
    return f
  })
  assert.equal(rig.size, 2)
  same(corrected.poses.tip.position, [1.9, 0, 0])
  l.position.x = 5
  r.position.y = 1
  assert.deepEqual(rig.capture(0.2).cuts, ['grip', 'tip'])
  same(rig.sample(0.15).poses.tip.position, [1.9, 0, 0])
  same(rig.sample(0.15).poses.other.position, [0, 0.5, 0])
  other.position.z = 1
  other.add(l)
  assert.deepEqual(rig.capture(0.3).cuts, ['grip', 'tip'])
  same(rig.sample(0.2999).poses.tip.position, [6, 0, 0])
  same(rig.sample(0.3).poses.tip.position, [6, 0, 1])
  rig.cut('other')
  assert.deepEqual(rig.capture(0.4).cuts, ['other'])
  rig.rebind(pair(r))
  same(rig.capture(0.5).poses.tip.position, [1, 1, 0])
  assert.deepEqual(rig.reset().cuts, ['grip', 'tip', 'other'])
  assert.equal(rig.size, 1)
  assert.equal(rig.current.time, 0)
})

test('fixed grid retains authored keys, clamps reads and conserves the clock on irregular host frames', () => {
  const node = new T.Group(),
    rig = createLiveAnchors(pair(node), { hz: 100, maxSteps: 64 })
  const emitted = []
  for (const t of [0.007, 0.018, 0.026, 0.047]) {
    node.position.x = t
    rig.capture(t)
  }
  rig.advanceTo(0.04, (_dt, f) => {
    same(rig.bindings.grip().position, [f.time, 0, 0])
    emitted.push(f.time)
  })
  assert.deepEqual(emitted, [0.007, 0.01, 0.018, 0.02, 0.026, 0.03, 0.04])
  const short = rig.advanceTo(0.047, dt => dt)
  close(short, 0.007)
  let elapsed = 0
  for (let i = 0; i < 120; i++)
    rig.advance(1 / 60, dt => {
      elapsed += dt
    })
  close(elapsed, 2)
  assert.equal(rig.size, 64)
  assert.equal(rig.sample(0), rig.oldest)
})

test('long-frame sampling prioritizes exact cuts, then authored keys before interpolation', () => {
  const node = new T.Group(),
    rig = createLiveAnchors(pair(node), { maxSteps: 3 })
  rig.capture(0.017)
  rig.cut()
  rig.capture(0.036)
  rig.capture(0.548)
  const times = []
  rig.advanceTo(0.548, (_, f) => times.push(f.time))
  assert.deepEqual(times, [0.017, 0.036, 0.548])
  rig.capture(0.551)
  rig.capture(0.561)
  rig.cut()
  rig.capture(0.591)
  rig.capture(0.898)
  rig.capture(11)
  times.length = 0
  rig.advanceTo(11, (_, f) => times.push(f.time))
  assert.equal(times.length, 3)
  assert(times.includes(0.591))
  assert.equal(times.at(-1), 11)
  const exact = createLiveAnchors(pair(node), { hz: 128 })
  exact.advance(0.007812, () => {})
  times.length = 0
  exact.advance(0.000002, (_, f) => times.push(f.time))
  assert.deepEqual(times, [0.007813, 0.007814])
})

test('bad sources, stale history, rewind and reentrant changes fail before corrupting the cursor', () => {
  const o = new T.Bone(),
    rig = createLiveAnchors(pair(o), { capacity: 2 })
  assert.throws(() => createLiveAnchors({ a: {} }), error('/anchors/sources/a'))
  assert.throws(() => createLiveAnchors(pair(o), { hz: 0 }), error('/anchors/hz'))
  assert.throws(() => createLiveAnchors(pair(o), { maxSteps: -1 }), error('/anchors/maxSteps'))
  assert.throws(
    () => createLiveAnchors(pair(o), { teleportDistance: NaN }),
    error('/anchors/teleportDistance'),
  )
  assert.throws(() => worldTransform({ position: O, segment: -1 }), error('/transform/segment'))
  assert.throws(() => rig.cut('missing'), error('/anchors/sources/missing'))
  assert.throws(() => rig.rebind({ grip: null, tip: 1 }), error('/anchors/sources/tip'))
  assert.throws(() => rig.capture(-1), error('/anchors/time'))
  assert.throws(() => rig.advance(-1, () => {}), error('/anchors/dt'))
  rig.capture(0.2)
  assert.throws(() => rig.capture(0.1), error('/anchors/time'))
  assert.throws(() => rig.advanceTo(0.21, () => {}), error('/anchors/time'))
  assert.throws(() => rig.advanceTo(0.1, () => rig.capture(0.4)), error('/anchors'))
  rig.capture(0.4)
  assert.throws(() => rig.advanceTo(0.4, () => {}), error('/anchors/capacity'))
  const fresh = rig.reset(0.4)
  same(fresh.poses.grip.position, O)
  o.position.x = Infinity
  assert.throws(() => rig.capture(0.5), error('/anchors/sources/grip/position/x'))
  assert.equal(rig.latest, fresh)
})

test('segment propagation reaches nested ribbon windows and pauses, while released tails stay on the old weapon', () => {
  const node = new T.Group(),
    rig = createLiveAnchors(pair(node))
  const child = sword(),
    parent = {
      id: 'Parent',
      bindings: child.bindings,
      parts: {
        katana: {
          effect: child.id,
          bindings: {
            grip: { binding: 'grip' },
            tip: { binding: 'tip' },
          },
        },
      },
    }
  const p = new VfxPlayer(),
    play = p.play(compileLibrary([child, parent]).get('Parent'), { bindings: rig.bindings })
  const advance = dt => rig.advance(dt, step => p.update(step))
  const ribbon = () => play.frame.parts[0].frame.ribbons[0]
  advance(0)
  const first = ribbon().segment
  rig.cut()
  node.position.x = 4
  advance(0.1)
  assert.notEqual(ribbon().segment, first)
  const before = ribbon()
  advance(0.71)
  assert.equal(ribbon().phase, 'tail')
  rig.cut()
  node.position.x = -7
  advance(0.01)
  assert.equal(ribbon().segment, before.segment)
  same(ribbon().from, before.from)
  p.dispose()
})

test('missing dynamic sources obey freeze and drain policies, reacquisition starts a new segment', () => {
  const weapon = new T.Group(),
    player = new VfxPlayer()
  let source = weapon
  const rig = createLiveAnchors(pair(() => source))
  const def = sword()
  const drain = player.play(compileEffect(def), { bindings: rig.bindings })
  for (const input of Object.values(def.bindings)) input.missing = 'freeze'
  const freeze = player.play(compileEffect(def), { bindings: rig.bindings })
  const step = dt => player.update(dt)
  rig.advance(0.02, step)
  const before = freeze.frame.ribbons[0]
  source = null
  rig.advance(0.01, step)
  assert.equal(drain.state, 'draining')
  same(freeze.frame.ribbons[0].to, before.to)
  source = weapon
  weapon.position.y = 1.5
  rig.advance(0.01, step)
  assert.notEqual(freeze.frame.ribbons[0].segment, before.segment)
  same(freeze.frame.ribbons[0].to, [1, 1.5, 0])
  player.dispose()
})

test('local wake history cannot connect different weapon segments', () => {
  const h = new HistoryCursor()
  h.push(0, O, 1)
  assert(h.push(0.2, X, 1).extent > 0.9)
  const reset = h.push(0.2, [10, 0, 0], 2)
  assert.equal(reset.extent, 0)
  assert(reset.points.every(p => p[0] === 10))
})

test('material ribbon paths follow the playback cursor, stop at cuts and ignore future preloaded poses', () => {
  const weapon = new T.Group(),
    rig = createLiveAnchors(pair(weapon), { hz: 100 })
  const trail = anchorTrail('tip', { duration: 0.2, segments: 8, prefix: 'gold' })
  const connections = trail.connect(rig)
  const path = () =>
    createPath(trail.path, new Map(Object.entries(connections).map(([k, get]) => [k, get()])))
  assert.deepEqual(Object.keys(connections), Object.keys(trail.bindings))
  const delayed = rig.delayed('tip', 0.075)
  weapon.position.x = 1
  rig.capture(0.1)
  weapon.position.x = 7
  rig.cut()
  rig.capture(0.2)
  weapon.position.x = 8
  rig.capture(0.3)
  assert.equal(path().length, 0)
  rig.advanceTo(0.1, () => {})
  same(delayed().position, [1.25, 0, 0])
  close(path().length, 1)
  rig.advanceTo(0.2, () => {})
  assert.equal(path().length, 0)
  same(delayed().position, [8, 0, 0])
  rig.advanceTo(0.24, () => {})
  same(path().from, [8, 0, 0])
  same(path().to, [8.4, 0, 0])
  close(path().length, 0.4)
  assert.throws(() => rig.delayed('missing', 0.01), error('/anchors/sources/missing'))
  assert.throws(() => rig.delayed('tip', -1), error('/anchors/delay'))
  assert.throws(() => anchorTrail('tip', { duration: 0.2, segments: 129 }), error('/trail/segments'))
})

test('176 moving blade samples and 175 interpolated midpoints match independent Three.js matrices', () => {
  const { rows, tip } = arena(),
    node = new T.Bone()
  const rig = createLiveAnchors(weaponAnchors(node, { guard: O, tip }))
  let last
  for (const row of rows) {
    node.position.fromArray(row.position)
    node.quaternion.fromArray(row.rotation).normalize()
    node.scale.fromArray(row.scale)
    const key = rig.capture(row.time)
    const exact = new T.Vector3(...tip).applyMatrix4(asMatrix(node))
    same(key.poses.tip.position, exact.toArray())
    if (last) {
      const time = Math.round((row.time + last.time) * 5e5) / 1e6
      const f = (time - last.time) / (row.time - last.time)
      const q = new T.Quaternion(...last.rotation).normalize().slerp(node.quaternion, f)
      const expected = new T.Vector3(...tip)
        .multiply(new T.Vector3(...last.scale).lerp(node.scale, f))
        .applyQuaternion(q)
        .add(new T.Vector3(...last.position).lerp(node.position, f))
      same(rig.sample(time).poses.tip.position, expected.toArray())
    }
    last = row
  }
})

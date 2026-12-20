import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import { createMotion } from '../../src/motion.ts'
import { large } from '../../src/model.ts'
import { motionHull } from '../../src/quality/bounds.ts'
import { QualityFrame } from '../../src/quality/index.ts'
import { camera, emitter } from './fixture.mjs'

const adaptive = { quality: 'adaptive' }

test('cluster classification distinguishes containment from overlap, even across views', () => {
  const q = new QualityFrame(),
    front = camera(),
    back = camera()
  back.rotation.y = Math.PI
  back.position.z = 2
  q.begin([front], adaptive)
  assert.equal(q.classify(0, 0, -10, 1), 'inside')
  assert.equal(q.classify(0, 0, 10, 1), 'outside')
  assert.equal(q.classify(10, 0, -10, 1), 'intersect')
  assert.equal(q.classify(0, 0, -0.1, 0.05), 'intersect')
  assert.equal(q.classify(0, 0, -200, 1), 'intersect')
  assert.equal(q.classify(0, 0, -201, 1), 'intersect')
  assert.equal(q.classify(0, 0, -202, 1), 'outside')
  assert.equal(q.measure(0, 0, -10, 0.5), 9.5)
  assert.equal(q.visible('particles', 0, 0, 10, 1, 125), false)
  assert.equal(q.resolve().culled, 125)
  assert.throws(() => q.classify(0, 0, 0, 1), /gather/i)
  q.begin([front, back], adaptive)
  assert.equal(q.classify(0, 0, 10, 1), 'inside')
  assert.equal(q.classify(0, 0, 1, 0.1), 'outside')
  assert.equal(q.anchorDistance(0, 0, 1), 1)
  assert.equal(q.classify(0, 0, 1, 2), 'intersect')
  assert.equal(q.classify(0, 0, -10, 20), 'intersect')
  q.begin([front, back])
  assert.equal(q.classify(0, 0, 1, 0.1), 'inside')
  assert.equal(q.lowerDistance, 0.9)
  assert.equal(q.upperDistance, 1.1)
  q.begin([], adaptive)
  assert.equal(q.upperDistance, 0)
  assert.equal(q.classify(500, 0, 0, 10), 'inside')
  assert.equal(q.measure(500, 0, 0, 10), 0)
  assert.throws(() => q.classify(0, 0, 0, -1), RangeError)
  assert.equal(q.resolve().requested, 0)
})

test('inside distance skips noncontributing eyes even when they are nearer', () => {
  const q = new QualityFrame(),
    a = camera(),
    b = camera()
  b.position.z = 50
  q.begin([a, b], adaptive)
  assert.equal(q.classify(0, 0, 10, 2), 'inside')
  assert.equal(q.lowerDistance, 38)
  assert.equal(q.upperDistance, 42)
  assert.equal(q.classify(0, 0, 10, 2, true), 'intersect')
  assert.equal(q.classify(0, 0, 15, 2, true), 'inside')
  assert.equal(q.lowerDistance, 33)
  assert.equal(q.upperDistance, 37)
  assert.equal(q.measure(0, 0, 9, 1), 40)
  assert.equal(q.measure(0, 0, 9, 1), q.distance(0, 0, 9, 1))
})

test('a classified hull never disagrees with a contained child sphere', () => {
  const q = new QualityFrame(),
    a = camera(),
    b = camera()
  b.position.set(80, 10, 35)
  b.rotation.y = 0.85
  let inside = 0,
    outside = 0,
    intersect = 0
  const views = [[a], [b], [a, b]]
  for (let k = 0; k < views.length; k++) {
    q.begin(views[k], adaptive)
    for (let i = 0; i < 600; i++) {
      const x = Math.cos(i * 0.64) * 90,
        y = Math.sin(i * 0.8) * 20,
        z = Math.sin(i * 0.29) * 140
      const radius = (i % 32) + 0.01
      const classification = q.classify(x, y, z, radius)
      if (classification === 'inside') inside++
      else if (classification === 'outside') outside++
      else {
        intersect++
        continue
      }
      for (let j = 0; j < 20; j++) {
        const r = radius * (j % 5) * 0.25,
          d = radius - r
        const cx = x + Math.sin(j) * Math.cos(i) * d
        const cy = y + Math.sin(j) * Math.sin(i) * d
        const cz = z + Math.cos(j) * d
        const actual = q.distance(cx, cy, cz, r)
        if (classification === 'outside') assert.equal(actual, Infinity)
        else {
          assert.ok(Number.isFinite(actual))
          assert.equal(q.measure(cx, cy, cz, r), actual)
          assert.ok(actual >= q.lowerDistance - 1e-10)
          assert.ok(actual <= q.upperDistance + 1e-10)
        }
      }
    }
  }
  assert.ok(inside > 0 && outside > 0 && intersect > 0)
})

test('a near partial eye cannot hide a detail threshold crossed in a second view', () => {
  const q = new QualityFrame(),
    close = camera(),
    far = camera()
  close.position.x = 10
  far.position.z = 33
  q.begin([close, far], adaptive)
  assert.equal(q.classify(0, 0, -10, 1), 'inside')
  assert.equal(q.classify(0, 0, -10, 1, true), 'intersect')
  assert.ok(q.lowerDistance < 15)
  assert.equal(q.upperDistance, 44)
  assert.ok(q.distance(-0.5, 0, -10) > 40)
  assert.ok(q.distance(0.5, 0, -10) < 20)
})

function validateHull(profile, ageLimit, label) {
  const motion = createMotion(profile.motion)
  const evaluate = motionHull(profile)
  let checked = 0
  for (const step of [0, 1 / 30, 1 / 60, 1 / 120]) {
    const limit = evaluate(ageLimit, step)
    assert.ok(limit, label)
    assert.equal(evaluate(ageLimit, step), limit)
    for (let i = 0; i < 32; i++) {
      const age =
        i === 0 ? 0 : i === 1 ? Math.min(ageLimit, 0.0000009) : i === 2 ? ageLimit : ageLimit * (i / 32) ** 2
      const birth = i % 3 === 0 ? step * (1 - 1.01e-9) : i * 0.007
      const state = motion.sample(Math.imul(i + 1, 0x9e3779b1) >>> 0, age, ageLimit, 0.15, birth, step)
      const r = Math.hypot(...state.p),
        speed = Math.hypot(...state.v)
      for (const hull of [limit, evaluate(age, step)]) {
        assert.ok(hull, label)
        assert.ok(r <= hull.radius, label + ' radius ' + r + ' > ' + hull.radius + ' at ' + age)
        assert.ok(speed <= hull.speed, label + ' speed ' + speed + ' > ' + hull.speed + ' at ' + age)
      }
      checked++
    }
  }
  return checked
}

test('all supported authored emitter families are bounded across seeds, ages, seeks and orbital rates', () => {
  const directory = new URL('../fixtures/samples/', import.meta.url)
  let count = 0,
    orbital = 0,
    stretched = 0
  for (const file of readdirSync(directory, { recursive: true })) {
    if (!file.endsWith('.vfx.json')) continue
    const source = JSON.parse(readFileSync(new URL(file.replaceAll('\\', '/'), directory), 'utf8'))
    for (const [name, layer] of Object.entries(source.layers ?? {})) {
      if (layer.type !== 'emitter') continue
      const profile = layer.settings,
        m = profile.motion
      if (m.noise || m.limit) {
        assert.equal(motionHull(profile)(large(profile.lifetime), 1 / 60), undefined)
        continue
      }
      count += validateHull(profile, large(profile.lifetime), file + '/' + name)
      if (m.velocity?.orbital.some(x => x !== 0)) {
        orbital++
        if (profile.output.shape.kind === 'stretched') stretched++
      }
    }
  }
  assert.ok(count >= 1024 && orbital > 0 && stretched > 0)
})

test('non-uniform launch volume, offset orbital centre, gravity and scaling bound every shape', () => {
  const profile = emitter().settings
  const m = profile.motion
  m.gravity = [1.4, -9.81, 2]
  m.position = [0.25, -1, 2]
  m.rotation = [0.3, -0.2, 0.6, 0.75]
  m.speed = [-5, 4]
  const basis = { offset: [0.2, 1, -0.6], angles: [0.6, -0.3, 0.9], scale: [-1.5, 0.2, 3] }
  const shell = { ...basis, radius: 1.8, thickness: 0.72 }
  for (const shape of [
    { kind: 'point' },
    { kind: 'box', ...basis },
    { kind: 'sphere', ...shell },
    { kind: 'circle', ...shell, arc: 4.7 },
    { kind: 'cone', ...shell, arc: 5.9, angle: Math.PI / 2 },
  ]) {
    m.shape = shape
    delete m.velocity
    validateHull(profile, 1.28, shape.kind)
    for (const multiplier of [0, 0.3, 1, 1.75, -0.65]) {
      m.velocity = {
        linear: [2, -1, 3],
        orbital: [-7, 2, 4.5],
        center: [3, 1, -4],
        radial: -1.25,
        multiplier,
      }
      validateHull(profile, 1.28, shape.kind + ' ' + multiplier)
    }
  }
})

test('unknown displacement or invalid integration spans stay on the precise path', () => {
  const profile = emitter().settings,
    m = profile.motion
  for (const module of ['noise', 'limit']) {
    m[module] = {}
    assert.equal(motionHull(profile)(1, 0.01), undefined)
    delete m[module]
  }
  const evaluate = motionHull(profile)
  for (const [age, step] of [
    [NaN, 0.01],
    [-1, 0.01],
    [1, -1],
    [Infinity, 0],
    [1, 1e-9],
    [1e8, 1],
  ]) {
    assert.equal(evaluate(age, step), undefined)
  }
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPath, worldTransform } from '../../src/spatial/index.ts'
import { beamDistances } from '../../src/spatial/beam.ts'
import { numeric, loop, knots, near, checkFrame, gap, dot } from './numeric.mjs'

const O = [0, 0, 0],
  X = [1, 0, 0],
  Y = [0, 1, 0],
  Z = [0, 0, 1]
const line = to => ({ kind: 'line', to })
const curve = (a, b, to) => ({ kind: 'bezier', controls: [a, b], to })
const path = (segments, options = {}) => createPath({ kind: 'spline', from: O, segments, ...options })

test('mixed spans respect corners, endpoint clamps and distance coordinates', () => {
  const segments = [line(X), curve([2, 0, 0], [2, 2, 0], [3, 2, 0]), line([3, 6, 0])]
  const p = path(segments),
    u = path(segments, { arcLength: true })
  const cubic = createPath({ from: X, ...segments[1] })
  near(p.length, 5 + cubic.length)
  near(p.segmentDistances, [0, 1, 1 + cubic.length, 5 + cubic.length])
  near(p.sample(1 / 3).position, X)
  near(p.sample(0.5).position, [2, 1, 0])
  near(p.sample(2 / 3).tangent, Y)
  near(p.sampleDistance(1 + cubic.length).tangent, Y)
  near(u.sample(1 / p.length).position, X)
  near(u.sample((1 + cubic.length) / p.length).tangent, Y)
  assert.ok(gap(u.sample(0.5).position, p.sample(0.5).position) > 0.5)
  assert.deepEqual(p.sample(-1), p.sampleDistance(-10))
  assert.deepEqual(p.sample(2), p.sampleDistance(2 * p.length))
  assert.ok([p, p.from, p.to, p.segmentDistances].every(Object.isFrozen))
  for (const i of [57, 29, 1, 12, 100, 0]) {
    const f = p.sample(i / 100),
      g = u.sampleDistance(f.distance)
    checkFrame(f)
    near(f.position, g.position)
    near(f.normal, g.normal)
    near(f.t, g.t)
    near(
      p.sample(i / 100, [1, 2, 3]).position,
      f.position.map((v, k) => v + f.tangent[k] + 2 * f.normal[k] + 3 * f.binormal[k]),
    )
  }
})

test('a smooth 3D loop distributes closure roll and inverts arc length', () => {
  numeric()
})

test('implicit closing lines yield the same frame as explicit ones', () => {
  const points = [X, [1, 1, 0], Y]
  const p = path(points.map(line), { closed: true, up: Z })
  const q = path([...points, O].map(line), { closed: true, up: Z })
  assert.equal(p.length, 4)
  assert.equal(p.closed, true)
  assert.deepEqual(p.to, p.from)
  near(p.sample(1).position, O)
  near(p.sample(1).normal, Z)
  near(p.sample(1).tangent, X)
  for (let i = 0; i <= 32; i++) {
    const a = p.sample(i / 32),
      b = q.sampleDistance(i / 8)
    checkFrame(a)
    near(a.position, b.position)
    near(a.rotation, b.rotation)
  }
})

test('zero spans, reversals, coincident handles and collinear up remain finite', () => {
  const p = path([line(O), line(X), curve(X, X, X), line(O), line(O)], { up: X })
  near(p.segmentDistances, [0, 1, 2])
  near(p.sample(0.5).tangent, [-1, 0, 0])
  near(p.sample(0.1).normal, p.sample(0.9).normal)
  const dead = { kind: 'spline', from: Z, segments: [line(Z), curve(Z, Z, Z)], closed: true }
  const collapsed = createPath(dead, undefined, p)
  assert.equal(collapsed.length, 0)
  assert.deepEqual(beamDistances(collapsed, 1, 128), [])
  for (const t of [-100, 0, 0.3, 0.5, 0.999, 1, 2]) {
    const f = collapsed.sample(t)
    checkFrame(f)
    near(f.position, Z)
    near(f.tangent, p.sample(0).tangent)
    checkFrame(collapsed.sampleDistance(t))
  }
  const loop = path([curve(X, Y, O)], { closed: true })
  assert.ok(loop.length > 1)
  const distances = beamDistances(loop, 1, 1)
  assert.ok(distances.length >= 4)
  assert.ok(gap(loop.sampleDistance(distances[1]).position, O) > 0.01)
  const tiny = path([line([1e-180, 0, 0]), line([1e-180, 1e-180, 0])], { arcLength: true })
  checkFrame(tiny.sample(0.75))
  near(tiny.sample(0.75).position, [1e-180, 5e-181, 0], 1e-192)
})

test('stationary sensors reuse snapshots and changing handles never mutate old samples', () => {
  const moving = { binding: 'bone', offset: [0, 1, 0] }
  const d = {
    kind: 'spline',
    from: O,
    segments: [line(X), curve(moving, [3, 1, 0], [4, 0, 0])],
    arcLength: true,
  }
  const binding = new Map([
    [
      'bone',
      worldTransform({
        position: [2, 0, 0],
        basis: [
          [2, 0, 0],
          [-1, 2, 0],
          [0, 0, 1],
        ],
      }),
    ],
  ])
  const first = createPath(d, binding),
    sample = first.sample(0.55)
  assert.equal(createPath(d, binding, first), first)
  near(first.sample(1 / first.length).tangent, Y)
  binding.set('bone', worldTransform({ position: [3, 1, 2], scale: 2 }))
  const second = createPath(d, binding, first)
  assert.notEqual(second, first)
  assert.ok(gap(second.sample(0.55).position, sample.position) > 0.1)
  d.segments[1].controls[1][1] = 4
  assert.notEqual(createPath(d, binding, second), second)
  assert.deepEqual(first.sample(0.55), sample)
  assert.throws(() => createPath(d), { pointer: '/bindings/bone' })
})

test('moving, closed cubic chains transport frames without sudden temporal flips', () => {
  let previous
  for (let i = 0; i < 120; i++) {
    const points = structuredClone(knots)
    points[2][2] += 0.25 * Math.sin(i / 20)
    points[4][0] += 0.25 * Math.cos(i / 20)
    const sampler = createPath(loop(points), undefined, previous)
    for (const t of [0, 0.19, 0.45, 0.76, 0.99, 1]) {
      const f = sampler.sample(t)
      checkFrame(f)
      if (previous) assert.ok(dot(previous.sample(t).normal, f.normal) > 0.997)
    }
    previous = sampler
  }
})

test('subdivision retains a short turn and clips only the growing tip', () => {
  const p = path([line(X), line([1, 0.001, 0]), line([2, 0.001, 0])])
  const d = beamDistances(p, 1, 4)
  assert.ok(d.includes(1) && d.includes(1.001))
  const tip = beamDistances(p, 0.74, 4)
  near(tip.at(-1), p.length * 0.74)
  assert.deepEqual(
    tip.slice(0, -1),
    d.filter(v => v < p.length * 0.74),
  )
  assert.deepEqual(beamDistances(p, 0), [])
})

test('a closing roll crossing pi survives a full collapse and reopening', () => {
  const points = [
    [-0.991, -1.647, 0.309],
    [-1.11, -0.497, -1.897],
    [-0.211, -1.526, 2.045],
    [1.979, 1.413, -0.001],
    [0.568, 1.446, 0.386],
    [-1.637, -1.439, 1.8],
  ]
  const previous = createPath(loop(points))
  points[2][2] = 2.095
  const fresh = createPath(loop(points)),
    current = createPath(loop(points), undefined, previous)
  assert.ok(dot(fresh.sample(0.5).normal, previous.sample(0.5).normal) < -0.99)
  const collapse = createPath(loop(points.map(() => O)), undefined, current)
  assert.equal(collapse.length, 0)
  const next = createPath(loop(points), undefined, collapse)
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    checkFrame(collapse.sample(t))
    assert.ok(dot(previous.sample(t).normal, current.sample(t).normal) > 0.999)
    near(current.sample(t).normal, next.sample(t).normal)
    near(current.sample(t).rotation, next.sample(t).rotation)
  }
})

test('roundoff at the closing point cannot consume an extra parameter span', () => {
  for (const scale of [1e-180, 1, 1e16]) {
    const corner = [scale, 0, 0],
      end = [0, scale, 0]
    const gap = Math.sin(2 * Math.PI) * scale
    const same = path([line(corner), line(end), line(O)], { closed: true })
    const noisy = path([line(corner), line(end), line([gap, 0, 0])], { closed: true })
    const needsClosure = path([line(corner), line(end)], { closed: true })
    for (const p of [same, noisy, needsClosure]) {
      assert.equal(p.segmentDistances.length, 4)
      near(p.sample(0.5).position, [0.5 * scale, 0.5 * scale, 0], scale * 1e-13)
      near(p.sample(5 / 6).position, [0, 0.5 * scale, 0], scale * 1e-13)
      near(p.sample(1).position, O)
      checkFrame(p.sample(1))
    }
  }
})

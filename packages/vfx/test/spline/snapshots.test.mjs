import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, VfxPlayer, createPath, worldTransform } from '../../src/index.ts'

const binding = { type: 'point3', space: 'world', missing: 'freeze' }
const anchor = { binding: 'grid', offset: [1, 1, 0] }
const point = [2, 0, 0]
function definition() {
  return {
    id: 'BoundPaths',
    bindings: { grid: binding, other: binding, spare: binding },
    paths: {
      fixed: { kind: 'line', from: [0, 0, 0], to: point },
      ray: { kind: 'line', from: anchor, to: point },
      arc: { kind: 'bezier', from: [0, 0, 0], controls: [[1, 1, 0], { binding: 'other' }], to: point },
      route: {
        kind: 'spline',
        from: [-2, 0, 0],
        segments: [
          { kind: 'line', to: [0, 0, 0] },
          { kind: 'bezier', controls: [anchor, [2, 1, 0]], to: point },
        ],
      },
    },
    layers: {
      line: { type: 'arc', inputs: { from: { path: 'route', at: 0.7 }, to: { path: 'arc', at: 0.3 } } },
    },
    timeline: { show: { kind: 'window', layer: 'line', duration: 4 } },
  }
}

test('unchanged binding values reuse sampler tables but callbacks still validate every tick', t => {
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  const program = compileEffect(definition())
  let calls = 0
  let x = 2
  const bindings = {
    grid: () => {
      calls++
      return { position: [x, 0, 0], scale: [1, 2, 3], rotation: [0, 0, 0, 2] }
    },
    other: [2, -1, 0],
    spare: [5, 1, 0],
  }
  const play = player.play(program, { bindings })
  player.update(0)
  const first = play.frame.paths
  const prior = calls
  for (const dt of [0.017, 0, 0.9, 0, 0.15]) {
    player.update(dt)
    assert.equal(play.frame.paths, first)
  }
  assert.equal(calls - prior, 5)
  assert(Object.isFrozen(first))
  bindings.spare[2] = 20
  player.update(0)
  assert.equal(play.frame.paths, first)
  x = 4
  player.update(0)
  const next = play.frame.paths
  assert.notEqual(next, first)
  assert.notEqual(next.route, first.route)
  assert.notEqual(next.ray, first.ray)
  assert.equal(next.fixed, first.fixed)
  assert.equal(next.arc, first.arc)
  assert.deepEqual(first.ray.from, [3, 2, 0])
  assert.deepEqual(next.ray.from, [5, 2, 0])
  bindings.other[1] = 3
  player.update(0)
  assert.notEqual(play.frame.paths.arc, next.arc)
  assert.equal(play.frame.paths.route, next.route)
  x = NaN
  assert.throws(() => player.update(0), /bindings\/grid/)
})

test('mutating pose columns, rotation and scale invalidates offset controls while frozen plays retain snapshots', t => {
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  const doc = definition(),
    program = compileEffect(doc)
  const pose = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }
  let live = true
  const shared = { other: [1, 0, 0], spare: [0, 0, 0] }
  const moved = player.play(program, { bindings: { ...shared, grid: () => (live ? pose : null) } })
  const stable = player.play(program, { bindings: { ...shared, grid: [7, 0, 0] } })
  player.update(0)
  const untouched = stable.frame.paths
  for (const mutate of [
    () => (pose.scale[1] = 2),
    () => pose.rotation.splice(0, 4, 0, 0, 1, 0),
    () =>
      (pose.basis = [
        [1, 0, 0],
        [0.75, 1, 0],
        [0, 0, 1],
      ]),
    () => (pose.basis[1][0] = -0.25),
    () => delete pose.basis,
  ]) {
    const previous = moved.frame.paths
    mutate()
    player.update(0)
    const next = moved.frame.paths
    assert.notEqual(next.route, previous.route)
    const exact = createPath(doc.paths.route, new Map([['grid', worldTransform(pose)]]), previous.route)
    assert.deepEqual(next.route.sample(0.7), exact.sample(0.7))
    assert.equal(stable.frame.paths, untouched)
  }
  live = false
  const frozen = moved.frame.paths
  pose.position[0] = 12
  player.update(0.1)
  assert.equal(moved.frame.paths, frozen)
  live = true
  player.update(0)
  assert.notEqual(moved.frame.paths, frozen)
  assert.equal(stable.frame.paths, untouched)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { compileLibrary, ParameterCollection, VfxPlayer } from '../../src/index.ts'
import { documents, layout, left, right, surface } from './fixture.ts'

function cast(t) {
  const library = compileLibrary(documents(), {
    materials: new Map([[surface.id, surface]]),
    meshes: new Set(),
  })
  const globals = new ParameterCollection(layout),
    player = new VfxPlayer({ globals })
  t.after(() => player.dispose())
  const program = library.get('Chime')
  function play({ priority, ...options } = left) {
    return player.play(program, options)
  }
  return { globals, program, player, play }
}
const count = (f, k) => f.bursts.filter(b => b.layer === k).reduce((n, b) => n + b.count, 0)
const slots = ({ frame: f }) => [
  count(f, 'free'),
  count(f, 'drag'),
  f.parts[0] ? count(f.parts[0].frame, 'embers') : 0,
]

test('mixed parent uses one clock and starts an independent child on the exact microsecond', t => {
  const { program, player, play } = cast(t),
    a = play()
  assert.deepEqual(
    Object.values(program.bounds).map(b => b.particles),
    [33, 5, 21],
  )
  for (const [us, expected] of [
    [0, [0, 0, 0]],
    [3936, [0, 0, 0]],
    [3937, [0, 7, 0]],
    [11336, [0, 7, 0]],
    [11337, [11, 7, 0]],
    [37122, [11, 7, 0]],
    [37123, [11, 7, 4]],
    [52344, [11, 7, 4]],
    [52345, [16, 7, 4]],
    [188000, [38, 14, 12]],
    [211336, [38, 14, 8]],
    [211337, [27, 14, 8]],
  ]) {
    player.update(us / 1e6 - a.time)
    assert.deepEqual(slots(a), expected, 'clock ' + us)
    assert.deepEqual([a.frame.meshes.length, a.frame.lights.length], [1, 1])
    if (us >= 37123) {
      const sub = a.frame.parts[0].frame
      assert.equal(sub.time, (us - 37123) / 1e6)
      assert.deepEqual(sub.bursts[0].position, [0, 0.73, 0])
    }
  }
})

test('global edits, local overrides and independent activations survive a paused frame', t => {
  const { globals, player, play } = cast(t),
    a = play()
  player.update(0.082)
  const b = play(right)
  player.update(0.106)
  assert.deepEqual(slots(a), [38, 14, 12])
  assert.deepEqual(slots(b), [27, 7, 4])
  const ag = a.frame.bursts.map(b => b.id),
    bg = b.frame.bursts.map(b => b.id)
  globals.set('heat', 0.42)
  a.setParameter('heat', 0.8)
  b.setParameter('power', 0.25)
  player.update(0)
  assert.equal(a.frame.lights[0].gain, 0.8)
  assert.equal(b.frame.lights[0].gain, 0.42)
  assert.equal(b.frame.bursts.find(b => b.layer === 'free').gain, 0.25)
  assert.equal(a.frame.parts[0].frame.parameters.heat, 0.42)
  assert.deepEqual(
    a.frame.bursts.map(b => b.id),
    ag,
  )
  assert.deepEqual(
    b.frame.bursts.map(b => b.id),
    bg,
  )
  a.resetParameter('heat')
  player.update(0)
  assert.equal(a.frame.parameters.heat, 0.42)
  b.stop('kill')
  assert.equal(player.activeCount, 1)
  assert.equal(a.time, 0.188)
})

test('drain retains past bursts only, respects distinct window tails and retires the last pool layer', t => {
  const { player, play } = cast(t),
    a = play()
  player.update(0.188)
  a.stop('drain')
  for (const [us, live, windows] of [
    [188000, [38, 14, 12], [1, 1]],
    [218000, [27, 14, 8], [0, 1]],
    [228000, [27, 14, 8], [0, 0]],
    [252344, [27, 14, 8], [0, 0]],
    [252345, [22, 14, 8], [0, 0]],
    [253000, [22, 14, 8], [0, 0]],
    [347123, [11, 7, 0], [0, 0]],
    [371336, [11, 7, 0], [0, 0]],
    [371337, [0, 7, 0], [0, 0]],
    [403936, [0, 7, 0], [0, 0]],
    [403937, [0, 0, 0], [0, 0]],
  ]) {
    player.update(us / 1e6 - a.time)
    assert.equal(a.state, us === 403937 ? 'stopped' : 'draining')
    assert.deepEqual(slots(a), live, 'clock ' + us)
    assert.deepEqual([a.frame.meshes.length, a.frame.lights.length], windows)
  }
  assert.equal(player.activeCount, 0)
})

test('a long frame and split advancement expose the same surviving ordinals, even after the child ends', t => {
  const describe = h =>
    h.frame.bursts.map(({ layer, index, start, end, count, id }) => ({ layer, index, start, end, count, id }))
  const a = cast(t),
    b = cast(t),
    left = a.play(),
    right = b.play()
  a.player.update(0.987654)
  for (const dt of [0.011337, 0.021, 0.156, 0.123, 0.556, 0.120317]) b.player.update(dt)
  assert.equal(right.time, left.time)
  assert.deepEqual(describe(left), describe(right))
  assert.ok(left.frame.bursts.some(b => b.index >= 12))
  assert.deepEqual(slots(left), [33, 14, 0])
  right.stop('drain', 0.02)
  b.player.update(0.019999)
  assert.equal(right.state, 'draining')
  b.player.update(0.000001)
  assert.equal(right.state, 'stopped')
  assert.equal(left.state, 'playing')
})

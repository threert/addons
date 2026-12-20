import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { compileEffect, compileLibrary, EffectError, VfxPlayer } from '../../src/index.ts'
import { resources } from '../fixtures/samples/resources.mjs'

const root = new URL('../../', import.meta.url)
const load = file =>
  JSON.parse(readFileSync(new URL('test/fixtures/samples/sword/' + file + '.vfx.json', root), 'utf8'))
const input = () => [load('duet'), load('impact')]
const expect = path => e => e instanceof EffectError && e.pointer === path
const bindings = () => ({
  leftHilt: [-2, 0, 0],
  rightHilt: [2, 0, 0],
  leftEdge: [-2, 1, 0],
  rightEdge: [2, 1, 0],
})
const hit = x => ({ point: [x, 0.25, 0.2], normal: [0, 1, 0] })
function play(t, docs = input()) {
  const player = new VfxPlayer()
  const handle = compileLibrary(docs, resources).get('pairedSwords')
  const points = bindings()
  const effect = player.play(handle, { bindings: points })
  t.after(() => player.dispose())
  return { player, effect, points }
}
test('one immutable library links named dependencies in any order', () => {
  const docs = input()
  const programs = compileLibrary(docs, resources)
  const plan = programs.get('pairedSwords')
  assert.equal(plan.parts.left.program, programs.get('swordImpact'))
  assert.equal(plan.parts.right.program, plan.parts.left.program)
  assert.deepEqual(plan.resources, plan.parts.left.program.resources)
  docs[0].parts.left.parameters.tint[0] = 9
  docs[1].timeline.sparks.count = 111
  assert.equal(plan.parts.left.rule.parameters.tint[0], 0.25)
  assert.equal(plan.parts.left.program.tracks.sparks.rule.count, 16)
  assert(Object.isFrozen(plan.parts.right.rule))
  assert.equal(compileLibrary(input().reverse(), resources).size, 2)
  assert.throws(() => compileLibrary([docs[0]], resources), expect('/effects/pairedSwords/parts/left/effect'))
  assert.throws(() => compileLibrary([...input(), docs[0]], resources), expect('/effects/2/id'))
  const cyclic = [
    { id: 'a', parts: { loop: { effect: 'b' } } },
    { id: 'b', parts: { loop: { effect: 'a' } } },
  ]
  assert.throws(() => compileLibrary(cyclic), expect('/effects/a/parts/loop/effect/parts/loop/effect'))
})
test('linker rejects unknown signal destinations, missing fields and out-of-range live values', () => {
  for (const [bad, pointer] of [
    [d => (d.parts.left.signals.swing = 'unknown'), 'parts/left/signals/swing'],
    [d => (d.parts.left.signals.wrong = 'cut'), 'parts/left/signals/wrong'],
    [d => delete d.signals.hitLeft.normal, 'parts/left/signals/hitLeft'],
    [d => (d.signals.hitRight.normal = 'point3'), 'parts/right/signals/hitRight'],
    [d => (d.params.edge.range[1] = 0.6), 'parts/left/parameters/width'],
    [d => delete d.parts.left.bindings.grip, 'parts/left/bindings/grip'],
  ]) {
    const docs = input()
    bad(docs[0])
    assert.throws(() => compileLibrary(docs, resources), expect('/effects/pairedSwords/' + pointer))
  }
})
test('one swing fans out, each contact stays local, edges update live and tails retire', t => {
  const { player, effect, points } = play(t)
  player.update(0)
  assert.equal(effect.frame.parts.length, 2)
  const snapshot = hit(-1)
  effect.sendEvent('hitRight', { id: 'b', time: 0.04, data: hit(1) })
  effect.sendEvent('hitLeft', { id: 'a', time: 0.03, data: snapshot })
  snapshot.point[0] = -19
  assert.equal(effect.sendEvent('hitLeft', { id: 'a', time: 0.03, data: hit(-1) }), false)
  effect.sendEvent('swing', { id: 'action', time: 0.02 })
  effect.sendEvent('end', { id: 'release', time: 0.1 })
  player.update(0.03)
  const [left, right] = effect.frame.parts
  assert.notEqual(left.id, right.id)
  assert.deepEqual(left.frame.ribbons[0].to, points.leftEdge)
  assert.deepEqual(right.frame.ribbons[0].to, points.rightEdge)
  assert.equal(
    left.frame.bursts.reduce((n, b) => n + b.count, 0),
    37,
  )
  assert.equal(right.frame.bursts.length, 0)
  assert(left.frame.bursts.every(b => b.position[0] === -1))
  effect.setParameter('edge', 0.17)
  points.leftEdge[1] = 1.5
  player.update(0.01)
  const current = effect.frame.parts
  assert.equal(current[0].frame.ribbons[0].to[1], 1.5)
  assert.equal(left.frame.ribbons[0].to[1], 1)
  for (const { frame } of current) assert.equal(frame.ribbons[0].width, 0.17)
  assert.notDeepEqual(current[0].frame.ribbons[0].tint, current[1].frame.ribbons[0].tint)
  assert(current[1].frame.bursts.every(b => b.eventId === 'b' && b.position[0] === 1))
  assert.equal(current[1].frame.bursts.length, 4)
  player.update(0.06)
  assert(effect.frame.parts.every(p => p.state === 'draining'))
  player.update(0.939999)
  assert.equal(player.activeCount, 1)
  player.update(0.000001)
  assert.equal(player.activeCount, 0)
  assert.equal(effect.state, 'stopped')
  assert.deepEqual(effect.frame.parts, [])
})
test('one large tick rebases child time, routes only inside its open interval and projects payload fields', t => {
  const docs = input()
  const d = docs[0]
  d.parts.left.start = 0.1
  d.signals.hitLeft.extra = 'point3'
  const { player, effect } = play(t, docs)
  for (const [id, time] of [
    ['onClose', 0.3],
    ['live', 0.1],
    ['before', 0.099999],
  ]) {
    effect.sendEvent('hitLeft', { id, time, data: { ...hit(-1), extra: [3, 4, 5] } })
  }
  effect.sendEvent('end', { id: 'release', time: 0.3 })
  player.update(0.4)
  assert.equal(effect.frame.parts.length, 1)
  const part = effect.frame.parts[0]
  assert.equal(part.key, 'left')
  assert.equal(part.frame.time, 0.3)
  assert.equal(part.frame.bursts.length, 4)
  assert(part.frame.bursts.every(b => b.eventId === 'live' && b.start === 0))
  effect.stop('drain', 0.08)
  player.update(0.08)
  assert.equal(player.activeCount, 0)
})
test('CLI resolves a complete graph, explains estimates and diagnoses duplicate and absent effects', () => {
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [
        '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
        'check.mjs',
        '--library',
        'test/fixtures/samples/resources.json',
        ...args,
      ],
      { cwd: root, encoding: 'utf8' },
    )
  const files = ['test/fixtures/samples/sword/duet.vfx.json', 'test/fixtures/samples/sword/impact.vfx.json']
  const good = run('--plan', '--copies', '2', ...files)
  assert.equal(good.status, 0, good.stderr + good.stdout)
  const [duet, sword] = JSON.parse(good.stdout)
  assert.deepEqual(duet.parts, { left: 'swordImpact', right: 'swordImpact' })
  assert.equal(duet.tracks, 0)
  assert.equal(duet.estimate.maxPlays, 2)
  const variants = duet.estimate.variants
  assert.deepEqual(sword.estimate.variants.parts, [])
  assert.deepEqual(variants, {
    ...sword.estimate.variants,
    parts: [
      { parent: 'pairedSwords', part: 'left', child: 'swordImpact' },
      { parent: 'pairedSwords', part: 'right', child: 'swordImpact' },
    ],
  })
  assert.deepEqual([variants.uses, variants.materials, variants.shaders, variants.pipelines], [4, 4, 4, 4])
  assert.deepEqual(variants.groups.flatMap(g => g.materials).sort(), sword.resources.materials)
  assert.equal(Object.keys(duet.estimate.emitters).length, 8)
  assert.deepEqual(duet.estimate.emitters['left/spark'], sword.estimate.emitters.spark)
  assert.equal(duet.estimate.emitters['right/spark'].cost.capacity, 32)
  assert(duet.estimate.emitters['right/spark'].reason)
  const ambiguous = run(...files, files[1])
  assert.equal(ambiguous.status, 1)
  assert.deepEqual(
    JSON.parse(ambiguous.stdout).map(r => r.pointer),
    ['/parts/left/effect', '/id', '/id'],
  )
  assert.equal(run('--copies', '0', ...files).status, 2)
})
test('the live Slash definition uses the same inputs and particles throughout the same timing window', t => {
  const doc = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'))
  const old = compileEffect(doc('test/fixtures/FX_Starblade_Slash.vfx.json'), resources)
  const current = compileEffect(doc('test/fixtures/samples/starblade/slash.vfx.json'), resources)
  const { step, lead, warmPerBlock, block, order } = {
    step: 0.016666666666666666,
    lead: 0.65,
    warmPerBlock: 4,
    block: 12,
    order: [
      [0, 1, 2, 3, 4],
      [4, 3, 2, 1, 0],
      [2, 4, 0, 3, 1],
      [1, 3, 0, 4, 2],
    ],
  }
  assert.equal(current.durationUs, Infinity)
  for (const [k, layer] of Object.entries(current.layers)) {
    if (layer.type === 'emitter') assert.deepEqual(layer, old.layers[k])
  }
  const beforeStop = ({ release, end, ...sample }) => {
    assert.equal(sample.phase, 'live')
    return sample
  }
  for (const round of order.keys()) {
    const player = new VfxPlayer()
    t.after(() => player.dispose())
    const [a, b] = [old, current].map(p => player.play(p, { origin: [1, 2, 3] }))
    player.update(lead + round * block * step)
    for (let n = 0; n < warmPerBlock + block; n++) {
      player.update(step)
      assert.deepEqual(a.frame.bursts, b.frame.bursts)
      assert.deepEqual(a.frame.lights.map(beforeStop), b.frame.lights.map(beforeStop))
    }
  }
})

import { resources } from '../fixtures/samples/resources.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { appearance, evaluate, initial, mix, xSize } from '../../src/model.ts'
import { createMotion } from '../../src/motion.ts'

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const doc = read('../fixtures/samples/sword/impact.vfx.json')
const counts = { spark: 16, Shards: 10, Ring: 1, Dust: 10 }
const lifetimes = { spark: 0.6, Shards: 0.8, Ring: 0.32, Dust: 1 }
const contact = (id, point, normal = [0, 1, 0]) => ({ id, data: { point, normal } })
function scene(t, source = doc) {
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  return { player, program: compileEffect(source, resources) }
}

test('one swing drives a ribbon and four event-driven emitters', () => {
  const program = compileEffect(doc, resources)
  assert.equal(program.start.length, 0)
  assert.equal(program.layers.blade.type, 'ribbon')
  assert.equal(Object.keys(program.layers).length, 5)
  assert.equal(program.listeners.cut.length, 1)
  assert.equal(program.listeners.contact.length, 4)
  for (const { key, rule, periodUs, lifeUs } of program.listeners.contact) {
    assert.deepEqual(program.tracks[key].rule, rule)
    const name = rule.layer
    const emitter = program.layers[name]
    assert.equal(emitter.type, 'emitter')
    assert.deepEqual(emitter.inputs.position, { event: 'point' })
    assert.equal(emitter.maxLife, lifetimes[name])
    assert.deepEqual(rule, { kind: 'burst', on: 'contact', layer: name, count: counts[name] })
    assert.equal(periodUs, 0)
    assert.equal(lifeUs, lifetimes[name] * 1e6)
    assert.deepEqual(program.bounds[key], { batches: 1, particles: counts[name] })
  }
  assert.deepEqual(program.layers.spark.inputs.direction, { event: 'normal' })
  assert.deepEqual(program.layers.spark.inputs.tint, { param: 'tint' })
  assert.deepEqual([...program.resources.materials].sort(), [
    'M_FX_Qigong_Spark',
    'M_FX_Sword_Dust',
    'M_FX_Sword_Shard',
    'M_FX_Sword_Shock',
  ])
  assert.deepEqual(program.resources.meshes, ['SM_FX_SwordDisc'])
})

test('saving the definition and loading it again reproduces the same frames', t => {
  const draft = structuredClone(doc)
  const { player, program: original } = scene(t, draft)
  const saved = JSON.stringify(original.definition)
  draft.timeline.Shards.count++
  draft.layers.Ring.settings.output.bindings.dissolve.curve[1][1] = 0.9
  assert.equal(JSON.stringify(original.definition), saved)
  const loaded = compileEffect(JSON.parse(saved), resources)
  assert.deepEqual(loaded.definition, original.definition)
  assert.deepEqual(loaded.layers, original.layers)
  const [a, b] = [original, loaded].map(program => {
    const instance = player.play(program, { bindings: { grip: [0, 0, 0], tip: [1, 1, 0] } })
    instance.sendEvent('cut', { id: 'swing' })
    return instance
  })
  const hit = contact('land', [1, 3, -6])
  b.sendEvent('contact', { ...hit, time: 0.04 })
  player.update(0.04)
  assert.equal(a.frame.bursts.length, 0)
  assert.equal(b.frame.bursts.length, 4)
  a.sendEvent('contact', hit)
  for (const delta of [0, 0.1, 0.1, 0.12, 0.28, 0.4]) {
    player.update(delta)
    assert.deepEqual(a.frame, b.frame)
  }
})

test('one contact animates all 37 particles with per-layer motion and material curves', t => {
  const { player, program } = scene(t)
  const instance = player.play(program, {
    origin: [20, 1, 10],
    bindings: { grip: [1, 0, 0], tip: [1, 1, 0] },
  })
  const point = [3.5, 0.25, -2]
  instance.sendEvent('contact', contact('impact', point))
  player.update(0.128)
  assert.equal(instance.frame.ribbons.length, 0)
  assert.equal(instance.frame.bursts.length, 4)
  const seen = new Set()
  for (const sample of instance.frame.bursts) {
    assert.deepEqual(sample.position, point)
    const { type, settings, salt } = program.layers[sample.layer]
    assert.equal(type, 'emitter')
    assert.equal(sample.count, counts[sample.layer])
    const output = settings.output
    const size = xSize(settings)
    const sampler = createMotion(settings.motion, size && (u => evaluate(size, u)))
    const age = instance.time - sample.start
    for (let i = 0; i < sample.count; i++) {
      const particle = initial(settings, mix(314159 ^ salt, i))
      seen.add(particle.seed)
      assert.ok(particle.life > age && particle.life <= sample.lifetime)
      assert.ok(particle.size.every(n => n > 0 && Number.isFinite(n)))
      const sampleAt = t => sampler.sample(particle.seed, t, particle.life, particle.size[0], sample.start)
      const birth = sampleAt(0)
      const pose = sampleAt(age)
      const look = appearance(output, age / particle.life)
      assert.ok(look.opacity > 0 && look.opacity <= 1)
      assert.ok(look.size.every(n => n > 0 && Number.isFinite(n)))
      if (sample.layer === 'Ring') {
        assert.deepEqual(pose.p, [0, 0, 0])
        assert.equal(output.shape.mesh, 'SM_FX_SwordDisc')
        const b = output.bindings.dissolve
        const amount = evaluate(
          b.curve,
          Math.max(0, age - (b.sample === 'stepStart' ? 1 / 60 : 0)) / particle.life,
        )
        assert.ok(amount > 0 && amount < 0.1)
      } else if (sample.layer === 'spark') {
        assert.ok(pose.p[2] > 0)
        assert.ok(Math.hypot(...pose.v) < Math.hypot(...birth.v))
        assert.equal(output.shape.kind, 'stretched')
        assert.equal(look.opacity, 1)
      } else {
        assert.ok(particle.frame >= 0 && particle.frame < output.atlas.columns * output.atlas.rows)
        if (sample.layer === 'Shards') {
          assert.ok(Math.abs(pose.v[1] - birth.v[1] + 3.924 * age) < 1e-6)
        } else {
          assert.ok(Math.abs(pose.p[1]) < 1e-6)
          assert.ok(Math.hypot(...pose.v) < Math.hypot(...birth.v))
        }
      }
    }
  }
  assert.equal(seen.size, 37)
})

test('contacts 40 ms apart keep both points, ignore retries and expire independently', t => {
  const { player, program } = scene(t)
  const grip = { x: 1, y: 0, z: 0 }
  let tip = [1, 1, 0]
  const play = player.play(program, { bindings: { grip, tip: () => tip } })
  player.update(0)
  assert.equal(play.hasWork, false)
  play.sendEvent('cut', { id: 'swing' })
  player.update(0)
  assert.equal(play.frame.bursts.length, 0)
  assert.equal(play.frame.ribbons[0].width, 0.08)
  assert.deepEqual(play.frame.ribbons[0].tint, [0.25, 1.1, 2.8])

  const first = contact('first', [4, 0.5, 2])
  assert.equal(play.sendEvent('contact', first), true)
  assert.equal(play.sendEvent('contact', first), false)
  assert.throws(() => play.sendEvent('contact', contact('first', [9, 0, 0])), /events\/contact\/id/)
  first.data.point[0] = 500
  first.data.normal[1] = -1
  player.update(0.04)
  const earlier = play.frame.bursts
  assert.equal(earlier.length, 4)
  assert.deepEqual(earlier.find(x => x.layer === 'spark').tint, [0.25, 1.1, 2.8])
  const retry = contact('first', [4, 0.5, 2])
  assert.equal(play.sendEvent('contact', retry), false)
  assert.equal(play.sendEvent('contact', { ...retry, time: 0 }), false)
  assert.throws(() => play.sendEvent('contact', { ...retry, time: 0.04 }), { pointer: '/events/contact/id' })

  grip.x = 2
  tip = [2, 1, 0.75]
  const tint = [3, 0.5, 1]
  play.setParameter('width', 0.175)
  play.setParameter('tint', tint)
  const point = { x: -1, y: 2, z: 4 }
  assert.equal(play.sendEvent('contact', contact('second', point, [0, 0, 1])), true)
  point.z = 200
  player.update(0.04)
  const { ribbons, bursts } = play.frame
  assert.equal(ribbons.length, 1)
  assert.equal(
    bursts.reduce((sum, x) => sum + x.count, 0),
    74,
  )
  assert.equal(bursts.length, 8)
  assert.equal(new Set(bursts.map(x => x.id)).size, 8)
  assert.deepEqual(ribbons[0].from, [2, 0, 0])
  assert.deepEqual(ribbons[0].to, tip)
  assert.equal(ribbons[0].width, 0.175)
  assert.deepEqual(ribbons[0].tint, tint)
  for (const [eventId, start, position, direction] of [
    ['first', 0, [4, 0.5, 2], [0, 1, 0]],
    ['second', 0.04, [-1, 2, 4], [0, 0, 1]],
  ]) {
    const hit = bursts.filter(x => x.eventId === eventId)
    assert.deepEqual(Object.fromEntries(hit.map(x => [x.layer, x.count])), counts)
    for (const sample of hit) {
      assert.equal(sample.start, start)
      assert.deepEqual(sample.position, position)
      assert.equal(sample.lifetime, lifetimes[sample.layer])
      if (sample.layer === 'spark') {
        assert.deepEqual(sample.tint, tint)
        assert.deepEqual(sample.direction, direction)
      }
    }
  }
  assert.deepEqual(
    earlier.map(x => x.id),
    bursts.filter(x => x.eventId === 'first').map(x => x.id),
  )
  const at = seconds => player.update(seconds - play.time)
  const ids = layer => play.frame.bursts.filter(s => s.layer === layer).map(s => s.eventId)
  at(0.148)
  assert.equal(play.frame.ribbons[0].phase, 'tail')
  at(0.266)
  assert.equal(play.frame.ribbons.length, 0)
  for (const [name, life] of Object.entries(lifetimes).sort((a, b) => a[1] - b[1])) {
    at(life - 0.000001)
    assert.deepEqual(ids(name), ['first', 'second'])
    at(life)
    assert.deepEqual(ids(name), ['second'])
    at(life + 0.04)
    assert.deepEqual(ids(name), [])
  }
  assert.equal(play.hasWork, false)
  assert.equal(play.frame.bursts.length, 0)
})

test('two actors can reuse IDs and losing a tip drains only the affected actor', t => {
  const { player, program } = scene(t)
  let tip = [1, 1, 0]
  const a = player.play(program, { bindings: { grip: [1, 0, 0], tip: () => tip } })
  const b = player.play(program, {
    bindings: { grip: [-1, 0, 0], tip: [-1, 2, 0] },
    parameters: { width: 0.23, tint: [1, 2, 3] },
  })
  for (const [actor, x] of [
    [a, 2],
    [b, -2],
  ]) {
    assert.equal(actor.sendEvent('cut', { id: 'swing' }), true)
    assert.equal(actor.sendEvent('contact', contact('hit', [x, 1, 0])), true)
  }
  a.sendEvent('contact', { ...contact('next', [3, 0, 0]), time: 0.2 })
  player.update(0.04)
  assert.equal(player.activeCount, 2)
  assert.equal(a.frame.ribbons[0].width, 0.08)
  assert.equal(b.frame.ribbons[0].width, 0.23)
  assert.deepEqual(b.frame.ribbons[0].tint, [1, 2, 3])
  tip = null
  player.update(0.01)
  assert.equal(a.state, 'draining')
  assert.equal(a.frame.ribbons[0].phase, 'tail')
  assert.deepEqual(a.frame.ribbons[0].to, [1, 1, 0])
  assert.throws(() => a.sendEvent('contact', contact('late', [0, 0, 0])), /state/)
  assert.equal(b.state, 'playing')
  assert.equal(b.frame.ribbons[0].phase, 'live')
  assert.deepEqual(b.frame.ribbons[0].to, [-1, 2, 0])
  assert.equal(b.sendEvent('contact', contact('next', [-2, 1, 0])), true)
  player.update(0.16)
  assert.equal(a.frame.bursts.length, 4)
  assert.equal(b.frame.bursts.length, 8)
  assert.ok(a.frame.bursts.every(batch => batch.position[0] === 2))
  assert.ok(b.frame.bursts.every(batch => batch.position[0] === -2))
  player.update(0.79)
  assert.equal(a.state, 'stopped')
  assert.equal(a.frame.bursts.length, 0)
  assert.equal(player.activeCount, 1)
  assert.deepEqual(
    b.frame.bursts.map(batch => batch.eventId),
    ['next'],
  )
  b.stop('kill')
  assert.equal(player.activeCount, 0)
})

test('invalid materials, mesh and dissolve port identify the authored field', () => {
  const path = '/layers/Ring/settings/output/'
  for (const [name, { type, settings }] of Object.entries(doc.layers)) {
    if (type !== 'emitter') continue
    const materials = new Map(resources.materials)
    materials.delete(settings.output.material)
    assert.throws(() => compileEffect(doc, { ...resources, materials }), {
      pointer: '/layers/' + name + '/settings/output/material',
    })
  }
  const meshes = new Set(resources.meshes)
  meshes.delete('SM_FX_SwordDisc')
  assert.throws(() => compileEffect(doc, { ...resources, meshes }), { pointer: path + 'shape/mesh' })
  const invalid = structuredClone(doc)
  invalid.layers.Ring.settings.output.material = invalid.layers.Shards.settings.output.material
  assert.throws(() => compileEffect(invalid, resources), { pointer: path + 'bindings/dissolve' })
})

test('compile checks the particle count, lifetime and contact input types', () => {
  const badCount = structuredClone(doc)
  badCount.timeline.sparks.count = 1.5
  assert.throws(() => compileEffect(badCount, resources), { pointer: '/timeline/sparks/count' })
  const badLife = structuredClone(doc)
  badLife.layers.spark.settings.lifetime = [0.6, 0.25]
  assert.throws(() => compileEffect(badLife, resources), { pointer: '/layers/spark/settings/lifetime' })
  const wrongSlot = structuredClone(doc)
  wrongSlot.layers.Ring.inputs.position.event = 'normal'
  assert.throws(() => compileEffect(wrongSlot, resources), {
    pointer: '/timeline/Ring/on',
    message: /position.*normal.*point3/,
  })
})

test('missing bindings and malformed contacts leave no orphaned batches', t => {
  const { player, program } = scene(t)
  assert.throws(() => player.play(program, { bindings: { grip: [1, 0, 0] } }), /bindings\/tip/)
  assert.equal(player.activeCount, 0)
  const play = player.play(program, { bindings: { grip: [1, 0, 0], tip: [1, 1, 0] } })
  assert.throws(() => play.setParameter('width', 0.5), { pointer: '/parameters/width' })
  assert.throws(() => play.setParameter('tint', [1, -1, 0]), { pointer: '/parameters/tint/1' })
  assert.throws(() => play.sendEvent('contact', contact('hit', [1, 2])), /data\/point/)
  assert.throws(() => play.sendEvent('contact', contact('hit', [1, 2, 3], [0, 2, 0])), /data\/normal/)
  player.update(0)
  assert.equal(play.hasWork, false)
  assert.equal(play.sendEvent('contact', contact('hit', [1, 2, 3])), true)
  player.update(0)
  assert.equal(play.frame.bursts.length, 4)
})

test('the ribbon follows moving endpoints until release and holds its final pose for the tail', t => {
  const { player, program } = scene(t)
  const grip = [0, 0, 0]
  let tip = [1, 0, 0]
  const play = player.play(program, { bindings: { grip, tip: () => tip } })
  play.sendEvent('cut', { id: 'swing' })
  for (let ms = 2; ms < 148; ms += 2) {
    const angle = ms / 100
    grip[0] = ms / 1000
    tip = [grip[0] + Math.cos(angle), Math.sin(angle), 0]
    const width = 0.1 + 0.05 * Math.sin(angle)
    const tint = [2, 1 + Math.cos(angle), 0.4]
    play.setParameter('width', width)
    play.setParameter('tint', tint)
    player.update(0.002)
    const [ribbon] = play.frame.ribbons
    assert.equal(ribbon.phase, 'live')
    assert.deepEqual(ribbon.from, grip)
    assert.deepEqual(ribbon.to, tip)
    assert.equal(ribbon.width, width)
    assert.deepEqual(ribbon.tint, tint)
  }
  const end = play.frame.ribbons[0]
  grip[0] = 4
  tip = [5, 1, 0]
  player.update(0.002)
  const [tail] = play.frame.ribbons
  assert.equal(tail.phase, 'tail')
  assert.deepEqual(tail.from, end.from)
  assert.deepEqual(tail.to, end.to)
  player.update(0.118)
  assert.equal(play.frame.ribbons.length, 0)
  assert.equal(play.hasWork, false)
})

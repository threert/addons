import { universalSpec } from '../../src/webgpu/materials/spec.ts'
// CPU checks for the actual stream asset, scheduler and source diagnostics.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { trailDuration } from '../../src/trail.ts'

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const doc = read('../fixtures/samples/charge/streams.vfx.json')
const library = read('../fixtures/samples/charge/assets/library.json')
const resources = {
  meshes: new Set(),
  materials: new Map(Object.values(library.materials).map(l => [l.id, universalSpec(l)])),
}
const program = compileEffect(doc, resources)
const times = { StreamsCyan: 952000, StreamsThin: 782000, StreamsAmber: 1330000 }

test('the three stream emitters retain independent histories at the authored rates', () => {
  assert.deepEqual(Object.keys(program.layers).sort(), Object.keys(times).sort())
  for (const [key, lifeUs] of Object.entries(times)) {
    const { settings, maxLife } = program.layers[key]
    const shape = settings.output.shape
    assert.equal(shape.kind, 'trail')
    assert.equal(shape.minVertexDistance, 0.08)
    assert.equal(shape.space, 'local')
    assert.equal(shape.dieWithParticles, false)
    assert.equal(shape.sizeAffectsWidth, true)
    assert.equal(shape.inheritParticleColor, true)
    assert.deepEqual(
      shape.width.map(([x, y]) => [x, y]),
      [
        [0, 0.05],
        [0.3, 1],
        [1, 0],
      ],
    )
    assert.equal(maxLife, settings.lifetime[1])
    assert.equal(Math.round(trailDuration(shape, maxLife) * 1e6), lifeUs)
    const track = program.tracks[key]
    assert.equal(track.lifeUs, lifeUs)
    assert.equal(program.bounds[key].batches, Math.ceil(lifeUs / track.periodUs))
  }
})

test('drain retains the last batch up to its exclusive final point deadline', t => {
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  const instance = player.play(program)
  player.update(1.02)
  instance.stop('drain')
  const prior = new Set(instance.frame.bursts.map(b => b.id))
  player.update(0.73)
  assert.equal(instance.state, 'draining')
  assert.ok(instance.frame.bursts.length > 0)
  for (const b of instance.frame.bursts) {
    assert(prior.has(b.id))
    assert(instance.time > b.start + program.layers[b.layer].maxLife)
    assert.equal(b.lifetime, times[b.layer] / 1e6)
  }
  player.update(0.579998)
  assert.equal(instance.time, 2.329998)
  assert.deepEqual(
    instance.frame.bursts.map(b => [b.layer, b.end]),
    [['StreamsAmber', 2.329999]],
  )
  player.update(0.000001)
  assert.equal(instance.state, 'stopped')
  assert.equal(instance.hasWork, false)
  assert.equal(player.activeCount, 0)
})

test('a lifetime linked to the particle has no retention window', () => {
  const edited = structuredClone(doc)
  for (const layer of Object.values(edited.layers)) layer.settings.output.shape.dieWithParticles = true
  const immediate = compileEffect(edited, resources)
  for (const [key, layer] of Object.entries(immediate.layers)) {
    assert.equal(immediate.tracks[key].lifeUs, Math.round(1e6 * layer.maxLife))
    assert(immediate.bounds[key].batches < program.bounds[key].batches)
  }
})

test('invalid trail properties fail at their source paths', () => {
  for (const [key, value, suffix = key] of [
    ['space', 'camera'],
    ['minVertexDistance', -1],
    ['lifetime', 0],
    ['dieWithParticles', 0],
    ['sizeAffectsWidth', 1],
    ['inheritParticleColor', null],
    [
      'width',
      [
        [0, 1],
        [0, 0],
      ],
      'width/1/0',
    ],
    ['width', [[0, -1]], 'width/0/1'],
    ['speed', 1],
  ]) {
    const edited = structuredClone(doc)
    edited.layers.StreamsCyan.settings.output.shape[key] = value
    assert.throws(() => compileEffect(edited, resources), {
      pointer: '/layers/StreamsCyan/settings/output/shape/' + suffix,
    })
  }
})

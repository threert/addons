import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareVariantBuild, compileVariantBuild, variantBuildReport, VfxPlayer } from '../../src/index.ts'
import { resources, schema, emit } from '../simulation/fixture.mjs'
import { chain } from '../simulation/chain.mjs'

const shot = layer => ({ kind: 'burst', layer, count: 1 })
function scene() {
  const doc = chain()
  doc.layers.mist = emit(
    {},
    {},
    { output: { material: 'Expensive', shape: { kind: 'mesh', mesh: 'Droplet' } } },
  )
  doc.data = { emitters: { mist: { attributes: { local: { type: 'uint', init: { particle: 'index' } } } } } }
  Object.assign(doc.timeline, { first: shot('mist'), second: { ...shot('mist'), start: 0.4 } })
  return doc
}
const select = (doc, keep, ...siblings) =>
  prepareVariantBuild([doc, ...siblings], {
    entries: [doc.id],
    tiers: [{ id: 'Low', keepLayers: { [doc.id]: keep } }],
  })

test('pruning retains chained death, hit and birth triggers and removes unused tracks, assets and data', t => {
  const input = scene(),
    copy = structuredClone(input),
    build = select(input, ['ring'])
  assert.deepEqual(input, copy)
  assert.deepEqual(build.requiredLayers, { Chain: ['drop', 'seed'] })
  assert.deepEqual(variantBuildReport(build, ['Ink', 'Expensive']).pruned, {
    effects: [],
    layers: { Chain: ['mist'] },
    materials: ['Expensive'],
  })
  assert.deepEqual(build.meshes, [])
  const [d] = build.definitions
  assert.deepEqual(Object.keys(d.timeline), ['start', 'middle', 'end'])
  assert.deepEqual(d.data.emitters, {})
  assert(Object.isFrozen(d.layers))
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  const handle = player.play(compileVariantBuild(build, resources).get('Chain'))
  player.update(0.9)
  assert.deepEqual(
    handle.frame.simulation.events.map(e => e.signal),
    ['fall', 'land', 'echo'],
  )
  assert.deepEqual(
    handle.frame.bursts.map(x => x.layer),
    ['ring'],
  )
})

test('external channel publishers survive even when no local layer consumes their messages', t => {
  const doc = scene()
  doc.layers.sender = emit()
  doc.timeline.send = shot('sender')
  doc.data.channels = {
    trail: { fields: { serial: 'uint' }, capacity: 4, lifetime: 0.125, overflow: 'drop-newest' },
  }
  doc.data.emitters.sender = {
    publish: { channel: 'trail', on: 'birth', data: { serial: { particle: 'index' } } },
  }
  const b = select(doc, ['seed'])
  assert.deepEqual(b.requiredLayers, { Chain: ['sender'] })
  assert.deepEqual(Object.keys(b.definitions[0].data.emitters), ['sender'])
  const player = new VfxPlayer()
  t.after(() => player.dispose())
  const handle = player.play(compileVariantBuild(b, resources).get('Chain'))
  player.update(0.04)
  assert.deepEqual(handle.frame.bursts.map(x => x.layer).sort(), ['seed', 'sender'])
})

test('child signal mapping and closing cues retain all producers, even for shared signals', () => {
  const doc = scene()
  doc.layers.alternate = structuredClone(doc.layers.seed)
  doc.timeline.other = shot('alternate')
  doc.layers.marker = { type: 'mesh' }
  doc.timeline.marker = { kind: 'window', layer: 'marker', until: 'fall' }
  const b = select(doc, ['marker'])
  assert.deepEqual(b.requiredLayers, { Chain: ['seed', 'alternate'] })
  const child = {
    id: 'Child',
    signals: { echo: schema },
    layers: { mark: { type: 'mesh' } },
    timeline: { later: { kind: 'window', layer: 'mark', on: 'echo', duration: 0.3 } },
  }
  for (const part of [
    { signals: { echo: 'echo' } },
    { on: 'echo' },
    { until: ['fall', 'echo'] },
    { until: 'echo' },
  ]) {
    doc.parts = { sub: { effect: 'Child', ...part } }
    const b = select(doc, ['seed'], child)
    assert.deepEqual(b.removedLayers, { Chain: ['mist', 'marker'] })
    assert.deepEqual(b.effects, ['Chain', 'Child'])
  }
})

test('unselected tiers also check names and duplicate or empty selections with exact locations', () => {
  const source = scene(),
    at = '/variantProfile/tiers/1/keepLayers'
  for (const [keepLayers, tail] of [
    [{}, ''],
    [{ Chain: [] }, '/Chain'],
    [{ Chain: ['ring', 'ring'] }, '/Chain/1'],
    [{ Other: ['ring'] }, '/Other'],
    [{ Chain: ['missing'] }, '/Chain/0'],
    [{ Chain: ['constructor'] }, '/Chain/0'],
  ]) {
    assert.throws(
      () => prepareVariantBuild([source], { tiers: [{ id: 'High' }, { id: 'Low', keepLayers }] }),
      { pointer: at + tail },
    )
  }
  const both = { entries: ['Chain'], tiers: [{ id: 'High' }, { id: 'Low', keepLayers: { Chain: ['seed'] } }] }
  const b = prepareVariantBuild([source], both)
  assert.equal(b.tier, 'High')
  assert.deepEqual(b.definitions, [source])
  assert.deepEqual(b.meshes, ['Droplet'])
})

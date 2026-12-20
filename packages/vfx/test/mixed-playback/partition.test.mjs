import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { link } from '@threert/authoring/link'
import { compileVariantBuild, prepareVariantBuild, planStateless } from '../../src/index.ts'
import { names, prepare } from '../workshop/cases.mjs'

const lib = JSON.parse(readFileSync(new URL('../fixtures/samples/resources.json', import.meta.url), 'utf8'))
const meshes = new Set(Object.keys(lib.meshes))
const expected = { crescent: 9, core: 14, rune: 12, rift: 6 }
for (const name of names)
  test(name + ' keeps every layer, track, clock and seed when partitioned', () => {
    const { document, root, emitters } = prepare(name)
    const initial = JSON.stringify(document)
    const { effects, resources } = link(document, { meshes, materials: new Map() })
    const program = effects.get(root)
    const plan = planStateless(program)
    assert(!plan.ok && plan.partition)
    assert.deepEqual(plan.globals, ['power'])
    const { stateless, runtime } = plan.partition
    assert.equal(stateless.length, expected[name])
    assert.equal(runtime.length + stateless.length, emitters)
    const layers = [],
      tracks = []
    for (const keep of [stateless, runtime]) {
      const build = prepareVariantBuild(document.effects, {
        entries: [root],
        tiers: [{ id: 'Keep', keepLayers: { [root]: keep } }],
      })
      const view = compileVariantBuild(build, resources).get(root)
      const narrowed = planStateless(view)
      assert.equal(narrowed.ok, keep === stateless)
      assert.equal(narrowed.partition, undefined)
      assert.equal(view.durationUs, program.durationUs)
      for (const [id, layer] of Object.entries(view.layers)) {
        assert.equal(layer.salt, program.layers[id].salt)
        layers.push(id)
      }
      for (const [key, track] of Object.entries(view.tracks)) {
        assert.deepEqual(track.rule, program.tracks[key].rule)
        assert.equal(view.bounds[key].particles, program.bounds[key].particles)
        tracks.push(key)
      }
    }
    assert.deepEqual(layers.sort(), Object.keys(program.layers).sort())
    assert.deepEqual(tracks.sort(), Object.keys(program.tracks).sort())
    assert.equal(JSON.stringify(document), initial)
  })

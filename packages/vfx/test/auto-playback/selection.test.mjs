import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planLibraryExecution } from '../../src/index.ts'
import { fixtures } from './cases.mjs'
import { settings, suites, infallTimes } from './settings.ts'

const { game, local, programs } = fixtures()
const sum = (list, field) => list.reduce((s, v) => s + v[field].length, 0)
test('exact workshop populations, checkpoints and complete local timelines', () => {
  assert.deepEqual([game.length, local.length, programs.size], [8, 4, 12])
  assert.deepEqual([sum(game, 'instant'), sum(game, 'resident')], [71, 24])
  assert.deepEqual([sum(local, 'instant'), sum(local, 'resident')], [41, 19])
  assert.equal(
    local.reduce((n, r) => n + Object.keys(r.document.materials).length, 0),
    34,
  )
  assert.equal(game.filter(c => !c.resident.length).length, 3)
  assert.equal(game.filter(c => c.doc.params).length, 2)
  for (const { name, doc, instant, resident, times, peak } of [...game, ...local]) {
    const program = programs.get(doc.id)
    assert.deepEqual(Object.keys(program.layers), Object.keys(doc.layers), name)
    assert.deepEqual(Object.keys(program.tracks).sort(), Object.keys(doc.timeline).sort(), name)
    assert.deepEqual(
      [...instant, ...resident].sort(),
      Object.keys(doc.layers)
        .filter(k => doc.layers[k].type === 'emitter')
        .sort(),
    )
    assert.equal(times.length, 4)
    assert(times.includes(peak))
  }
  assert.equal(new Set([...local.find(t => t.name === 'rift').times, ...infallTimes]).size, 23)
  const measured = (rows, suite) => rows.length * suite.frames * suite.seeds.length * 2
  assert.equal(measured(game, suites.game) + measured(local, suites.local), 2112)
})

for (const [group, list] of [
  ['game', game],
  ['workshop', local],
])
  test(group + ' plans direct and persistent layers without splitting documents', () => {
    for (const { doc, instant, resident } of list) {
      const program = programs.get(doc.id)
      const before = JSON.stringify(doc)
      const choose = automatic =>
        planLibraryExecution([program], {
          ...settings(automatic),
          capabilities: { webgpu: true, compute: true },
        }).pools.get(program)
      const control = choose(false),
        auto = choose(true)
      assert.deepEqual(Object.keys(control).sort(), [...instant, ...resident].sort(), doc.id)
      assert.deepEqual(Object.keys(auto).sort(), Object.keys(control).sort())
      let full = 0,
        selected = 0
      for (const key of Object.keys(auto)) {
        const name = doc.id + '/' + key
        assert.equal(control[key].path, 'pool', name)
        assert.equal(auto[key].path, instant.includes(key) ? 'stateless' : 'pool', name)
        assert.equal(auto[key].hz, control[key].hz, name)
        assert.equal(auto[key].slots, 1, name)
        assert(auto[key].storageBytes > 0, name)
        full += control[key].storageBytes
        selected += auto[key].storageBytes
      }
      assert(selected < full, doc.id)
      assert.equal(JSON.stringify(doc), before)
    }
  })

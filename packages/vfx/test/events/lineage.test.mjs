import assert from 'node:assert/strict'
import test from 'node:test'
import { mix, seedOf } from '../../src/model.ts'
import { provenance } from '../../src/execution/provenance.ts'
import { writeOrigin } from '../../src/webgpu/pool/provenance.ts'
import { reference, playback, launchTime } from './lineage.ts'

test('authored birth and death listeners restart indices and use the full event id for each random stream', t => {
  const r = reference()
  t.after(() => r.player.dispose())
  r.player.update(launchTime)
  const head = r.rows('flash')
  assert.deepEqual(
    head.map(p => p.data.attributes.ordinal),
    [0, 1, 0, 1],
  )
  assert.deepEqual(
    head.map(p => p.data.attributes.direction),
    Array(4).fill([0, 0, 0]),
  )
  r.player.update(0.15)
  const seeds = new Set()
  for (const [key, n] of [
    ['flash', 4],
    ['embers', 6],
    ['echo', 8],
  ]) {
    const rows = r.rows(key)
    assert.equal(rows.length, n)
    for (const { burst, index, pose, data } of rows) {
      assert.equal(pose.seed, mix(playback.seed ^ r.program.layers[key].salt ^ seedOf(burst.eventId), index))
      assert.equal(data.attributes.current, index)
      assert.equal(data.materials.main.reading, index)
      assert.equal(data.gain, index + 1)
      assert(pose.velocity[2] < 0)
      assert.deepEqual(data.attributes.direction, [0, 0, 0])
      seeds.add(pose.seed)
    }
  }
  assert.equal(seeds.size, 18)
})

test('host prefixes and listener suffixes fit the exact command reservation across two generations', t => {
  const r = reference()
  t.after(() => r.player.dispose())
  const root = provenance(r.program, 'rocket'),
    child = provenance(r.program, 'flash')
  assert.equal(root.depth, 2)
  assert.equal(root.extraEventWords, 3)
  assert.equal(child.depth, 1)
  assert.equal(provenance(r.program, 'echo').depth, 0)
  const id = '$play/launch/0'
  const words = new Uint32Array(4 + Math.max(root.commandWords, child.commandWords))
  writeOrigin(words, 0, root, { source: { id, startUs: 12003456 } })
  for (let i = 0; i < 2; i++)
    assert.equal(words[32 + i], seedOf('$particle/Chain/'.repeat(i + 1) + id + '@12003456/'))
  assert.deepEqual(Array.from(words.slice(34, 36)), [12, 3456])
  words.fill(0)
  writeOrigin(words, 0, child, { track: 'ignition' })
  assert.equal(String.fromCharCode(...words.slice(32, 32 + words[2])), '/ignition/0@')
  assert(words.slice(child.commandWords).every(n => n === 0))
  assert.throws(() => writeOrigin(words, 0, child, { track: 'spray' }), /unknown listener/)
})

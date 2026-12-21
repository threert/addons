import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileEffect, runPlayback, comparePlayback, explainEffect, explainError } from '../../src/index.ts'
import { resources } from '../fixtures/samples/resources.mjs'
import impact from '../fixtures/samples/sword/impact.vfx.json' with { type: 'json' }
import contact from '../fixtures/samples/sword/contact.playback.json' with { type: 'json' }

const effect = {
  id: 'Pulse',
  duration: 1,
  layers: { orb: { type: 'mesh' } },
  timeline: { orb: { kind: 'window', layer: 'orb', duration: 1 } },
}
const script = { play: { seed: 7 }, frames: [{ dt: 0.25 }, { dt: 0.125 }] }
test('offline replay reports exact field drift', () => {
  const program = compileEffect(effect)
  const playback = structuredClone(runPlayback(program, script))
  const explanation = explainEffect(program)
  assert.equal(explanation.device, 'offline')
  assert.equal(explanation.effects[0].layers[0].pointer, '/layers/orb')
  assert.equal(playback.frames[1].play.frame.time, 0.375)
  assert(comparePlayback(program, playback).equal)
  playback.frames[0].play.frame.time = 4
  const comparison = comparePlayback(program, playback)
  assert.equal(comparison.equal, false)
  assert.equal(comparison.count, 1)
  assert.equal(comparison.differences[0].pointer, '/frames/0/play/frame/time')
})
test('explicit profiles and field diagnostics', () => {
  const explanation = explainEffect(compileEffect(effect), {
    capabilities: { webgpu: true, compute: true },
    maxPlays: 4,
  })
  assert.equal(explanation.maxPlays, 4)
  assert.equal(explanation.device, 'supplied')
  assert.throws(
    () => compileEffect({ ...effect, oops: true }),
    err => {
      const e = explainError(err)
      assert.equal(e.pointer, '/oops')
      return Boolean(e.fix && e.message && e.code)
    },
  )
})
test('sword replay retains contact deduplication, samples and drain', () => {
  const program = compileEffect(impact, resources)
  const report = runPlayback(program, contact)
  const { frames } = report
  assert.deepEqual(frames[2].accepted, [null, true, false])
  assert.equal(frames[2].play.frame.bursts.length, 4)
  assert.equal(frames.at(-1).play.state, 'stopped')
  assert(comparePlayback(program, report).equal)
})

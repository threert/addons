import test from 'node:test'
import assert from 'node:assert/strict'
import { EffectError } from '../../src/error.ts'
import { planVfxPasses } from '../../src/passes/index.ts'

const names = ['depthOnly', 'decals', 'distortion', 'motionVectors']

test('all feature subsets yield a frozen ordered stack with distinct reads and writes', () => {
  for (let set = 0; set < 16; set++) {
    const chosen = names.filter((_, i) => set & (1 << i))
    const options = Object.fromEntries(chosen.map(key => [key, true]))
    const plan = planVfxPasses(options)
    options.motionVectors = !options.motionVectors
    const ordered = [
      'scene',
      'copy',
      ...chosen.filter(name => name !== 'motionVectors'),
      'effects',
      ...(set & 8 ? ['motionVectors'] : []),
      'output',
    ]
    assert.deepEqual(
      plan.steps.map(s => s.name),
      ordered,
    )
    assert.equal(plan.requirements.history, Boolean(set & 8))
    assert.equal(plan.targets, set & 8 ? 4 : 2)
    assert.equal(plan.bytesPerPixel, set & 8 ? 48 : 24)
    assert.equal(plan.requirements.samples, 1)
    const ready = new Set(['previousDepth', 'previousTransforms'])
    for (const step of plan.steps) {
      for (const read of step.reads) {
        assert(ready.has(read), read + ' read before write in ' + step.name)
        assert(!step.writes.includes(read), 'sampled a writable texture')
      }
      for (const write of step.writes) ready.add(write)
      assert(Object.isFrozen(step) && Object.isFrozen(step.reads) && Object.isFrozen(step.writes))
    }
    assert(Object.isFrozen(plan.options) && Object.isFrozen(plan.requirements))
    assert.throws(() => {
      plan.options.decals = false
    }, TypeError)
  }
})

test('bad options fail at their JSON pointer, without coercion', () => {
  function rejected(options, pointer) {
    assert.throws(
      () => planVfxPasses(options),
      error => error instanceof EffectError && error.pointer === pointer,
    )
  }
  for (const value of [null, [], Object.create({ decals: true }), 1, '{}']) rejected(value, '/passes')
  for (const key of names)
    for (const value of [undefined, 0, 1, 'false', null, {}, []]) rejected({ [key]: value }, '/passes/' + key)
  rejected({ 'depth/~': 1 }, '/passes/depth~1~0')
  assert.deepEqual(planVfxPasses().options, {
    depthOnly: false,
    decals: false,
    distortion: false,
    motionVectors: false,
  })
})

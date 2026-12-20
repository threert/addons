import test from 'node:test'
import assert from 'node:assert/strict'
import { compileEffect, EffectError, explainEffect, explainError } from '../../src/index.ts'
import { validateGlobals } from '../../src/parameters.ts'
import { definition, resources } from '../simulation/fixture.mjs'

test('cache errors distinguish budget, target, history and state with actionable steps', () => {
  for (const [pointer, code] of [
    ['/cache/maxReadbackBytes', 'cache-budget'],
    ['/cache/maxBytes', 'cache-budget'],
    ['/cache/layers/glow/channels', 'cache-target'],
    ['/cache/commands', 'cache-state'],
    ['/cache/preview', 'cache-state'],
    ['/cache/id', 'cache-history'],
    ['/cache/time', 'cache-history'],
  ]) {
    const issue = explainError(new EffectError(pointer, 'invalid cache request'))
    assert.equal(issue.code, code)
    assert.ok(issue.fix.length > 12)
    assert.equal(issue.pointer, pointer)
    if (pointer.includes('glow')) assert.equal(issue.layer, 'glow')
  }
})

test('binding diagnostics identify the offending nested parameter and global', () => {
  const child = definition()
  child.params = {
    power: { type: 'float', read: 'live', unit: 'ratio', range: [0, 1], default: 0.4, global: 'energy' },
  }
  const parent = compileEffect(
    { id: 'Parent', parts: { fx: { effect: child.id } } },
    { ...resources, effects: new Map([[child.id, child]]) },
  )
  assert.throws(
    () => validateGlobals(parent, { definitions: { energy: { ...child.params.power, range: [-1, 1] } } }),
    error => {
      const issue = explainError(error)
      assert.equal(issue.pointer, '/effects/Sim/params/power/global')
      assert.equal(issue.code, 'invalid-binding')
      assert.equal(issue.parameter, 'power')
      assert.equal(issue.effect, 'Sim')
      return true
    },
  )
  const global = explainError(new EffectError('/globals/energy/range', 'wrong range'))
  assert.equal(global.code, 'invalid-binding')
  assert.equal(global.global, 'energy')
})

test('offline channel options accept definitions and validate live registries and malformed bindings', () => {
  const gains = { fields: { scale: 'float' }, capacity: 4, lifetime: 1, overflow: 'drop-oldest' }
  const d = definition()
  d.data = {
    channels: { gains },
    emitters: { spark: { outputs: { gain: { channel: 'gains', column: 'scale', fallback: 0.25 } } } },
  }
  const p = compileEffect(d, resources)
  const options = { pool: { mode: 'required' }, gpuChannels: { gains }, capabilities: { compute: true } }
  const report = explainEffect(p, options)
  assert.deepEqual(report.effects[0].layers[0].pool.channels, ['gains'])
  for (const [extra, pointer] of [
    [{ gpuChannels: { gains: { ...gains, capacity: 3 } } }, '/data/channels/gains/capacity'],
    [{ gpuChannels: { gains: { ...gains, overflow: 'bad' } } }, '/gpuChannels/gains/overflow'],
    [{ gpuChannels: { begin() {} } }, '/gpuChannels/begin'],
    [{ channelBursts: { Sim: { spark: { channel: 'gains' } } } }, '/channelBursts/Sim/spark/track'],
  ]) {
    assert.throws(
      () => explainEffect(p, { ...options, ...extra }),
      error => {
        const issue = explainError(error)
        assert.equal(issue.pointer, pointer)
        assert.equal(issue.code, 'invalid-binding')
        if (pointer.includes('/channels/gains')) assert.equal(issue.channel, 'gains')
        return true
      },
    )
  }
})

test('offline receiver plans reserve channel work and validate a signal-triggered track', () => {
  const gains = { fields: { scale: 'float' }, capacity: 4, lifetime: 1, overflow: 'drop-oldest' }
  const d = definition()
  d.finish = 'manual'
  d.signals = { start: {} }
  d.timeline.launch.on = 'start'
  d.data = { channels: { gains } }
  const program = compileEffect(d, resources)
  const binding = { channel: 'gains', source: 'source', gain: 'scale', track: 'launch' }
  const options = {
    pool: { mode: 'required' },
    gpuChannels: { gains },
    channelBursts: { Sim: { spark: binding } },
    capabilities: { compute: true },
  }
  const report = explainEffect(program, options)
  const { pool } = report.effects[0].layers[0]
  assert.equal(pool.path, 'pool')
  assert.deepEqual(pool.channelBurst, binding)
  assert.ok(pool.channelWorkgroups > 0)
  const waiting = report.issues.find(i => i.code === 'waiting-signal' && i.track === 'launch')
  assert.equal(waiting.channel, 'gains')
  assert.match(waiting.message, /from source/)
  binding.gain = 'missing'
  assert.throws(
    () => explainEffect(program, options),
    error => {
      const issue = explainError(error)
      assert.equal(issue.pointer, '/channelBursts/Sim/spark/gain')
      assert.equal(issue.effect, 'Sim')
      assert.equal(issue.layer, 'spark')
      return true
    },
  )
})

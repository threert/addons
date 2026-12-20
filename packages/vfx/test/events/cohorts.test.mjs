import assert from 'node:assert/strict'
import test from 'node:test'
import { provenance, provenanceKey } from '../../src/execution/provenance.ts'
import { launchPhase } from '../../src/execution/pool-motion.ts'
import { authored } from '../../src/webgpu/lifecycle/launch.ts'
import { frameStep } from '../../src/webgpu/pool/frame.ts'
import { PoolCommands } from '../../src/webgpu/pool/commands.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { reference } from './lineage.ts'

test('cohort timestamps invert grid rounding at a half-microsecond tie and its neighbors', () => {
  function restore(us, hz) {
    const tick = Math.floor((us * hz + hz / 2) / 1e6)
    const phase = launchPhase(us, hz)
    const fraction = (tick % hz) * 1e6 + phase
    const time = Math.floor(tick / hz) * 1e6 + Math.floor((fraction + Math.floor((hz - 1) / 2)) / hz)
    assert.equal(time, us)
    return [tick, phase]
  }
  assert.deepEqual(restore(7811, 128), [0, 999808])
  assert.deepEqual(restore(7812, 128), [1, 0])
  assert.deepEqual(restore(7813, 128), [1, 64])
  assert.deepEqual(restore(15625, 128), [2, 0])
  assert.deepEqual(restore(12007812, 128), [1537, 0])
  for (let hz = 1; hz <= 1000; hz++)
    for (let tick = 1; tick <= hz; tick++) {
      const edge = Math.floor((tick * 1e6) / hz)
      for (let us = edge - 1; us <= edge + 1; us++) restore(us, hz)
    }
})

test('a leaf route receives the same integer event clock as deeper listeners', () => {
  const { program, player } = reference()
  try {
    for (const [key, extra] of [
      ['rocket', 3],
      ['flash', 2],
      ['embers', 0],
      ['echo', 0],
    ]) {
      const ids = provenance(program, key)
      assert.equal(ids.cohort, true)
      assert.equal(ids.extraEventWords, extra)
      const plan = planPool({
        capacity: 4,
        eventCapacity: 7,
        maxStepsPerUpdate: 2048,
        [provenanceKey]: ids,
        [authored]: program.layers[key].settings,
      })
      assert.equal(plan.sizes.events, 7 * (64 + 4 * extra))
      assert.ok(ids.columns * 4 > 2 + ids.depth + (ids.depth > 1 ? 2 : 0))
      const commands = new PoolCommands(plan)
      for (const time of [12.003456, 12.103455, 12.103456]) {
        const dt = time - commands.checkpoint().elapsed
        const job = commands.prepare(dt, {
          [frameStep]: { time, delta: dt },
          [authored]: { gain: 0.25, tint: [1, 0, 0] },
        })
        assert.equal(job.data[7] & 3, 3)
        assert.equal(job.data[7] >>> 2, Math.round(time * 1e6) % 1e6)
        job.commit()
      }
    }
  } finally {
    player.dispose()
  }
})

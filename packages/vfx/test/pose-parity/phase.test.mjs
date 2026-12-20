import assert from 'node:assert/strict'
import test from 'node:test'
import { particle } from '../execution/fixture.ts'
import { birthPhaseMask, birthPhaseShift, particleFlagsMask } from '../../src/execution/launch-phase.ts'
import { launchPhase } from '../../src/execution/pool-motion.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { PoolCommands } from '../../src/webgpu/pool/commands.ts'
import { decodeParticle } from '../../src/webgpu/diagnostics/pool.ts'
import { authored } from '../../src/webgpu/lifecycle/launch.ts'

const basis = [1, 0, 0, 0, 1, 0, 0, 0, -1]
const burst = { count: 1, position: [0, 0, 0], velocity: [0, 0, 0], lifetime: 1 }
const options = { capacity: 4, commandCapacity: 4, hz: 120 }

test('sub-tick offsets use the scheduler grid and a reduced integer launch clock', () => {
  assert.equal(launchPhase(20833, 120), 499960)
  assert.equal(launchPhase(33333, 120), 0) // nearest scheduled microsecond
  assert.equal(launchPhase(66666, 120), 999920) // before the scheduler tolerance
  assert.equal(launchPhase(99999, 120), 999880)
  assert.equal(launchPhase(999999, 1), 999999)
  assert.equal(launchPhase(33333333020833, 120), 499960)
  assert.equal(launchPhase(5000, 100), 500000)
  assert.equal(launchPhase(10000, 100), 0)
})

test('simple and orbital profiles keep their source phase and normal alignment in one command word', () => {
  for (const complex of [false, true]) {
    const profile = particle()
    if (complex)
      profile.motion.velocity = {
        orbital: [0, 0, 1],
        linear: [0, 0, 0],
        radial: 1,
        center: [0, 0, 0],
        multiplier: 1,
      }
    const plan = planPool({ ...options, [authored]: profile })
    assert.equal(!!plan.motionColumns, complex)
    assert.equal(plan.commandWords, 32)
    if (!complex) assert.equal(plan.layout.stride, 160)
    const commands = new PoolCommands(plan)
    for (const alignNormal of [false, true]) {
      commands.emit({
        ...burst,
        [authored]: { ordinal: 0, basis, alignNormal, source: { id: 'ring', startUs: 20833 } },
      })
    }
    commands.emit({ ...burst, [authored]: { ordinal: 0, basis, alignNormal: true, track: 'route' } })
    const { data } = commands.prepare(0.020833, {})
    const first = data[8] * 4 + 19
    assert.equal(data[first], 499960 * 2)
    assert.equal(data[first + 32], 499960 * 2 + 1)
    assert.equal(data[first + 64], 1)
  }
})

test('decoding isolates public contact flags, launch offset, identity and adjacent rows', () => {
  assert.equal(birthPhaseMask & particleFlagsMask, 0)
  const native = planPool(options)
  assert.equal(native.layout.stride, 112)
  assert.equal(native.commandWords, 20)
  const { layout } = planPool({ ...options, [authored]: particle() })
  const bytes = new ArrayBuffer(2 * layout.stride)
  const word = new Uint32Array(bytes)
  for (const start of [0, layout.stride]) word.set([17, 29, 99, 7], (start + layout.identity) / 4)
  const plain = decodeParticle(bytes, layout, 0)
  assert.equal(plain.flags, 7)
  assert.equal('birthPhase' in plain, false)
  for (const phase of [1, 250000, 500000, 999999]) {
    word[(layout.stride + layout.identity) / 4 + 3] = 7 | (phase << birthPhaseShift)
    assert.deepEqual(decodeParticle(bytes, layout, layout.stride), { ...plain, birthPhase: phase })
  }
})

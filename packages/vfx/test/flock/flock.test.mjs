import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { effectSchema } from '@threert/authoring'
import { compileEffect, EffectError, planExecution } from '../../src/index.ts'
import { flockKernels, defaultFlock } from '../fixtures/samples/flock/index.ts'
import { flockInk } from '../fixtures/samples/flock/material.ts'
import { seeds, step } from './cpu-model.ts'

const source = JSON.parse(
  readFileSync(new URL('../fixtures/samples/flock/Flock.vfx.json', import.meta.url), 'utf8'),
)
const stages = source.layers.birds.simulation.stages
const capacity = source.timeline.launch.count

test('the flock is an ordinary serializable effect with bounded storage across two plays', () => {
  assert.deepEqual(effectSchema.parse(source), source)
  const program = compileEffect(source, {
    materials: new Map([[flockInk.spec.id, flockInk.spec]]),
    meshes: new Set(),
  })
  const plan = program.simulation.layers.birds.stagePlan
  const kernels = flockKernels(stages, capacity)
  assert.equal(plan.dispatches, 5)
  assert.equal(plan.storageBytes, 454656)
  for (const stage of plan.sequence) {
    const { body, ...signature } = kernels[stage.kernel]
    assert.deepEqual(signature, stage.signature)
    assert(!JSON.stringify(source).includes(body))
  }
  const options = { maxPlays: 2, pool: { mode: 'required' }, capabilities: { compute: true } }
  const pool = planExecution(program, options).birds.pool
  assert.equal(pool.capacity, 4096)
  assert.equal(pool.slots, 2)
  assert(pool.storageBytes < 4 * 1024 ** 2)
  assert.equal(pool.path, 'pool')
})

test('reject grids which alias neighboring cells, undersized indices and inconsistent force storage', () => {
  for (const [mutate, path] of [
    [s => (s.resources.members.size[0] = 2), '/stages/resources/members/size'],
    [s => (s.resources.members.size[2] = 127), '/stages/resources/members/size'],
    [s => (s.resources.pages.size[2] = 3), '/stages/resources/pages/size'],
    [s => (s.resources.forceX.length = 1024), '/stages/resources/forceX'],
    [s => (s.resources.neighbors.format = 'f32'), '/stages/resources/neighbors'],
    [s => (s.sequence[1].clear = []), '/stages/sequence/1/clear'],
    [s => (s.sequence[2].iterations = 2), '/stages/sequence/2/iterations'],
    [s => s.sequence[4].reads.splice(1, 2, 'forceY', 'forceX'), '/stages/sequence/4/reads'],
  ]) {
    const input = structuredClone(stages)
    mutate(input)
    assert.throws(
      () => flockKernels(input, capacity),
      e => e instanceof EffectError && e.pointer === path,
      path,
    )
  }
  for (const settings of [
    { radius: 0 },
    { alignment: Infinity },
    { spacing: 1 },
    { cohesion: -1 },
    { maxSpeed: 0.4 },
    { drive: NaN },
    { unused: 1 },
  ])
    assert.throws(() => flockKernels(stages, capacity, settings), EffectError)
  for (const n of [0, 1.5, 65536]) assert.throws(() => flockKernels(stages, n), EffectError)
})

test('all-pairs controls isolate the three steering laws, periodic neighbors and collision symmetry', () => {
  const off = { ...defaultFlock, drive: 0, separation: 0, alignment: 0, cohesion: 0 }
  const zero = step(seeds, 0, off)
  assert(zero.every(p => p.fx === 0 && p.fy === 0))
  const pull = step(seeds, 0, { ...off, cohesion: 2 })
  assert(Math.abs(pull[0].fx - 0.8) < 1e-12 && Math.abs(pull[1].fx + 0.8) < 1e-12)
  assert(Math.abs(pull[6].fx - 0.36) < 1e-12 && pull[6].hits === 1)
  const repel = step(seeds, 0, { ...off, separation: 2 })
  assert(repel[2].fx < 0 && repel[3].fx === -repel[2].fx)
  assert(repel[8].fx === -2 && repel[9].fx === 2)
  assert.equal(repel[0].fx, 0)
  const align = step(seeds, 0, { ...off, alignment: 1 })
  assert(align[4].fx === -2 && align[5].fx === 2)
  assert.equal(align[0].fx, 0)
  const wrapped = step(seeds, 1 / 60)
  assert(wrapped[10].y > 5.9 && wrapped[10].hits === 0)
  assert(wrapped.every(p => Math.hypot(p.fx, p.fy) <= defaultFlock.maxAcceleration + 1e-8))
})

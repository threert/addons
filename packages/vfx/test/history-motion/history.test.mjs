import test from 'node:test'
import assert from 'node:assert/strict'
import { planVfxPasses } from '../../src/passes/index.ts'
import { ordinaryIdentities } from '../../src/webgpu/passes/particles.ts'
import { historyLayout } from '../../src/webgpu/passes/atlas.ts'
import { preflightMaterial } from '../../src/webgpu/output.ts'
import { program } from '../bindings/fixture.ts'
import { PlaneGeometry } from 'three/webgpu'

test('history allocations are separate from the screen-sized targets and require motion', () => {
  const options = { motionVectors: true, particleMotion: true }
  const plan = planVfxPasses(options)
  assert.equal(plan.requirements.particleHistoryBudget, 128 * 1024 * 1024)
  assert.equal(plan.bytesPerPixel, 48)
  const step = plan.steps.find(p => p.name === 'motionVectors')
  assert(step.reads.includes('previousParticles') && step.writes.includes('nextParticles'))
  assert.equal(
    planVfxPasses({ ...options, maxParticleHistoryBytes: 42 }).requirements.particleHistoryBudget,
    42,
  )
  assert.equal(planVfxPasses({ motionVectors: true }).requirements.particleHistoryBudget, 0)
  for (const particleMotion of [true, 1, 'false', {}, undefined, null])
    assert.throws(() => planVfxPasses({ particleMotion }), { pointer: '/passes/particleMotion' })
  for (const maxParticleHistoryBytes of [0, -1, 0.25, 1e24, null, '1024', undefined])
    assert.throws(() => planVfxPasses({ ...options, maxParticleHistoryBytes }), {
      pointer: '/passes/maxParticleHistoryBytes',
    })
  assert.throws(() => planVfxPasses({ motionVectors: true, maxParticleHistoryBytes: 2 }), {
    pointer: '/passes/maxParticleHistoryBytes',
  })
})

test('logical device bytes count texture padding, previous rows and canonical pool identities', () => {
  const a = historyLayout(3, 5, false, 8)
  assert.deepEqual(a, { width: 8, height: 2, capacity: 3, vertices: 5, rowBytes: 12, bytes: 268 })
  assert.equal(historyLayout(3, 5, true, 8).bytes, a.bytes + 4 * 8 + 16)
  assert.equal(historyLayout(3, 4, false, 8).width, 6)
  assert.throws(() => historyLayout(2, 2, false, -4), { pointer: '/frame/particleMotion' })
  for (const [capacity, vertices] of [
    [0, 1],
    [1, -1],
    [4.5, 1],
    [4, NaN],
    [9, 8],
    [2 ** 26, 256],
  ]) {
    assert.throws(() => historyLayout(capacity, vertices, true, 8), { pointer: '/frame/particleMotion' })
  }
})

test('scope, burst and output identity survive permutation but expire after loss or rewind', () => {
  const h = ordinaryIdentities(8)
  const key = (t, play = 'p', layer = 'a', burst = 's', start = 1, seed = 2, output = 0) =>
    h.shot(play, layer, burst, start, seed, output, t)
  const ids = [
    key(1),
    key(1, 'P'),
    key(1, 'p', 'b'),
    key(1, 'p', 'a', 'S'),
    key(1, 'p', 'a', 's', 2),
    key(1, 'p', 'a', 's', 1, 3),
    key(1, 'p', 'a', 's', 1, 2, 1),
  ]
  assert.equal(new Set(ids).size, 7)
  assert.equal(new Set(ids.flatMap(id => [id, id + 1, id + 1048575])).size, 21)
  h.ids.set(ids)
  h.permute(new Uint32Array([2, 0, 1]))
  assert.deepEqual([...h.ids.slice(0, 4)], [ids[2], ids[0], ids[1], ids[3]])
  h.commit()
  assert.equal(key(2), ids[0])
  h.commit()
  assert.notEqual(key(2, 'P'), ids[1])
  assert.notEqual(key(1.5), ids[0])
  h.abort()
  assert.notEqual(key(2), ids[0])
})

test('particle history reserves a previous clip varying before material creation', () => {
  const g = new PlaneGeometry()
  const spec = program().spec
  const preflight = (particleMotion, maxInterStageShaderVariables) => {
    const renderer = { backend: { device: { limits: { maxInterStageShaderVariables } } } }
    preflightMaterial(spec, 'sprite', g, { renderer, particleMotion }, '/material')
  }
  try {
    preflight(false, 6)
    preflight(true, 7)
    assert.throws(() => preflight(true, 6), {
      pointer: '/material',
      expected: /maxInterStageShaderVariables/,
    })
  } finally {
    g.dispose()
  }
})

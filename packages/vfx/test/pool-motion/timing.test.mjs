import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { authored, writeLaunch } from '../../src/webgpu/lifecycle/launch.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { shader } from '../../src/webgpu/pool/shader.ts'
import { freeMotion, stationaryAppearance } from '../../src/execution/pool-motion.ts'
import { predictionKernel, travelKernel } from '../../src/webgpu/pool/travel.ts'
import { createVisualClock } from '../../src/webgpu/lifecycle/appearance.ts'

const file = new URL('../fixtures/samples/storm/StormLoom_Bloom.vfx.json', import.meta.url)
const bloom = JSON.parse(readFileSync(file, 'utf8'))
const planFor = key => planPool({ [authored]: bloom.layers[key].settings, capacity: 1 })
const basis = [1, 0, 0, 0, 1, 0, 0, 0, -1]

test('simple and orbital births use their actual phase, independently of normal alignment', () => {
  for (const key of ['glint', 'afterImage', 'iris', 'corolla0', 'filaments', 'lift']) {
    const plan = planFor(key),
      startUs = Math.round((bloom.timeline[key].start ?? 0) * 1e6)
    const tick = Math.floor((startUs * plan.hz) / 1e6)
    for (const alignNormal of [true, false]) {
      const at = 16,
        bits = new Uint32Array(at + plan.commandWords)
      const frame = { source: { id: key, startUs }, alignNormal, ordinal: 847, basis }
      writeLaunch(bits, new Float32Array(bits.buffer), at, frame, plan, tick)
      assert.equal(bits[at + 18], 847)
      assert.equal(bits[at + 19] & 1, Number(alignNormal))
      const phase = bits[at + 19] >>> 1
      assert.equal(phase, startUs * plan.hz - tick * 1e6)
      const age = (0.1 * plan.hz - tick - phase / 1e6) / plan.hz
      assert(Math.abs(age - (0.1 - startUs / 1e6)) < 1e-12, key)
    }
  }
})

test('a single angle kernel serves simple cone and sphere launches and orbital circle motion', () => {
  for (const key of ['needles', 'lift', 'filaments']) {
    const source = shader(planFor(key))
    assert.equal(source.match(/fn residentPair\(/g)?.length, 1, key)
    assert.match(source, /let circle=residentPair\(angle\)/)
  }
  assert(!shader(planFor('iris')).includes('residentPair'))
})

test('stationary particle centers can share a clock independently of output-local transforms', () => {
  const eligible = (profile, overrides = {}) => stationaryAppearance(profile, { channels: [], ...overrides })
  const profile = structuredClone(bloom.layers.iris.settings)
  profile.outputs = { ray: bloom.layers.glint.settings.output }
  assert(eligible(profile))
  profile.outputs.ray = {
    ...profile.outputs.ray,
    offset: [0, 0.21, 0],
    pivot: [0.1, 0, 0],
    rotation: [0, 0, 0.2],
    hinge: {
      axis: [0, 1, 0],
      angle: [
        [0, -0.5],
        [1, 0.75],
      ],
    },
  }
  assert(eligible(profile))
  assert.equal(planPool({ capacity: 1, [authored]: profile }).poseColumns, 4)
  for (const plan of [
    { stageWorkgroups: 1 },
    { trajectory: {} },
    { skin: 'skin' },
    { depth: 'screen' },
    { sdf: 'sphere' },
    { hostPlane: 'ground' },
    { routes: 1 },
    { eventCapacity: 8 },
    { channels: ['wind'] },
    { channelBurst: {} },
    { frameAttributes: true },
    { authoredInputs: {} },
  ])
    assert(!eligible(profile, plan))
  for (const change of [
    p => (p.motion.speed = [1, 1]),
    p => (p.motion.gravity = [0, -1, 0]),
    p => (p.motion.velocity = bloom.layers.corolla1.settings.motion.velocity),
    p => (p.meshSelection = { by: 'projectedSize' }),
    p => (p.output.sort = { by: 'depth' }),
    p => (p.outputs.ray = bloom.layers.filaments.settings.output),
    p => (p.outputs.ray = bloom.layers.lift.settings.output),
  ]) {
    const changed = structuredClone(profile)
    change(changed)
    assert(!eligible(changed), String(change))
  }
})

test('a draw clock binds absolute microseconds without accumulating paused or restored intervals', () => {
  const visual = createVisualClock(10)
  for (const [time, expected] of [
    [0.027, 270000],
    [0.057, 570000],
    [0.057, 570000],
    [0.027, 270000],
    [0.117, 170000],
    [4295.123456, 234560],
    [875000.2, 0],
    [875000.199999, 999990],
  ]) {
    visual.set(time)
    assert.equal(visual.phase, expected)
  }
})

test('presentation shares the exact integration kernel and keeps dependent views on committed rows', () => {
  const profile = structuredClone(bloom.layers.filaments.settings)
  profile.outputs = { tip: bloom.layers.lift.settings.output }
  profile.motion.limit = { speed: 2, dampen: 0.19, drag: 4, bySpeed: true, bySize: true }
  profile.motion.noise = { strength: 0.14, frequency: 0.85, scroll: 0.6, damping: true }
  const eligible = (p, options = {}) => freeMotion(p, { channels: [], ...options })
  assert(eligible(profile))
  assert(!stationaryAppearance(profile, { channels: [] }))
  assert(eligible(bloom.layers.needles.settings))
  assert(eligible(bloom.layers.lift.settings))
  profile.output = {
    ...profile.output,
    pivot: [0, 1, 0],
    offset: [1, 0, 0],
    hinge: {
      axis: [0.1, 0.2, 1],
      angle: [
        [0, -0.4],
        [1, 0.7],
      ],
    },
  }
  profile.outputs.tip = { ...profile.outputs.tip, rotation: [0, 0, 1] }
  assert.equal(profile.outputs.tip.shape.kind, 'stretched')
  assert(eligible(profile))
  for (const option of [
    { stageWorkgroups: 1 },
    { trajectory: {} },
    { skin: 'skin' },
    { depth: 'screen' },
    { sdf: 'sphere' },
    { hostPlane: 'ground' },
    { routes: 1 },
    { eventCapacity: 8 },
    { channels: ['wind'] },
    { channelBurst: {} },
    { frameAttributes: true },
    { authoredInputs: {} },
  ]) {
    assert(!eligible(profile, option))
  }
  for (const edit of [
    p => (p.motion.sweep = { kind: 'wake' }),
    p => (p.meshSelection = { by: 'projectedSize' }),
    p => (p.outputs.tip.sort = { by: 'depth' }),
    p => (p.output.sort = { by: 'distance' }),
  ]) {
    const modified = structuredClone(profile)
    edit(modified)
    assert(!eligible(modified), String(edit))
  }
  for (const hz of [10, 120, 4096]) {
    const step = travelKernel(profile, hz)
    const projected = predictionKernel(profile, hz)
    assert(projected.includes(step))
    assert(shader(planPool({ capacity: 1, hz, [authored]: profile })).includes(step))
  }
})
test('free sweep previews share the compute seeds and exclude consumers of committed history', () => {
  const game = JSON.parse(
    readFileSync(new URL('../fixtures/samples/team/game.vfx.json', import.meta.url), 'utf8'),
  )
  const eligible = (p, options = {}) => freeMotion(p, { channels: [], ...options })
  const previewed = new Set()
  for (const { settings: p } of Object.values(game.layers)) {
    const { kind } = p.motion.sweep
    if (kind === 'wake') {
      assert(!eligible(p))
      continue
    }
    previewed.add(kind)
    assert(eligible(p))
    const pool = planPool({ [authored]: p, capacity: 1 })
    assert.equal(pool.motionColumns, 6)
    assert.equal(pool.poseColumns, 4)
    assert(!eligible(p, { eventCapacity: 1 }))
    assert(!eligible(p, { trajectory: {} }))
    assert(!eligible({ ...p, outputs: { tail: { shape: { kind: 'trail' } } } }))
    assert(!eligible({ ...p, outputs: { sorted: { ...p.output, sort: { by: 'depth' } } } }))
  }
  assert.deepEqual([...previewed].sort(), ['burst', 'converge', 'stream'])
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { createPath, transformVector, worldTransform } from '../../src/index.ts'
import { initial, mix, seedOf } from '../../src/model.ts'
import { createMotion } from '../../src/motion.ts'
import { schema, emit, definition, burst, open } from './fixture.mjs'

const close = (x, y, eps = 1e-8) => assert(Math.abs(x - y) <= eps, JSON.stringify({ x, y, eps }))
const vector = (a, b, eps) => b.forEach((v, i) => close(a[i], v, eps))

test('renderer seed, launch shape, lifetime, orbit, velocity and roll agree with motion.ts', t => {
  const motion = {
    position: [0.1, 0.2, 0.3],
    speed: [1, 4],
    gravity: [0, -1, 0],
    shape: {
      kind: 'sphere',
      radius: 2,
      thickness: 0.7,
      scale: [1, 1, 1],
      offset: [0, 0, 0],
      angles: [0, 0, 0],
    },
    angularVelocity: [
      [0, 0],
      [0, 0],
      [0.1, 1.5],
    ],
    velocity: { linear: [0.2, 0, 0], orbital: [1, 0.3, 0], center: [0.5, 0, 0], radial: 0.3, multiplier: 1 },
    limit: { speed: 10, dampen: 0.7, drag: 0.07, bySize: true, bySpeed: false },
    noise: { strength: 0.6, frequency: 2, scroll: 1, damping: true },
  }
  const { program, run } = open(
    t,
    definition(emit({ hz: 60 }, motion, { lifetime: [1, 2], startSize: [0.5, 1.6] })),
    { seed: 871, scale: 2 },
  )
  const s = burst({
    id: 'shot/launch/3',
    eventId: 'shot',
    index: 3,
    count: 7,
    start: 0.016,
    end: 2.016,
    position: [4, 2, 8],
  })
  const layer = program.layers.spark,
    reference = createMotion(layer.settings.motion)
  for (const time of [0.016, 0.22, 0.31, 0.77, 0.982]) {
    const frame = run(time, s)
    for (let i = 0; i < s.count; i++) {
      const ordinal = s.count * s.index + i
      const seed = mix(871 ^ seedOf('shot') ^ layer.salt, ordinal)
      const init = initial(layer.settings, seed)
      const m = reference.sample(init.seed, time - s.start, init.life, init.size[0], s.start, 1 / 60)
      const pose = frame.particle(s, i)
      assert.equal(pose.seed, seed)
      assert.equal(pose.life, init.life)
      assert.equal(pose.id, s.id + '@16000/' + i)
      vector(pose.position, [4 + m.p[0] * 2, 2 + m.p[1] * 2, 8 - m.p[2] * 2])
      vector(pose.velocity, [m.v[0] * 2, m.v[1] * 2, -m.v[2] * 2])
      vector(pose.rotation, [-m.q[0], -m.q[1], m.q[2], m.q[3]])
      close(pose.spin, m.spin)
    }
  }
})

test('pose scale and quaternion compose in renderer order, directions handle the antiparallel case', t => {
  const r = Math.SQRT1_2
  const b = burst({
    position: [1, 2, 3],
    transform: worldTransform({ position: [1, 2, 3], rotation: [0, 0, r, r], scale: [2, 3, 4] }),
  })
  const { run } = open(t, definition(emit({}, { position: [1, 1, 1], speed: [2, 2] })), {
    quaternion: [r, 0, 0, r],
    scale: 2,
  })
  const pose = run(0, b).particle(b, 0)
  vector(pose.position, [-5, 10, 7])
  vector(pose.velocity, [0, 16, 0])
  const opposite = burst({ direction: [0, 0, 1] })
  const x = open(t, definition(emit({}, { speed: [2, 2] }))).run(0, opposite)
  vector(x.particle(opposite, 0).velocity, [0, 0, 2])
})

test('path distribution follows the live frame at paused time, world particles retain the birth path', t => {
  const paths = { line: { kind: 'line', from: [0, 0, 0], to: [4, 0, 0] } }
  const path = { id: 'line', mode: 'distribute', from: 0.25, to: 0.75, stretchX: 2 }
  for (const space of ['world', 'local']) {
    const { run, inputs } = open(t, definition(emit({ path }, {}, { space }), { paths }))
    const b = burst({ count: 3 })
    const initial = run(0, b)
    vector(initial.particle(b, 1).position, [2, 0, 0])
    close(initial.particle(b, 1).stretchX, 2)
    inputs.paths.line = createPath(
      { kind: 'line', from: [0, 0, 1], to: [0, 8, 1] },
      undefined,
      inputs.paths.line,
    )
    const moved = run(0, b)
    for (let i = 0; i < 3; i++) {
      const pose = moved.particle(b, i)
      vector(pose.position, space === 'local' ? [0, 2 + 2 * i, 1] : [1 + i, 0, 0])
      const transform = worldTransform({ position: [0, 0, 0], rotation: pose.rotation })
      vector(transformVector(transform, [1, 0, 0]), space === 'local' ? [0, 1, 0] : [1, 0, 0])
      close(pose.stretchX, space === 'local' ? 4 : 2)
    }
    vector(moved.anchor(b).position, space === 'local' ? [0, 0, 1] : [0, 0, 0])
    vector(initial.particle(b, 1).position, [2, 0, 0])
    assert(Object.isFrozen(initial.particle(b, 1).position))
  }
})

test('path traversal composes local offsets, travel velocity and a repeatable spread', t => {
  const paths = { line: { kind: 'line', from: [0, 0, 0], to: [0, 0, 8] } }
  const doc = definition(
    emit({ path: { id: 'line', from: 0.75, to: 0.25, offset: [0, 2, 0] } }, { position: [0.5, 1, 0] }),
    { paths },
  )
  const { run } = open(t, doc)
  const b = burst({ count: 3 }),
    p = run(1, b).particle(b, 0)
  vector(p.position, [0, 3, 4.5])
  vector(p.velocity, [0, 0, -2])
  doc.layers.spark.simulation.path.spread = 0.1
  const capture = seed => open(t, doc, { seed }).run(1, b).particle(b, 0).position
  vector(capture(1), capture(1))
  assert.notDeepEqual(capture(1), capture(2))
})

test('surface births use seeded mesh sampling, orient +Y and launch along the world normal', t => {
  const triangle = {
    kind: 'mesh',
    positions: [
      [1, 0, 0],
      [1, 2, 0],
      [1, 0, 2],
    ],
  }
  const doc = definition(emit({ spawn: { surface: 'mesh', normalSpeed: 3, offset: 0.1 }, onBirth: 'born' }), {
    signals: { born: schema },
    surfaces: { mesh: triangle },
  })
  const b = burst({ count: 3, position: [30, 4, 5] })
  const { run } = open(t, doc, { seed: 36 })
  const birth = run(0, b),
    later = run(0.5, b)
  assert.equal(birth.events.length, 3)
  assert.equal(later.events.length, 0)
  for (let i = 0; i < 3; i++) {
    const p = birth.particle(b, i)
    close(p.position[0], 1.1)
    assert(p.position[1] + p.position[2] <= 2)
    vector(p.normal, [1, 0, 0])
    vector(p.velocity, [3, 0, 0])
    vector(
      transformVector(worldTransform({ position: p.position, rotation: p.rotation }), [0, 1, 0]),
      [1, 0, 0],
    )
    const f = later.particle(b, i)
    vector(f.position, [2.6, p.position[1], p.position[2]])
  }
  assert.notDeepEqual(birth.particle(b, 0).position, birth.particle(b, 1).position)
  assert.deepEqual(birth.particle(b, 0), open(t, doc, { seed: 36 }).run(0, b).particle(b, 0))
})

test('field and attraction sample the moved world point, not the burst origin', t => {
  const doc = definition(emit({ hz: 10, behaviors: ['wind', 'pull'] }, { position: [10, 0, 0] }), {
    behaviors: {
      wind: { kind: 'field', field: 'flow', scale: 2 },
      pull: { kind: 'attract', strength: 2, radius: 4, target: { binding: 'target' } },
    },
    bindings: { target: { type: 'point3', space: 'world', missing: 'freeze' } },
    data: { fields: { flow: 'vec3' } },
  })
  const b = burst({ position: [1, 0, 0] }),
    bindings = new Map([['target', [11, 2, 0]]])
  const { run } = open(t, doc, {
    bindings,
    fields: [{ id: 'a', field: 'flow', position: [11, 0, 0], radius: 0.03, value: [2, 0, 0] }],
  })
  const first = run(0.1, b).particle(b, 0)
  vector(first.velocity, [0.4, 0.1, 0])
  vector(first.position, [11.04, 0.01, 0])
  bindings.set('target', [11.04, 0.01, 0])
  vector(run(0.2, b).particle(b, 0).velocity, [0.4, 0.1, 0])
})

test('nonuniform bone matrix columns survive playback, path and surface rotations', t => {
  const matrix = worldTransform({
    position: [3, 4, 5],
    basis: [
      [2, 0, 0],
      [0.5, 1, 0],
      [0, 0, 3],
    ],
  })
  const b = burst({ position: matrix.position, transform: matrix })
  const pose = (doc, opts = {}) => open(t, doc, opts).run(0, b).particle(b, 0)
  const motion = { position: [0, 1, 0], speed: [1, 1] }
  const a = pose(definition(emit({}, motion)), { scale: 2, quaternion: [0, 0, Math.SQRT1_2, Math.SQRT1_2] })
  vector(a.position, [1, 5, 5])
  vector(a.velocity, [0, 0, -6])
  const paths = { track: { kind: 'line', from: [0, 0, 0], to: [0, 1, 0], up: [-1, 0, 0] } }
  const p = pose(definition(emit({ path: { id: 'track' } }, motion), { paths }))
  vector(p.position, [-1, 0.5, 0])
  const surfaces = { wall: { kind: 'plane', normal: [-1, 0, 0] } }
  const s = pose(definition(emit({ spawn: { surface: 'wall' } }, motion), { surfaces }))
  vector(s.position, [-1, 0.5, 0])
})

test('paused local path movement carries a partially integrated force without adding another step', t => {
  const paths = { rail: { kind: 'line', from: [0, 0, 0], to: [1, 0, 0] } }
  const path = { id: 'rail', mode: 'fixed', from: 1 }
  const behaviors = [{ kind: 'gravity', value: [0, -10, 0] }]
  const { run, inputs } = open(
    t,
    definition(emit({ path, hz: 10, behaviors }, {}, { space: 'local' }), { paths }),
  )
  const b = burst()
  const prior = run(0.05, b)
  vector(prior.particle(b, 0).position, [1, -0.05, 0])
  inputs.paths.rail = createPath({ kind: 'line', from: [0, 0, 0], to: [0, 0, 5] })
  const paused = run(0.05, b)
  vector(paused.particle(b, 0).position, [0, -0.05, 5])
  vector(paused.anchor(b).position, [0, 0, 5])
  vector(paused.particle(b, 0).velocity, [0, -0.5, 0])
  assert.equal(paused.stats.steps, 0)
  assert.equal(paused.stats.motionSamples, 0)
  const committed = run(0.1, b)
  assert.equal(committed.stats.steps, 0)
  vector(committed.particle(b, 0).position, [0, -0.1, 5])
  vector(prior.particle(b, 0).position, [1, -0.05, 0])
})

test('wake history repositions the emitter by real age or cycle age while keeping world velocity unchanged', t => {
  const history = {
    points: [
      [8, 3, 1],
      [6, 3, 1],
      [4, 3, 1],
      [2, 3, 1],
      [0, 3, 1],
    ],
    step: 0.25,
    extent: 8,
  }
  const b = burst({ position: history.points[0], history, count: 4 })
  for (const motion of [
    { speed: [2, 2] },
    {
      speed: [2, 2],
      sweep: {
        kind: 'stream',
        length: 3,
        turns: 2,
        expand: 0.2,
        wobble: 0.3,
        cycle: { period: [0.5, 0.75], repeat: true },
      },
    },
  ]) {
    const profile = emit({}, motion, { space: 'local' })
    const { program, run } = open(t, definition(profile))
    const frame = run(0.625, b),
      sampler = createMotion(profile.settings.motion)
    for (let i = 0; i < b.count; i++) {
      const p = frame.particle(b, i)
      const init = initial(program.layers.spark.settings, p.seed)
      const m = sampler.sample(init.seed, p.age, p.life, init.size[0], 0, 1 / 120)
      const delay = (m.phase ?? p.age / p.life) * (m.period ?? p.life)
      vector(p.position, [8 - 8 * delay + m.p[0], 3 + m.p[1], 1 - m.p[2]])
      vector(p.velocity, [m.v[0], m.v[1], -m.v[2]])
    }
  }
})

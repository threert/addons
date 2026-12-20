import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import Ajv2020 from 'ajv/dist/2020.js'
import { z } from 'zod'
import { emitterSchema, motionSchema, outputSchema } from '../src/emitter.ts'

function validators(schema) {
  const json = JSON.parse(JSON.stringify(z.toJSONSchema(schema, { io: 'input', target: 'draft-2020-12' })))
  assert.equal(json.$schema, 'https://json-schema.org/draft/2020-12/schema')
  const ajv = new Ajv2020({ strict: true })
  const validate = ajv.compile(json)
  return {
    valid(value, where = '') {
      assert.deepEqual(schema.parse(value), value, where)
      assert.ok(validate(value), where + ' ' + ajv.errorsText(validate.errors))
    },
    invalid(value) {
      const reason = JSON.stringify(value).slice(0, 500)
      assert.equal(schema.safeParse(value).success, false, 'Zod accepted ' + reason)
      assert.equal(validate(value), false, 'JSON Schema accepted ' + reason)
    },
    // Arithmetic, ordering and JS-only values have no portable schema keyword.
    localFailure(value) {
      assert.equal(schema.safeParse(value).success, false, 'Zod accepted ' + JSON.stringify(value))
    },
  }
}
const emitter = validators(emitterSchema)
const motion = validators(motionSchema)
const output = validators(outputSchema)
const origin = [0, 0, 0]
const ranges = [
  [0, 0],
  [0, 0],
  [-1, 1],
]
const launch = {
  position: origin,
  rotation: [0, 0, 0, 1],
  speed: [-1, 2],
  shape: { kind: 'point' },
  startRotation: ranges,
  angularVelocity: ranges,
  gravity: [0, -9.81, 0],
}
const line = [
  [0, 1],
  [1, 0],
]
const hermite = [
  [0, 1, 0, -2],
  [1, 0, 0, 0],
]
const part = { shape: { kind: 'sprite' }, material: 'Ember' }
const strip = {
  kind: 'trail',
  lifetime: 0.6,
  minVertexDistance: 0.02,
  space: 'world',
  dieWithParticles: false,
  sizeAffectsWidth: true,
  inheritParticleColor: true,
  width: hermite,
}
const trail = { ...part, shape: strip }
const settings = {
  lifetime: [1, 2],
  startSize: 0.2,
  space: 'world',
  startColor: [1, 0.3, 0.1, 1],
  motion: launch,
  output: part,
}

test('all sample emitter profiles and individual outputs survive both validators unchanged', t => {
  const root = fileURLToPath(new URL('../../vfx/test/fixtures/samples/', import.meta.url))
  const shapes = new Set(),
    sources = new Set(),
    sweeps = new Set()
  let profiles = 0,
    outputs = 0,
    bindings = 0
  for (const file of readdirSync(root, { recursive: true }).filter(f => f.endsWith('.vfx.json'))) {
    const doc = JSON.parse(readFileSync(join(root, file), 'utf8'))
    for (const [key, layer] of Object.entries(doc.layers ?? {})) {
      if (layer.type !== 'emitter') continue
      const profile = layer.settings,
        where = file + ' / ' + key
      profiles++
      emitter.valid(profile, where)
      sources.add(profile.motion.shape.kind)
      if (profile.motion.sweep) sweeps.add(profile.motion.sweep.kind)
      motion.valid(profile.motion, where)
      for (const item of [profile.output, ...Object.values(profile.outputs ?? {})]) {
        shapes.add(item.shape.kind)
        outputs++
        bindings += Object.keys(item.bindings ?? {}).length
        output.valid(item, where)
      }
    }
  }
  assert.deepEqual(shapes, new Set(['sprite', 'stretched', 'mesh', 'trail']))
  assert.deepEqual(sources, new Set(['point', 'sphere', 'box', 'cone', 'circle']))
  assert.deepEqual(sweeps, new Set(['stream', 'converge', 'burst', 'wake']))
  assert.ok(bindings > 0 && outputs > profiles)
  t.diagnostic(JSON.stringify({ profiles, outputs, bindings }))
})

test('trails accept shared material bindings but exclude per-particle data and sampling overrides', () => {
  const common = {
    gain: 0.8,
    tint: [1, 0.5, 0.25],
    progress: { particle: 'phase' },
    amount: { param: 'power' },
    threshold: { curve: hermite },
  }
  output.valid({ ...trail, bindings: common })
  const particle = {
    age: { particle: 'age' },
    phaseGain: { attribute: 'brightness' },
    heat: { field: 'air.heat' },
    light: { mul: [{ particle: 'gain' }, 0.25] },
    palette: { table: 'colors', column: 'tint', row: 'particle' },
    flash: { channel: 'hits', column: 'value', fallback: 0 },
    dissolve: { curve: line, sample: 'stepStart' },
    uvOffsetU: { curve: line, sample: 'current' },
  }
  output.valid({ ...part, bindings: { ...common, ...particle } })
  for (const [key, value] of Object.entries(particle))
    output.invalid({ ...trail, bindings: { [key]: value } })
  for (const bindings of [
    { 'bad/name': 1 },
    { gain: { particle: 'birth' } },
    { x: { curve: line, sample: 'late' } },
    { speed: { param: 'P', offset: 3 } },
    { tint: [0, 0] },
    { gain: { unexpected: 1 } },
  ])
    output.invalid({ ...part, bindings })
})

test('lifetime, color, per-axis spans and named output limits follow profile bounds', () => {
  emitter.valid({
    ...settings,
    importance: 'detail',
    lifetime: [0.0001, 120],
    startColorSpace: 'srgb',
    startColor: { from: [0, 0, 0, 0], to: [32, 1, 1, 32] },
    startSize: { x: [0, 1000], y: 0.5, z: 1 },
    outputs: { trail },
  })
  emitter.valid({ ...settings, lifetime: 1, outputs: {} })
  const extras = Object.fromEntries(Array.from({ length: 63 }, (_, i) => ['part' + i, part]))
  emitter.valid({ ...settings, outputs: extras })
  for (const invalid of [
    { lifetime: 0 },
    { lifetime: [0.1, 121] },
    { startSize: -1 },
    { startSize: { x: 0, y: 1 } },
    { startColor: [0, 1, 2] },
    { startColor: [0, 1, 2, 33] },
    { startColorSpace: 'display' },
    { space: 'root' },
    { importance: 'minor' },
    { seed: 0 },
    { outputs: { ...extras, extra: part } },
    { outputs: { main: part } },
    { outputs: { 'body/a': part } },
    { outputs: { constructor: part } },
    { output: { shape: { kind: 'sprite' } } },
    { outputs: { halo: { ...part, strength: 1 } } },
  ])
    emitter.invalid({ ...settings, ...invalid })
  emitter.localFailure({ ...settings, lifetime: [2, 1] })
  emitter.localFailure({ ...settings, startSize: { x: 1, y: [3, 2], z: 1 } })
  emitter.localFailure({ ...settings, importance: undefined })
})

test('shape-specific output options distinguish strips, sprites, stretched quads and meshes', () => {
  const atlas = { rows: 64, columns: 64, frame: 4095 }
  const stretched = { kind: 'stretched', length: 0.01, speed: 100 }
  output.valid({ ...part, shape: stretched, atlas })
  output.valid({ ...part, shape: { kind: 'mesh', mesh: 'Moon' }, atlas: { ...atlas, frame: 'random' } })
  output.valid({ ...trail, shape: { ...strip, lifetime: 120, minVertexDistance: 1e4 } })
  output.invalid({ ...trail, atlas })
  for (const shape of [
    { kind: 'sprite', width: 1 },
    { kind: 'mesh' },
    { kind: 'mesh', mesh: 'bad/name' },
    { ...stretched, speed: -1 },
    { ...stretched, length: 0.009 },
    { ...stretched, length: 501 },
    { ...strip, space: 'emitter' },
    { ...strip, dieWithParticles: 0 },
    { ...strip, lifetime: 0 },
    { ...strip, minVertexDistance: -0.1 },
    { ...strip, width: [[0, -1]] },
    { ...strip, height: line },
  ])
    output.invalid({ ...part, shape })
  for (const change of [{ frame: -1 }, { frame: 1.2 }, { frame: 4096 }, { rows: 65 }, { columns: 0 }]) {
    output.invalid({ ...part, atlas: { ...atlas, ...change } })
  }
  output.localFailure({ ...part, atlas: { rows: 1, columns: 4, frame: 4 } })
})

test('transform and curve checks include pivot dependencies, axes and animated gain', () => {
  const hinge = { axis: [0, 1, 0], angle: hermite }
  const gain = { attribute: 'pulse', base: -2, scale: 1e3 }
  output.valid({ ...part, pivot: origin, hinge, gain, scale: [0, 1, 2], visible: false })
  output.valid({ ...trail, pivot: origin, rotation: origin, scale: 0, tint: [1, 1, 32], gain: hermite })
  output.valid({ ...part, opacity: line, size: { x: line, y: hermite, z: [[0, 1000]] } })
  for (const invalid of [
    { pivot: origin },
    { hinge: { ...hinge, axis: origin } },
    { scale: [0, 0, -1] },
    { scale: 1001 },
    { offset: [1e5, 0, 0] },
    { gain: { ...gain, base: -1001 } },
    { gain: -1 },
    { tint: [33, 0, 0] },
    { opacity: [[0, 1.01]] },
    {
      opacity: [
        [0, 1],
        [1, 0, 0, 0],
      ],
    },
    { size: [] },
    { size: [[1, -1]] },
    { gain: [[0, 1, 1e5, 0]] },
    { gain: Array.from({ length: 17 }, (_, i) => [i / 16, 1]) },
    { visible: 1 },
    { material: 'toString' },
    { shape: { kind: 'volume' } },
  ])
    output.invalid({ ...part, ...invalid })
  output.localFailure({ ...part, hinge: { ...hinge, axis: [1e-10, 0, 0] } })
  output.localFailure({
    ...part,
    opacity: [
      [0, 1],
      [1e-7, 0.25],
    ],
  })
  output.localFailure({
    ...part,
    gain: [
      [0.6, 1],
      [0.3, 0],
    ],
  })
})

test('motion retains signed ranges and validates kind-specific launch coordinates', () => {
  const cone = {
    kind: 'cone',
    offset: origin,
    angles: origin,
    scale: [1, -1, 1],
    radius: 0,
    thickness: 1,
    arc: 2 * Math.PI,
    angle: Math.PI / 2,
  }
  motion.valid({ ...launch, shape: cone, rotation: [0, -2, 0, 0] })
  for (const shape of [
    { kind: 'point', scale: origin },
    { kind: 'box' },
    { ...cone, kind: 'sphere' },
    { ...cone, arc: 2 * Math.PI + 0.001 },
    { ...cone, angle: -0.01 },
    { ...cone, thickness: 1.1 },
    { ...cone, radius: -0.1 },
    { ...cone, offset: [0, 0] },
  ])
    motion.invalid({ ...launch, shape })
  for (const invalid of [
    { gravity: [0, 0, 1e39] },
    { position: [0, 0] },
    { speed: 0.25 },
    { rotation: [0, 0, 0, 0] },
    { angularVelocity: origin },
    {
      startRotation: [
        [0, 0],
        [0, 0],
      ],
    },
    { extra: 0 },
  ])
    motion.invalid({ ...launch, ...invalid })
  motion.localFailure({ ...launch, rotation: [0, 0, 0, 1e-10] })
  motion.localFailure({ ...launch, speed: [1, 0] })
  motion.localFailure({
    ...launch,
    angularVelocity: [
      [1, 0],
      [0, 0],
      [0, 0],
    ],
  })
})

test('all four sweep paths replace velocity, limit and noise without dropping regular motion controls', () => {
  const velocity = { linear: origin, orbital: origin, center: origin, radial: -1, multiplier: 1 }
  const limit = { speed: 3, dampen: 1, drag: 2, bySize: false, bySpeed: true }
  const noise = { strength: -2, frequency: 3, scroll: -0.5, damping: false }
  motion.valid({ ...launch, velocity, limit, noise })
  motion.invalid({ ...launch, limit: { ...limit, dampen: 2 } })
  motion.invalid({ ...launch, noise: { ...noise, frequency: -1 } })
  motion.invalid({ ...launch, velocity: { ...velocity, shape: 'point' } })
  const cycle = { period: [0.001, 120], repeat: false }
  const wake = { kind: 'wake', wobble: 0, cycle }
  const stream = { ...wake, kind: 'stream', length: 1e5, turns: -1000, expand: -1 }
  const burst = { ...wake, kind: 'burst', drag: 1e4 }
  const converge = { ...wake, kind: 'converge', turns: 1000, power: 64 }
  for (const sweep of [wake, stream, burst, converge]) {
    motion.valid({ ...launch, sweep })
    for (const module of [{ velocity }, { limit }, { noise }]) motion.invalid({ ...launch, sweep, ...module })
  }
  for (const sweep of [
    { ...wake, drag: 1 },
    { ...wake, wobble: -1 },
    { ...wake, cycle: { ...cycle, period: [0, 1] } },
    { ...wake, cycle: { ...cycle, repeat: 0 } },
    { ...stream, expand: -1.01 },
    { ...stream, turns: 1001 },
    { ...burst, drag: -1 },
    { ...converge, power: 65 },
    { ...converge, power: 0.5 },
  ])
    motion.invalid({ ...launch, sweep })
  motion.localFailure({ ...launch, sweep: { ...wake, cycle: { period: [2, 1], repeat: true } } })
})

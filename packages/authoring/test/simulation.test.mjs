import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import Ajv2020 from 'ajv/dist/2020.js'
import { z } from 'zod'
import { behaviorsSchema, pathSchema, simulationSchema, surfacesSchema } from '../src/simulation.ts'

const ajv = new Ajv2020({ strict: true })
function pair(schema) {
  const validators = ['inline', 'ref'].map(reused => {
    const json = z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input', reused })
    return ajv.compile(JSON.parse(JSON.stringify(json)))
  })
  return {
    valid(value) {
      assert.deepEqual(schema.parse(value), value)
      for (const validate of validators) assert.ok(validate(value), ajv.errorsText(validate.errors))
    },
    invalid(value) {
      assert.equal(schema.safeParse(value).success, false, 'Zod accepted ' + JSON.stringify(value))
      for (const validate of validators)
        assert.equal(validate(value), false, 'JSON Schema accepted ' + JSON.stringify(value))
    },
  }
}
const path = pair(pathSchema)
const surfaces = pair(surfacesSchema)
const behaviors = pair(behaviorsSchema)
const simulation = pair(simulationSchema)

test('sample paths, behavior blocks, surfaces and emitter settings survive both validators', () => {
  const seen = new Set()
  for (const file of [
    'forge/ForgeCombo',
    'gate/TwinGate',
    'storm/StormLoom_Weave',
    'thunder-terrain/strike',
  ]) {
    const url = new URL('../../vfx/test/fixtures/samples/' + file + '.vfx.json', import.meta.url)
    const effect = JSON.parse(readFileSync(url, 'utf8'))
    for (const value of Object.values(effect.paths ?? {})) {
      path.valid(value)
      seen.add(value.kind)
    }
    if (effect.surfaces) {
      surfaces.valid(effect.surfaces)
      seen.add('surfaces')
    }
    if (effect.behaviors) {
      behaviors.valid(effect.behaviors)
      seen.add('behaviors')
    }
    for (const layer of Object.values(effect.layers))
      if (layer.simulation) {
        simulation.valid(layer.simulation)
        seen.add('simulation')
      }
  }
  assert.deepEqual(seen, new Set(['line', 'bezier', 'surfaces', 'behaviors', 'simulation']))
})

const origin = [0, 0, 0]
const up = [0, 1, 0]
const end = { binding: 'muzzle', offset: [1, 0, 0] }
const line = { kind: 'line', to: up }
const bezier = { kind: 'bezier', to: end, controls: [up, { binding: 'aim' }] }
const spline = { kind: 'spline', from: origin, segments: [line, bezier], arcLength: true, closed: true }

test('line, cubic and composite paths have distinct keys and bounded segment counts', () => {
  path.valid(spline)
  path.valid({ ...spline, segments: Array(128).fill(line) })
  path.valid({ ...bezier, from: end, up })
  for (const bad of [
    { ...line, from: origin, controls: [up, origin] },
    { ...line, from: origin, closed: false },
    { ...line, from: { binding: 'bad/id' } },
    { ...line, from: origin, to: { ...end, extra: 1 } },
    { ...bezier, from: origin, controls: [up] },
    { ...bezier, from: origin, controls: [up, up, up] },
    { ...spline, to: end },
    { ...spline, segments: [] },
    { ...spline, up: origin },
    { ...spline, segments: Array(129).fill(line) },
    { ...spline, segments: [{ ...line, from: end }] },
    { ...spline, segments: [spline] },
  ])
    path.invalid(bad)
})

test('behavior definitions contain 1 to 64 operations, references occur only in emitters', () => {
  const drag = { kind: 'drag', rate: 0 }
  const attract = { kind: 'attract', target: { binding: 'target' }, radius: 1, strength: -5 }
  const field = { kind: 'field', field: 'wind / rgba', scale: -0.1 }
  behaviors.valid({
    drag,
    wind: [field, { kind: 'force', value: up }, { kind: 'gravity', value: [0, -9.8, 0] }],
    orbit: [attract, { ...attract, target: origin }],
    limit: Array(64).fill(drag),
  })
  simulation.valid({ behaviors: ['orbit', field, drag] })
  for (const bad of [
    [],
    ['wind'],
    [drag, 'orbit'],
    Array(65).fill(drag),
    { ...drag, rate: -1 },
    { ...drag, scale: 1 },
    { ...attract, target: end },
    { ...attract, radius: 0 },
    { ...field, field: '' },
    { ...field, field: 'wind ' },
    { kind: 'force', value: [1, 2] },
    { kind: 'gravity', value: [0, 1e50, 0] },
    { kind: 'drag', rate: 1e50 },
  ])
    behaviors.invalid({ block: bad })
  behaviors.invalid({ 'bad id': drag })
})

test('spawn and path are exclusive and unsigned ratios stay within bounds', () => {
  const travel = {
    id: 'flight',
    mode: 'distribute',
    from: 1,
    to: 0,
    spread: 1,
    stretchX: 0,
    offset: up,
    align: false,
  }
  const spawn = { surface: 'deck', normalSpeed: -7, offset: -0.1, align: true }
  const contact = {
    surface: 'floor',
    response: 'bounce',
    friction: 0,
    restitution: 1,
    signal: 'impact',
    once: false,
  }
  simulation.valid({})
  simulation.valid({ path: travel, hz: 1, behaviors: [], contact })
  simulation.valid({ spawn, contact, onBirth: 'start', onDeath: 'end', hz: 1000 })
  for (const response of ['rest', 'kill', 'slide']) simulation.valid({ contact: { ...contact, response } })
  for (const bad of [
    { path: travel, spawn },
    { hz: 0 },
    { hz: 1001 },
    { hz: 1.5 },
    { interval: 1 },
    { behaviors: Array(65).fill('wind') },
    { behaviors: ['?'] },
    { behaviors: [[], {}] },
    { path: { ...travel, mode: 'loop' } },
    { path: { ...travel, from: -0.1 } },
    { path: { ...travel, to: 1.1 } },
    { path: { ...travel, spread: 2 } },
    { path: { ...travel, stretchX: -1 } },
    { spawn: { ...spawn, offset: up } },
    { spawn: { ...spawn, align: 'yes' } },
    { contact: { surface: 'deck' } },
    { contact: { ...contact, friction: -1 } },
    { contact: { ...contact, restitution: 1.2 } },
    { contact: { ...contact, response: 'stop' } },
    { onBirth: 4 },
    { onDeath: 'invalid/id' },
  ])
    simulation.invalid(bad)
})

const plane = { kind: 'plane', normal: up }
const grid = { kind: 'heightfield', origin, spacing: [1, 0.5], width: 2, depth: 2, heights: [0, 1, 2, 3] }
const mesh = { kind: 'mesh', positions: [origin, up, [1, 0, 0]], indices: [0, 1, 2], normals: [up, up, up] }
const sphere = { kind: 'sdf', shape: 'sphere', center: origin, radius: 1 }
const box = { kind: 'sdf', shape: 'box', center: origin, halfSize: [1, 2, 3] }
const volume = {
  kind: 'sdf',
  shape: 'volume',
  origin,
  spacing: [0.1, 0.2, 0.5],
  dimensions: [2, 2, 2],
  distances: [-1, -1, 1, 1, -1, -1, 1, 1],
}
const depth = {
  kind: 'depth',
  width: 2,
  height: 2,
  depth: [0, 0.25, 0.75, 1],
  inverseViewProjection: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  clipSpace: 'webgl',
  rowOrigin: 'bottom-left',
  reversed: true,
  clearDepth: null,
  stride: 1,
  maxEdge: 2,
}

test('authored geometry supports all receiver kinds with JSON buffers and bounded dimensions', () => {
  surfaces.valid({ plane, grid, mesh, sphere, box, volume, depth, dynamic: { kind: 'host', dynamic: true } })
  surfaces.valid({ floor: { kind: 'plane' }, scene: { ...depth, clearDepth: 1, clipSpace: 'webgpu' } })
  surfaces.invalid({ '': plane })
  for (const bad of [
    { kind: 'host', dynamic: 1 },
    { kind: 'host', normal: up },
    { ...plane, normal: origin },
    { ...grid, spacing: [0, 1] },
    { ...grid, width: 1 },
    { ...grid, depth: 2.5 },
    { ...mesh, normals: [up, up, origin] },
    { ...mesh, indices: [-1, 1, 2] },
    { ...sphere, radius: 0 },
    { ...sphere, radius: 1e-55 },
    { ...sphere, halfSize: up },
    { ...box, halfSize: [1, -1, 1] },
    { ...volume, spacing: [1, 0, 1] },
    { ...volume, dimensions: [1, 2, 2] },
    { ...volume, distances: new Float32Array(8) },
    { ...depth, depth: [0, 0, 0, 1.1] },
    { ...depth, inverseViewProjection: [1, 2, 3] },
    { ...depth, maxEdge: 0 },
    { ...depth, stride: 1.5 },
    { ...depth, clearDepth: -1 },
    { ...depth, rowOrigin: 'center' },
    { ...depth, clipSpace: 'metal' },
  ])
    surfaces.invalid({ receiver: bad })
})

test('Zod locates dependent buffer lengths, index errors and snapshot budgets before compilation', () => {
  for (const [value, path] of [
    [{ ...plane, normal: [0, 1e-55, 0] }, ['normal']],
    [{ ...mesh, normals: [up, [0, 1e-55, 0], up] }, ['normals', 1]],
    [{ ...grid, depth: 3 }, ['heights']],
    [{ ...mesh, indices: [0, 1, 3] }, ['indices', 2]],
    [{ ...mesh, indices: [0, 1, 2, 1] }, ['indices']],
    [{ kind: 'mesh', positions: [...mesh.positions, up] }, ['positions']],
    [{ ...mesh, positions: [...mesh.positions, up] }, ['normals']],
    [{ ...volume, dimensions: [2, 3, 2] }, ['distances']],
    [{ ...volume, dimensions: [256, 256, 257] }, ['dimensions']],
    [{ ...depth, width: 3 }, ['depth']],
    [{ ...depth, width: 513, height: 512 }, ['stride']],
    [{ ...depth, width: 4097, height: 4096, stride: 16 }, ['width']],
  ]) {
    const result = surfacesSchema.safeParse({ receiver: value })
    assert.equal(result.success, false)
    assert.deepEqual(result.error.issues[0].path, ['receiver', ...path])
  }
})

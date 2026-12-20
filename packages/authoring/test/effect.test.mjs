import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import Ajv2020 from 'ajv/dist/2020.js'
import { z } from 'zod'
import { effectSchema } from '../src/effect.ts'

const ajv = new Ajv2020({ strict: true })
const validators = ['inline', 'ref'].map(reused => {
  const schema = z.toJSONSchema(effectSchema, { target: 'draft-2020-12', io: 'input', reused })
  return ajv.compile(JSON.parse(JSON.stringify(schema)))
})
function valid(input, label = '') {
  assert.deepEqual(effectSchema.parse(input), input, label)
  for (const validate of validators) assert.ok(validate(input), label + ' ' + ajv.errorsText(validate.errors))
}
function invalid(input) {
  assert(!effectSchema.safeParse(input).success, 'Zod accepted ' + JSON.stringify(input))
  for (const validate of validators) assert(!validate(input), 'JSON Schema accepted ' + JSON.stringify(input))
}

const root = fileURLToPath(new URL('../../vfx/test/', import.meta.url))
function read(file) {
  return JSON.parse(readFileSync(join(root, file), 'utf8'))
}
const forge = read('fixtures/samples/forge/ForgeCombo.vfx.json')
const emitter = Object.values(forge.layers).find(layer => layer.type === 'emitter')
const mesh = { type: 'mesh' }
const window = { kind: 'window', layer: 'body', duration: 1 }
const burst = { kind: 'burst', layer: 'body', count: 3 }
const unit = (layer = mesh, track = window) => ({
  id: 'Unit',
  layers: { body: layer },
  timeline: { main: track },
})
const part = { effect: 'Unit' }
const assembly = { id: 'Assembly', parts: { child: part } }
const binding = { type: 'point3', space: 'world', missing: 'freeze' }
const param = { type: 'float', unit: 'ratio', read: 'live', default: 1, range: [0, 2] }
const origin = [0, 0, 0]
const edge = { from: { binding: 'grip' }, to: { binding: 'head', offset: [0, 1, 0] }, width: 0.1 }

test('Effect fixtures and the data fixture survive Zod and strict draft 2020-12 without rewriting', () => {
  const examples = join(root, 'fixtures/samples')
  const files = readdirSync(examples, { recursive: true }).filter(f => f.endsWith('.vfx.json'))
  assert(files.length >= 25)
  for (const file of files) valid(read(join('fixtures/samples', file)), file)
  valid(read('data/impact.vfx.json'))
})

test('standalone layers, compositions and mixed effects use strict containers', () => {
  valid(unit())
  valid(assembly)
  valid({ ...assembly, layers: {}, timeline: {} })
  valid({ ...unit(), ...assembly, finish: 'manual', duration: 0.0000005 })
  valid({
    ...unit(),
    bindings: { grip: binding },
    params: { power: param },
    signals: { fire: {}, hit: { at: 'point3' } },
  })
  for (const value of [
    {},
    { id: 'Empty' },
    { id: 'Empty', layers: {}, timeline: {} },
    { ...assembly, parts: {} },
    { ...assembly, layers: unit().layers },
    { ...assembly, timeline: unit().timeline },
    { ...unit(), layers: {} },
    { ...unit(), timeline: {} },
    { ...unit(), duration: 0.0000004 },
    { ...unit(), duration: 2 ** 53 / 1e6 },
    { ...unit(), id: 'bad/name' },
    { ...unit(), finish: 'once' },
    { ...unit(), binding },
    { ...unit(), bindings: { head: { ...binding, space: 'local' } } },
    { ...unit(), params: { power: { ...param, read: 'frame' } } },
    { ...unit(), signals: { hit: { point: 'point' } } },
    { ...unit(), signals: { 'not an id': {} } },
    { ...unit(), data: { unknown: {} } },
    { ...unit(), parts: { child: { ...part, typo: 1 } } },
  ])
    invalid(value)
  // Linking layer names and checking signal payloads belong to compileEffect.
  valid(unit(mesh, { ...window, layer: 'notLinkedYet', on: 'pending' }))
  assert(!effectSchema.safeParse({ ...unit(), params: undefined }).success)
  assert(!effectSchema.safeParse(unit({ ...mesh, settings: undefined })).success)
})

test('burst, repetition and window timing cannot borrow keys from other variants', () => {
  valid(unit(emitter, burst))
  valid(unit(emitter, { ...burst, start: 0, every: 0.1, duration: 0.7 }))
  valid(unit(emitter, { ...burst, every: 0.1, on: 'open', until: 'close' }))
  valid(unit(mesh, { kind: 'window', layer: 'body', tail: 0, until: 'close' }))
  for (const fields of [
    { count: 0 },
    { count: 2.1 },
    { count: 2 ** 53 },
    { duration: 1 },
    { until: 'close' },
    { every: 0 },
    { every: 0.3, duration: 1, until: 'close' },
    { tail: 0 },
    { start: -0.1 },
    { every: 0.2, duration: 0 },
  ])
    invalid(unit(emitter, { ...burst, ...fields }))
  for (const fields of [{ tail: -1 }, { until: 'close' }, { count: 1 }, { every: 0.1 }, { duration: 0 }]) {
    invalid(unit(mesh, { ...window, ...fields }))
  }
})

test('a ribbon has either bound endpoints or a material on a path', () => {
  const strip = { type: 'ribbon', inputs: edge }
  const inputs = {
    width: {
      linear: [
        [0, 0.1],
        [1.2, 0.4],
      ],
    },
    progress: { event: 'growth' },
  }
  const settings = {
    path: 'rail',
    material: 'Fire',
    segments: 1024,
    facing: 'path',
    uv: { tileLength: 1.5, offset: -2, scroll: 0 },
    bindings: {
      first: { particle: 'phase' },
      power: { param: 'power' },
      ramp: {
        curve: [
          [0, 1],
          [1, 0],
        ],
      },
    },
  }
  const beam = { type: 'ribbon', inputs, settings }
  valid(unit(strip))
  valid({
    ...unit(beam, { ...window, on: 'start' }),
    params: { power: param },
    signals: { start: { growth: 'ratio' } },
    paths: { rail: { kind: 'line', from: origin, to: [1, 0, 1] } },
  })
  for (const fields of [
    { segments: 0 },
    { segments: 1025 },
    { segments: 1.5 },
    { facing: 'world' },
    { uv: { tileLength: 0 } },
    { uv: { repeat: 1 } },
    { bindings: { first: { attribute: 'heat' } } },
    { path: 'bad/path' },
  ])
    invalid(unit({ ...beam, settings: { ...settings, ...fields } }))
  for (const layer of [
    { ...strip, inputs: { ...edge, progress: 1 } },
    { ...strip, inputs: { from: origin, to: origin } },
    { ...strip, inputs: { ...edge, width: { linear: [[0, 1]] } } },
    { ...strip, settings: {} },
    { ...strip, inputs: { ...edge, from: { binding: 'grip', event: 'bad' } } },
    { ...beam, inputs: { ...inputs, from: origin } },
    { ...beam, inputs: { progress: 1 } },
  ])
    invalid(unit(layer))
})

test('light ranges, surface projection and layer-only inputs stay isolated', () => {
  const envelope = {
    duration: 0.4,
    loop: true,
    duringTail: 'hold',
    curve: [
      [0, 1],
      [1, 0],
    ],
  }
  const light = { color: [1, 0.5, 0], intensity: 50, radius: 0.1, offset: origin, envelope }
  const arc = { type: 'arc', inputs: { ...edge, heat: 0.4, forks: 2 } }
  valid(unit({ type: 'light', settings: light, inputs: { position: { path: 'rail', at: 0.5 } } }))
  valid(unit({ ...arc, settings: { shape: 'wire', surface: 'floor', links: true } }))
  valid(unit({ ...mesh, settings: { shape: 'reticle', surface: 'floor' } }))
  for (const extra of [
    { color: [1, -1, 1] },
    { radius: 0 },
    { intensity: 10001 },
    { offset: [0, 1] },
    { envelope: { ...envelope, duration: 121 } },
    { envelope: { ...envelope, curve: [[0, 33]] } },
    { envelope: { ...envelope, duringTail: 'jump' } },
  ])
    invalid(unit({ type: 'light', settings: { ...light, ...extra } }))
  for (const layer of [
    { ...arc, settings: { shape: 'column', surface: 'floor' } },
    { ...mesh, settings: { surface: 'floor' } },
    { ...mesh, simulation: {} },
    { ...mesh, inputs: { position: { path: 'rail', at: 1.01 } } },
    { ...mesh, inputs: { tint: { binding: 'head' } } },
    { ...mesh, inputs: { focus: { event: 'a', param: 'b' } } },
    { ...mesh, inputs: { direction: origin } },
    { ...emitter, inputs: { direction: { path: 'rail', at: 0 } } },
  ])
    invalid(unit(layer))
})

test('parts support signal routing, anchors, forwarded parameters and finite drain', () => {
  const partDoc = rule => ({ ...assembly, parts: { child: { ...part, ...rule } } })
  valid(
    partDoc({
      start: 0.2,
      on: 'fire',
      until: ['cancel', 'land'],
      signals: { touch: 'hit' },
      stop: 'drain',
      maxTail: 0,
      origin: { event: 'point' },
      bindings: { a: { path: 'rail', at: 0 }, b: { binding: 'target' } },
      parameters: { power: { param: 'size' }, color: [1, 1, 0], width: { event: 'width' }, scale: 1 },
    }),
  )
  valid(partDoc({ stop: 'kill', until: 'cancel' }))
  for (const value of [
    { signals: {} },
    { signals: { fire: 'bad/name' } },
    { until: [] },
    { until: ['a', 'a'] },
    { stop: 'kill', maxTail: 0.1 },
    { stop: 'stop' },
    { maxTail: -0.1 },
    { start: -0.1 },
    { effect: 'bad/id' },
    { origin: 2 },
    { parameters: { size: { binding: 'head' } } },
    { bindings: { target: { param: 'p', offset: origin } } },
  ])
    invalid(partDoc(value))
})

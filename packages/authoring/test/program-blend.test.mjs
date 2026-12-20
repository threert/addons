import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Ajv2020 from 'ajv/dist/2020.js'
import * as authoring from '../src/ports.ts'
import * as materials from '@threert/materials/catalog'
import * as vfx from '@threert/vfx'
import { snapshotSpec } from '@threert/vfx'

const { materialProgramSchema, materialRenderState, blendStates, blendFactors, blendOperations } = authoring
const json = JSON.parse(readFileSync(new URL('../schemas/material-program.schema.json', import.meta.url)))
const accepts = new Ajv2020({ strict: true }).compile(json)
function program(render = {}, requirements = {}) {
  return {
    id: 'Rift',
    family: 'Ribbon',
    variant: 'line',
    parameters: {},
    ports: [],
    requirements: { outputs: ['ribbon'], semantics: ['stripUV'], attributes: ['uv'], ...requirements },
    render: materialRenderState(render),
  }
}
function accept(spec) {
  assert(accepts(spec), JSON.stringify(accepts.errors))
  assert.deepEqual(materialProgramSchema.parse(spec), spec)
  assert.deepEqual(snapshotSpec(spec), spec)
}
function reject(spec, path) {
  assert.equal(accepts(spec), false, 'JSON Schema accepted ' + JSON.stringify(spec))
  assert.equal(materialProgramSchema.safeParse(spec).success, false, 'Zod accepted ' + JSON.stringify(spec))
  assert.throws(
    () => snapshotSpec(spec),
    error => error.pointer?.startsWith('/material/' + path),
  )
}

test('shared constructors return explicit state and immutable blend presets', () => {
  const names = {
    materialOutputs: ['sprite', 'stretched', 'mesh', 'trail', 'ribbon'],
    materialSemantics: [
      'spriteUV',
      'meshUV',
      'stripUV',
      'screenUV',
      'worldPosition',
      'worldNormal',
      'viewDirection',
      'eyeDepth',
      'tint',
    ],
    blendFactors: [
      'zero',
      'one',
      'src',
      'one-minus-src',
      'src-alpha',
      'one-minus-src-alpha',
      'dst',
      'one-minus-dst',
      'dst-alpha',
      'one-minus-dst-alpha',
    ],
    blendOperations: ['add', 'subtract', 'reverse-subtract', 'min', 'max'],
    depthComparisons: [
      'never',
      'less',
      'equal',
      'less-equal',
      'greater',
      'not-equal',
      'greater-equal',
      'always',
    ],
  }
  const opaque = {
    colorSpace: 'linear-srgb',
    blend: 'opaque',
    coverage: 'solid',
    side: 'front',
    depthTest: 'less-equal',
    depthWrite: true,
    colorWrite: true,
    queue: 2000,
    displacement: 0,
    localTime: false,
    resources: [],
  }
  const premul = { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
  const add = { operation: 'add', srcFactor: 'one', dstFactor: 'one' }
  const max = { operation: 'max', srcFactor: 'one', dstFactor: 'one' }
  const presets = {
    straight: { color: { ...premul, srcFactor: 'src-alpha' }, alpha: premul },
    premultiplied: { color: premul, alpha: premul },
    additive: { color: add, alpha: add },
    max: { color: max, alpha: max },
  }
  for (const api of [authoring, materials, vfx]) {
    assert.deepEqual(api.materialRenderState(), opaque)
    assert.notEqual(api.materialRenderState().resources, api.materialRenderState().resources)
    assert.deepEqual(api.blendStates, presets)
    assert(Object.isFrozen(api.blendStates))
    for (const blend of Object.values(api.blendStates)) {
      assert(Object.isFrozen(blend) && Object.isFrozen(blend.color) && Object.isFrozen(blend.alpha))
      const overrides = { blend, side: 'double', queue: 3010, depthWrite: false, colorWrite: false }
      assert.deepEqual(api.materialRenderState(overrides), { ...opaque, ...overrides })
      accept(program(overrides))
    }
    for (const [key, expected] of Object.entries(names)) {
      assert.deepEqual(api[key], expected)
      assert(Object.isFrozen(api[key]))
    }
  }
})

test('all blend factors and equations round-trip independently in RGB and alpha', () => {
  for (const operation of blendOperations)
    for (const srcFactor of blendFactors)
      for (const dstFactor of blendFactors) {
        const component = { operation, srcFactor, dstFactor }
        for (const channel of ['color', 'alpha']) {
          const spec = program({ blend: { ...blendStates.straight, [channel]: component } })
          if ((operation === 'min' || operation === 'max') && (srcFactor !== 'one' || dstFactor !== 'one'))
            reject(spec, 'render/blend/' + channel)
          else accept(spec)
        }
      }
})

test('only an explicit opaque value or a complete pair of blend equations is valid', () => {
  const { color, alpha } = blendStates.straight
  for (const blend of [
    'source-over',
    'additive',
    'max',
    'accumulate',
    0,
    null,
    {},
    color,
    { color },
    { alpha },
    { color, alpha, premultiplied: true },
    { color: { ...color, operation: 'multiply' }, alpha },
    { color, alpha: { ...alpha, dstFactor: 'constant' } },
    { color: { ...color, srcFactor: 'src1' }, alpha },
    { color: { ...color, extra: true }, alpha },
    { color, alpha: { operation: 'add', srcFactor: 'one' } },
  ]) {
    reject(program({ blend }), 'render/blend')
  }
})

test('output and semantic requirements are explicit, distinct and closed', () => {
  for (const outputs of [[], ['mesh', 'mesh'], ['pool'], ['strip'], ['unknown']])
    reject(program({}, { outputs }), 'requirements/outputs')
  for (const semantics of [['uv'], ['normal'], ['stripUV', 'stripUV'], ['unknown']])
    reject(program({}, { semantics }), 'requirements/semantics')
  for (const attributes of [['uv', 'uv'], [''], null])
    reject(program({}, { attributes }), 'requirements/attributes')
  for (const output of authoring.materialOutputs)
    accept(program({}, { outputs: [output], semantics: [], attributes: [] }))
  accept(
    program(
      {},
      {
        outputs: authoring.materialOutputs,
        semantics: ['screenUV', 'worldNormal', 'tint'],
        sceneDepth: true,
      },
    ),
  )
  reject(program({}, { optional: true }), 'requirements/optional')
})

test('program and render fields have one required location and no implicit defaults', () => {
  accept(program())
  for (const key of Object.keys(program())) {
    const spec = program()
    delete spec[key]
    reject(spec, key)
  }
  for (const section of ['render', 'requirements'])
    for (const key of Object.keys(program()[section])) {
      const spec = program()
      delete spec[section][key]
      reject(spec, section + '/' + key)
    }
  for (const [key, value] of Object.entries({ queue: 2000, displacement: 0, alpha: 'native' }))
    reject({ ...program(), [key]: value }, key)
  for (const [key, value] of Object.entries({
    colorSpace: 'srgb',
    coverage: 'blend',
    side: 'none',
    depthWrite: 0,
    colorWrite: null,
    localTime: 'yes',
    queue: 5001,
    displacement: -1,
    resources: [{}],
    coveragePresets: [''],
    extra: 0,
  }))
    reject(program({ [key]: value }), 'render/' + key)
})

test('depth testing distinguishes disabled from every compare function and validates bias ranges', () => {
  for (const depthTest of [false, ...authoring.depthComparisons]) {
    for (const units of [-2147483648, 2147483647])
      accept(program({ depthTest, depthBias: { factor: -1.25, units } }))
  }
  for (const depthTest of [true, 'disabled', 'lessEqual', null, 0])
    reject(program({ depthTest }), 'render/depthTest')
  for (const depthBias of [
    null,
    {},
    true,
    { factor: 1 },
    { units: 0 },
    { factor: 1, units: 1, clamp: 1 },
    { factor: 0, units: 2147483648 },
    { factor: 0, units: -2147483649 },
    { factor: 1, units: 0.5 },
    { factor: 1e39, units: 0 },
    { factor: NaN, units: 0 },
    { factor: Infinity, units: 0 },
  ])
    reject(program({ depthBias }), 'render/depthBias')
})

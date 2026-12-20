import assert from 'node:assert/strict'
import test from 'node:test'
import { catalog, describe, MaterialError, validatePreset } from '../src/catalog.ts'
import {
  INSTANCE_FORMAT,
  importInstance,
  resolveInstance,
  type InstanceDocument,
  type InstanceImportRequest,
} from '../src/instances.ts'

const fault = (code: string, path: string) => (error: unknown) =>
  error instanceof MaterialError && error.code === code && error.path === path
const save = (data: unknown): unknown => JSON.parse(JSON.stringify(data))
const rock: InstanceDocument = {
  format: INSTANCE_FORMAT,
  base: { type: 'RockMaterial@1', inputs: {} },
  layers: [],
}
const sample: InstanceImportRequest = {
  target: rock.base.type,
  source: {
    asset: 'materials/stone-wet',
    parent: 'materials/stone',
    parameters: { BaseColor: [0.31, 0.2, 0.1], Roughness: 0.6, 'Metal/~': 0.8, Seed: -1 },
    textures: {
      Normal: 'textures/stone-normal',
      Albedo: { uri: 'https://example.invalid/a.png', channel: 'rgba' },
    },
    metadata: { labels: ['stone'], enabled: false },
  },
}

test('single inheritance tracks exact origins and restores each parent by deletion', () => {
  const original: InstanceDocument = {
    format: INSTANCE_FORMAT,
    base: { type: 'LavaMaterial@1', inputs: { temperature: 0.68, seed: 0 } },
    layers: [
      { id: 'hot', inputs: { temperature: 0.92, crackWidth: 0.1 } },
      { id: 'crust', inputs: { crackWidth: 0.1 } },
      { id: 'cold', inputs: { temperature: 0, flowSpeed: 0 } },
    ],
  }
  const saved = save(original)
  const first = resolveInstance(original, ['position', 'normal'])
  assert.deepEqual(first.document, saved)
  assert.deepEqual(first.origins, {
    temperature: 'cold',
    seed: 'base',
    crackWidth: 'crust',
    rockScale: 'default',
    flowSpeed: 'cold',
  })
  assert.equal(first.preset.inputs.temperature, 0)
  delete first.document.layers[2].inputs.temperature
  const second = resolveInstance(first.document)
  assert.equal(second.preset.inputs.temperature, 0.92)
  assert.equal(second.origins.temperature, 'hot')
  second.document.layers.shift()
  assert.equal(resolveInstance(second.document).preset.inputs.temperature, 0.68)
  delete second.document.base.inputs.temperature
  const inherited = resolveInstance(save(second.document))
  assert.equal(inherited.origins.temperature, 'default')
  assert.equal(inherited.preset.inputs.temperature, describe('LavaMaterial@1').parameters.temperature.default)
  assert.deepEqual(original, saved)
  assert.equal(first.preset.inputs.temperature, 0)
})

test('changing Fabric preset selects final variant defaults before sparse parent and child overrides', () => {
  const document = {
    format: INSTANCE_FORMAT,
    base: { type: 'FabricMaterial@1', inputs: { preset: 'denim', weaveScale: 1.8 } },
    layers: [
      { id: 'dyed', inputs: { fiberSheen: 0.11 } },
      { id: 'local', inputs: { preset: 'silk' } },
    ],
  }
  const silk = resolveInstance(document, ['position', 'normal', 'uv'])
  assert.deepEqual(
    silk.preset,
    validatePreset({
      type: document.base.type,
      inputs: { preset: 'silk', weaveScale: 1.8, fiberSheen: 0.11 },
    }),
  )
  assert.equal(silk.origins.preset, 'local')
  assert.equal(silk.origins.fiberSheen, 'dyed')
  assert.equal(silk.origins.weaveScale, 'base')
  assert.equal(silk.origins.tint, 'default')
  delete silk.document.layers[1].inputs.preset
  const denim = resolveInstance(silk.document)
  assert.equal(denim.origins.preset, 'base')
  assert.notDeepEqual(denim.preset.inputs.tint, silk.preset.inputs.tint)
  assert.throws(
    () => resolveInstance(document, ['position', 'normal']),
    fault('MISSING_ATTRIBUTE', '/geometry/attributes'),
  )
  assert.throws(
    () => resolveInstance({ ...document, layers: [{ id: 'bad', inputs: { preset: 'linen?' } }] }),
    fault('PARAM_ENUM', '/layers/0/inputs/preset'),
  )
})

test('bad parents cannot hide behind a later override and all direct edits use strict JSON pointers', () => {
  assert.throws(
    () => resolveInstance(rock, 'position normal' as never),
    fault('INVALID_ATTRIBUTES', '/geometry/attributes'),
  )
  const layer = { id: 'x', inputs: { seed: 3 } }
  const errors: [unknown, string, string][] = [
    [null, 'INVALID_INSTANCE', ''],
    [{ ...rock, format: 'threert.material-instance/2' }, 'INVALID_INSTANCE_FORMAT', '/format'],
    [{ ...rock, 'bad/~': 1 }, 'UNKNOWN_FIELD', '/bad~1~0'],
    [{ ...rock, base: { type: 'RockMaterial@3', inputs: {} } }, 'UNKNOWN_MATERIAL', '/base/type'],
    [{ ...rock, base: { ...rock.base, other: 5 } }, 'UNKNOWN_FIELD', '/base/other'],
    [
      { ...rock, base: { ...rock.base, inputs: { seed: -1 } }, layers: [layer] },
      'PARAM_RANGE',
      '/base/inputs/seed',
    ],
    [{ ...rock, layers: {} }, 'INVALID_LAYERS', '/layers'],
    [{ ...rock, layers: [layer, layer] }, 'INVALID_LAYER_ID', '/layers/1/id'],
    [{ ...rock, layers: [{ ...layer, parent: 'x' }] }, 'UNKNOWN_FIELD', '/layers/0/parent'],
    [
      { ...rock, layers: [{ id: 'local', inputs: { seed: '42' } }, layer] },
      'PARAM_TYPE',
      '/layers/0/inputs/seed',
    ],
    [
      { ...rock, layers: [{ id: 'x', inputs: { Roughness: 0.3 } }] },
      'UNKNOWN_PARAMETER',
      '/layers/0/inputs/Roughness',
    ],
    [
      { ...rock, layers: [{ id: 'x', inputs: { 'bad/~': 5 } }] },
      'UNKNOWN_PARAMETER',
      '/layers/0/inputs/bad~1~0',
    ],
    [
      { ...rock, layers: [{ id: 'x', inputs: JSON.parse('{"__proto__":0}') }] },
      'UNKNOWN_PARAMETER',
      '/layers/0/inputs/__proto__',
    ],
    [{ ...rock, layers: [{ id: 'x', inputs: null }] }, 'INVALID_INPUTS', '/layers/0/inputs'],
  ]
  for (const [bad, code, path] of errors) assert.throws(() => resolveInstance(bad), fault(code, path))
  for (const id of ['', 1, 'default', 'base', '  ']) {
    assert.throws(
      () => resolveInstance({ ...rock, layers: [{ id, inputs: {} }] }),
      fault('INVALID_LAYER_ID', '/layers/0/id'),
    )
  }
})

test('parameter import maps valid values, keeps metadata and inert textures, and isolates the source', () => {
  const request = structuredClone(sample)
  const result = importInstance(request)
  assert.deepEqual(result.document.source, sample.source)
  assert.deepEqual(result.document.base.inputs, { tint: [0.31, 0.2, 0.1], surfaceRoughness: 0.6 })
  assert.deepEqual(result.document.layers, [{ id: 'local', inputs: {} }])
  assert.equal(result.origins.surfaceRoughness, 'base')
  assert.equal(result.origins.seed, 'default')
  assert.equal(result.preset.inputs.seed, describe(sample.target).parameters.seed.default)
  assert.deepEqual(
    result.diagnostics.map(d => d.status),
    ['applied', 'applied', 'storedOnly', 'invalid', 'texture', 'texture', 'storedOnly'],
  )
  assert.equal(result.diagnostics[2].path, '/source/parameters/Metal~1~0')
  assert.equal(result.diagnostics[3].error?.code, 'PARAM_RANGE')
  assert.equal(result.diagnostics[3].error?.path, '/source/parameters/Seed')
  assert.deepEqual(resolveInstance(save(result.document)), result)
  assert.deepEqual(save(result), result)
  assert.deepEqual(request, sample)
  request.source.parameters.Roughness = 0.04
  assert.deepEqual(result.document.source, sample.source)
  assert.notEqual(result.document.source?.textures?.Albedo, request.source.textures?.Albedo)
  assert.notEqual(result.document.base.inputs.tint, result.document.source?.parameters.BaseColor)
})

test('edits and resets survive saving without replaying or silently remapping the imported source', () => {
  const { document } = importInstance(sample)
  document.layers[0].inputs.surfaceRoughness = 0.14
  document.base.inputs.surfaceRoughness = 0.42
  delete document.base.inputs.tint
  const edit = resolveInstance(save(document))
  assert.equal(edit.preset.inputs.surfaceRoughness, 0.14)
  assert.equal(edit.origins.surfaceRoughness, 'local')
  assert.equal(edit.origins.tint, 'default')
  assert.equal(edit.diagnostics[0].status, 'storedOnly')
  assert.equal(edit.diagnostics[1].status, 'storedOnly')
  assert.deepEqual(edit.document.source, sample.source)
  delete edit.document.layers[0].inputs.surfaceRoughness
  assert.equal(resolveInstance(save(edit.document)).preset.inputs.surfaceRoughness, 0.42)
  const changedSource = { ...sample.source, parameters: { Seed: 9 } }
  assert.equal(resolveInstance({ ...rock, source: changedSource }).origins.seed, 'default')
  assert.equal(importInstance({ target: sample.target, source: changedSource }).preset.inputs.seed, 9)
})

test('canonical names win independent of order, ambiguous aliases do not silently pick a winner', () => {
  const load = (parameters: unknown) =>
    importInstance({ target: sample.target, source: { asset: 'MI', parameters } })
  for (const parameters of [
    { Roughness: 0.8, surfaceRoughness: 0.1 },
    { surfaceRoughness: 0.1, Roughness: 0.8 },
  ]) {
    const result = load(parameters)
    assert.equal(result.preset.inputs.surfaceRoughness, 0.1)
    assert.equal(result.diagnostics.find(d => d.name === 'Roughness')?.status, 'storedOnly')
  }
  assert.deepEqual(load({ surfaceRoughness: 4, Roughness: 0.24 }).document.base.inputs, {})
  const ambiguous = load({ BaseColor: [0, 0, 0], Tint: [1, 1, 1] })
  assert.deepEqual(ambiguous.document.base.inputs, {})
  assert.ok(ambiguous.diagnostics.every(d => d.error?.code === 'AMBIGUOUS_PARAMETER'))
  const reserved = load(JSON.parse('{"__proto__":{"surfaceRoughness":0.2},"constructor":false,"toString":3}'))
  assert.ok(reserved.diagnostics.every(d => d.status === 'storedOnly'))
  assert.deepEqual(reserved.document.base.inputs, {})
  assert.deepEqual(save(reserved.document.source), reserved.document.source)
})

test('Fabric and Skin accept equivalent controls without translating unrelated material concepts', () => {
  const load = (target: string, parameters: unknown) =>
    importInstance({ target, source: { asset: 'MI', parameters } })
  const color = [0.12, 0.31, 0.58]
  const fabric = load('FabricMaterial@1', {
    Preset: 'velvet',
    BaseColor: color,
    WeaveScale: 1.2,
    FiberSheen: 0.64,
    FuzzColor: color,
  })
  assert.deepEqual(fabric.document.base.inputs, {
    preset: 'velvet',
    tint: color,
    weaveScale: 1.2,
    fiberSheen: 0.64,
  })
  assert.equal(fabric.diagnostics.at(-1)?.status, 'storedOnly')
  assert.deepEqual(resolveInstance(save(fabric.document)), fabric)
  const skin = load('SkinMaterial@1', {
    BaseColor: color,
    Roughness: 0.31,
    OilStrength: 0.54,
    ScatterRadius: 3,
    SubsurfaceColor: color,
    Specular: 0.6,
    Metallic: 0.9,
  })
  assert.deepEqual(skin.document.base.inputs, {
    tint: color,
    surfaceRoughness: 0.31,
    oilStrength: 0.54,
    scatterRadius: 3,
  })
  assert.ok(skin.diagnostics.slice(-3).every(d => d.status === 'storedOnly'))
  assert.deepEqual(
    load('CrystalMaterial@1', { BaseColor: color, Opacity: 0.3, IOR: 1.44 }).document.base.inputs,
    { refractiveIndex: 1.44 },
  )
  assert.deepEqual(
    load('EnergyMaterial@1', { BaseColor: color, EmissiveStrength: 3 }).document.base.inputs,
    {},
  )
  const invalid = load('FabricMaterial@1', {
    Preset: 'cotton?',
    BaseColor: [...color, 1],
    Roughness: '0.5',
    WeaveScale: null,
  })
  assert.deepEqual(invalid.document.base.inputs, {})
  assert.ok(invalid.diagnostics.every(d => d.status === 'invalid'))
  assert.deepEqual(resolveInstance(save(invalid.document)), invalid)
})

test('all catalog parameters round-trip when explicitly exported, including all fabric variants', () => {
  for (const entry of catalog) {
    const spec = describe(entry.id).parameters
    const selectors =
      spec.preset?.type === 'enum' ? Object.keys(spec.preset.variants).map(preset => ({ preset })) : [{}]
    for (const inputs of selectors) {
      const preset = validatePreset({ type: entry.id, inputs })
      const result = importInstance({
        target: entry.id,
        source: { asset: entry.label, parameters: preset.inputs },
      })
      assert.deepEqual(result.document.base, preset)
      assert.ok(result.diagnostics.every(d => d.status === 'applied'))
      assert.deepEqual(resolveInstance(save(result.document)), result)
    }
  }
})

test('layer edits, imports and resets match catalog bounds across every preset', () => {
  for (const { id: type, parameters: spec, requirements } of catalog) {
    const selector = describe(type).parameters.preset
    const choices =
      selector?.type === 'enum' ? Object.keys(selector.variants).map(preset => ({ preset })) : [{}]
    for (const inputs of choices)
      for (const [key, p] of Object.entries(spec)) {
        const values =
          p.type === 'enum'
            ? Object.keys(p.variants)
            : p.type === 'color' || p.type === 'vec3'
              ? [[p.min, p.min, p.min], p.default, [p.max, p.max, p.max]]
              : [p.min, p.default, p.max]
        for (const value of values) {
          const base = { type, inputs }
          const layers = [{ id: 'local', inputs: { [key]: value } }]
          const resolved = resolveInstance({ format: INSTANCE_FORMAT, base, layers }, requirements.attributes)
          const parameters = { ...inputs, [key]: value }
          const expected = validatePreset({ type, inputs: parameters })
          assert.equal(resolved.origins[key], 'local')
          assert.deepEqual(resolved.preset, expected)
          assert.deepEqual(resolveInstance(save(resolved.document)), resolved)
          const imported = importInstance({ target: type, source: { asset: 'MI', parameters } })
          assert.deepEqual(imported.preset, expected)
          assert.deepEqual(resolveInstance(save(imported.document)), imported)
          delete resolved.document.layers[0].inputs[key]
          assert.deepEqual(resolveInstance(resolved.document).preset, validatePreset(base))
        }
      }
  }
})

test('source accepts JSON only, with no accessor calls, coercion, or implicit texture loading', () => {
  const raw = { asset: 'MI', parameters: {} }
  let reads = 0
  const get = {
    get amount() {
      reads++
      return 42
    },
  }
  const circular: Record<string, unknown> = {}
  circular.self = circular
  for (const [extra, path] of [
    [get, '/amount'],
    [circular, '/self'],
    [new Uint8Array(3), ''],
    [() => 1, ''],
    [new Array(2), '/0'],
    [undefined, ''],
    [3n, ''],
    [NaN, ''],
    [Infinity, ''],
  ] as const) {
    assert.throws(
      () => importInstance({ ...sample, source: { ...raw, extra } }),
      fault('INVALID_JSON', '/source/extra' + path),
    )
  }
  assert.equal(reads, 0)
  assert.throws(() => importInstance({ ...sample, target: 'Rock' }), fault('UNKNOWN_MATERIAL', '/target'))
  assert.throws(() => importInstance({ ...sample, extraneous: false }), fault('UNKNOWN_FIELD', '/extraneous'))
  for (const [key, bad] of [
    ['parameters', []],
    ['asset', ' '],
    ['parent', null],
    ['textures', 1],
  ] as const) {
    assert.throws(
      () => importInstance({ ...sample, source: { ...raw, [key]: bad } }),
      fault('INVALID_SOURCE', '/source/' + key),
    )
  }
  const result = importInstance({ ...sample, source: { ...raw, textures: { 'bad/~': false } } })
  assert.equal(result.diagnostics[0].error?.path, '/source/textures/bad~1~0')
  assert.deepEqual(resolveInstance(save(result.document)), result)
})

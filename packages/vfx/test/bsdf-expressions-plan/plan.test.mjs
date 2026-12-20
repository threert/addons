import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  inspectCompositionProgram,
  COMPOSITION_FORMAT,
  COMPOSITION_ASSET_FORMAT,
} from '@threert/materials/authoring'
import {
  bsdfOperand,
  inspectBsdfProgram as inspect,
  BSDF_FORMAT as format,
} from '@threert/materials/authoring'

const slot = (resource, colorSpace = 'none') => ({
  type: 'texture2d',
  stage: 'fragment',
  resource,
  colorSpace,
})
const ratio = value => ({ type: 'float', unit: 'ratio', min: 0, max: 1, default: value })
const use = (node, channels) => ({ node, ...(channels && { channels }) })
const uv = { input: 'uv' }
const maps = { pigment: slot('Armor', 'srgb'), orm: slot('ORM') }
const nodes = {
  albedo: { sample: 'pigment', uv },
  packed: { sample: 'orm', uv },
  wear: { fn: 'valueNoise2D', inputs: { uv }, parameters: { scale: 5.4, seed: 48 } },
}
const base = {
  color: [0.53, 0.76, 0.87],
  roughness: 0.2,
  metalness: 0.1,
  ior: 1.54,
  transmission: 0.8,
  thickness: 0.02,
}
const painted = {
  ...base,
  color: use('albedo', 'rgb'),
  roughness: use('packed', 'g'),
  metalness: use('packed', 'b'),
  thickness: use('packed', 'r'),
}
const brass = { color: [0.82, 0.64, 0.23], roughness: 0.32, metalness: 1, anisotropy: 0.76 }
const mix = { kind: 'mix', id: 'inlay', coverage: use('wear'), surface: { ...brass, emissive: [1, 2, 3] } }
const coat = {
  kind: 'coat',
  id: 'finish',
  coverage: 0.63,
  roughness: 0.35,
  ior: 1.51,
  absorptionPerMm: [1, 0.5, 0.3],
  thicknessMm: 0.04,
}
const doc = { format, base: painted, layers: [mix, coat], textures: maps, nodes }
const run = (fields, layers = []) => inspect({ format, base: { ...base, ...fields }, layers })

test('The physical graph and the layered crystal compile the same pigment, packed data and wear instructions', () => {
  const attributes = inspectCompositionProgram({
    format: COMPOSITION_FORMAT,
    model: 'physical',
    textures: maps,
    nodes,
    surfaces: { under: painted, edge: { emissive: [0.4, 1, 0.8] } },
    layers: [
      { id: 'substrate', surface: 'under' },
      { id: 'edge', surface: 'edge', mask: use('wear') },
    ],
  })
  for (const maxLobes of [3, 2, 1]) {
    const plan = inspect(doc, { maxLobes })
    const { spec } = plan
    assert.equal(plan.lobeCount, maxLobes)
    assert.deepEqual(plan.instructions, attributes.instructions)
    assert.equal(plan.instructions.filter(i => i.sample).length, 2)
    assert.equal(plan.instructions.filter(i => i.fn === 'valueNoise2D').length, 1)
    for (const k of ['color', 'roughness', 'metalness', 'thickness']) {
      assert.deepEqual(bsdfOperand(plan, plan.base[k]), attributes.layers[0].fields[k])
    }
    assert.deepEqual(bsdfOperand(plan, mix.coverage), attributes.layers[1].mask)
    assert.deepEqual(spec.textures, maps)
    assert.deepEqual(spec.requirements.attributes, ['position', 'normal', 'uv'])
    assert.equal(spec.requirements.lighting, 'transmission')
    assert.equal(spec.requirements.customVaryings, 1)
    assert.equal(spec.render.localTime, false)
    assert.deepEqual(plan.source, doc)
    assert(Object.isFrozen(plan.instructions[2].parameters))
    assert(Object.isFrozen(bsdfOperand(plan, plan.base.color)))
    assert.deepEqual(bsdfOperand(JSON.parse(JSON.stringify(plan)), use('packed', 'g')), {
      type: 'float',
      value: { index: 1 },
      channels: 'y',
    })
  }
})

function shared() {
  const assets = {
    Gate: {
      format: COMPOSITION_ASSET_FORMAT,
      kind: 'mask',
      inputs: { x: 'float' },
      nodes: { gate: { op: 'oneMinus', a: { arg: 'x' } } },
      output: use('gate'),
    },
    Tint: {
      format: COMPOSITION_ASSET_FORMAT,
      kind: 'function',
      inputs: { color: 'vec3', weight: 'float' },
      imports: { threshold: { asset: 'Gate', kind: 'mask' } },
      nodes: {
        mask: { call: 'threshold', inputs: { x: { arg: 'weight' } } },
        result: { op: 'multiply', a: { arg: 'color' }, b: use('mask') },
      },
      output: use('result'),
    },
  }
  const source = {
    ...doc,
    imports: { fade: { kind: 'function', asset: 'Tint' } },
    functions: {
      glow: {
        inputs: { pigment: 'vec3', rate: 'float' },
        nodes: {
          faded: { call: 'fade', inputs: { color: { arg: 'pigment' }, weight: { arg: 'rate' } } },
          light: { op: 'multiply', a: use('faded'), b: 4 },
        },
        output: use('light'),
      },
    },
    parameters: { gain: ratio(0.4) },
    nodes: {
      ...nodes,
      phase: { op: 'multiply', a: { input: 'time' }, b: { param: 'gain' } },
      wave: { op: 'fract', a: use('phase') },
      pulse: { call: 'glow', inputs: { pigment: use('albedo', 'rgb'), rate: use('wave') } },
    },
    base: { ...painted, emissive: use('pulse') },
    layers: [
      {
        ...mix,
        surface: { ...brass, anisotropy: use('packed', 'a'), rotation: use('phase'), emissive: use('pulse') },
      },
      { ...coat, coverage: use('wear'), thicknessMm: use('packed', 'g'), emissive: use('pulse') },
    ],
  }
  return structuredClone({ source, assets })
}

test('Shared and local functions are linked once for substrate, mix, coating and their emission at every tier', () => {
  const { source, assets } = shared()
  const full = inspect(source, { assets })
  const variants = new Set()
  for (const maxLobes of [3, 2, 1]) {
    const plan = inspect(source, { assets, maxLobes })
    const [metal, finish] = [...plan.merged, ...plan.layers]
    assert.deepEqual(plan.dependencies, ['Gate', 'Tint'])
    assert.deepEqual(plan.spec.dependencies, plan.dependencies)
    assert.deepEqual(plan.instructions, full.instructions)
    assert.deepEqual(plan.spec.ports, ['gain'])
    assert.equal(plan.spec.render.localTime, true)
    assert.equal(plan.instructions.filter(i => i.op === 'oneMinus').length, 1)
    assert.equal(plan.instructions.filter(i => i.op === 'saturate').length, 1)
    assert.equal(plan.instructions.filter(i => i.sample).length, 2)
    const glow = bsdfOperand(plan, plan.base.emissive)
    assert.equal(bsdfOperand(plan, metal.surface.emissive), glow)
    assert.equal(bsdfOperand(plan, finish.emissive), glow)
    assert.equal(bsdfOperand(plan, metal.coverage), bsdfOperand(plan, finish.coverage))
    variants.add(plan.spec.variant)
  }
  assert.equal(variants.size, 3)
  const original = JSON.stringify(full)
  assets.Gate.nodes.gate.op = 'abs'
  assert.notEqual(inspect(source, { assets }).spec.variant, full.spec.variant)
  source.nodes.wave.op = 'sin'
  assert.equal(JSON.stringify(full), original)
})

test('Occlusion removes unused textures, UVs, time and refraction while preserving source links', () => {
  const { source, assets } = shared()
  const top = {
    id: 'opaque',
    kind: 'mix',
    coverage: 1,
    surface: { color: use('overlay', 'rgb'), roughness: 0.4, metalness: 0 },
  }
  source.nodes.overlay = { sample: 'top', uv: { input: 'screenUV' }, level: 0 }
  source.textures.top = { ...slot('Top', 'linear-srgb'), stage: 'both' }
  source.layers.push(top)
  const plan = inspect(source, { assets, attributes: ['position', 'normal'] })
  assert.equal(plan.baseId, 'opaque')
  assert.equal(plan.lobeCount, 1)
  assert.deepEqual(plan.dependencies, ['Gate', 'Tint'])
  assert.deepEqual(plan.spec.dependencies, plan.dependencies)
  assert.deepEqual(plan.spec.ports, ['gain'])
  assert.deepEqual(plan.spec.textures, { top: source.textures.top })
  assert.equal(plan.spec.requirements.lighting, 'lit')
  assert.equal(plan.spec.requirements.customVaryings, undefined)
  assert.deepEqual(plan.spec.requirements.semantics, ['tint', 'worldNormal', 'screenUV'])
  assert.deepEqual(plan.spec.render.resources, [])
  assert.equal(plan.spec.render.localTime, false)
  assert.equal(plan.instructions.length, 1)
  assert.equal(plan.instructions[0].sample, 'top')
  assert.deepEqual(bsdfOperand(plan, plan.base.color).value, { index: 0 })
  assert.throws(() => bsdfOperand(plan, source.base.emissive), { code: 'INVALID_BSDF' })
  const edited = structuredClone(assets)
  edited.Gate.nodes.gate.op = 'abs'
  assert.equal(inspect(source, { assets: edited }).spec.variant, plan.spec.variant)
  source.nodes.pulse.inputs.rate = use('missing')
  assert.throws(() => inspect(source, { assets }), { path: '/nodes/pulse/inputs/rate/node' })
})

test('Stable variants use operations, connected fields, transfer functions and channels', () => {
  const key = inspect(doc).spec.variant
  const alias = structuredClone(doc)
  alias.nodes.renamed = alias.nodes.packed
  delete alias.nodes.packed
  alias.base.roughness = use('renamed', 'y')
  alias.base.metalness = use('renamed', 'z')
  alias.base.thickness = use('renamed', 'x')
  alias.textures.orm.resource = 'Alternate'
  assert.equal(inspect(alias).spec.variant, key)
  alias.base.roughness.channels = 'b'
  assert.notEqual(inspect(alias).spec.variant, key)
  const changed = structuredClone(doc)
  changed.nodes.wear.parameters.seed++
  assert.notEqual(inspect(changed).spec.variant, key)
  const linear = structuredClone(doc)
  linear.textures.pigment.colorSpace = 'linear-srgb'
  assert.notEqual(inspect(linear).spec.variant, key)
  const { source, assets } = shared()
  const before = inspect(source, { assets }).spec.variant
  source.parameters.gain.default = 0.92
  assert.equal(inspect(source, { assets }).spec.variant, before)
})

test('Host expressions and vector parameters support swizzles while preserving physical units', () => {
  const source = {
    format,
    layers: [],
    parameters: {
      packed: { type: 'vec4', unit: 'ratio', min: 0, max: 1, default: [0.15, 0.38, 0.4, 0.6] },
      hdr: { type: 'vec3', unit: 'linear-srgb', min: 0, max: 65504, default: [1.5, 0.76, 7] },
      glassDepth: { type: 'float', unit: 'localUnits', min: 0, max: 2, default: 0.16 },
    },
    base: {
      ...base,
      roughness: { param: 'packed', channels: 'b' },
      metalness: { param: 'packed', channels: 'w' },
      transmission: { param: 'packed', channels: 'r' },
      thickness: { param: 'glassDepth' },
      emissive: { param: 'hdr' },
      attenuationDistance: { input: 'depth' },
      color: { input: 'normal' },
      attenuationColor: { input: 'position' },
      dispersion: { input: 'view', channels: 'z' },
    },
  }
  const { spec, instructions, expressions } = inspect(source)
  assert.equal(instructions.length, 0)
  assert.deepEqual(spec.requirements.semantics, [
    'tint',
    'worldNormal',
    'worldPosition',
    'viewDirection',
    'eyeDepth',
  ])
  assert.equal(bsdfOperand({ expressions }, source.base.roughness).channels, 'z')
  assert.deepEqual(bsdfOperand({ expressions }, source.base.emissive).value, { param: 'hdr' })
  assert.deepEqual(bsdfOperand({ expressions }, source.base.attenuationDistance).value, { input: 'depth' })
  for (const [name, wrong] of [
    ['roughness', source.base.thickness],
    ['thickness', source.base.roughness],
    ['color', source.base.emissive],
    ['emissive', { param: 'packed', channels: 'rgb' }],
  ]) {
    const data = { ...source, base: { ...source.base, [name]: wrong } }
    assert.throws(() => inspect(data), { code: 'INVALID_BSDF', path: '/base/' + name + '/param' })
  }
})

test('Direct map reads distinguish linear RGB, data channels, alpha and independent frame textures', () => {
  const data = structuredClone(doc)
  data.base.transmission = use('albedo', 'a')
  data.base.attenuationColor = use('albedo', 'bgr')
  data.base.emissive = use('albedo', 'rgb')
  data.base.normalMap = { texture: 'orm', scale: use('packed', 'a') }
  data.layers[0].surface.tangentMap = { texture: 'orm', strengthChannel: 'b' }
  data.layers[0].mask = { texture: 'orm', channel: 'g' }
  data.layers[1].absorptionPerMm = use('packed', 'rgb')
  data.layers[1].ior = use('packed', 'a')
  const reduced = inspect(data, { maxLobes: 1 })
  assert.equal(reduced.instructions.filter(i => i.sample).length, 2)
  assert.deepEqual(reduced.spec.textures, maps)
  assert.equal(bsdfOperand(reduced, data.base.transmission).channels, 'w')
  for (const [target, wrong] of [
    ['base/color', use('packed', 'rgb')],
    ['base/emissive', use('packed', 'rgb')],
    ['base/roughness', use('albedo', 'b')],
    ['base/attenuationColor', use('packed', 'rgb')],
    ['base/thickness', use('albedo', 'r')],
    ['base/normalMap/scale', use('albedo', 'g')],
    ['layers/0/coverage', use('albedo', 'r')],
    ['layers/1/absorptionPerMm', use('albedo', 'rgb')],
    ['layers/1/ior', use('albedo', 'r')],
    ['layers/1/emissive', use('packed', 'bgr')],
  ]) {
    const invalid = structuredClone(data)
    const keys = target.split('/'),
      last = keys.pop()
    keys.reduce((v, k) => v[k], invalid)[last] = wrong
    assert.throws(() => inspect(invalid, { maxLobes: 1 }), { path: '/' + target })
  }
  for (const map of [data.base.normalMap, data.layers[0].surface.tangentMap, data.layers[0].mask]) {
    map.texture = 'pigment'
    assert.throws(() => inspect(data), { path: '/textures/pigment/colorSpace' })
    map.texture = 'orm'
  }
})

test('The fragment boundary rejects bad widths, scene reads, recursion and unsupported values before culling', () => {
  for (const [field, value, at = field] of [
    ['emissive', [65505, 0, 0], 'emissive/0'],
    ['emissive', [1, -0.1, 0], 'emissive/1'],
    ['emissive', { stream: 'uv2' }, 'emissive/stream'],
    ['emissive', { varying: 'bad' }, 'emissive/varying'],
    ['emissive', { input: 'sceneDepth' }, 'emissive/input'],
    ['emissive', { input: 'time' }],
    ['color', { input: 'uv', channels: 'xyz' }, 'color/channels'],
    ['metalness', { input: 'normal' }],
    ['roughness', use('missing'), 'roughness/node'],
    ['color', { arg: 'rgb' }, 'color/arg'],
  ])
    assert.throws(() => run({ [field]: value }), { path: '/base/' + at })
  assert.deepEqual(run({ emissive: [0, 65504, 1] }).base.emissive, [0, 65504, 1])
  for (const [graph, path] of [
    [{ a: { scene: 'color', uv } }, '/nodes/a/scene'],
    [{ a: { op: 'abs', a: use('a') } }, '/nodes/a/a/node'],
    [{ a: { op: 'abs', a: { input: 'sceneDepth' } } }, '/nodes/a/a/input'],
    [{ a: { fn: 'valueNoise2D', inputs: { uv: { input: 'normal' } } } }, '/nodes/a/inputs/uv'],
    [{ a: { sample: 'unknown', uv } }, '/nodes/a/sample'],
  ]) {
    const hidden = { ...coat, coverage: 0, roughness: use('a') }
    assert.throws(() => inspect({ format, base, nodes: graph, layers: [hidden] }, { maxLobes: 1 }), { path })
  }
  const unused = { ...doc, nodes: { ...nodes, loose: { op: 'abs', a: 0.5 } } }
  assert.throws(() => inspect(unused), { path: '/nodes/loose' })
  const accessor = Object.defineProperty({}, 'assets', {
    get() {
      throw Error('accessor executed')
    },
  })
  assert.throws(() => inspect(doc, accessor), { path: '/options/assets' })
})

test('Aliased literals can remove a covered root, while parameter defaults never become static features', () => {
  const constant = value => ({ inputs: {}, nodes: {}, output: value })
  const source = {
    ...doc,
    nodes: { ...nodes, disabled: { call: 'zero', inputs: {} }, full: { call: 'one', inputs: {} } },
    functions: { zero: constant(0), one: constant(1) },
    layers: [
      mix,
      { ...coat, coverage: use('disabled') },
      { ...mix, id: 'solid', coverage: use('full'), surface: brass },
    ],
  }
  const plan = inspect(source)
  assert.equal(plan.baseId, 'solid')
  assert.equal(plan.instructions.length, 0)
  assert.deepEqual(plan.expressions, {})
  assert.equal(plan.spec.textures, undefined)
  assert.equal(plan.spec.variant, inspect({ format, base: brass, layers: [] }).spec.variant)
  const identity = {
    format,
    layers: [],
    parameters: { visible: ratio(0) },
    base: { ...base, transmission: use('amount') },
    nodes: { amount: { call: 'identity', inputs: { x: { param: 'visible' } } } },
    functions: { identity: { inputs: { x: 'float' }, nodes: {}, output: { arg: 'x' } } },
  }
  const live = inspect(identity)
  assert.equal(live.spec.requirements.lighting, 'transmission')
  assert.deepEqual(bsdfOperand(live, use('amount')).value, { param: 'visible' })
  identity.base.thickness = use('amount')
  assert.throws(() => inspect(identity), { path: '/base/thickness' })
})

test('Separate asset uses retain field provenance through swizzles and reject mismatched direct samples', () => {
  const assets = {
    Identity: {
      format: COMPOSITION_ASSET_FORMAT,
      kind: 'function',
      inputs: { x: 'vec4' },
      nodes: {},
      output: { arg: 'x' },
    },
  }
  const source = {
    format,
    layers: [],
    textures: { pigment: maps.pigment },
    imports: { pass: { asset: 'Identity', kind: 'function' } },
    nodes: { albedo: nodes.albedo, copied: { call: 'pass', inputs: { x: use('albedo') } } },
    base: { ...base, color: use('copied', 'rgb'), metalness: use('albedo', 'a') },
  }
  const plan = inspect(source, { assets })
  assert.deepEqual(plan.dependencies, ['Identity'])
  assert.equal(plan.instructions.length, 1)
  source.base.roughness = use('copied', 'b')
  assert.throws(() => inspect(source, { assets }), { path: '/base/roughness' })
  source.base.roughness = base.roughness
  assert.throws(() => inspect(source), { path: '/imports/pass/asset' })
})

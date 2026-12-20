import assert from 'node:assert/strict'
import test from 'node:test'
import { registerHooks } from 'node:module'
import { full, looks, names } from './fixtures.mjs'

// A CLI must be able to inspect an appearance before loading any renderer.
const hooks = registerHooks({
  resolve(name, context, next) {
    assert(!/^three(?:\/|$)/.test(name), 'A pure appearance spec attempted to load ' + name)
    return next(name, context)
  },
})
const { universalSpec } = await import('../../src/webgpu/materials/spec.ts')
const { snapshotSpec, linkMaterialInputs } = await import('../../src/materials.ts')
const { blendStates, materialOutputs } = await import('../../src/index.ts')
hooks.deregister()
const T = await import('three/webgpu')
const { float, vec2, vec3, vec4 } = await import('three/tsl')
const { universalProgram } = await import('../../src/webgpu/materials/universal.ts')
const { createLook, universalFragment } = await import('../../src/webgpu/materials/three.ts')

const textures = new Map(names.map(name => [name, new T.Texture()]))
const context = {
  time: float(0.32),
  uv: vec2(0.56, 0.41),
  tint: vec4(1),
  position: vec3(0, 0, -2),
  normal: vec3(0, 0, 1),
  view: vec3(0.3, 0, 0.6),
  depth: float(2),
  sceneDepth: float(2.35),
  inputs: {},
}
const stream = {
  uv: context.uv,
  time: context.time,
  tint: context.tint,
  normal: context.normal,
  view: context.view,
  depth: context.depth,
  sceneDepth: context.sceneDepth,
  gain: float(0),
  dissolve: float(0),
  uvOffsetU: float(0),
  uvOffsetV: float(0),
}
const defaults = spec => Object.fromEntries(Object.entries(spec.parameters).map(([k, p]) => [k, p.default]))
const nodes = values =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Array.isArray(v) ? vec3(...v) : float(v)]))

test('pure specs for all ' + looks.length + ' source materials compile without fixed output slots', () => {
  assert.equal(looks.length, 8)
  const variants = new Set()
  for (const d of looks) {
    const spec = universalSpec(d)
    assert.deepEqual(snapshotSpec(spec), spec)
    assert.equal(spec.family, 'threert/universal')
    assert.equal(spec.id, d.id)
    assert.equal(spec.render.queue, d.queue)
    assert.equal(spec.render.displacement, Math.abs(d.vertex?.amount ?? 0))
    assert.deepEqual(spec.render.blend, d.blend === 'add' ? blendStates.additive : blendStates.premultiplied)
    assert.equal(spec.render.depthTest, d.depthTest === 'always' ? 'always' : 'less-equal')
    assert.deepEqual(spec.requirements.outputs, materialOutputs)
    assert.deepEqual(spec.requirements.attributes, ['position', 'uv'])
    assert.equal(spec.requirements.usesFragmentDerivatives, true)
    assert.equal(spec.requirements.sceneDepth, d.softDistance !== undefined)
    assert.equal(spec.requirements.semantics.includes('screenUV'), d.softDistance !== undefined)
    assert.equal(spec.requirements.semantics.includes('worldPosition'), !!d.vertex)
    assert.equal(spec.requirements.semantics.includes('worldNormal'), !!(d.vertex || d.fresnel))
    assert.equal(spec.requirements.semantics.includes('viewDirection'), !!d.fresnel)
    assert(Object.isFrozen(spec.parameters.lightColor.default))
    assert.deepEqual(spec.parameters.lightColor.default, d.light.slice(0, 3))
    assert.deepEqual(spec.ports, Object.keys(spec.parameters))
    assert.deepEqual(
      spec.ports.filter(x => ['dissolve', 'uvOffsetU', 'uvOffsetV'].includes(x)).sort(),
      d.ports.filter(x => x !== 'gain').sort(),
    )
    for (const [key, enabled] of Object.entries({
      distortStrength: d.distort,
      rimPower: d.fresnel,
      edgeWidth: d.dissolve,
      vertexAmount: d.vertex,
      softDistance: d.softDistance,
    }))
      assert.equal(spec.ports.includes(key), !!enabled, d.id + ' ' + key)
    const gain = spec.parameters.gain
    assert.deepEqual([gain.default, gain.unit, gain.mode], [1, 'ratio', 'absolute'])
    assert.equal(linkMaterialInputs(spec, defaults(spec), {}, '/probe').bindings.length, spec.ports.length)
    variants.add(spec.variant)
  }
  assert.equal(variants.size, 5)
})

test('Universal shader variants follow enabled graph features across materials and draw states', () => {
  const original = universalSpec(full)
  const alternate = structuredClone(full)
  Object.assign(alternate, {
    id: 'Alternate',
    intensity: 0.3,
    queue: 2090,
    blend: 'add',
    depthTest: 'always',
    cull: 'front',
  })
  alternate.textures.main = 'other.png'
  alternate.vertex.amount = -0.18
  alternate.dark[0] = 0.71
  alternate.ports.reverse()
  const changed = universalSpec(alternate)
  assert.equal(changed.variant, original.variant)
  assert.notDeepEqual(changed.render, original.render)
  assert.notDeepEqual(changed.parameters, original.parameters)
  for (const edit of [
    d => {
      d.ports = []
    },
    d => {
      d.main.polar = !d.main.polar
    },
    d => {
      delete d.vertex
      delete d.textures.vertex
    },
    d => {
      delete d.distort
      delete d.textures.distort
    },
    d => {
      delete d.softDistance
    },
    d => {
      delete d.fresnel
    },
    d => {
      d.dissolve.byAlpha = !d.dissolve.byAlpha
    },
    d => {
      d.nearFade = [0.1, 0.5]
    },
    d => {
      d.fadeV = [0.25, 0]
    },
  ]) {
    const look = structuredClone(full)
    edit(look)
    assert.notEqual(universalSpec(look).variant, original.variant, String(edit))
  }
})

test('unbound and fully bound programs create independent native materials', () => {
  const state = [
    'name',
    'transparent',
    'forceSinglePass',
    'fog',
    'toneMapped',
    'depthWrite',
    'depthTest',
    'depthFunc',
    'side',
    'premultipliedAlpha',
    'blending',
    'blendEquation',
    'blendEquationAlpha',
    'blendSrc',
    'blendSrcAlpha',
    'blendDst',
    'blendDstAlpha',
  ]
  for (const d of [...looks, full]) {
    const p = universalProgram(d, textures)
    assert.deepEqual(p.spec, universalSpec(d))
    assert.equal(!!p.vertex, !!d.vertex)
    const native = createLook(d, textures, stream)
    const plain = p.create(context)
    const bound = { ...context, inputs: nodes(defaults(p.spec)) }
    const dynamic = p.create(bound)
    assert.notEqual(plain, dynamic)
    assert.notEqual(plain.fragmentNode, dynamic.fragmentNode)
    if (p.vertex) {
      assert(p.vertex(context).isNode)
      assert(p.vertex(bound).isNode)
    }
    for (const material of [plain, dynamic]) {
      assert(material.isMeshBasicNodeMaterial && material.fragmentNode?.isNode)
      for (const key of state) assert.equal(material[key], native[key], d.id + '.' + key)
      material.dispose()
    }
    native.dispose()
  }
})

test('absolute controls, additive import channels, HDR and vertex bounds share one binding schema', () => {
  const d = universalSpec(full)
  const link = values => linkMaterialInputs(d, values, {}, '/probe')
  for (const k of ['dissolve', 'uvOffsetU', 'uvOffsetV']) {
    assert.equal(d.parameters[k].mode, 'add')
    assert.equal(d.parameters[k].default, 0)
  }
  const binding = link({
    gain: {
      curve: [
        [0, 0],
        [1, 1.6],
      ],
    },
    dissolve: { particle: 'phase' },
    lightColor: [2, 0.52, 4],
    uvOffsetU: -0.2,
    vertexAmount: -0.03,
  })
  assert.equal(binding.bindings.find(b => b.input === 'vertexAmount').stage, 'vertex')
  assert.equal(binding.bindings.find(b => b.input === 'lightColor').type, 'vec3')
  assert.equal(binding.bindings.find(b => b.input === 'dissolve').source, 'phase')
  for (const [k, p] of Object.entries(d.parameters)) {
    assert(Number.isFinite(p.min) && Number.isFinite(p.max) && p.max >= p.min)
    for (const edge of [p.min, p.max]) link({ [k]: p.type === 'vec3' ? [edge, edge, edge] : edge })
    for (const bad of [p.min - 1, p.max + 1, NaN]) {
      assert.throws(() => link({ [k]: p.type === 'vec3' ? [0, bad, 0] : bad }), {
        pointer: '/probe/bindings/' + k + (p.type === 'vec3' ? '/1' : ''),
      })
    }
  }
  const simple = looks.find(d => !d.ports.length && !d.fresnel)
  assert.throws(() => linkMaterialInputs(universalSpec(simple), { uvOffsetU: 0 }, {}, '/probe'), {
    pointer: '/probe/bindings/uvOffsetU',
  })
  assert.throws(() => universalSpec({ ...full, intensity: -0.1 }), { pointer: '/look/intensity' })
  assert.throws(() => universalSpec({ ...full, light: [1, 33, 1, 1] }), { pointer: '/look/light/1' })
})

test('programs snapshot mutable authoring data and borrow the host texture registry', () => {
  const source = structuredClone(full),
    maps = new Map(textures)
  const p = universalProgram(source, maps)
  const original = structuredClone(p.spec)
  assert(!Object.isFrozen(source.dark))
  source.dark[0] = 0.7
  source.vertex.amount = 2
  assert.equal(universalSpec(source).variant, original.variant)
  source.ports.length = 0
  assert.deepEqual(p.spec, original)
  assert.notEqual(universalSpec(source).variant, original.variant)
  const reordered = Object.fromEntries(Object.entries(full).reverse())
  assert.equal(universalSpec(reordered).variant, original.variant)
  const main = maps.get(full.textures.main)
  let released = 0
  const count = () => released++
  main.addEventListener('dispose', count)
  p.create(context).dispose()
  main.removeEventListener('dispose', count)
  assert.equal(released, 0)
  maps.delete(full.textures.main)
  assert.throws(() => p.create(context), { pointer: '/materials/AllFeatures/textures/main' })
  assert.throws(() => universalProgram(full, maps), { pointer: '/materials/AllFeatures/textures/main' })
})

test('no hidden captures, dormant samplers or unknown TSL bindings', () => {
  const p = universalProgram(full, textures)
  let samples = 0
  const input = {
    ...context,
    sceneDepth: undefined,
    sampleSceneDepth() {
      samples++
      return float(3)
    },
  }
  const noSoft = structuredClone(full)
  delete noSoft.softDistance
  universalProgram(noSoft, textures).create(input).dispose()
  assert.equal(samples, 0)
  p.create(input).dispose()
  p.create({ ...input, sceneDepth: float(2.9) }).dispose()
  assert.throws(() => p.create({ ...input, sampleSceneDepth: undefined }), {
    pointer: '/materials/AllFeatures/surface/sceneDepth',
  })
  assert.equal(samples, 1)
  for (const [key, node] of [
    ['gain', vec3(1)],
    ['lightColor', float(1)],
    ['unexpected', float(1)],
  ]) {
    assert.throws(() => p.create({ ...context, inputs: { [key]: node } }), {
      pointer: '/materials/AllFeatures/inputs/' + key,
    })
  }
  assert.throws(() => p.vertex({ ...context, inputs: { vertexAmount: vec3(1) } }), {
    pointer: '/materials/AllFeatures/inputs/vertexAmount',
  })
})
test('a main response sees the transformed coordinate once and stays out of serialized specs', () => {
  const before = structuredClone(full)
  let seen = 0
  const result = universalFragment(full, textures, context, ({ map, uv, value, warp }) => {
    seen++
    assert.equal(map, textures.get(full.textures.main))
    for (const n of [uv, value, warp]) assert(n?.isNode)
    return value.mul(0.9)
  })
  assert(result.isNode)
  assert.equal(seen, 1)
  assert.deepEqual(full, before)
  for (const bad of [null, 1, vec3(1)]) {
    assert.throws(() => universalFragment(full, textures, context, () => bad), {
      pointer: '/materials/AllFeatures/main',
    })
  }
  assert.throws(() => universalSpec({ ...full, response: () => float(0) }))
})

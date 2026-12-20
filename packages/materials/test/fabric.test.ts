import assert from 'node:assert/strict'
import { checkVector } from './texture-slots/check-vector.ts'
import test from 'node:test'
import { DoubleSide, MeshPhysicalNodeMaterial, type Node } from 'three/webgpu'
import { fabricDescriptor } from '../src/descriptors/fabric.ts'
import { FabricMaterial, type FabricOptions } from '../src/fabric.ts'
import { resolveOptions } from '../src/parameters.ts'

const presets = [
  'woven',
  'jersey',
  'rib',
  'satin',
  'denim',
  'velvet',
  'leather',
  'lace',
  'wool',
  'hosiery',
  'silk',
] as const satisfies readonly NonNullable<FabricOptions['preset']>[]
const spec = FabricMaterial.parameters
const keys = Object.keys(spec) as (keyof typeof spec)[]
const samples = (material: FabricMaterial) => Object.fromEntries(keys.map(key => [key, material[key]]))

function uniforms(material: FabricMaterial) {
  const values = new Map<Node, unknown>()
  const roots = [
    material.colorNode,
    material.normalNode,
    material.sheenNode,
    material.anisotropyNode,
    material.maskNode,
  ]
  for (const root of roots)
    root?.traverse(node => {
      if ('isUniformNode' in node && node.isUniformNode && 'value' in node) values.set(node, node.value)
    })
  return values
}

test('fabric has eleven documented presets with complete per-preset defaults and explicit overrides', () => {
  assert.equal(FabricMaterial.id, 'FabricMaterial@1')
  assert.equal(spec, fabricDescriptor.parameters)
  assert.deepEqual(Object.keys(spec.preset.variants).sort(), [...presets].sort())
  assert.deepEqual(fabricDescriptor.requirements.attributes, ['position', 'normal', 'uv'])
  for (const preset of presets) {
    const variant = spec.preset.variants[preset]
    const m = new FabricMaterial({ preset })
    assert.ok(m instanceof MeshPhysicalNodeMaterial)
    assert.ok(Object.isFrozen(variant.defaults.tint))
    assert.deepEqual(samples(m), { preset, ...variant.defaults })
    for (const key of keys) assert.equal(Reflect.set(m, key, m[key]), spec[key].animatable)
    const override = new FabricMaterial({ preset, weaveAngle: 23, fiberSheen: 0, surfaceRoughness: 0 })
    assert.deepEqual(samples(override), {
      preset,
      ...variant.defaults,
      weaveAngle: 23,
      fiberSheen: 0,
      surfaceRoughness: 0,
    })
    m.dispose()
    override.dispose()
  }
})

test('constructor shorthands convert sRGB only once and stay out of serialized inputs', () => {
  const denim = new FabricMaterial({
    preset: 'denim',
    color: '#344962',
    roughness: 0.87,
    weaveScale: 1.2,
    fiberSheen: 0.35,
  })
  const defaults = new FabricMaterial()
  assert.deepEqual(samples(denim), samples(defaults))
  assert.deepEqual(samples(denim), { preset: 'denim', ...spec.preset.variants.denim.defaults })
  assert.deepEqual(denim.color.toArray(), denim.tint)
  assert.ok(Math.abs(denim.tint[0] - 0.03434) < 0.00001)
  assert.equal(denim.roughness, 0.87)
  const custom = new FabricMaterial({ preset: 'silk', color: '#00FF00', roughness: 0.43 })
  assert.deepEqual(custom.tint, [0, 1, 0])
  assert.ok(Object.isFrozen(custom.tint))
  assert.equal(custom.surfaceRoughness, 0.43)
  for (const alias of ['roughness', 'color']) {
    assert.throws(() => resolveOptions(spec, { [alias]: 0 }), {
      code: 'UNKNOWN_PARAMETER',
      path: '/inputs/' + alias,
    })
  }
  for (const m of [denim, defaults, custom]) m.dispose()
})

test('fabric rejects conflicting aliases, unknown variants and invalid colors at their own field paths', () => {
  for (const preset of ['velour', 'constructor', '__proto__', '', undefined, null, 0]) {
    assert.throws(() => new FabricMaterial({ preset } as never), {
      code: 'PARAM_ENUM',
      path: '/inputs/preset',
    })
  }
  for (const color of ['#123', 'FFFFFF', '#ff00ff00', 'navy', '', undefined, 0]) {
    assert.throws(() => new FabricMaterial({ color } as never), { code: 'PARAM_TYPE', path: '/inputs/color' })
  }
  assert.throws(() => new FabricMaterial({ color: '#000000', tint: [0, 0, 0] }), { code: 'ALIAS_CONFLICT' })
  assert.throws(() => new FabricMaterial({ roughness: 0, surfaceRoughness: 0 }), { code: 'ALIAS_CONFLICT' })
  assert.throws(() => new FabricMaterial({ roughness: -1 }), {
    code: 'PARAM_RANGE',
    path: '/inputs/roughness',
  })
  assert.throws(() => new FabricMaterial({ tint: [1, 2, 0] }), { path: '/inputs/tint' })
  assert.throws(() => new FabricMaterial({ fiberSheen: undefined }), { path: '/inputs/fiberSheen' })
})

test('animated controls reach both endpoints without rebuilding the surface or invalidating the pipeline', () => {
  const m = new FabricMaterial({ preset: 'silk' })
  const { normalNode, colorNode, anisotropyNode, version } = m
  for (const key of keys) {
    const field = spec[key]
    if (!field.animatable) continue
    if (field.type === 'color') {
      checkVector(m, key, field)
      continue
    }
    for (const endpoint of [field.min, field.max]) {
      assert.ok(Reflect.set(m, key, endpoint))
      assert.equal(m[key], endpoint)
    }
    for (const invalid of [NaN, Infinity, null, undefined, field.min - 0.01, field.max + 0.01]) {
      assert.throws(() => Reflect.set(m, key, invalid), { path: '/inputs/' + key })
      assert.equal(m[key], field.max)
    }
  }
  assert.equal(m.time, 0)
  m.time = 10.1
  m.time = 0.51
  assert.throws(
    () => {
      m.time = -1
    },
    { code: 'INVALID_TIME' },
  )
  assert.equal(m.time, 0.51)
  assert.equal(m.normalNode, normalNode)
  assert.equal(m.colorNode, colorNode)
  assert.equal(m.anisotropyNode, anisotropyNode)
  assert.equal(m.version, version)
  m.dispose()
})

test('only open weaves cut through both faces and shadow passes, and only coated leather adds clearcoat', () => {
  for (const preset of presets) {
    const m = new FabricMaterial({ preset })
    const cutout = preset === 'lace' || preset === 'hosiery'
    assert.equal(m.side, DoubleSide)
    assert.equal(m.depthWrite, true)
    assert.equal(m.transparent, false)
    assert.equal(m.alphaToCoverage, cutout)
    assert.equal(Boolean(m.maskNode), cutout)
    assert.equal(Boolean(m.opacityNode), cutout)
    assert.equal(m.maskNode, m.maskShadowNode)
    assert.equal(m.useClearcoat, preset === 'leather')
    assert.equal(m.useAnisotropy, ['silk', 'satin', 'velvet', 'hosiery'].includes(preset))
    assert.ok(m.useSheen && m.sheenNode && m.normalNode && m.roughnessNode)
    m.dispose()
  }
})

test('copy can switch the weave of an existing material without sharing the source uniforms or color', () => {
  const destination = new FabricMaterial({ preset: 'lace' })
  for (const preset of presets) {
    const source = new FabricMaterial({ preset, color: '#AA5500', weaveDepth: 0.89, weaveAngle: -53 })
    source.time = 3.25
    source.name = 'tailored'
    source.weaveScale = 0.76
    const clone = source.clone()
    assert.equal(destination.copy(source), destination)
    const seen = new Set<Node>()
    for (const m of [source, clone, destination]) {
      assert.deepEqual(samples(m), samples(source))
      assert.equal(m.time, 3.25)
      assert.equal(m.name, 'tailored')
      assert.equal(m.useClearcoat, source.useClearcoat)
      assert.equal(Boolean(m.maskNode), Boolean(source.maskNode))
      assert.equal(m.useAnisotropy, source.useAnisotropy)
      const bound = uniforms(m)
      assert.ok([...bound.values()].includes(-53))
      for (const node of bound.keys()) {
        assert.ok(!seen.has(node))
        seen.add(node)
      }
    }
    const before = uniforms(source)
    destination.weaveAngle = 83
    clone.weaveDepth = 1.1
    clone.time = 0
    clone.color.setRGB(1, 0, 0)
    assert.ok([...uniforms(destination).values()].includes(83))
    assert.ok([...uniforms(clone).values()].includes(1.1))
    assert.deepEqual(uniforms(source), before)
    assert.deepEqual(destination.tint, source.tint)
    assert.notDeepEqual(clone.tint, source.tint)
    assert.equal(source.time, 3.25)
    source.dispose()
    clone.dispose()
  }
  destination.dispose()
})

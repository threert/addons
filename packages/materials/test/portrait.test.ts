import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DataTexture,
  DoubleSide,
  MeshPhysicalMaterial,
  MeshPhysicalNodeMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  RedFormat,
  SRGBColorSpace,
  Texture,
} from 'three/webgpu'
import { PortraitMaterial, type PortraitOptions } from '../src/portrait.ts'
import { acquireSkinDiffusion } from '../src/skin-diffusion.ts'
import { SkinMaterial } from '../src/skin.ts'

function inputs(): PortraitOptions {
  const mask = new DataTexture(new Uint8Array([0, 128, 255, 0]), 2, 2, RedFormat)
  mask.needsUpdate = true
  return { mask, millimetersPerUnit: 1000 }
}

test('portrait borrows all source texture channels and preserves alpha, AO and normal scale', () => {
  const albedo = new Texture()
  albedo.colorSpace = SRGBColorSpace
  albedo.offset.set(0.14, 0.07)
  const orm = new Texture()
  orm.channel = 1
  const base = new MeshStandardMaterial({
    name: 'head',
    map: albedo,
    roughnessMap: orm,
    metalnessMap: orm,
    aoMap: orm,
    aoMapIntensity: 0.8,
    normalMap: new Texture(),
    alphaMap: new Texture(),
    emissiveMap: new Texture(),
    displacementMap: new Texture(),
    color: 0xd69368,
    roughness: 0.79,
    metalness: 0.02,
    side: DoubleSide,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    alphaTest: 0.18,
    opacity: 0.87,
    alphaToCoverage: true,
  })
  base.normalScale.set(0.54, -0.72)
  const options = inputs()
  const portrait = new PortraitMaterial(base, options)
  assert.ok(portrait instanceof MeshPhysicalNodeMaterial)
  const retained = [
    'name',
    'map',
    'normalMap',
    'roughnessMap',
    'metalnessMap',
    'aoMap',
    'aoMapIntensity',
    'alphaMap',
    'emissiveMap',
    'displacementMap',
    'side',
    'vertexColors',
    'transparent',
    'depthWrite',
    'alphaTest',
    'opacity',
    'alphaToCoverage',
    'roughness',
    'metalness',
  ] as const
  for (const field of retained) assert.equal(portrait[field], base[field], field)
  assert.equal(portrait.mask, options.mask)
  assert.equal(portrait.mask.colorSpace, NoColorSpace)
  assert.equal(portrait.mask.flipY, false)
  assert.equal(portrait.millimetersPerUnit, 1000)
  assert.equal(portrait.amount, 1)
  assert.deepEqual(portrait.normalScale.toArray(), [0.54, -0.72])
  assert.notEqual(portrait.normalScale, base.normalScale)
  assert.ok(portrait.color.equals(base.color))
  assert.notEqual(portrait.color, base.color)
  assert.equal(portrait.colorNode, null)
  assert.equal(portrait.opacityNode, null)
  assert.equal(portrait.aoNode, null)
  assert.equal(portrait.maskNode, null)
  assert.ok(portrait.normalNode && portrait.roughnessNode && portrait.clearcoatNode)
  portrait.color.setRGB(0, 0, 0)
  portrait.normalScale.set(0, 0)
  assert.equal(base.color.getHex(), 0xd69368)
  assert.deepEqual(base.normalScale.toArray(), [0.54, -0.72])
  assert.deepEqual(albedo.offset.toArray(), [0.14, 0.07])
  assert.equal(orm.channel, 1)
  portrait.dispose()
})

test('portrait retains physical source features alongside its oil lobe', () => {
  const base = new MeshPhysicalMaterial({
    ior: 1.45,
    specularIntensity: 0.7,
    clearcoat: 0.5,
    clearcoatRoughness: 0.21,
    clearcoatNormalMap: new Texture(),
    sheen: 0.24,
    iridescence: 0.16,
  })
  const portrait = new PortraitMaterial(base, { ...inputs(), amount: 0 })
  assert.equal(portrait.ior, base.ior)
  assert.equal(portrait.specularIntensity, base.specularIntensity)
  assert.equal(portrait.clearcoat, base.clearcoat)
  assert.equal(portrait.clearcoatRoughness, base.clearcoatRoughness)
  assert.equal(portrait.clearcoatNormalMap, base.clearcoatNormalMap)
  const model = portrait.setupLightingModel()
  assert.ok(model.clearcoat && model.sheen && model.iridescence)
  portrait.dispose()
})

test('portrait rejects missing masks, colour-converted masks, invalid units and unknown controls', () => {
  const base = new MeshStandardMaterial()
  const options = inputs()
  assert.throws(() => new PortraitMaterial(null as never, options), /MeshStandardMaterial/)
  assert.throws(() => new PortraitMaterial(base, { ...options, mask: null as never }), /mask/)
  const encoded = new Texture()
  encoded.colorSpace = SRGBColorSpace
  assert.throws(() => new PortraitMaterial(base, { ...options, mask: encoded }), /NoColorSpace/)
  assert.equal(encoded.colorSpace, SRGBColorSpace)
  for (const unit of [0, -1, NaN, Infinity, undefined]) {
    assert.throws(
      () => new PortraitMaterial(base, { ...options, millimetersPerUnit: unit as number }),
      /millimeters/,
    )
  }
  assert.throws(() => new PortraitMaterial(base, { ...options, amount: undefined }), {
    path: '/inputs/amount',
  })
  assert.throws(() => new PortraitMaterial(base, { ...options, oilStrength: 1.1 }), {
    path: '/inputs/oilStrength',
  })
  assert.throws(() => new PortraitMaterial(base, { ...options, opacity: 1 } as never), {
    code: 'UNKNOWN_PARAMETER',
  })
})

test('all four controls animate through zero without rebuilding graphs or mutating the base', () => {
  const base = new MeshStandardMaterial()
  const portrait = new PortraitMaterial(base, inputs())
  const { version, normalNode, clearcoatNode, roughnessNode } = portrait
  const ranges = { amount: 1, scatterRadius: 20, oilStrength: 1, poreStrength: 1 }
  for (const key of Object.keys(ranges) as (keyof typeof ranges)[]) {
    for (const x of [0, ranges[key]]) {
      portrait[key] = x
      assert.equal(portrait[key], x)
    }
    for (const x of [-0.01, ranges[key] + 0.1, Infinity, NaN, undefined, null]) {
      assert.throws(() => Reflect.set(portrait, key, x), { path: '/inputs/' + key })
      assert.equal(portrait[key], ranges[key])
    }
  }
  assert.equal(Reflect.set(portrait, 'mask', new Texture()), false)
  assert.equal(Reflect.set(portrait, 'millimetersPerUnit', 10), false)
  assert.equal(portrait.normalNode, normalNode)
  assert.equal(portrait.clearcoatNode, clearcoatNode)
  assert.equal(portrait.roughnessNode, roughnessNode)
  assert.equal(portrait.version, version)
  assert.equal(base.normalMap, null)
  assert.equal(base.roughness, 1)
  portrait.dispose()
})

test('clone and copy share external textures, with distinct per-instance controls and graphs', () => {
  const base = new MeshStandardMaterial({ map: new Texture(), normalMap: new Texture() })
  const source = new PortraitMaterial(base, {
    ...inputs(),
    amount: 0.8,
    scatterRadius: 6,
    oilStrength: 0.22,
    poreStrength: 0.3,
  })
  const copy = new PortraitMaterial(new MeshStandardMaterial(), { ...inputs(), millimetersPerUnit: 1 })
  const previous = copy.normalNode
  assert.equal(copy.copy(source), copy)
  assert.equal(copy.normalNode, previous)
  assert.equal(copy.copy(copy), copy)
  const clone = source.clone()
  for (const other of [copy, clone]) {
    for (const key of [
      'map',
      'normalMap',
      'mask',
      'millimetersPerUnit',
      'amount',
      'scatterRadius',
      'oilStrength',
      'poreStrength',
    ] as const) {
      assert.equal(other[key], source[key], key)
    }
    assert.notEqual(other.normalNode, source.normalNode)
    assert.notEqual(other.clearcoatNode, source.clearcoatNode)
    assert.notEqual(other.roughnessNode, source.roughnessNode)
    assert.notEqual(other.normalScale, source.normalScale)
  }
  clone.amount = 0
  clone.scatterRadius = 12
  clone.oilStrength = 0
  clone.poreStrength = 0
  for (const other of [source, copy]) {
    assert.equal(other.amount, 0.8)
    assert.equal(other.scatterRadius, 6)
    assert.equal(other.oilStrength, 0.22)
    assert.equal(other.poreStrength, 0.3)
  }
  for (const m of [copy, clone, source]) m.dispose()
})

test('portrait and procedural skin share the LUT without taking ownership of the source or mask', () => {
  const base = new MeshStandardMaterial({
    map: new Texture(),
    normalMap: new Texture(),
    roughnessMap: new Texture(),
  })
  const portrait = new PortraitMaterial(base, inputs())
  const clone = portrait.clone()
  let releases = 0
  let borrowed = 0
  const probe = acquireSkinDiffusion()
  probe.texture.addEventListener('dispose', () => {
    releases++
  })
  base.addEventListener('dispose', () => {
    borrowed++
  })
  for (const tex of [base.map!, base.normalMap!, base.roughnessMap!, portrait.mask]) {
    tex.addEventListener('dispose', () => {
      borrowed++
    })
  }
  const skin = new SkinMaterial()
  skin.setupLightingModel()
  portrait.setupLightingModel()
  portrait.setupLightingModel()
  clone.setupLightingModel()
  probe.release()
  portrait.dispose()
  portrait.dispose()
  skin.dispose()
  assert.equal(releases, 0)
  clone.dispose()
  assert.equal(releases, 1)
  assert.equal(borrowed, 0)
})

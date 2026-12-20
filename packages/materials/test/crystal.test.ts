import assert from 'node:assert/strict'
import { checkVector } from './texture-slots/check-vector.ts'
import test from 'node:test'
import { MeshPhysicalNodeMaterial } from 'three/webgpu'
import { CrystalMaterial } from '../src/crystal.ts'
import { crystalDescriptor } from '../src/descriptors/crystal.ts'

const spec = CrystalMaterial.parameters
const keys = Object.keys(spec) as (keyof typeof spec)[]

test('crystal exposes the catalog defaults and precisely the declared writable parameters', () => {
  const crystal = new CrystalMaterial()
  assert.ok(crystal instanceof MeshPhysicalNodeMaterial)
  assert.equal(CrystalMaterial.id, 'CrystalMaterial@1')
  assert.equal(spec, crystalDescriptor.parameters)
  assert.ok(Object.isFrozen(spec.tint.default))
  for (const key of keys) {
    const field = spec[key]
    assert.deepEqual(crystal[key], field.default, key)
    assert.equal(Reflect.set(crystal, key, field.default), field.animatable, key)
  }
  assert.equal(crystal.time, 0)
  assert.equal(crystal.transparent, false)
  assert.equal(crystal.useTransmission, true)
  assert.equal(crystal.useDispersion, true)
  assert.ok(crystal.colorNode && crystal.roughnessNode && crystal.transmissionNode)
  crystal.dispose()
})

test('zero tint channels stay safe for Beer attenuation on a zero-thickness sheet', () => {
  const input: [number, number, number] = [0, 0.4, 1]
  const crystal = new CrystalMaterial({
    tint: input,
    dispersionStrength: 0,
    volumeThickness: 0,
    refractiveIndex: 1,
    absorptionDistance: 2,
    transmissionAmount: 1,
    etchStrength: 0,
  })
  input[0] = 1
  assert.deepEqual(crystal.tint, [0, 0.4, 1])
  assert.deepEqual(crystal.color.toArray(), crystal.tint)
  assert.ok(Object.isFrozen(crystal.tint))
  assert.ok(crystal.attenuationColor.toArray().every(c => Number.isFinite(Math.log(c) * crystal.thickness)))
  assert.equal(crystal.attenuationDistance, 2)
  assert.equal(crystal.useDispersion, false)
  assert.equal(crystal.ior, 1)
  assert.equal(crystal.thickness, 0)
  crystal.dispose()
})

test('animating across both endpoints and seeking keep the physical graph and version stable', () => {
  const crystal = new CrystalMaterial()
  const { colorNode, transmissionNode, roughnessNode, version } = crystal
  for (const key of keys) {
    const field = spec[key]
    if (!field.animatable) continue
    if (field.type === 'color') {
      checkVector(crystal, key, field)
      continue
    }
    for (const endpoint of [field.min, field.max]) {
      assert.ok(Reflect.set(crystal, key, endpoint))
      assert.equal(crystal[key], endpoint)
      assert.equal(crystal.useTransmission, true)
    }
    for (const invalid of [NaN, Infinity, null, undefined, field.min - 0.01, field.max + 0.01]) {
      assert.throws(() => Reflect.set(crystal, key, invalid), { path: '/inputs/' + key })
      assert.equal(crystal[key], field.max)
    }
  }
  crystal.time = 8
  crystal.time = 0.25
  assert.throws(
    () => {
      crystal.time = -1
    },
    { code: 'INVALID_TIME' },
  )
  assert.equal(crystal.time, 0.25)
  assert.equal(crystal.roughness, spec.surfaceRoughness.max)
  assert.equal(crystal.thickness, spec.volumeThickness.max)
  assert.equal(crystal.ior, spec.refractiveIndex.max)
  assert.equal(crystal.colorNode, colorNode)
  assert.equal(crystal.roughnessNode, roughnessNode)
  assert.equal(crystal.transmissionNode, transmissionNode)
  assert.equal(crystal.version, version)
  crystal.dispose()
})

test('invalid crystal inputs fail at their own paths, including inherited Three.js field names', () => {
  assert.throws(() => new CrystalMaterial({ ior: 1.5 } as never), {
    code: 'UNKNOWN_PARAMETER',
    path: '/inputs/ior',
  })
  assert.throws(() => new CrystalMaterial({ absorptionDistance: 0 }), {
    code: 'PARAM_RANGE',
    path: '/inputs/absorptionDistance',
  })
  assert.throws(() => new CrystalMaterial({ tint: [1, 0, Infinity] }), {
    code: 'PARAM_TYPE',
    path: '/inputs/tint',
  })
  assert.throws(() => new CrystalMaterial({ etchScale: undefined }), {
    code: 'PARAM_TYPE',
    path: '/inputs/etchScale',
  })
})

test('clone and copy preserve the sampled state while keeping separate colours, clocks and node graphs', () => {
  const source = new CrystalMaterial({
    tint: [0.65, 0.32, 0.97],
    surfaceRoughness: 0.28,
    volumeThickness: 2.2,
    refractiveIndex: 2.4,
    absorptionDistance: 1.8,
    etchScale: 5,
    dispersionStrength: 0,
  })
  source.name = 'Amethyst'
  source.transmissionAmount = 0.8
  source.etchStrength = 0.15
  source.time = 2.5
  const clone = source.clone()
  const target = new CrystalMaterial()
  assert.equal(target.copy(source), target)
  for (const copy of [clone, target]) {
    for (const key of keys) assert.deepEqual(copy[key], source[key], key)
    assert.equal(copy.time, source.time)
    assert.equal(copy.name, 'Amethyst')
    assert.equal(copy.useDispersion, false)
    assert.notEqual(copy.color, source.color)
    assert.notEqual(copy.attenuationColor, source.attenuationColor)
    assert.notEqual(copy.colorNode, source.colorNode)
    assert.notEqual(copy.transmissionNode, source.transmissionNode)
    assert.notEqual(copy.attenuationDistanceNode, source.attenuationDistanceNode)
    assert.notEqual(copy.roughnessNode, source.roughnessNode)
  }
  clone.time = 0
  clone.transmissionAmount = 0
  clone.etchStrength = 1
  clone.attenuationColor.setRGB(1, 1, 1)
  for (const unchanged of [source, target]) {
    assert.equal(unchanged.time, 2.5)
    assert.equal(unchanged.transmissionAmount, 0.8)
    assert.equal(unchanged.etchStrength, 0.15)
    assert.deepEqual(unchanged.attenuationColor.toArray(), source.tint)
  }
  for (const crystal of [source, target, clone]) crystal.dispose()
})

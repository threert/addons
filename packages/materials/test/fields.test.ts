import assert from 'node:assert/strict'
import { checkVector } from './texture-slots/check-vector.ts'
import test from 'node:test'
import {
  AdditiveBlending,
  DoubleSide,
  FrontSide,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  NormalBlending,
} from 'three/webgpu'
import { dissolveDescriptor } from '../src/descriptors/dissolve.ts'
import { energyDescriptor } from '../src/descriptors/energy.ts'
import { DissolveMaterial } from '../src/dissolve.ts'
import { EnergyMaterial } from '../src/energy.ts'

for (const [Type, descriptor] of [
  [DissolveMaterial, dissolveDescriptor],
  [EnergyMaterial, energyDescriptor],
] as const) {
  test(Type.id + ' follows the parameter table and keeps a stable graph while sampling', () => {
    const material = new Type()
    const { colorNode, version } = material
    assert.equal(Type.id, descriptor.id)
    assert.equal(Type.parameters, descriptor.parameters)
    assert.ok(Object.isFrozen(Type.parameters))
    assert.deepEqual(descriptor.requirements.attributes, ['position', 'normal'])
    assert.equal(material.time, 0)
    assert.ok(colorNode)
    for (const [key, param] of Object.entries(Type.parameters)) {
      assert.ok(Object.isFrozen(param))
      assert.deepEqual(Reflect.get(material, key), param.default, key)
      assert.equal(Reflect.set(material, key, param.default), param.animatable, key)
      if (param.type === 'color' || param.type === 'vec3') {
        assert.ok(Object.isFrozen(param.default))
        assert.ok(Object.isFrozen(Reflect.get(material, key)))
        checkVector(material, key, param)
        continue
      }
      if (!param.animatable) continue
      for (const endpoint of [param.min, param.max]) {
        assert.ok(Reflect.set(material, key, endpoint))
        assert.equal(Reflect.get(material, key), endpoint)
      }
      for (const invalid of [NaN, Infinity, null, undefined, '1', param.min - 0.01, param.max + 0.01]) {
        assert.throws(() => Reflect.set(material, key, invalid), { path: '/inputs/' + key })
        assert.equal(Reflect.get(material, key), param.max)
      }
    }
    material.time = 8.5
    material.time = 0.25
    for (const bad of [-1, NaN, Infinity]) {
      assert.throws(
        () => {
          material.time = bad
        },
        { code: 'INVALID_TIME' },
      )
      assert.equal(material.time, 0.25)
    }
    assert.equal(material.version, version)
    assert.equal(material.colorNode, colorNode)
    material.dispose()
  })

  test(Type.id + ' rejects malformed options and snapshots linear RGB inputs', () => {
    assert.throws(() => new Type({ time: 1 } as never), { code: 'UNKNOWN_PARAMETER', path: '/inputs/time' })
    assert.throws(() => new Type({ seed: 0.2 }), { code: 'PARAM_TYPE', path: '/inputs/seed' })
    assert.throws(() => new Type({ seed: 65536 }), { code: 'PARAM_RANGE', path: '/inputs/seed' })
    assert.throws(() => new Type({ tint: [1, NaN, 0] }), { code: 'PARAM_TYPE', path: '/inputs/tint' })
    const input: [number, number, number] = [0, 0.25, 1]
    const material = new Type({ tint: input })
    input[0] = 0.8
    assert.deepEqual(material.tint, [0, 0.25, 1])
    material.dispose()
  })
}

test('dissolve uses the same opaque cutout in the depth and shadow passes', () => {
  const edge: [number, number, number] = [1, 0.5, 0]
  const material = new DissolveMaterial({ edgeColor: edge, noiseScale: 3.5, seed: 171 })
  assert.ok(material instanceof MeshStandardNodeMaterial)
  assert.equal(material.transparent, false)
  assert.equal(material.depthTest, true)
  assert.equal(material.depthWrite, true)
  assert.equal(material.shadowSide, FrontSide)
  const { maskNode, emissiveNode } = material
  assert.ok(maskNode && emissiveNode)
  assert.equal(maskNode, material.maskShadowNode)
  edge[1] = 1
  assert.deepEqual(material.edgeColor, [1, 0.5, 0])
  material.progress = 0
  material.edgeWidth = 0.001
  material.edgeGain = 0
  material.time = 2.5
  material.name = 'Cutout'
  const copy = new DissolveMaterial()
  const copyMask = copy.maskNode
  assert.equal(copy.copy(material), copy)
  assert.equal(copy.maskNode, copyMask)
  const clone = material.clone()
  for (const other of [copy, clone]) {
    assert.equal(other.name, material.name)
    assert.equal(other.time, material.time)
    for (const key of Object.keys(DissolveMaterial.parameters)) {
      assert.deepEqual(Reflect.get(other, key), Reflect.get(material, key), key)
    }
    assert.notEqual(other.maskNode, maskNode)
    assert.equal(other.maskShadowNode, other.maskNode)
    assert.notEqual(other.emissiveNode, emissiveNode)
    assert.notEqual(other.colorNode, material.colorNode)
    assert.notEqual(other.roughnessNode, material.roughnessNode)
  }
  clone.progress = 1
  clone.edgeWidth = 0.25
  copy.edgeGain = 4
  copy.time = 0
  assert.deepEqual(
    [material.progress, material.edgeWidth, material.edgeGain, material.time],
    [0, 0.001, 0, 2.5],
  )
  assert.equal(material.maskNode, maskNode)
  for (const instance of [material, clone, copy]) instance.dispose()
})

test('energy copies native blending and two-sided rendering without sharing uniforms', () => {
  const material = new EnergyMaterial({ flowSpeed: 0, flowScale: 3, tint: [0.2, 0.8, 1], seed: 65535 })
  assert.ok(material instanceof MeshBasicNodeMaterial)
  assert.equal(material.transparent, true)
  assert.equal(material.depthWrite, false)
  assert.equal(material.depthTest, true)
  assert.equal(material.blending, NormalBlending)
  assert.equal(material.side, DoubleSide)
  assert.equal(material.forceSinglePass, false)
  assert.ok(material.maskShadowNode)
  material.blending = AdditiveBlending
  material.gain = 4
  material.rimPower = 0.25
  material.time = 5
  const clone = material.clone()
  const copy = new EnergyMaterial().copy(material)
  for (const other of [copy, clone]) {
    assert.equal(other.blending, AdditiveBlending)
    assert.notEqual(other.colorNode, material.colorNode)
    assert.equal(other.time, material.time)
    for (const key of Object.keys(EnergyMaterial.parameters)) {
      assert.deepEqual(Reflect.get(other, key), Reflect.get(material, key), key)
    }
  }
  clone.gain = 0
  clone.time = 0
  copy.rimPower = 8
  assert.deepEqual([material.gain, material.rimPower, material.time], [4, 0.25, 5])
  assert.equal(clone.rimPower, 0.25)
  assert.equal(copy.gain, 4)
  for (const instance of [material, clone, copy]) instance.dispose()
})

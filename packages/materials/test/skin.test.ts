import assert from 'node:assert/strict'
import { checkVector } from './texture-slots/check-vector.ts'
import test from 'node:test'
import {
  DataUtils,
  HalfFloatType,
  LinearFilter,
  MeshPhysicalNodeMaterial,
  PhysicalLightingModel,
  RGBAFormat,
} from 'three/webgpu'
import { skinDescriptor } from '../src/descriptors/skin.ts'
import { SkinMaterial } from '../src/skin.ts'
import { acquireSkinDiffusion, diffusionHeight, diffusionWidth } from '../src/skin-diffusion.ts'

const spec = SkinMaterial.parameters
const keys = Object.keys(spec) as (keyof typeof spec)[]

test('skin descriptor matches the physical material and its writable parameters', () => {
  const skin = new SkinMaterial()
  assert.ok(skin instanceof MeshPhysicalNodeMaterial)
  assert.equal(SkinMaterial.id, 'SkinMaterial@1')
  assert.equal(spec, skinDescriptor.parameters)
  assert.ok(Object.isFrozen(spec.tint.default))
  assert.equal(skin.time, 0)
  assert.equal(skin.useClearcoat, true)
  assert.equal(skin.useTransmission, false)
  assert.ok(skin.normalNode && skin.clearcoatNormalNode && skin.clearcoatNode)
  assert.notEqual(skin.normalNode, skin.clearcoatNormalNode)
  assert.ok(skin.setupLightingModel() instanceof PhysicalLightingModel)
  for (const key of keys) {
    const field = spec[key]
    assert.deepEqual(skin[key], field.default, key)
    assert.equal(Reflect.set(skin, key, field.default), field.animatable, key)
  }
  skin.dispose()
})

test('skin animation handles endpoints, rejected writes and seeking without replacing nodes', () => {
  const skin = new SkinMaterial()
  const { colorNode, normalNode, clearcoatNode, version } = skin
  for (const key of keys) {
    const field = spec[key]
    if (!field.animatable) continue
    if (field.type === 'color') {
      checkVector(skin, key, field)
      continue
    }
    for (const endpoint of [field.min, field.max]) {
      assert.ok(Reflect.set(skin, key, endpoint))
      assert.equal(skin[key], endpoint)
    }
    for (const invalid of [null, undefined, Infinity, NaN, field.min - 0.01, field.max + 0.01]) {
      assert.throws(() => Reflect.set(skin, key, invalid), { path: '/inputs/' + key })
      assert.equal(skin[key], field.max)
    }
  }
  skin.time = 10
  skin.time = 0.4
  assert.throws(
    () => {
      skin.time = -1
    },
    { code: 'INVALID_TIME' },
  )
  assert.equal(skin.time, 0.4)
  assert.equal(skin.colorNode, colorNode)
  assert.equal(skin.normalNode, normalNode)
  assert.equal(skin.clearcoatNode, clearcoatNode)
  assert.equal(skin.version, version)
  skin.dispose()
})

test('skin rejects invalid scales, malformed colours and unknown options', () => {
  assert.throws(() => new SkinMaterial({ millimetersPerUnit: 0 }), { path: '/inputs/millimetersPerUnit' })
  assert.throws(() => new SkinMaterial({ poreSize: 0 }), { path: '/inputs/poreSize' })
  assert.throws(() => new SkinMaterial({ tint: [0, NaN, 1] }), { path: '/inputs/tint' })
  assert.throws(() => new SkinMaterial({ scatterRadius: undefined }), { path: '/inputs/scatterRadius' })
  assert.throws(() => new SkinMaterial({ roughness: 0.5 } as never), { code: 'UNKNOWN_PARAMETER' })
})

test('clone and copy keep independent pore, pigment, oil and diffusion controls', () => {
  const tint: [number, number, number] = [0.15, 0.05, 0.04]
  const source = new SkinMaterial({
    tint,
    millimetersPerUnit: 250,
    poreSize: 1.3,
    poreStrength: 0.72,
    variation: 0.6,
    scatterStrength: 0.25,
    scatterRadius: 8,
    oilStrength: 0.65,
    oilRoughness: 0.18,
    surfaceRoughness: 0.52,
  })
  tint[0] = 0
  assert.equal(source.tint[0], 0.15)
  assert.ok(Object.isFrozen(source.tint))
  source.time = 1.3
  source.name = 'Porous'
  const clone = source.clone()
  const target = new SkinMaterial()
  const owned = target.normalNode
  assert.equal(target.copy(source), target)
  assert.equal(target.normalNode, owned)
  for (const copy of [target, clone]) {
    assert.equal(copy.name, source.name)
    assert.equal(copy.time, source.time)
    for (const key of keys) assert.deepEqual(copy[key], source[key], key)
    assert.notEqual(copy.color, source.color)
    assert.notEqual(copy.colorNode, source.colorNode)
    assert.notEqual(copy.normalNode, source.normalNode)
    assert.notEqual(copy.clearcoatNode, source.clearcoatNode)
  }
  clone.oilStrength = 0
  clone.poreStrength = 0
  clone.scatterRadius = 0
  clone.time = 0
  for (const unchanged of [target, source]) {
    assert.equal(unchanged.scatterRadius, 8)
    assert.equal(unchanged.oilStrength, 0.65)
    assert.equal(unchanged.poreStrength, 0.72)
    assert.equal(unchanged.time, 1.3)
  }
  for (const m of [clone, target, source]) m.dispose()
})

test('preintegration redistributes direct diffuse energy from the lit face across the terminator', () => {
  const ref = acquireSkinDiffusion()
  const lut = ref.texture
  assert.equal(lut.type, HalfFloatType)
  assert.equal(lut.format, RGBAFormat)
  assert.equal(lut.magFilter, LinearFilter)
  assert.equal(lut.minFilter, LinearFilter)
  const { width, height, data } = lut.image
  assert.ok(data instanceof Uint16Array)
  assert.equal(width, diffusionWidth)
  assert.equal(height, diffusionHeight)
  const sample = (x: number, y: number, c: number) => DataUtils.fromHalfFloat(data[(y * width + x) * 4 + c])
  const horizon = (width - 1) / 2
  for (let y = 0; y < height; y++) {
    for (let c = 0; c < 3; c++) {
      let integral = 0
      for (let x = 0; x < width; x++) {
        const delta = sample(x, y, c)
        if (y === 0) assert.equal(delta, 0)
        const irradiance = Math.max(0, x / horizon - 1) + delta
        assert.ok(irradiance >= 0 && irradiance <= 1)
        integral += delta * (x === 0 || x === width - 1 ? 0.5 : 1)
      }
      // Integrating the correction over all light directions must add no energy.
      assert.ok(Math.abs(integral / horizon) < 2e-5)
    }
  }
  // At grazing incidence and small curvature, a narrow geodesic Gaussian
  // approaches a flat Gaussian. Its mean positive projection is sigma / sqrt(2 PI).
  const narrow = (height - 1) / 4
  const redSpread = (narrow / (height - 1)) ** 2
  for (const [c, widthRatio] of [1, 0.42, 0.22].entries()) {
    const expected = (redSpread * widthRatio) / Math.sqrt(2 * Math.PI)
    assert.ok(Math.abs(sample(horizon, narrow, c) / expected - 1) < 0.015)
  }
  const middle = (height - 1) / 2
  assert.ok(sample(width - 1, middle, 0) < 0)
  assert.ok(sample(horizon - 1, middle, 0) > 0)
  assert.ok(sample(horizon, middle, 0) > sample(horizon, middle, 1))
  assert.ok(sample(horizon, middle, 1) > sample(horizon, middle, 2))
  assert.ok(sample(horizon, middle, 2) > 0)
  assert.ok(sample(horizon, middle, 0) < sample(horizon, height - 1, 0))
  ref.release()
})

test('lighting setup shares a single lazy LUT and releases it exactly once after the last owner', () => {
  const probe = acquireSkinDiffusion()
  let disposals = 0
  probe.texture.addEventListener('dispose', () => {
    disposals++
  })
  const source = new SkinMaterial()
  const target = new SkinMaterial()
  const unused = new SkinMaterial()
  source.setupLightingModel()
  source.setupLightingModel()
  target.setupLightingModel()
  target.copy(source)
  probe.release()
  source.dispose()
  source.dispose()
  assert.equal(disposals, 0)
  target.dispose()
  assert.equal(disposals, 1)
  unused.dispose()
  target.setupLightingModel()
  const next = acquireSkinDiffusion()
  assert.notEqual(next.texture, probe.texture)
  next.texture.addEventListener('dispose', () => {
    disposals++
  })
  next.release()
  assert.equal(disposals, 1)
  target.dispose()
  assert.equal(disposals, 2)
})
test('discarding a modified lookup texture never contaminates the cached coefficients', () => {
  const a = acquireSkinDiffusion()
  const first = a.texture.image.data as Uint16Array
  const expected = first.slice()
  first.fill(0)
  a.release()
  const b = acquireSkinDiffusion()
  assert.notEqual(b.texture, a.texture)
  assert.deepEqual(b.texture.image.data, expected)
  b.release()
})

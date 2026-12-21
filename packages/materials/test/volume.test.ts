import assert from 'node:assert/strict'
import test from 'node:test'
import { vec4 } from 'three/tsl'
import {
  createVolumeLayer,
  evaluateVolume,
  resolveVolume,
  volumeFormat,
  volumeSampleBudget,
  type VolumeSettings,
  type VolumeRGBA,
} from '../src/volume/index.ts'

const box = { min: [-1, -1, -1], max: [1, 1, 1] } as const
const ray = { origin: [0, 0, 2], direction: [0, 0, -2] } as const
const slab = (): VolumeRGBA => [1, 0, 0, 0]
const dark = {
  steps: 1,
  ambient: [0, 0, 0],
  lightColor: [0, 0, 0],
  albedo: [1, 1, 1],
  extinction: 1,
  anisotropy: 0,
} as const
const alpha = -Math.expm1(-2)
function near(actual: number, expected: number, tolerance = 1e-12) {
  assert(Math.abs(actual - expected) <= tolerance, actual + ' != ' + expected)
}

test('optical settings share a bounded light-path budget across all lights and atomic edits', () => {
  const settings = {
    format: volumeFormat,
    steps: 512,
    shadowSteps: 4,
    pointShadowSteps: 4,
    emissionSteps: 4,
    pointPosition: [-1, 2, 3],
    pointIntensity: [0.5, 2, 1],
    pointRadius: 0.3,
  } as const
  const p = resolveVolume(settings)
  assert.deepEqual(resolveVolume(JSON.parse(JSON.stringify(p))), p)
  assert(Object.isFrozen(p.pointIntensity) && Object.isFrozen(p.pointPosition))
  assert.equal(volumeSampleBudget(), 48)
  assert.equal(volumeSampleBudget(p), 512 * 33)
  assert.equal(volumeSampleBudget({ steps: 512, shadowSteps: 32 }), 512 * 33)
  const result = evaluateVolume(ray, box, p, slab)
  assert.equal(result.samples, volumeSampleBudget(p))
  for (const patch of [
    { emissionSteps: 5 },
    { pointShadowSteps: 5 },
    { shadowSteps: 5 },
    { pointShadowSteps: -1 },
    { pointShadowSteps: 1.5 },
    { emissionSteps: -1 },
    { pointIntensity: [-1, 1, 0] },
    { pointPosition: [NaN, 0, 0] },
    { pointRadius: 0 },
  ] as const) {
    const invalid = { ...settings, ...patch }
    assert.throws(() => volumeSampleBudget(invalid), /INVALID_VOLUME/)
  }
  const layer = createVolumeLayer({ ...box, sample: () => vec4(1, 0, 0, 0) }, { definition: p })
  try {
    const previous = layer.definition
    assert.throws(() => layer.set({ steps: 10, pointShadowSteps: 5 }), /INVALID_VOLUME at \/pointShadowSteps/)
    assert.equal(layer.definition, previous)
    layer.set({ steps: 7, pointShadowSteps: 2, emissionSteps: 0 })
    assert.equal(volumeSampleBudget(layer.definition), 49)
  } finally {
    layer.dispose()
  }
})

test('finite point shadow rays stop at the emitter or box exit and the centre is nonsingular', () => {
  for (const d of [0, 0.05, 0.4, 1, 2]) {
    const p: VolumeSettings = {
      ...dark,
      pointIntensity: [4 * Math.PI, 0, 0],
      pointPosition: [d, 0, 0],
      pointRadius: 0.1,
      pointShadowSteps: 8,
      anisotropy: d === 0 ? 0.95 : 0,
    }
    const { rgba, samples } = evaluateVolume(ray, box, p, slab)
    near(rgba[0], (alpha * Math.exp(-Math.min(1, d))) / Math.max(d, 0.1) ** 2)
    near(rgba[1], 0)
    near(rgba[3], alpha)
    assert.equal(samples, d === 0 ? 1 : 9)
    const clear = evaluateVolume(ray, box, { ...p, pointShadowSteps: 0 }, slab)
    near(clear.rgba[0], alpha / Math.max(d, 0.1) ** 2)
    assert.equal(clear.samples, 1)
  }
})

test('heterogeneous shadowing ignores density beyond the light and suppresses solid cells', () => {
  const p: VolumeSettings = {
    ...dark,
    pointIntensity: [Math.PI, 0, 0],
    pointPosition: [0.5, 0, 0],
    pointShadowSteps: 4,
  }
  const lit = evaluateVolume(ray, box, p, ([x]) => (x > 0.75 ? [100, 0, 0, 0] : [1, 0, 0, 0]))
  const darkened = evaluateVolume(ray, box, p, ([x]) => (x > 0.625 ? [7, 0, 0, 0] : [1, 0, 0, 0]))
  const masked = evaluateVolume(ray, box, p, ([x]) => (x > 0.625 ? [7, 0, 0, 1] : [1, 0, 0, 0]))
  near(lit.rgba[0], alpha * Math.exp(-0.5))
  near(darkened.rgba[0], alpha * Math.exp(-2))
  near(masked.rgba[0], alpha * Math.exp(-0.25))
})

test('off-ray fire illuminates smoke once and the six weights preserve a uniform field', () => {
  const local: VolumeSettings = { ...dark, emissionSteps: 4, hot: [3, 1, 0], flame: [0, 0, 0] }
  const glow = evaluateVolume(ray, box, local, ([u]) => (u > 0.5 ? [0, 1, 2, 0] : [1, 0, 0, 0]))
  near(glow.rgba[0], alpha)
  near(glow.rgba[1], alpha / 3)
  near(glow.rgba[3], alpha)
  assert.equal(glow.samples, 25)
  const off = evaluateVolume(ray, box, { ...local, emissionSteps: 0 }, ([u]) =>
    u > 0.5 ? [0, 1, 2, 0] : [1, 0, 0, 0],
  )
  near(off.rgba[0], 0)
  near(off.rgba[3], alpha)
  for (const anisotropy of [-0.95, 0, 0.95]) {
    const p: VolumeSettings = { ...dark, emission: [1, 0, 0], emissionSteps: 5, anisotropy }
    const uniform = evaluateVolume(ray, box, p, slab)
    near(uniform.rgba[0], alpha * (1 - Math.expm1(-1)))
  }
})

test('ray clipping, absorption and empty cells cannot overrun the sample budget', () => {
  const p: VolumeSettings = {
    steps: 48,
    shadowSteps: 4,
    pointShadowSteps: 4,
    emissionSteps: 4,
    pointIntensity: [1, 1, 1],
  }
  const miss = evaluateVolume({ ...ray, far: 1 }, box, p, slab)
  assert.deepEqual(miss, { rgba: [0, 0, 0, 0], samples: 0 })
  const inside = evaluateVolume({ ...ray, near: 1.5, far: 2.25 }, box, { ...dark, steps: 8 }, slab)
  near(inside.rgba[3], -Math.expm1(-0.75))
  const vacuum = evaluateVolume(ray, box, p, () => [0, 0, 0, 0])
  assert.equal(vacuum.samples, p.steps)
  const opaque = evaluateVolume(ray, box, { ...p, extinction: 1e4 }, slab)
  assert(opaque.samples <= 33)
  near(opaque.rgba[3], 1)
  assert.throws(() => evaluateVolume({ ...ray, direction: [0, 0, 0] }, box, p, slab), /ray/)
  assert.throws(() => evaluateVolume(ray, box, p, () => [0, 0, NaN, 0]), /finite/)
})

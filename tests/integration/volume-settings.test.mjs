import assert from 'node:assert/strict'
import test from 'node:test'
import { volumeSchema } from '@threert/authoring'
import { resolveVolume, volumeFormat, volumeSampleBudget } from '@threert/materials/programs'

test('authored volume settings preserve the shared secondary sample limit through material resolution', () => {
  const source = {
    format: volumeFormat,
    steps: 80,
    shadowSteps: 12,
    pointShadowSteps: 8,
    emissionSteps: 2,
    pointRadius: 0.2,
    pointPosition: [0, -4, 2],
    pointIntensity: [2, 1, 0],
  }
  const p = resolveVolume(volumeSchema.parse(source))
  assert.deepEqual(volumeSchema.parse(JSON.parse(JSON.stringify(p))), p)
  assert.equal(volumeSampleBudget(p), 80 * 33)
  for (const patch of [
    { shadowSteps: 13 },
    { pointShadowSteps: 9 },
    { emissionSteps: 3 },
    { emissionSteps: 1.5 },
    { pointRadius: 0 },
    { pointIntensity: [-1, 0, 1] },
    { pointPosition: [0, 0, 1e13] },
  ]) {
    const invalid = { ...source, ...patch }
    assert.equal(volumeSchema.safeParse(invalid).success, false)
    assert.throws(() => resolveVolume(invalid), /INVALID_VOLUME/)
  }
})

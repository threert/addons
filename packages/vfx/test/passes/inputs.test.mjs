import test from 'node:test'
import assert from 'node:assert/strict'
import { float, screenUV, vec2, vec3, vec4 } from 'three/tsl'
import { EffectError } from '../../src/error.ts'
import { distortScene } from '../../src/webgpu/passes/index.ts'

test('distortion requires the same typed scene inputs as a MaterialProgram', () => {
  const input = {
    screenUV,
    depth: float(2),
    sceneColor: q => vec4(q, 0, 1),
    sampleSceneDepth: () => float(3),
  }
  const offset = vec2(0.1, 0.2)
  assert.equal(distortScene(input, offset).isNode, true)
  for (const key of Object.keys(input)) {
    assert.throws(
      () => distortScene({ ...input, [key]: undefined }, offset),
      error => error instanceof EffectError && error.pointer === '/distortion/' + key,
    )
  }
  for (const bad of [4, vec3(1), null])
    assert.throws(
      () => distortScene(input, bad),
      error => error instanceof EffectError && error.pointer === '/distortion/offset',
    )
})

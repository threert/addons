import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three/webgpu'
import { float } from 'three/tsl'
import { planTransparency, createScenePipeline } from '@threert/vfx/webgpu/runtime'
import { blendStates } from '@threert/vfx/webgpu'
import { materialRenderState } from '@threert/vfx'
import { claimMaterial, linkedMaterialId, linkedMaterialDomain } from '../../src/webgpu/material-view.ts'
import { transparencyQueue } from '../../src/webgpu/passes/transparency-views.ts'

test('the weighted cost includes both sums and the independent depth buffer', () => {
  const sorted = planTransparency(3840, 2160)
  assert.equal(sorted.mode, 'sorted')
  assert.equal(sorted.bytes, 0)
  assert.equal(sorted.fullscreenDraws, 0)
  for (const [w, h] of [
    [1, 1],
    [1920, 1080],
    [3840, 2160],
  ]) {
    const exact = w * h * 14
    const plan = planTransparency(w, h, { mode: 'weighted', maxBytes: exact, depthScale: 4 })
    assert(Object.isFrozen(plan))
    assert.equal(plan.requiredBytes, exact)
    assert.equal(plan.bytes, exact)
    assert.equal(plan.fullscreenDraws, 2)
    assert.equal(plan.mode, 'weighted')
    assert.equal(plan.depthScale, 4)
    const fallback = planTransparency(w, h, { mode: 'weighted', maxBytes: exact - 1 })
    assert.equal(fallback.mode, 'sorted')
    assert.equal(fallback.requested, 'weighted')
    assert.equal(fallback.reason, 'budget')
    assert.equal(fallback.bytes + fallback.fullscreenDraws, 0)
    assert.equal(fallback.requiredBytes, exact)
    assert.throws(
      () => planTransparency(w, h, { mode: 'weighted', maxBytes: exact - 1, fallback: 'error' }),
      { pointer: '/scenePipeline/transparency/maxBytes' },
    )
  }
})

test('invalid budgets, modes and callback contracts fail before GPU work', () => {
  for (const [field, invalid] of Object.entries({
    mode: ['alpha', false, null],
    fallback: ['weighted', null],
    maxBytes: [-1, 1.5, Infinity, '12', Number.MAX_SAFE_INTEGER + 1],
    depthScale: [-1, 0, NaN, 1e-42, 1e41],
    mystery: [undefined],
  }))
    for (const value of invalid) {
      const settings = { [field]: value }
      const check = { pointer: '/scenePipeline/transparency/' + field }
      assert.throws(() => planTransparency(1, 1, settings), check)
      assert.throws(() => createScenePipeline(null, { transparency: settings }), check)
    }
  for (const [w, h, leaf] of [
    [0, 3, '/width'],
    [1, NaN, '/height'],
    [1, 0.5, '/height'],
    [Number.MAX_SAFE_INTEGER, 1, ''],
  ])
    assert.throws(() => planTransparency(w, h, { mode: 'weighted' }), {
      pointer: '/scenePipeline/transparency' + leaf,
    })
  for (const opaquePass of [null, true, {}, () => true])
    assert.throws(() => createScenePipeline(null, { opaquePass }), { pointer: '/scenePipeline/opaquePass' })
})

test('only depth-tested source-over materials enter the gather queue', () => {
  const glass = new T.MeshPhysicalNodeMaterial({ transparent: true })
  assert.equal(transparencyQueue(glass), 'straight')
  glass.transmissionNode = float(1)
  assert.equal(transparencyQueue(glass), 'base')
  glass.transmissionNode = null
  glass.transmission = 0.5
  assert.equal(transparencyQueue(glass), 'base')
  const material = new T.MeshBasicMaterial({ transparent: true, premultipliedAlpha: true })
  assert.equal(transparencyQueue(material), 'premultiplied')
  material.depthTest = false
  assert.equal(transparencyQueue(material), 'overlay')
  material.depthTest = true
  material.blending = T.AdditiveBlending
  assert.equal(transparencyQueue(material), 'overlay')
  material.colorWrite = false
  assert.equal(transparencyQueue(material), 'base')
  const node = new T.NodeMaterial()
  for (const [name, expected] of [
    ['straight', 'straight'],
    ['premultiplied', 'premultiplied'],
    ['additive', 'overlay'],
  ]) {
    const render = materialRenderState({ blend: blendStates[name], coverage: 'alpha', depthWrite: false })
    claimMaterial(node, { id: 'alpha', domain: 'surface', render })
    assert.equal(transparencyQueue(node), expected)
    node.dispose()
    claimMaterial(node, { id: 'lens', domain: 'distortion', render })
    assert.equal(linkedMaterialId(node), 'lens')
    assert.equal(linkedMaterialDomain(node), 'distortion')
    assert.equal(transparencyQueue(node), 'base')
    node.dispose()
    assert.equal(linkedMaterialId(node), undefined)
    assert.equal(linkedMaterialDomain(node), undefined)
  }
  material.dispose()
  glass.dispose()
})

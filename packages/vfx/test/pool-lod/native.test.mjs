import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three/webgpu'
import { EffectError } from '../../src/error.ts'
import { poolOrderCost } from '../../src/sorting/pool.ts'
import { projectedView } from '../../src/webgpu/sorting/pool-view.ts'
const at = pointer => error => error instanceof EffectError && error.pointer === pointer

test('native mesh policies reserve a remap even when no sort is requested', () => {
  const lod = { by: 'projectedSize', radius: 0.5, index: 2, thresholds: [0.5, 0.25] }
  const attr = { by: 'attribute', attribute: 'pick', index: 0, count: 2 }
  const cost = selection => poolOrderCost(129, { indexed: true, selection })
  for (const selection of [attr, lod]) {
    const ordered = cost(selection)
    assert.deepEqual(ordered.buffers, [20, 96, 516, 48])
    assert.equal(ordered.workgroups, 7)
    assert.equal(ordered.dispatches, 3)
    const sorted = poolOrderCost(129, { indexed: true, sort: { by: 'depth' }, selection })
    assert.deepEqual(sorted.buffers, [20, 96, 516, 2048, 264])
    const capped = poolOrderCost(129, { indexed: true, sort: { by: 'depth' }, radius: 0, selection })
    assert.equal(capped.deviceBytes, sorted.deviceBytes + 96)
    assert.equal(capped.uploadedBytes, 192)
    assert.throws(() => poolOrderCost(129, { indexed: false, selection }), at('/poolOrder/indexed'))
  }
  for (const [rule, suffix] of [
    [null, ''],
    [{ ...attr, index: 2 }, '/index'],
    [{ ...lod, index: -1 }, '/index'],
    [{ ...attr, count: 65 }, '/count'],
    [{ ...attr, count: 1 }, '/count'],
    [{ ...lod, index: 0.5 }, '/index'],
    [{ ...attr, attribute: '!' }, '/attribute'],
    [{ ...lod, radius: 1e50 }, '/radius'],
    [{ ...lod, thresholds: [0.5, 0.5] }, '/thresholds/1'],
  ]) {
    assert.throws(() => cost(rule), at('/poolOrder/selection' + suffix))
  }
})

test('orthographic, perspective and invalid projections are classified before submission', () => {
  const ortho = new T.OrthographicCamera(-3, 3, 1, -1)
  ortho.zoom = 2
  ortho.updateProjectionMatrix()
  assert.equal(projectedView(ortho).scale, 2)
  assert.equal(projectedView(ortho).perspective, false)
  const camera = new T.PerspectiveCamera(90, 1, 0.1, 100)
  assert.equal(projectedView(camera).scale, 1)
  assert.equal(projectedView(camera).perspective, true)
  for (const c of [undefined, new T.PerspectiveCamera(), ortho]) {
    if (c) c.projectionMatrix.multiplyScalar(0)
    assert.throws(() => projectedView(c), at('/frame/sortCamera'))
  }
})

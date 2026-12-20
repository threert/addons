import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three/webgpu'
import { captureMaterialBudget, materialShaderBudgetKeys } from '../../src/index.ts'
import { shaderMeasurements } from '../../src/webgpu/analysis/measure.ts'
import { claimMaterial } from '../../src/webgpu/material-view.ts'
import { program } from '../bindings/fixture.ts'

const vertex = {
  stage: 'vertex',
  code: '@binding(0) var<storage, read> values:array<vec4f>; textureLoad(a,xy,0);',
}
const fragment = {
  stage: 'fragment',
  code: '@binding(1) var b: texture_2d<f32>; @binding(2) var s:sampler; textureSample(b,s,uv);',
}
const description = {
  width: 64,
  height: 64,
  samples: 1,
  kind: 'target',
  colorFormats: ['rgba8unorm'],
  depthStencilFormat: null,
}

function measure(input) {
  const cost = shaderMeasurements(
    undefined,
    captureMaterialBudget(input),
    new Map([['First', { lobeCount: 3 }]]),
  )
  const first = claimMaterial(new T.MeshBasicNodeMaterial(), program('First').spec)
  const second = claimMaterial(new T.MeshBasicNodeMaterial(), program('Second').spec)
  const unknown = new T.MeshBasicNodeMaterial()
  first.name = 'Second'
  unknown.name = 'First'
  const draw = { material: first, object: new T.Object3D(), handle: {}, vertex, fragment }
  const twin = { ...draw, object: new T.Object3D() }
  const alternate = { ...draw, material: second }
  const other = { ...draw, material: unknown }
  try {
    cost.add({ compiled: [draw, twin, alternate, other], description }, 0)
    cost.add({ compiled: [draw, { ...draw, handle: {}, fragment: { ...fragment } }], description }, 0)
    return cost.finish()
  } finally {
    first.dispose()
    second.dispose()
    unknown.dispose()
  }
}

test('material budget counts shared pipeline handles per material and stage identity per target union', () => {
  const report = measure()
  const [a, b, unlinked] = report.materials
  assert.equal(report.pipelines, 2)
  assert.equal(report.modules, 3)
  assert.deepEqual([a.material, b.material, unlinked.material], ['First', 'Second', null])
  assert.deepEqual(a.targetIndices, [0, 1])
  assert.deepEqual(a.pipelineIndices, [0, 1])
  assert.deepEqual(b.pipelineIndices, [0])
  assert.equal(a.lobes, 3)
  assert.equal(b.lobes, 0)
  assert.equal(unlinked.lobes, 0)
  assert.equal(a.draws, 4)
  assert.equal(a.drawsPerTarget, 2)
  assert.equal(a.transparentDraws, 4)
  assert.equal(a.pipelinesPerTarget, 2)
  assert.equal(a.pipelines, 2)
  assert.equal(a.modules, 3)
  assert.equal(b.modules, 2)
  assert.equal(unlinked.transparentDraws, 0)
  assert.equal(a.wgslBytes, Buffer.byteLength(vertex.code + fragment.code + fragment.code))
  assert.ok(Object.isFrozen(a.pipelineIndices))
  assert.deepEqual(report, JSON.parse(JSON.stringify(report)))
})

test('all counters enforce both per-material ceilings before accepting a report', () => {
  const report = measure()
  const first = report.materials[0]
  for (const key of materialShaderBudgetKeys) {
    const n = first[key]
    assert(n > 0, key)
    const pass = { [key]: n }
    assert.deepEqual(measure({ each: pass, materials: { First: pass } }), report)
    assert.throws(() => measure({ each: pass, materials: { First: { [key]: n - 1 } } }), {
      pointer: '/materialBudget/materials/First/' + key,
    })
    assert.throws(() => measure({ each: { [key]: n - 1 }, materials: { First: pass } }), {
      pointer: '/materialBudget/each/' + key,
    })
  }
})

test('limits are captured, unknown or missing ids, invalid shapes and incomplete prewarms are rejected', () => {
  const input = { each: { modules: 4 }, materials: { First: { pipelines: 3 } } }
  const captured = captureMaterialBudget(input)
  input.each.modules = 0
  input.materials.First.pipelines = 0
  assert.equal(captured.each.modules, 4)
  assert.equal(captured.materials.First.pipelines, 3)
  assert.ok(Object.isFrozen(captured.materials.First))
  assert.throws(() => measure({ materials: { Ignored: { draws: 1 } } }), {
    pointer: '/materialBudget/materials/Ignored',
  })
  for (const [bad, path] of [
    [[], ''],
    [null, ''],
    [new Date(), ''],
    [{ 'bad/name': 1 }, '/bad~1name'],
    [{ each: null }, '/each'],
    [{ materials: 1 }, '/materials'],
    [{ materials: { constructor: {} } }, '/materials/constructor'],
    [{ materials: { 'a/b': {} } }, '/materials/a~1b'],
    [{ materials: { Bad: undefined } }, '/materials/Bad'],
    [{ materials: { Bad: { misspelt: 1 } } }, '/materials/Bad/misspelt'],
    ...[-1, NaN, 0.3, Number.MAX_SAFE_INTEGER + 1, '1'].map(draws => [{ each: { draws } }, '/each/draws']),
  ])
    assert.throws(() => captureMaterialBudget(bad), { pointer: '/materialBudget' + path })
  const cost = shaderMeasurements(undefined, captured)
  assert.throws(() => cost.add(null, 0), { pointer: '/materialBudget' })
  assert.throws(() => cost.add({ compiled: [], description }, 1), { pointer: '/prewarm/targets/0' })
})

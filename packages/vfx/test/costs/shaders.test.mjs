import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three/webgpu'
import { estimateShaderWorkload, explainError, shaderBudgetKeys } from '../../src/index.ts'
import { claimMaterial, linkedMaterialId } from '../../src/webgpu/material-view.ts'
import { captureShaderBudget, inspectWgsl } from '../../src/webgpu/analysis/index.ts'
import { shaderMeasurements } from '../../src/webgpu/analysis/measure.ts'
import { program } from '../bindings/fixture.ts'

const vertex = {
  stage: 'vertex',
  code: `
  @group(0) @binding(0) var<storage, read> rows:array<vec4f>;
  @group(0) @binding(1) var image:texture_2d<f32>;
  @vertex fn main()->@builtin(position) vec4f{
    return rows[0]+textureLoad(image,vec2i(0),0);
  }`,
}
const fragment = {
  stage: 'fragment',
  code: `
  // Texture map · sampling /* textureGather(
  @binding(0) @group(1) var source : texture_2d<f32>;
  @binding(1) @group(1) var filtering:sampler;
  @binding(2) @group(1) var<uniform> threshold:f32;
  /* @binding(900) /* discard; loop {} */ if (false) { textureLoad(); } */
  @fragment fn main()->@location(0) vec4f{
    var t=textureSample /* uv */ (source,filtering,vec2f(0));
    t+=textureGather(0,source,filtering,vec2f(0));
    let delta = fwidthFine(t.a);
    for(var i=0;i<4;i++){ t+=textureSampleLevel(source,filtering,vec2f(1),0); }
    if(delta<threshold){discard;}
    return t;
  }`,
}

test('WGSL counters keep source UTF-8 bytes, exclude nested comments and count static read sites', () => {
  const stats = inspectWgsl(fragment.stage, fragment.code)
  assert.deepEqual(stats, {
    stage: 'fragment',
    bytes: Buffer.byteLength(fragment.code),
    bindings: 3,
    textures: 1,
    samplers: 1,
    uniforms: 1,
    storageBuffers: 0,
    textureSamples: 2,
    textureLoads: 0,
    textureGathers: 1,
    textureReads: 3,
    derivatives: 1,
    discards: 1,
    loops: 1,
    branches: 1,
  })
  assert.equal(inspectWgsl(vertex.stage, vertex.code).storageBuffers, 1)
  assert.equal(inspectWgsl('fragment', '@group(0) @binding(1) var texα : texture_2d<f32>;').textures, 1)
  assert.equal(
    inspectWgsl('vertex', 'had_textureLoad(x); texture/**/Load(x); // textureSample(x)').textureReads,
    0,
  )
  assert.throws(() => inspectWgsl('compute', vertex.code), { pointer: '/wgsl/stage' })
  assert.throws(() => inspectWgsl('fragment', '/* closed? /* nested */'), { pointer: '/wgsl' })
})

function measure(budget) {
  const capture = shaderMeasurements(captureShaderBudget(budget))
  const description = {
    width: 20,
    height: 10,
    samples: 4,
    kind: 'target',
    colorFormats: ['rgba8unorm'],
    depthStencilFormat: null,
  }
  const material = claimMaterial(new T.MeshBasicNodeMaterial(), program().spec)
  const other = new T.MeshBasicNodeMaterial()
  const object = new T.Mesh(new T.PlaneGeometry(), material)
  object.name = 'Bright'
  object.userData.vfx = { material: 'Probe', effect: 'Effect', layer: 'unit', output: 'main' }
  const first = { vertex, fragment, material, object, handle: {} }
  const second = { ...first, handle: {}, material: other }
  try {
    capture.add({ compiled: [first, second], description }, 1)
    capture.add({ compiled: [first], description }, 1)
    const report = capture.finish()
    assert.ok(!Object.isFrozen(material) && !Object.isFrozen(object))
    return report
  } finally {
    material.dispose()
    other.dispose()
    object.geometry.dispose()
    assert.equal(linkedMaterialId(material), undefined)
  }
}

test('native stage identity is unioned across targets and pipeline links retain material ownership', () => {
  const report = measure()
  assert.equal(report.modules, 2)
  assert.equal(report.pipelines, 2)
  assert.equal(report.wgslBytes, Buffer.byteLength(vertex.code + fragment.code))
  assert.equal(report.targets[1].pipelines, 1)
  assert.deepEqual(report.targets[0].draws[0].source, { effect: 'Effect', layer: 'unit', output: 'main' })
  assert.equal(report.targets[0].draws[1].source, undefined)
  assert.equal(report.targets[0].draws[1].material, undefined)
  assert.deepEqual(report, JSON.parse(JSON.stringify(report)))
  assert.ok(Object.isFrozen(report.targets[1].draws[0].source))
  assert.ok(!JSON.stringify(report).includes('var source'))
})

test('all measured limits reject excess, capture values, validate types and require inspectable stages', () => {
  const report = measure()
  for (const key of shaderBudgetKeys) {
    const count = report[key]
    assert(count > 0, key)
    const input = { [key]: count },
      budget = captureShaderBudget(input)
    input[key] = 0
    assert.deepEqual(measure(budget), report)
    for (const value of [count - 1, -1, 0.2, NaN, null, '1', Number.MAX_SAFE_INTEGER + 1])
      assert.throws(() => measure({ [key]: value }), { pointer: '/shaderBudget/' + key })
  }
  assert.throws(() => captureShaderBudget({ 'bad/name': 3 }), { pointer: '/shaderBudget/bad~1name' })
  const unknown = shaderMeasurements(captureShaderBudget({ modules: 10 }))
  assert.throws(() => unknown.add(null, 0), { pointer: '/shaderBudget' })
  assert.throws(() => unknown.add({ compiled: [], description: {} }, 1), { pointer: '/prewarm/targets/0' })
})

test('workload totals respect overlap, transparent vs opaque draws, MSAA and checked integer arithmetic', () => {
  const report = measure()
  const loads = [
    { vertices: 4, instances: 3, coveredPixels: 200 },
    { vertices: 3, coveredPixels: 100 },
  ]
  const result = estimateShaderWorkload(report, 0, loads)
  assert.equal(result.vertices, 15)
  assert.equal(result.vertexReads, 15)
  assert.equal(result.fragmentReads, 2100)
  assert.equal(result.coveredPixels, 700)
  assert.equal(result.transparentPixels, 600)
  assert.equal(result.transparentLayers, 3)
  assert.equal(result.coverageSamples, 2800)
  assert.deepEqual(result, JSON.parse(JSON.stringify(result)))
  assert.ok(!Object.isFrozen(loads[0]) && Object.isFrozen(result.draws[0]))
  for (const key of [
    'vertices',
    'coveredPixels',
    'coverageSamples',
    'transparentPixels',
    'vertexReads',
    'fragmentReads',
  ]) {
    assert.throws(() => estimateShaderWorkload(report, 0, loads, { [key]: result[key] - 1 }), {
      pointer: '/workloadBudget/' + key,
    })
    assert.deepEqual(estimateShaderWorkload(report, 0, loads, { [key]: result[key] }), result)
  }
  assert.throws(() => estimateShaderWorkload(report, 5, loads), { pointer: '/workload/target' })
  assert.throws(() => estimateShaderWorkload(report, 1, loads), { pointer: '/workload/draws' })
  for (const key of ['instances', 'coveredPixels', 'vertices', 'unknown'])
    assert.throws(() => estimateShaderWorkload(report, 1, [{ ...loads[0], [key]: -1 }]), {
      pointer: '/workload/draws/0/' + key,
    })
  assert.throws(
    () => estimateShaderWorkload(report, 1, [{ ...loads[0], instances: Number.MAX_SAFE_INTEGER }]),
    { pointer: '/workload/draws/0' },
  )
  const incomplete = structuredClone(report)
  incomplete.targets[0].uncompiled = 1
  assert.throws(() => estimateShaderWorkload(incomplete, 0, loads), { pointer: '/workload/target' })
  assert.throws(
    () => estimateShaderWorkload(report, 0, loads, { vertexReads: 0 }),
    error => explainError(error).code === 'variant-limit',
  )
  assert.throws(
    () => measure({ modules: 1 }),
    error => explainError(error).code === 'variant-limit' && error.message.includes('Probe'),
  )
})

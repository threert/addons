import test from 'node:test'
import assert from 'node:assert/strict'
import { compileEffect, EffectError, explainEffect, explainError, runPlayback } from '../../src/index.ts'
import { definition, resources } from '../simulation/fixture.mjs'
import { spec } from '../spec.ts'

function fails(fn, pointer) {
  assert.throws(fn, e => e instanceof EffectError && e.pointer === pointer)
}
const roundtrip = v => JSON.parse(JSON.stringify(v))

test('diagnostic errors preserve escaped pointers, aggregate causes and a concrete next step', () => {
  const pointer = '/layers/a~0b~1c/settings/outputs/glow/material'
  const error = explainError(
    new AggregateError([new EffectError(pointer, 'missing program'), new Error('cleanup')], 'failed'),
  )
  assert.equal(error.code, 'multiple-failures')
  assert.deepEqual(roundtrip(error), error)
  const [first, last] = error.causes
  assert.equal(first.code, 'material-link')
  assert.equal(first.pointer, pointer)
  assert.equal(first.layer, 'a~b/c')
  assert.equal(first.output, 'glow')
  assert.equal(first.message, 'missing program')
  assert.match(first.fix, /material/)
  assert.equal(last.message, 'cleanup')
  const loop = new AggregateError([], 'roundtrip')
  loop.errors.push(loop)
  assert.equal(explainError(loop).causes[0].message, 'roundtrip')
  assert.equal(explainError(new EffectError('/variantBudget/shaders', 'exceeded')).code, 'variant-limit')
})

test('offline report explains each output, stage, material, fallback and qualified part', () => {
  const ink = spec('Ink', ['gain'])
  const mesh = {
    ...spec('Patch'),
    requirements: { ...ink.requirements, sceneDepth: true, attributes: ['position', 'normal'] },
    render: { ...ink.render, colorWrite: false, depthTest: 'never' },
  }
  const child = definition()
  const settings = child.layers.spark.settings
  settings.output.bindings = { gain: 0.7 }
  settings.outputs = {
    silhouette: {
      shape: { kind: 'mesh', mesh: 'Quad' },
      material: 'Patch',
      visible: false,
      scale: 0,
      gain: 0,
      opacity: [
        [0, 0],
        [1, 0],
      ],
    },
  }
  const root = compileEffect(
    { id: 'Parent', parts: { copy: { effect: child.id } } },
    {
      effects: new Map([[child.id, child]]),
      materials: new Map([
        ['Ink', ink],
        ['Patch', mesh],
      ]),
      meshes: new Set(['Quad']),
    },
  )
  const report = explainEffect(root, {
    maxPlays: 2,
    views: 2,
    mode: 'compute',
    capabilities: { webgpu: false },
    attributes: { Quad: ['position'] },
    vertices: { 'copy/spark/silhouette': 6 },
    sceneDepth: false,
  })
  assert.deepEqual(report, roundtrip(report))
  assert.equal(report.ok, false)
  assert.equal(report.variants.materials, 2)
  const plan = report.effects[1]
  assert.equal(plan.path, 'copy/')
  const layer = plan.layers[0]
  assert.equal(layer.outputs.length, 2)
  assert.equal(layer.motionByTrack.launch.path, 'cpu')
  assert.equal(layer.outputs[0].execution.cost.capacity, 2)
  assert.equal(layer.outputs[1].execution.cost.vertices, 6)
  assert.equal(layer.outputs[1].execution.path, 'cpu')
  assert.equal(layer.outputs[1].pointer, '/layers/spark/settings/outputs/silhouette')
  assert.equal(plan.bindings[0].input, 'gain')
  for (const code of [
    'host-work',
    'hidden-output',
    'geometry-link',
    'material-link',
    'no-color-write',
    'depth-never',
    'zero-gain',
    'zero-size',
    'zero-opacity',
  ]) {
    assert(
      report.issues.some(i => i.code === code && i.layer === 'spark' && i.effect === 'Sim' && i.fix),
      code,
    )
  }
  assert.equal(explainEffect(root).ok, true)
  fails(() => explainEffect(root, { variantBudget: { shaders: 0 } }), '/variantBudget/shaders')
  fails(() => explainEffect(root, { vertices: { 'missing/part': 5 } }), '/execution/vertices/missing~1part')
  fails(() => explainEffect(root, { views: 0 }), '/execution/views')
  fails(() => explainEffect(root, { capabilities: { maximum: 2 } }), '/execution/capabilities/maximum')
  fails(
    () => explainEffect(root, { attributes: { Quad: ['normal', 'normal'] } }),
    '/execution/attributes/Quad/1',
  )
  fails(() => explainEffect(root, { other: true }), '/execution/other')
})

test('zero launch size, alpha and size curves give distinct fixes while nonzero cubic interiors stay valid', () => {
  const d = definition(),
    settings = d.layers.spark.settings
  settings.startSize = { x: 0, y: [0, 0], z: 0 }
  settings.startColor = { from: [1, 1, 1, 0], to: [0.5, 0.5, 0.5, 0] }
  settings.output.size = [
    [0, 0],
    [1, 0],
  ]
  settings.output.opacity = [
    [0, 0, 0, 1],
    [1, 0, -1, 0],
  ]
  const report = explainEffect(compileEffect(d, resources))
  assert.deepEqual(
    report.issues.filter(i => i.code.startsWith('zero-')).map(i => i.pointer),
    [
      '/layers/spark/settings/startSize',
      '/layers/spark/settings/startColor',
      '/layers/spark/settings/output/size',
    ],
  )
})

test('pool profiles validate capabilities and leave offline stage signatures inspectable', () => {
  const doc = definition()
  doc.layers.spark.simulation.stages = {
    resources: { heat: { kind: 'grid', size: [2, 3], format: 'f32' } },
    sequence: [
      { id: 'start', kernel: 'fill', iterate: 'heat', writes: ['heat'] },
      { id: 'blur', kernel: 'diffuse', iterate: 'heat', reads: ['heat'], writes: ['heat'], iterations: 2 },
    ],
  }
  const p = compileEffect(doc, resources)
  const offline = explainEffect(p)
  assert(offline.issues.some(i => i.code === 'stage-link'))
  const layer = offline.effects[0].layers[0]
  assert.equal(layer.stageOwner, 'unavailable')
  assert.equal(layer.stages.resources.heat.banks, 2)
  assert.equal(layer.stages.dispatches, 3)
  assert.equal(layer.stages.sequence[1].signature.iterate, 'grid2d')
  const rejected = explainEffect(p, { pool: { mode: 'auto' } })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.effects[0].layers[0].stages.dispatches, 3)
  assert(rejected.issues.some(i => i.code === 'stage-link' && i.severity === 'error'))
  const linked = explainEffect(p, {
    pool: { mode: 'required' },
    maxPlays: 2,
    capabilities: {
      compute: true,
      maxBindingsPerBindGroup: 16,
      maxComputeWorkgroupStorageSize: 4096,
      maxBindGroups: 4,
      maxDynamicUniformBuffersPerPipelineLayout: 8,
      maxUniformBuffersPerShaderStage: 12,
      maxUniformBufferBindingSize: 65536,
    },
  })
  assert.equal(linked.effects[0].layers[0].stageOwner, 'pool')
  assert.equal(linked.effects[0].layers[0].pool.slots, 2)
  assert.equal(linked.variants.groups[0].output, 'pool')
  assert.deepEqual(linked, roundtrip(linked))
  const preflight = explainEffect(p, {
    pool: { mode: 'required' },
    capabilities: { compute: true, maxInterStageShaderVariables: 4 },
  })
  assert.equal(preflight.ok, false)
  assert(
    preflight.issues.some(
      i => i.code === 'device-limit' && i.message.includes('maxInterStageShaderVariables'),
    ),
  )
  for (const key of [
    'maxDynamicUniformBuffersPerPipelineLayout',
    'maxUniformBuffersPerShaderStage',
    'maxUniformBufferBindingSize',
  ]) {
    const limited = explainEffect(p, { pool: { mode: 'auto' }, capabilities: { compute: true, [key]: 0 } })
    assert.equal(limited.ok, false, key)
    assert(
      limited.issues.some(i => i.severity === 'error' && /uniform/.test(i.message)),
      key,
    )
    fails(() => explainEffect(p, { capabilities: { [key]: -1 } }), '/execution/capabilities/' + key)
  }
  fails(() => explainEffect(p, { pool: { mode: 'fake' } }), '/pool/mode')
  fails(() => explainEffect(p, { depthSurfaces: ['depth', 'depth'] }), '/execution/depthSurfaces/1')
  fails(() => runPlayback(p, { frames: [{ dt: 0.02 }] }), '/layers/spark/simulation/stages')
})

test('stream widths, shader resource limits and explicit scene inputs affect compatibility', () => {
  const doc = definition()
  doc.layers.spark.settings.output.shape = { kind: 'mesh', mesh: 'Custom' }
  const ink = spec('Ink')
  ink.requirements.streams = [{ attribute: 'surfaceData', type: 'vec4', stage: 'both' }]
  ink.requirements.sceneColor = true
  const p = compileEffect(doc, { materials: new Map([['Ink', ink]]), meshes: new Set(['Custom']) })
  const report = explainEffect(p, {
    sceneColor: false,
    streams: { Custom: { surfaceData: 'vec2' } },
    capabilities: { maxInterStageShaderVariables: 4 },
  })
  assert(!report.ok)
  assert(report.issues.some(i => i.code === 'geometry-link' && i.pointer === '/requirements/streams/0/type'))
  assert(report.issues.some(i => i.code === 'material-link' && i.pointer === '/requirements/sceneColor'))
  assert(report.issues.some(i => i.code === 'device-limit'))
  const fixed = explainEffect(p, { sceneColor: true, streams: { Custom: { surfaceData: 'vec4' } } })
  assert(fixed.ok)
  const overflow = explainEffect(p, { vertices: { spark: 64 }, capabilities: { maxBufferSize: 512 } })
  assert.equal(overflow.ok, false)
  assert(
    overflow.issues.some(
      i =>
        i.code === 'device-limit' &&
        i.layer === 'spark' &&
        i.output === 'main' &&
        i.pointer === '/requirements/streams' &&
        i.message.includes('maxBufferSize >= 1024, available 512'),
    ),
  )
  const fits = explainEffect(p, {
    vertices: { spark: 64, 'spark/main': 32 },
    capabilities: { maxBufferSize: 512 },
  })
  assert.equal(fits.ok, true)
  const partial = explainEffect(p, { vertices: { spark: 20_000_000 }, capabilities: { compute: true } })
  assert(
    partial.issues.some(i => i.code === 'device-limit' && i.message.includes('maxBufferSize >= 320000000')),
  )
  fails(
    () => explainEffect(p, { streams: { Custom: { surfaceData: 'vec5' } } }),
    '/execution/streams/Custom/surfaceData',
  )
})

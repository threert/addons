import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, EffectError, planEmitter, planExecution } from '../../src/index.ts'
import { meshSelectionOf, poolOrderCost } from '../../src/sorting/pool.ts'
import { createRenderer } from '../../src/webgpu/renderer.ts'
import { group, levels, sceneAssets } from './fixture.ts'

const at = pointer => error => error instanceof EffectError && error.pointer === pointer
const base = '/layers/unit/settings/meshSelection'
const opts = { capabilities: { compute: true }, maxPlays: 2, pool: { mode: 'required' } }
function setup(t) {
  const { assets, dispose } = sceneAssets()
  t.after(dispose)
  return { assets, compile: doc => compileEffect(doc, assets.resources) }
}

test('compiler resolves distinct mesh names and reads the expanded scalar attribute once', t => {
  const { compile } = setup(t)
  for (const type of ['float', 'uint']) {
    const doc = group(false),
      data = doc.data.emitters.unit
    delete data.attributes.pick
    doc.data.modules = { variant: { attributes: { key: { type, init: { particle: 'index' } } } } }
    data.use = [{ module: 'variant', map: { key: 'pick' } }]
    const p = compile(doc)
    for (const scope of [p.data, p.data.emitters.unit]) {
      const reads = scope.accesses.filter(a => a.pointer === base + '/attribute')
      assert.deepEqual(reads, [
        {
          pointer: base + '/attribute',
          phase: 'output',
          kind: 'attribute',
          lifetime: 'particle',
          mode: 'read',
          type,
          name: 'pick',
        },
      ])
    }
  }
  const doc = group(true),
    profile = doc.layers.unit.settings
  profile.meshSelection.outputs = ['low', 'main']
  profile.meshSelection.thresholds = [0.125]
  const checked = compile(doc).layers.unit.settings
  assert.equal(meshSelectionOf(checked, 'medium'), undefined)
  assert.equal(meshSelectionOf(checked, 'low').index, 0)
  assert.equal(meshSelectionOf(checked, 'main').index, 1)
})

test('mesh selection validation reports precise paths, including rounded threshold collisions', t => {
  const { compile } = setup(t)
  const attr = group(false).layers.unit.settings.meshSelection
  const lod = group(true).layers.unit.settings.meshSelection
  for (const [invalid, suffix] of [
    [null, ''],
    [{}, '/by'],
    [{ ...attr, by: 'unknown' }, '/by'],
    [{ ...attr, other: 1 }, '/other'],
    [{ ...attr, thresholds: [] }, '/thresholds'],
    [{ ...attr, attribute: 'missing' }, '/attribute'],
    [{ ...attr, outputs: [] }, '/outputs'],
    [{ ...attr, outputs: ['main'] }, '/outputs'],
    [{ ...attr, outputs: ['main', 'missing'] }, '/outputs/1'],
    [{ ...attr, outputs: ['main', 'main'] }, '/outputs/1'],
    [{ ...lod, attribute: 'pick' }, '/attribute'],
    [{ ...lod, radius: 0 }, '/radius'],
    [{ ...lod, radius: 3.40282348e38 }, '/radius'],
    [{ ...lod, thresholds: [0.2] }, '/thresholds'],
    [{ ...lod, thresholds: [0.1, 0.2] }, '/thresholds/1'],
    [{ ...lod, thresholds: [0.1, 0] }, '/thresholds/1'],
    [{ ...lod, thresholds: [0.1, 1e-44] }, '/thresholds/1'],
    [{ ...lod, thresholds: [0.10000000001, 0.1] }, '/thresholds/1'],
  ]) {
    const doc = group(false)
    doc.layers.unit.settings.meshSelection = invalid
    assert.throws(() => compile(doc), at(base + suffix))
  }
  const doc = group(false)
  doc.data.emitters.unit.attributes.pick = { type: 'vec3', init: [1, 2, 3] }
  assert.throws(() => compile(doc), at(base + '/attribute'))
  doc.layers.unit.settings.output.shape = { kind: 'sprite' }
  assert.throws(() => compile(doc), at(base + '/outputs/0'))
})

test('unsorted mesh selection fits a single uniform binding per view', t => {
  const { compile } = setup(t)
  const doc = group(true)
  const profile = doc.layers.unit.settings
  delete profile.output.sort
  delete profile.outputs.medium.sort
  const capabilities = {
    compute: true,
    maxUniformBuffersPerShaderStage: 1,
    maxUniformBufferBindingSize: 96,
    maxDynamicUniformBuffersPerPipelineLayout: 0,
    maxBindingsPerBindGroup: 6,
  }
  const options = { ...opts, capabilities }
  const p = compile(doc)
  assert.equal(planExecution(p, options).unit.pool.outputWorkgroups, 3)
  profile.output.sort = { by: 'distance' }
  assert.throws(() => planExecution(compile(doc), options), at(base))
})

test('execution plans charge every selected mesh and reject unavailable resident execution', t => {
  const { compile, assets } = setup(t)
  for (const lod of [false, true]) {
    const p = compile(group(lod))
    const plan = planExecution(p, opts).unit.pool
    assert.equal(plan.path, 'pool')
    for (const [index, name] of levels.entries()) {
      const output = plan.outputs[name]
      assert.equal(output.selection.index, index)
      assert.equal(output.uploadedBytes, 96)
      assert.equal(
        output.deviceBytes,
        poolOrderCost(3, { indexed: true, sort: output.sort, selection: output.selection }).deviceBytes,
      )
      assert.equal(output.dispatches, output.sort ? 2 : 1)
    }
    assert.throws(() => createRenderer(assets, [p]), /mesh selection|meshSelection/i)
    assert.throws(
      () => planEmitter(p.layers.unit.settings, { capacity: 3, vertices: 4 }),
      at('/settings/meshSelection'),
    )
    assert.throws(() => planExecution(p), at(base))
    for (const mode of ['required', 'auto']) {
      assert.throws(
        () => planExecution(p, { ...opts, pool: { mode, maxBytes: plan.storageBytes - 1 } }),
        /reservation|budget/,
      )
      assert.throws(
        () =>
          planExecution(p, {
            ...opts,
            pool: { mode },
            capabilities: { compute: true, maxUniformBufferBindingSize: 95 },
          }),
        /bind|uniform/i,
      )
    }
  }
})

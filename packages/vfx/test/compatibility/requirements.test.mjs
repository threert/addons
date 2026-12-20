import test from 'node:test'
import assert from 'node:assert/strict'
import {
  compileEffect,
  compileLibrary,
  materialCompatibility,
  materialOutputs,
  materialRenderState,
  snapshotSpec,
  withMaterialSpecs,
} from '../../src/index.ts'
import { definition } from '../bindings/fixture.ts'
import { definition as beam } from '../spline/fixture.ts'
import { trailDefinition } from '../spline/program.ts'

function spec(requirements = {}) {
  return {
    id: 'Probe',
    family: 'Compatibility',
    variant: 'plain',
    parameters: {},
    ports: [],
    requirements: { outputs: [...materialOutputs], semantics: [], attributes: ['position'], ...requirements },
    render: materialRenderState(),
  }
}

test('program snapshots require explicit render state and distinct output contracts', () => {
  for (const [key, value] of [
    ['queue', 2000],
    ['displacement', 0],
    ['alpha', 'native'],
  ]) {
    assert.throws(() => snapshotSpec({ ...spec(), [key]: value }), { pointer: '/material/' + key })
  }
  for (const key of ['outputs', 'semantics', 'attributes']) {
    const missing = spec()
    delete missing.requirements[key]
    assert.throws(() => snapshotSpec(missing), { pointer: '/material/requirements/' + key })
  }
  for (const [key, value, suffix = ''] of [
    ['outputs', []],
    ['outputs', ['sprite', 'sprite']],
    ['outputs', ['sprite', 'pool'], '/1'],
    ['semantics', ['stripUV', 'stripUV']],
    ['semantics', ['uv'], '/0'],
    ['attributes', ['uv', 'uv']],
  ])
    assert.throws(() => snapshotSpec(spec({ [key]: value })), {
      pointer: '/material/requirements/' + key + suffix,
    })
  const raw = spec()
  delete raw.render
  assert.throws(() => snapshotSpec(raw), { pointer: '/material/render' })
  const source = spec(),
    stored = snapshotSpec(source)
  source.requirements.outputs.length = 0
  assert.deepEqual(stored.requirements.outputs, materialOutputs)
  assert(Object.isFrozen(stored.requirements.outputs))
})

test('each UV domain follows the actual shape while all outputs provide world space and tint', () => {
  const expected = { spriteUV: ['sprite', 'stretched'], meshUV: ['mesh'], stripUV: ['trail', 'ribbon'] }
  const common = ['worldPosition', 'worldNormal', 'eyeDepth', 'viewDirection', 'screenUV', 'tint']
  for (const output of materialOutputs) {
    for (const [uv, valid] of Object.entries(expected)) {
      const source = snapshotSpec(spec({ semantics: [uv, ...common] }))
      const result = materialCompatibility(source, { output })
      assert.equal(result.ok, valid.includes(output), uv + ' on ' + output)
      if (!result.ok)
        assert.deepEqual(
          result.diagnostics.map(d => d.pointer),
          ['/requirements/semantics/0'],
        )
    }
    const generic = spec({ attributes: ['position', 'uv'], semantics: common })
    assert(materialCompatibility(generic, { output }).ok)
    assert.equal(
      materialCompatibility(spec({ attributes: ['normal'] }), { output }).ok,
      output !== 'trail' && output !== 'ribbon',
    )
  }
})

test('offline diagnostics report every mismatch in stable order without changing the inputs', () => {
  const source = snapshotSpec(
    spec({
      outputs: ['mesh'],
      attributes: ['normal', 'tangent'],
      semantics: ['meshUV', 'eyeDepth'],
      sceneDepth: true,
      sceneColor: true,
    }),
  )
  const target = Object.freeze({ output: 'ribbon', attributes: ['position', 'uv'], semantics: ['stripUV'] })
  const report = materialCompatibility(source, target)
  assert(!report.ok)
  assert.deepEqual(
    report.diagnostics.map(d => [d.code, d.pointer]),
    [
      ['output', '/requirements/outputs'],
      ['semantic', '/requirements/semantics/0'],
      ['semantic', '/requirements/semantics/1'],
      ['attribute', '/requirements/attributes/0'],
      ['attribute', '/requirements/attributes/1'],
      ['sceneColor', '/requirements/sceneColor'],
      ['sceneDepth', '/requirements/sceneDepth'],
    ],
  )
  assert(report.diagnostics.every(d => d.message.includes('Probe') && d.message.includes('ribbon')))
  assert.deepEqual(materialCompatibility(source, target), report)
  const depth = spec({ semantics: ['screenUV'], sceneDepth: true })
  assert(!materialCompatibility(depth, { output: 'sprite' }).ok)
  assert.deepEqual(materialCompatibility(depth, { output: 'sprite', sceneDepth: true }), {
    ok: true,
    diagnostics: [],
  })
})

test('each compiled output is checked independently even without bindings or on a child effect', () => {
  const table = withMaterialSpecs({ materials: new Map(), meshes: new Set(['Panel']) }, [
    spec({ semantics: ['spriteUV'] }),
  ])
  const sprite = { shape: { kind: 'sprite' }, material: 'Probe' }
  const panel = { shape: { kind: 'mesh', mesh: 'Panel' }, material: 'Probe' }
  const mixed = definition(1, sprite, { detail: panel })
  assert.throws(() => compileEffect(mixed, table), {
    pointer: '/layers/unit/settings/outputs/detail/material',
    expected: /spriteUV/,
  })
  const parent = { id: 'Parent', parts: { nested: { effect: mixed.id } } }
  assert.throws(() => compileLibrary([parent, mixed], table), {
    pointer: '/effects/Parent/parts/nested/effect/layers/unit/settings/outputs/detail/material',
  })
  const trail = trailDefinition()
  const settings = trail.layers.unit.settings
  delete settings.outputs
  delete settings.output.bindings
  settings.output.material = 'Probe'
  assert.throws(() => compileEffect(trail, table), {
    pointer: '/layers/unit/settings/output/material',
    expected: /spriteUV/,
  })
  const ribbon = beam(undefined, { material: 'Probe' })
  assert.throws(() => compileEffect(ribbon, table), {
    pointer: '/layers/beam/settings/material',
    expected: /spriteUV/,
  })
})

test('strip geometry supplies procedural world normals independently of its raw attributes', () => {
  const source = beam(undefined, { material: 'Probe' })
  const compile = requirements =>
    compileEffect(
      source,
      withMaterialSpecs({ materials: new Map(), meshes: new Set() }, [spec(requirements)]),
    )
  assert.throws(() => compile({ attributes: ['normal'] }), {
    pointer: '/layers/beam/settings/material',
    expected: /normal/,
  })
  assert.throws(() => compile({ outputs: ['trail'] }), {
    pointer: '/layers/beam/settings/material',
    expected: /ribbon/,
  })
  assert.doesNotThrow(() =>
    compile({ attributes: ['position', 'uv'], semantics: ['stripUV', 'worldNormal'] }),
  )
})

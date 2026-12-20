import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  bindingsFor,
  materialCompatibility,
  materialOutputs,
  materialRenderState,
  materialSemantics,
} from '@threert/authoring'
import { bindingSchemaFor, link, report } from '@threert/authoring/link'
import {
  materialCompatibility as runtimeCompatibility,
  snapshotSpec,
  planMaterialVariants,
} from '@threert/vfx'

function variant(requirements) {
  return {
    id: 'Light',
    family: 'Probe',
    variant: 'lit',
    ports: ['level'],
    render: materialRenderState(),
    parameters: {
      level: {
        type: 'float',
        unit: 'ratio',
        min: 0,
        max: 1,
        default: 0.5,
        mode: 'absolute',
        stage: 'fragment',
        animatable: true,
      },
    },
    requirements: { outputs: materialOutputs, attributes: ['position'], semantics: [], ...requirements },
  }
}

test('authoring hints and the CPU linker share diagnostics for every output and semantic', () => {
  for (const output of materialOutputs)
    for (const semantic of materialSemantics) {
      const source = variant({ semantics: [semantic], sceneColor: true, sceneDepth: true })
      const target = { output, attributes: ['position', 'uv'], sceneDepth: true }
      const expected = runtimeCompatibility(snapshotSpec(source), target)
      assert.deepEqual(materialCompatibility(source, target), expected)
      assert(expected.diagnostics.some(d => d.code === 'sceneColor'))
      const structural = materialCompatibility(source, { output, sceneColor: true, sceneDepth: true })
      const hints = () => bindingsFor(source, { output })
      if (structural.ok) assert(hints().safeParse({ level: 0.5 }).success)
      else assert.throws(hints, new RegExp(semantic))
    }
})

test('resident geometry reserves streams independently from particle storage', () => {
  const streams = Array.from({ length: 8 }, (_, i) => ({
    attribute: 'weight' + i,
    type: 'float',
    stage: 'vertex',
  }))
  const spec = snapshotSpec(variant({ outputs: ['mesh'], streams }))
  const limits = {
    maxVertexAttributes: 11,
    maxVertexBuffers: 4,
    maxVertexBufferArrayStride: 32,
    maxInterStageShaderVariables: 7,
    maxBufferSize: 320,
  }
  const target = {
    output: 'mesh',
    inputs: { level: 'float' },
    vertices: 10,
    scaleAttribute: true,
    resident: true,
    limits,
  }
  for (const check of [materialCompatibility, runtimeCompatibility]) {
    assert.equal(check(spec, target).ok, true)
    assert.equal(check(spec, { ...target, resident: false }).ok, false)
    for (const [key, n] of Object.entries(limits)) {
      const result = check(spec, { ...target, limits: { ...limits, [key]: n - 1 } })
      assert.equal(result.diagnostics.length, 1)
      assert.equal(result.diagnostics[0].code, 'limit')
      assert(result.diagnostics[0].message.includes(key))
    }
    const uv = snapshotSpec(
      variant({ outputs: ['mesh'], streams: [{ attribute: 'uv', type: 'vec4', stage: 'vertex' }] }),
    )
    assert(check(uv, { ...target, limits: { maxVertexBufferArrayStride: 16 } }).ok)
    assert(!check(uv, { ...target, limits: { maxVertexBufferArrayStride: 12 } }).ok)
  }
})

test('an explicit unsupported shape fails even for a material without any assigned inputs', () => {
  const source = variant({ outputs: ['mesh'], semantics: ['meshUV'] })
  assert(bindingsFor(source, { output: 'mesh' }).safeParse({}).success)
  for (const output of ['sprite', 'stretched', 'trail', 'ribbon', 'pool']) {
    assert.throws(
      () => bindingsFor(source, { output }),
      error => {
        assert.deepEqual(error.issues[0].path, ['output'])
        assert.match(error.issues[0].message, /Light.*mesh/)
        return true
      },
    )
  }
  for (const output of ['particle', 'strip', 'unknown']) assert.throws(() => bindingsFor(source, { output }))
  assert.throws(() => bindingsFor(variant({ outputs: ['ribbon'], attributes: ['normal'] })), /normal/)
})

test('strip-only programs never expose particle expressions and pools use the sprite contract', () => {
  const strip = variant({ outputs: ['ribbon', 'trail'], semantics: ['stripUV', 'worldNormal'] })
  for (const output of [undefined, 'ribbon', 'trail']) {
    const schema = bindingsFor(strip, { output })
    assert(schema.safeParse({ level: { particle: 'phase' } }).success)
    assert(
      schema.safeParse({
        level: {
          curve: [
            [0, 0],
            [1, 1],
          ],
        },
      }).success,
    )
    assert(
      !schema.safeParse({
        level: {
          curve: [
            [0, 0],
            [1, 1],
          ],
          sample: 'stepStart',
        },
      }).success,
    )
    assert(!schema.safeParse({ level: { particle: 'age' } }).success)
  }
  const mixed = variant({ outputs: ['trail', 'sprite'] })
  const table = { level: { table: 'levels', column: 'amount' } }
  assert(bindingsFor(mixed).safeParse(table).success)
  assert(!bindingsFor(mixed, { output: 'trail' }).safeParse(table).success)
  assert(!bindingsFor(mixed, { output: 'pool' }).safeParse(table).success)
  const sprite = variant({ outputs: ['sprite'], semantics: ['spriteUV'] })
  assert(bindingsFor(sprite, { output: 'pool' }).safeParse({ level: { particle: 'age' } }).success)
})

test('a linked library exposes the exact program contract for offline output selection', () => {
  const file = new URL('../../../examples/foundry/foundry.library.json', import.meta.url)
  const source = JSON.parse(readFileSync(file, 'utf8'))
  const linked = link(source),
    result = report(linked)
  assert.deepEqual(result.variants, planMaterialVariants([...linked.effects.values()]))
  assert(result.variants.shaders > 0 && result.variants.pipelines > 0)
  for (const [id, { spec }] of linked.plans) {
    for (const key of ['variant', 'requirements', 'render'])
      assert.deepEqual(result.materials[id][key], spec[key])
    for (const output of materialOutputs) {
      const check = () => bindingSchemaFor(source, { bindings: id, output })
      if (materialCompatibility(spec, { output, sceneColor: true, sceneDepth: true }).ok)
        assert.doesNotThrow(check)
      else assert.throws(check, error => error.issues[0].path[0] === 'output')
    }
  }
})

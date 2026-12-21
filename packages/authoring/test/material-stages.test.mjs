import test from 'node:test'
import assert from 'node:assert/strict'
import Ajv2020 from 'ajv/dist/2020.js'
import { materialCompositionSchema, materialProgramSchema } from '@threert/authoring'
import { inspectCompositionProgram } from '@threert/materials/authoring'

const validate = new Ajv2020({ strict: true }).compile(
  materialCompositionSchema.toJSONSchema({ io: 'input', target: 'draft-2020-12', reused: 'ref' }),
)
function check(source) {
  assert(validate(source), JSON.stringify(validate.errors?.slice(-3)))
  assert.deepEqual(materialCompositionSchema.parse(source), source)
  const plan = inspectCompositionProgram(source)
  assert.deepEqual(materialProgramSchema.parse(plan.spec), plan.spec)
  return plan
}

function painted() {
  return {
    format: 'threert.material-composition/1',
    model: 'unlit',
    streams: [{ attribute: 'pigment', type: 'vec4', stage: 'vertex' }],
    nodes: {
      tone: { op: 'multiply', a: { stream: 'pigment', channels: 'rgb' }, b: 0.5 },
      under: { scene: 'color' },
      result: { op: 'multiply', a: { node: 'under', channels: 'rgb' }, b: { varying: 'dye' } },
    },
    vertex: {
      varyings: {
        dye: { value: { node: 'tone' }, interpolation: 'linear' },
        coverage: { value: { stream: 'pigment', channels: 'a' } },
      },
    },
    surfaces: { paint: { color: { node: 'result' }, opacity: { varying: 'coverage' } } },
    layers: [{ id: 'finish', surface: 'paint' }],
  }
}

test('vertex output types follow their values and preserve explicit interpolation', () => {
  const source = painted()
  const inferred = check(source)
  assert.equal(inferred.vertex.varyings.dye.type, 'vec3')
  assert.equal(inferred.vertex.varyings.dye.interpolation, 'linear')
  assert.equal(inferred.vertex.varyings.coverage.type, 'float')
  assert.equal(inferred.vertex.varyings.coverage.interpolation, 'perspective')
  assert.equal(inferred.spec.requirements.customVaryings, 2)
  assert.equal(inferred.spec.requirements.sceneColor, true)
  assert(!Object.hasOwn(inferred.source.vertex.varyings.dye, 'type'))
  source.vertex.varyings.dye.type = 'vec3'
  source.vertex.varyings.coverage.type = 'float'
  const explicit = check(source)
  assert.equal(explicit.spec.variant, inferred.spec.variant)
  source.vertex.varyings.dye.type = 'vec2'
  const result = materialCompositionSchema.safeParse(source)
  assert(!result.success)
  assert.deepEqual(result.error.issues[0].path, ['vertex', 'varyings', 'dye', 'value'])
})

test('omitted types accept scalar and vector literals while explicit widths are checked before imports', () => {
  for (const [type, value, wrong] of [
    ['float', 0.5, 'vec2'],
    ['vec2', [0.5, 0.4], 'vec3'],
    ['vec3', [1, 0.5, 0.2], 'vec4'],
    ['vec4', [1, 1, 0.5, 0.2], 'float'],
  ]) {
    const source = painted()
    source.vertex.varyings.coverage = { value }
    source.surfaces.paint.opacity =
      type === 'float' ? { varying: 'coverage' } : { varying: 'coverage', channels: 'x' }
    assert.equal(check(source).vertex.varyings.coverage.type, type)
    source.vertex.varyings.coverage.type = wrong
    source.imports = { mask: { asset: 'Unused', kind: 'mask' } }
    assert(!validate(source))
    assert(!materialCompositionSchema.safeParse(source).success)
  }
})

test('fragment-only inputs and invalid interpolation cannot enter direct vertex values', () => {
  for (const value of [{ input: 'screenUV' }, { input: 'sceneDepth' }, { varying: 'coverage' }]) {
    const source = painted()
    source.vertex.varyings.dye.value = value
    assert(!validate(source))
    assert(!materialCompositionSchema.safeParse(source).success)
  }
  const source = painted()
  source.vertex.varyings.dye.interpolation = 'nearest'
  assert(!validate(source))
  assert(!materialCompositionSchema.safeParse(source).success)
})

test('scene reads default to the current fragment and reject vertex-stage use through a node', () => {
  const source = painted()
  source.nodes.under.uv = { input: 'screenUV' }
  const explicit = check(source)
  delete source.nodes.under.uv
  assert.equal(check(source).spec.variant, explicit.spec.variant)

  source.nodes.depth = { scene: 'depth' }
  source.nodes.fade = { op: 'multiply', a: { node: 'depth' }, b: { varying: 'coverage' } }
  source.surfaces.paint.opacity = { node: 'fade' }
  const center = check(source)
  assert.equal(center.spec.requirements.sceneDepth, true)
  assert(!center.instructions.some(i => i.scene === 'depth'))
  source.nodes.depth.uv = { input: 'screenUV' }
  assert(check(source).instructions.some(i => i.scene === 'depth'))
  source.vertex.varyings.dye.value = { node: 'under', channels: 'rgb' }
  const parsed = materialCompositionSchema.safeParse(source)
  assert(!parsed.success)
  assert.deepEqual(parsed.error.issues[0].path, ['nodes', 'under', 'scene'])
})

test('scene defaults never relax texture-coordinate or scene resource validation', () => {
  for (const node of [
    { scene: 'normal' },
    { scene: 'depth', uv: 1 },
    { scene: 'color', uv: [1, 2, 3] },
    { scene: 'color', level: 1 },
    { scene: 'color', uv: null },
    { sample: 'paint' },
  ]) {
    const source = painted()
    source.nodes.under = node
    assert(!validate(source), JSON.stringify(node))
    assert(!materialCompositionSchema.safeParse(source).success, JSON.stringify(node))
  }
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { materialCompositionSchema } from '@threert/authoring'
import { materialCompatibility, materialStreamUsage } from '@threert/authoring'
import { materialProgramSchema } from '@threert/authoring'
import { inspectCompositionProgram as inspect } from '@threert/materials/authoring'

const document = JSON.parse(readFileSync(new URL('Sail.library.json', import.meta.url), 'utf8'))
const load = () => structuredClone(document.materials.Sail.source)
const Ajv = createRequire(import.meta.url)('ajv/dist/2020.js').default

test('one authored graph separates vertex and fragment instructions, ports and interpolation metadata', () => {
  const input = load()
  const plan = inspect(input),
    { spec } = plan
  assert.deepEqual(materialCompositionSchema.parse(input), input)
  const projection = materialCompositionSchema.toJSONSchema({
    io: 'input',
    target: 'draft-2020-12',
    reused: 'ref',
  })
  const valid = new Ajv({ strict: true }).compile(projection)
  assert(valid(input), JSON.stringify(valid.errors))
  assert.deepEqual(materialProgramSchema.parse(spec), spec)
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan)
  assert.deepEqual(spec.requirements.outputs, ['mesh'])
  assert.equal(spec.render.displacement, 0.25)
  assert.equal(spec.requirements.customVaryings, 3)
  assert.deepEqual(materialStreamUsage(spec), { attributes: 4, buffers: 1, stride: 36, varyings: 1 })
  assert.deepEqual(Object.fromEntries(Object.entries(spec.parameters).map(([n, p]) => [n, p.stage])), {
    bend: 'vertex',
    progress: 'vertex',
    gain: 'both',
    ink: 'fragment',
  })
  assert.equal(plan.vertexInstructions.length, 4)
  assert.equal(plan.instructions.length, 5)
  assert.equal(plan.vertex.varyings.pigment.interpolation, 'perspective')
  assert(Object.isFrozen(plan.vertex.varyings.pigment))
  assert(!valid({ ...input, vertex: {} }))
  assert(!valid({ ...input, vertex: { displacement: { space: 'normal', value: [1, 0, 0], limit: 0.1 } } }))
  assert(!valid({ ...input, vertex: { displacement: { space: 'object', value: 1, limit: 0.1 } } }))
  for (const [type, value] of [
    ['float', [1, 1]],
    ['vec2', 1],
    ['vec3', [1, 2]],
    ['vec4', [1, 2, 3]],
  ]) {
    const invalid = load()
    invalid.vertex.varyings.pigment = { type, value }
    assert(!valid(invalid))
    assert.deepEqual(materialCompositionSchema.safeParse(invalid).error.issues[0].path, [
      'vertex',
      'varyings',
      'pigment',
      'value',
    ])
  }
  input.vertex.displacement.limit = 0.75
  assert.equal(plan.vertex.displacement.limit, 0.25)
  assert.notEqual(inspect(input).spec.variant, spec.variant)
  const declaration = load()
  declaration.vertex.varyings = Object.fromEntries(Object.entries(declaration.vertex.varyings).reverse())
  declaration.parameters.bend.default = 0.65
  assert.equal(inspect(declaration).spec.variant, spec.variant)
  declaration.vertex.varyings.pigment.interpolation = 'linear'
  assert.notEqual(inspect(declaration).spec.variant, spec.variant)
})

test('preflight accounts for device locations once, including post-build counts', () => {
  const { spec } = inspect(load())
  const target = {
    output: 'mesh',
    inputs: { bend: 'float', progress: 'float', gain: 'float' },
    limits: { maxInterStageShaderVariables: 11 },
  }
  assert(materialCompatibility(spec, target).ok)
  assert(materialCompatibility(spec, { ...target, customVaryings: 3 }).ok)
  for (const t of [
    { ...target, limits: { maxInterStageShaderVariables: 10 } },
    { ...target, customVaryings: 4 },
  ]) {
    const [failure] = materialCompatibility(spec, t).diagnostics
    assert.equal(failure.pointer, '/requirements/customVaryings')
    assert.match(failure.message, /maxInterStageShaderVariables/)
  }
  assert(!materialCompatibility(spec, { output: 'sprite' }).ok)
  const streams = Object.fromEntries(spec.requirements.streams.map(s => [s.attribute, s.type]))
  assert(materialCompatibility(spec, { ...target, streams }).ok)
  assert.equal(
    materialCompatibility(spec, { ...target, streams: { ...streams, panel: 'vec2' } }).diagnostics[0].pointer,
    '/requirements/streams/2/type',
  )
})

test('invalid graph references and geometry declarations fail at the source field', () => {
  for (const [edit, path] of [
    [s => (s.vertex = {}), '/vertex'],
    [s => (s.vertex.varyings = {}), '/vertex/varyings'],
    [s => (s.vertex.displacement.limit = 0), '/vertex/displacement/limit'],
    [s => (s.vertex.displacement.limit = 1e-48), '/vertex/displacement/limit'],
    [s => (s.vertex.displacement.space = 'view'), '/vertex/displacement/space'],
    [s => (s.vertex.displacement.space = 'normal'), '/vertex/displacement/value'],
    [s => (s.vertex.displacement.value = 1), '/vertex/displacement/value'],
    [s => (s.vertex.varyings.pigment.type = 'vec4'), '/vertex/varyings/pigment/value'],
    [s => (s.vertex.varyings.coverage.interpolation = 'nearest'), '/vertex/varyings/coverage/interpolation'],
    [
      s => (s.vertex.varyings.coverage.value = { varying: 'coverage' }),
      '/vertex/varyings/coverage/value/varying',
    ],
    [
      s => (s.vertex.varyings.coverage.value = { input: 'sceneDepth' }),
      '/vertex/varyings/coverage/value/input',
    ],
    [
      s => (s.vertex.varyings.coverage.value = { stream: 'weight' }),
      '/vertex/varyings/coverage/value/stream',
    ],
    [s => (s.vertex.varyings.extra = { type: 'float', value: 1 }), '/vertex/varyings/extra'],
    [s => (s.vertex.varyings['bad~/key'] = { type: 'float', value: 1 }), '/vertex/varyings/bad~0~1key'],
    [s => (s.vertex.varyings.coverage.value = { node: 'pixel' }), '/nodes/pixel/sample'],
    [s => (s.streams = []), '/streams'],
    [s => (s.streams[1].type = 'vec3'), '/streams/1/type'],
    [s => (s.streams[1].attribute = 'fxRawUV'), '/streams/1/attribute'],
    [s => s.streams.push(s.streams[2]), '/streams/4/attribute'],
    [s => (s.streams[0].stage = 'fragment'), '/nodes/offset/a/stream'],
    [s => (s.nodes.mark.a = { stream: 'panel' }), '/nodes/mark/a/stream'],
    [s => (s.nodes.mark.a = { varying: 'missing' }), '/nodes/mark/a/varying'],
    [s => (s.nodes.mark.a = { varying: 'pigment', channels: 'w' }), '/nodes/mark/a/channels'],
  ]) {
    const source = load()
    edit(source)
    if (path === '/nodes/pixel/sample') {
      source.textures = { map: { resource: 'Ink', type: 'texture2d', stage: 'fragment', colorSpace: 'none' } }
      source.nodes.pixel = { sample: 'map', uv: [0, 0] }
    }
    assert.throws(() => inspect(source), { path }, path)
    const result = materialCompositionSchema.safeParse(source)
    assert(!result.success, path)
    assert.equal(
      result.error.issues[0].path
        .map(k => '/' + String(k).replaceAll('~', '~0').replaceAll('/', '~1'))
        .join(''),
      path,
    )
  }
})

test('normal displacement requires geometry normals and outputs only vertex-capable meshes', () => {
  const input = {
    format: load().format,
    model: 'unlit',
    vertex: { displacement: { space: 'normal', limit: 0.3, value: -0.2 } },
    surfaces: { cloth: { color: [1, 1, 1] } },
    layers: [{ id: 'fabric', surface: 'cloth' }],
  }
  const plan = inspect(input)
  assert.equal(plan.spec.requirements.customVaryings, undefined)
  assert.deepEqual(plan.spec.requirements.attributes, ['position', 'normal'])
  assert(plan.spec.requirements.semantics.includes('worldNormal'))
  assert.throws(() => inspect(input, { attributes: ['position'] }), { path: '/geometry/attributes' })
  input.vertex.displacement = { space: 'world', limit: 0.1, value: [1, 1, 1] }
  assert.deepEqual(inspect(input).spec.requirements.attributes, ['position'])
})

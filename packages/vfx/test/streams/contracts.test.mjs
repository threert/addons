import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  beamBindingSchema,
  bindingsFor,
  materialBindingSchema,
  materialProgramSchema,
  materialCompatibility as authoringCompatibility,
} from '@threert/authoring'
import {
  compileEffect,
  inspectMaterialVariants,
  materialCompatibility,
  materialStreamUsage,
  snapshotSpec,
  withMaterialSpecs,
} from '../../src/index.ts'
import { linkMaterialInputs } from '../../src/materials.ts'
import { createMaterialPool } from '@threert/vfx/webgpu/runtime'
import { createProgramResources } from '@threert/vfx/webgpu'
import { effect, inst, meshOutput, program, streams } from './fixture.ts'

const Ajv = createRequire(import.meta.url)('ajv/dist/2020.js').default
const validate = schema =>
  new Ajv({ strict: true }).compile(
    schema.toJSONSchema({ io: 'input', target: 'draft-2020-12', reused: 'ref' }),
  )
const validProgram = validate(materialProgramSchema)
const source = () => structuredClone(program().spec)
const resources = spec => withMaterialSpecs({ materials: new Map(), meshes: new Set(['Panel']) }, [spec])
const mesh = { output: 'mesh', streams: Object.fromEntries(streams.map(s => [s.attribute, s.type])) }

test('the generated program, editor hints and runtime share typed streams and vec4 shapes', () => {
  const spec = source()
  assert.deepEqual(snapshotSpec(spec), materialProgramSchema.parse(spec))
  assert(validProgram(spec))
  assert(Object.isFrozen(snapshotSpec(spec).requirements.streams[0]))
  const hints = bindingsFor(spec, { params: effect().params, output: 'mesh' })
  const accepts = validate(hints),
    generic = validate(materialBindingSchema)
  for (const value of [
    [1, 0, 0.375, 0.5],
    meshOutput().bindings.inst,
    {
      components: [
        { particle: 'index' },
        0.25,
        { mul: [{ attribute: 'a' }, 0.5] },
        { component: [{ particle: 'normal' }, 2] },
      ],
    },
  ]) {
    assert(materialBindingSchema.safeParse(value).success)
    assert(generic(value))
    assert(accepts({ inst: value }))
    assert(hints.safeParse({ inst: value }).success)
    assert.equal(linkMaterialInputs(spec, { inst: value }, effect().params, '/out').bindings[0].type, 'vec4')
  }
  for (const value of [
    [0, 0, 0],
    0.1,
    [0, 1, 0.5, 2],
    { param: 'progress' },
    { components: [1, 1, 1] },
    { components: [1, { particle: 'position' }, 1, 1] },
    { components: [1, { param: 'bogus' }, 1, 1] },
    { components: [1, { mul: [{ param: 'progress' }, 0.5] }, 1, 1] },
  ]) {
    assert(!hints.safeParse({ inst: value }).success, JSON.stringify(value))
  }
  assert(beamBindingSchema.safeParse([0, 0.5, 0.5, 1]).success)
  assert(!beamBindingSchema.safeParse({ components: [0, 0.5, 0.5, 1] }).success)
  const strip = source()
  strip.requirements = { outputs: ['trail', 'ribbon'], attributes: [], semantics: [] }
  const stripHints = bindingsFor(strip)
  assert(stripHints.safeParse({ inst: [0, 0.5, 0.5, 1] }).success)
  assert(!stripHints.safeParse({ inst: { components: [0, 0.5, 0.5, 1] } }).success)
  assert.throws(() => linkMaterialInputs(strip, meshOutput().bindings, effect().params, '/out', false), {
    pointer: '/out/bindings/inst',
  })
})

test('invalid declarations fail at the declaration, including reserved host slots and duplicate names', () => {
  const base = '/material/requirements/streams/'
  for (const [changes, path] of [
    [{ attribute: 'color' }, 'attribute'],
    [{ attribute: 'fxTint' }, 'attribute'],
    [{ attribute: 'fxMaterial3' }, 'attribute'],
    [{ attribute: 'fxVertex8' }, 'attribute'],
    [{ attribute: 'fxRawUV' }, 'attribute'],
    [{ attribute: 'toString' }, 'attribute'],
    [{ attribute: 'uv0' }, 'attribute'],
    [{ attribute: 'uv8' }, 'attribute'],
    [{ attribute: 'bad/name' }, 'attribute'],
    [{ type: 'uint' }, 'type'],
    [{ type: 'vec4' }, 'type'],
    [{ stage: 'pixel' }, 'stage'],
    [{ alias: 'renamed' }, 'alias'],
  ]) {
    const spec = source()
    // Duplicating color would also violate the first stream's width, so use the final custom stream.
    if (changes.attribute === 'color') Object.assign(spec.requirements.streams[6], changes, { type: 'vec4' })
    else Object.assign(spec.requirements.streams[0], changes)
    const i = changes.attribute === 'color' ? 6 : 0
    assert.throws(() => snapshotSpec(spec), { pointer: base + i + '/' + path })
    assert(!materialProgramSchema.safeParse(spec).success)
    if (changes.attribute !== 'color') assert(!validProgram(spec))
  }
  for (const [index, type] of [
    [1, 'vec3'],
    [2, 'float'],
    [5, 'vec3'],
  ]) {
    const spec = source()
    spec.requirements.streams[index].type = type
    assert.throws(() => snapshotSpec(spec), { pointer: base + index + '/type' })
    assert(!materialProgramSchema.safeParse(spec).success)
    assert(!validProgram(spec))
  }
  const noVertex = program()
  noVertex.spec.parameters = {}
  noVertex.spec.ports = []
  delete noVertex.vertex
  assert.throws(() => createProgramResources([noVertex]), {
    pointer: '/programs/0/vertex',
    expected: /position/,
  })
})

test('offline compatibility reports all real widths, unsupported domains and limiting device resources', async () => {
  const spec = source()
  assert.deepEqual(materialStreamUsage(spec), { attributes: 5, buffers: 1, stride: 64, varyings: 5 })
  const target = {
    ...mesh,
    inputs: { inst: 'vec4' },
    scaleAttribute: true,
    limits: {
      maxVertexAttributes: 16,
      maxVertexBuffers: 7,
      maxVertexBufferArrayStride: 96,
      maxInterStageShaderVariables: 12,
    },
  }
  assert.deepEqual(materialCompatibility(spec, target), { ok: true, diagnostics: [] })
  const invalid = {
    ...target,
    streams: { ...mesh.streams, color: 'vec3', uv1: 'vec2' },
    limits: {
      maxVertexAttributes: 15,
      maxVertexBuffers: 6,
      maxVertexBufferArrayStride: 92,
      maxInterStageShaderVariables: 11,
    },
  }
  delete invalid.streams.uv2
  const report = materialCompatibility(spec, invalid)
  assert.deepEqual(report, authoringCompatibility(spec, invalid))
  assert.deepEqual(
    report.diagnostics.slice(0, 3).map(a => a.pointer),
    ['/requirements/streams/1/type', '/requirements/streams/3/type', '/requirements/streams/4/attribute'],
  )
  assert.equal(report.diagnostics.filter(a => a.code === 'limit').length, 4)
  const size = materialCompatibility(spec, { ...mesh, vertices: 4, limits: { maxBufferSize: 255 } })
  assert.match(size.diagnostics[0].message, /maxBufferSize >= 256/)
  assert.equal(
    materialCompatibility(spec, { ...mesh, inputs: { inst: 'vec3' } }).diagnostics[0].code,
    'input',
  )
  const s = source()
  s.requirements.outputs = ['sprite', 'mesh', 'ribbon', 'trail', 'stretched']
  s.requirements.semantics = []
  for (const output of ['sprite', 'stretched', 'trail', 'ribbon']) {
    assert(!materialCompatibility(s, { output }).ok)
    assert.throws(() => bindingsFor(s, { output }), /mesh stream/)
  }
  await assert.rejects(createMaterialPool(null, { program: { ...program(), spec: s }, capacity: 1 }), {
    pointer: '/pool/program',
    expected: /mesh stream/,
  })
  const d = effect()
  d.layers.unit.settings.output.shape = { kind: 'sprite' }
  assert.throws(() => compileEffect(d, resources(s)), {
    pointer: '/layers/unit/settings/output/material',
    expected: /mesh stream/,
  })
})

test('vec4 literal bounds, lane types and units use precise source pointers', () => {
  const spec = source(),
    r = resources(spec)
  const check = (value, suffix) => {
    const d = effect()
    d.layers.unit.settings.output.bindings.inst = value
    assert.throws(() => compileEffect(d, r), {
      pointer: '/layers/unit/settings/output/bindings/inst' + suffix,
    })
  }
  for (const [value, suffix] of [
    [[1, 1, 1], ''],
    [[0, 0, 0, 2], '/3'],
    [{ components: [1, 1, 1] }, '/components'],
    [{ components: [1, 1, 1, 2] }, '/components/3'],
    [{ components: [1, 1, { param: 'missing' }, 1] }, '/components/2/param'],
    [{ components: [{ attribute: 'missing' }, 1, 1, 1] }, '/components/0/attribute'],
    [{ components: [{ particle: 'velocity' }, 1, 1, 1] }, '/components/0'],
    [{ components: [{ add: [1, { param: 'progress' }] }, 1, 1, 1] }, '/components/0/add/1/param'],
    [{ components: [1, 1, 1, 1], extra: 0 }, '/extra'],
    [{ particle: 'gain' }, '/particle'],
  ])
    check(value, suffix)
  for (const p of [
    { type: 'color', space: 'linear-srgb', default: [1, 1, 1], read: 'live' },
    { type: 'float', unit: 'm', range: [0, 1], default: 0.5, read: 'once' },
    { type: 'float', unit: 'ratio', range: [-1, 1], default: 0.5, read: 'live' },
  ]) {
    const d = effect()
    d.params.progress = p
    assert.throws(() => compileEffect(d, r), {
      pointer: '/layers/unit/settings/output/bindings/inst/components/0/param',
    })
  }
  for (const value of [[1, 1, 1], [1, 1, 1, 1, 1], 0.25, [1, 1, 1, 2], [1, 1, 1, 1e39]]) {
    const s = source()
    s.parameters.inst.default = value
    assert(!materialProgramSchema.safeParse(s).success)
    // The bounds from sibling min/max fields are checked by the linker.
    if (!Array.isArray(value) || value.length !== 4 || value[3] > 1e38) assert(!validProgram(s))
    assert.throws(() => snapshotSpec(s), /parameters\/inst\/default/)
  }
})

test('binding budgets count all four lanes and shader keys include the stream interface', () => {
  const spec = source(),
    values = {}
  for (let i = 0; i < 6; i++) {
    spec.parameters['v' + i] = inst
    spec.ports.push('v' + i)
    values['v' + i] = { components: [1, { particle: 'age' }, 1, 1] }
  }
  assert.throws(() => linkMaterialInputs(spec, values, {}, '/out'), {
    pointer: '/out/bindings/v5',
    expected: /20 dynamic/,
  })
  delete values.v5
  assert.equal(linkMaterialInputs(spec, values, {}, '/out').bindings.length, 5)
  const changed = source(),
    permuted = source()
  changed.requirements.streams[6].type = 'vec2'
  permuted.requirements.streams.reverse()
  const uses = [source(), changed, permuted].map(spec => ({ output: 'mesh', spec }))
  assert.equal(inspectMaterialVariants(uses).shaders, 2)
})

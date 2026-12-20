import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { materialCompositionSchema, materialProgramSchema, librarySchema } from '@threert/authoring'
import { link, bindingSchemaFor, report } from '@threert/authoring/link'
import {
  inspectCompositionProgram as inspect,
  COMPOSITION_FORMAT,
  compositionLimits,
} from '@threert/materials/authoring'
import { functionCatalog } from '@threert/materials/authoring'
import { inspectMaterialVariants, materialCompatibility, snapshotSpec } from '../../src/index.ts'

const doc = JSON.parse(readFileSync(new URL('Coatings.library.json', import.meta.url), 'utf8'))
const load = (name = 'Inlay') => structuredClone(doc.materials[name].source)
const simple = () => ({
  format: COMPOSITION_FORMAT,
  model: 'unlit',
  surfaces: { wash: { color: [0.2, 0.4, 0.6] } },
  layers: [{ id: 'paint', surface: 'wash' }],
})

test('Authored library links the same typed programs with discoverable ports and function signatures', () => {
  const schema = materialCompositionSchema.toJSONSchema({
    io: 'input',
    reused: 'ref',
    target: 'draft-2020-12',
  })
  const text = JSON.stringify(schema)
  for (const name of Object.keys(functionCatalog)) assert(text.includes('"' + name + '"'), name)
  const result = link(doc)
  assert.deepEqual(librarySchema.parse(doc), doc)
  assert.equal(result.effects.size, 2)
  assert.equal(report(result).variants.shaders, 2)
  for (const [id, plan] of result.plans) {
    const original = load(id)
    assert.deepEqual(plan.source, original)
    assert.deepEqual(materialProgramSchema.parse(plan.spec), plan.spec)
    assert.deepEqual(snapshotSpec(plan.spec), plan.spec)
    assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan)
    assert(Object.isFrozen(plan.layers[0].fields.color))
    assert(Object.isFrozen(plan.instructions))
    assert(Object.isFrozen(plan.spec.render.resources))
    assert(Object.isFrozen(plan.source.layers[0]))
    assert.equal(Object.isFrozen(doc.materials[id].source), false)
    assert.equal(plan.spec.requirements.usesFragmentDerivatives, true)
    assert.deepEqual(plan.spec.textures, original.textures)
    assert.deepEqual(plan.spec.render.resources, [], 'Host images must not appear as library-owned resources')
    const bindings = bindingSchemaFor(doc, { bindings: id, effect: id + 'Test', output: 'sprite' })
    assert(
      bindings.safeParse(doc.effects.find(d => d.id === id + 'Test').layers.plate.settings.output.bindings)
        .success,
    )
    assert(!bindings.safeParse({ unknown: 1 }).success)
  }
  const ink = result.plans.get('Inlay'),
    physical = result.plans.get('Aurora')
  assert.deepEqual(ink.spec.ports, ['age', 'coverage', 'paint'])
  assert.equal(ink.spec.parameters.paint.type, 'color')
  assert.equal(ink.origins.paint, '/parameters/paint/default')
  assert.equal(ink.spec.render.localTime, false)
  assert.equal(physical.spec.render.localTime, true)
  assert.equal(physical.spec.requirements.lighting, 'lit')
  assert.deepEqual(physical.spec.requirements.attributes, ['position', 'uv', 'normal'])
  assert.equal(materialCompatibility(physical.spec, { output: 'trail' }).ok, false)
  assert.equal(materialCompatibility(ink.spec, { output: 'trail' }).ok, true)
  assert.deepEqual(
    physical.instructions.flatMap(v => (v.fn ? [v.fn] : [])).sort(),
    Object.keys(functionCatalog).sort(),
  )
  assert.equal(ink.instructions.filter(v => v.op === 'multiply').length, 2)
  assert.equal(physical.instructions.filter(v => v.fn === 'dissolveEdge').length, 1)
  assert.throws(() => inspect(physical.source, { attributes: ['uv', 'position'] }), {
    path: '/geometry/attributes',
  })
  assert.throws(() => inspect(ink.source, { attributes: ['position', 'normal'] }), {
    path: '/geometry/attributes',
  })
  assert.throws(() => inspect(ink.source, { textures: {} }), { path: '/options/textures' })
  assert.throws(() => inspect(ink.source, { render: { queue: 5001 } }), { path: '/options/render/queue' })
})

test('Dynamic defaults, dictionary order and resource identity are independent of shader structure', () => {
  const baseline = inspect(load(), { id: 'red' })
  const source = load()
  source.parameters.paint.default = [0.1, 0.5, 0.3]
  source.textures.fabric.resource = 'BlueWeave'
  for (const key of ['parameters', 'textures', 'surfaces', 'nodes'])
    source[key] = Object.fromEntries(Object.entries(source[key]).reverse())
  const blue = inspect(source, { id: 'blue' })
  assert.equal(blue.spec.variant, baseline.spec.variant)
  source.parameters.paint.default[0] = 0.9
  assert.equal(blue.source.parameters.paint.default[0], 0.1)
  assert.equal(blue.spec.parameters.paint.default[0], 0.1)
  source.layers.reverse()
  const inverted = inspect(source, { id: 'reverse' })
  assert.notEqual(inverted.spec.variant, blue.spec.variant)
  const variants = inspectMaterialVariants(
    [baseline, blue, inverted].map(({ spec }) => ({ spec, output: 'sprite' })),
  )
  assert.equal(variants.shaders, 2)
  assert.equal(variants.pipelines, 2)
  assert.equal(variants.materials, 3)
  const state = inspect(load(), { render: { queue: 3030, side: 'double' } })
  assert.equal(state.spec.variant, baseline.spec.variant)
  assert.equal(state.spec.render.queue, 3030)
  assert.equal(state.spec.render.side, 'double')
})

test('Lexical inputs, forward calls, channel composition, reuse and derivative inference', () => {
  const source = simple()
  source.functions = {
    inner: { inputs: { a: 'vec2' }, nodes: {}, output: { arg: 'a', channels: 'y' } },
    outer: {
      inputs: { b: 'vec3' },
      nodes: { leaf: { call: 'inner', inputs: { a: { arg: 'b', channels: 'xy' } } } },
      output: { node: 'leaf' },
    },
  }
  source.nodes = {
    wave: { fn: 'stripeMask', inputs: { phase: { node: 'sample' } } },
    sample: { call: 'outer', inputs: { b: { input: 'position' } } },
  }
  source.layers[0].mask = { node: 'wave' }
  let plan = inspect(source)
  assert.equal(plan.instructions.length, 1)
  assert.deepEqual(plan.instructions[0].inputs, [
    { type: 'float', value: { input: 'position' }, channels: 'y' },
  ])
  assert(plan.spec.requirements.usesFragmentDerivatives)
  assert.deepEqual(plan.spec.requirements.semantics, ['tint', 'worldPosition'])
  source.nodes.wave.parameters = { footprint: 0.2 }
  source.nodes.sample.inputs.b = [0.1, 0.4, 0.9]
  plan = inspect(source)
  assert.equal(plan.instructions[0].inputs[0].value, 0.4)
  assert(!plan.spec.requirements.usesFragmentDerivatives)
  assert.deepEqual(plan.spec.requirements.semantics, ['tint'])
  source.nodes.sample.inputs.b = { input: 'position' }
  source.functions.inner.output = { input: 'time' }
  assert.throws(() => inspect(source), { path: '/functions/inner/output/input' })
})

test('Precise source pointers survive strict Zod validation and library linking', () => {
  const invalid = [
    ['/layers/1/id', s => (s.layers[1].id = 'base')],
    ['/layers/2/surface', s => (s.layers[2].surface = 'missing')],
    ['/layers/1/strength', s => (s.layers[1].strength = -1)],
    ['/layers/1/mask', s => (s.layers[1].mask = { node: 'ink' })],
    ['/layers/2/mask/node', s => (s.layers[2].mask = { node: 'missing' })],
    ['/surfaces/ink/roughness', s => (s.surfaces.ink.roughness = 0.2)],
    ['/surfaces/cloth/color', s => (s.surfaces.cloth.color = { node: 'base' })],
    ['/surfaces/cloth/opacity/channels', s => (s.surfaces.cloth.opacity = { param: 'paint', channels: 'w' })],
    ['/textures/fabric/colorSpace', s => (s.textures.fabric.colorSpace = 'DisplayP3')],
    ['/textures/stencil/colorSpace', s => (s.textures.stencil.resource = 'Weave')],
    ['/textures/paint', s => (s.textures.paint = s.textures.stencil)],
    ['/textures/stencil/stage', s => (s.textures.stencil.stage = 'vertex')],
    ['/nodes/mask/sample', s => (s.nodes.mask.sample = 'missing')],
    ['/nodes/base/uv', s => (s.nodes.base.uv = 1)],
    ['/nodes/edge/fn', s => (s.nodes.edge.fn = 'shaderCode')],
    ['/nodes/edge/parameters/duty', s => (s.nodes.edge.parameters.duty = 1.01)],
    ['/nodes/edge/parameters/x~1~0', s => (s.nodes.edge.parameters['x/~'] = 1)],
    ['/nodes/edge/inputs/phase', s => delete s.nodes.edge.inputs.phase],
    ['/nodes/ink/call', s => (s.nodes.ink.call = 'constructor')],
    ['/nodes/ink/inputs/gain', s => (s.nodes.ink.inputs.gain = { param: 'paint' })],
    ['/nodes/ink/inputs/tone/param', s => (s.nodes.ink.inputs.tone = { param: 'missing' })],
    [
      '/nodes/shine/inputs/tone/node',
      s => {
        s.nodes.ink.inputs.tone = { node: 'shine' }
        s.nodes.shine.inputs.tone = { node: 'ink' }
      },
    ],
    [
      '/functions/pigment/nodes/scaled/call',
      s => (s.functions.pigment.nodes.scaled = { call: 'pigment', inputs: {} }),
    ],
    ['/functions/pigment/nodes/scaled/b/arg', s => (s.functions.pigment.nodes.scaled.b = { arg: 'typo' })],
    ['/functions/pigment/nodes/scaled/b', s => (s.functions.pigment.nodes.scaled.op = 'add')],
    ['/parameters/paint/default/2', s => (s.parameters.paint.default[2] = 2)],
    ['/parameters/coverage/unit', s => (s.parameters.coverage.unit = 'unknown')],
    ['/parameters/coverage/max', s => (s.parameters.coverage.max = -1)],
    ['/nodes/unused', s => (s.nodes.unused = { fn: 'heatRamp', inputs: { heat: 0.1 } })],
    ['/textures/unused', s => (s.textures.unused = s.textures.stencil)],
    ['/parameters/unused', s => (s.parameters.unused = s.parameters.paint)],
    ['/functions/unused', s => (s.functions.unused = s.functions.pigment)],
    ['/surfaces/unused', s => (s.surfaces.unused = s.surfaces.ink)],
    ['/wgsl', s => (s.wgsl = 'untrusted')],
  ]
  for (const [path, edit] of invalid) {
    const copy = structuredClone(doc),
      source = copy.materials.Inlay.source
    edit(source)
    assert.throws(() => inspect(source), { path }, path)
    const result = materialCompositionSchema.safeParse(source)
    assert(!result.success, path)
    assert.equal(
      '/' +
        result.error.issues[0].path.map(p => String(p).replaceAll('~', '~0').replaceAll('/', '~1')).join('/'),
      path,
    )
    assert.throws(() => link(copy), { pointer: '/materials/Inlay/source' + path }, path)
  }
  const physical = load('Aurora')
  physical.nodes.grains.parameters.seed = 3.25
  assert.throws(() => inspect(physical), { path: '/nodes/grains/parameters/seed' })
})

test('Data-only assets reject accessors, non-JSON values, hazardous keys and recursive call expansion', () => {
  const source = load()
  let reads = 0
  Object.defineProperty(source.nodes, 'mask', {
    get() {
      reads++
      return null
    },
    enumerable: true,
  })
  assert.throws(() => inspect(source), { code: 'INVALID_JSON', path: '/nodes/mask' })
  assert.equal(materialCompositionSchema.safeParse(source).success, false)
  assert.equal(reads, 0)
  for (const invalid of [() => 0, NaN, Infinity, undefined]) {
    const bad = load()
    bad.layers[1].strength = invalid
    assert.throws(() => inspect(bad), { code: 'INVALID_JSON', path: '/layers/1/strength' })
  }
  const unsafe = load()
  Object.defineProperty(unsafe.nodes, '__proto__', { value: {}, enumerable: true })
  assert.throws(() => inspect(unsafe), { path: '/nodes/__proto__' })
  const large = simple()
  large.functions = { leaf: { inputs: {}, nodes: {}, output: 0.5 } }
  let call = 'leaf'
  for (let i = 0; i < 9; i++) {
    const child = { call, inputs: {} }
    large.functions['step' + i] = {
      inputs: {},
      nodes: { a: child, b: child, sum: { op: 'multiply', a: { node: 'a' }, b: { node: 'b' } } },
      output: { node: 'sum' },
    }
    call = 'step' + i
  }
  large.nodes = { root: { call, inputs: {} } }
  large.layers[0].mask = { node: 'root' }
  assert.throws(() => inspect(large), {
    code: 'INVALID_COMPOSITION',
    expected: compositionLimits.instructions,
  })
  const oversized = simple()
  oversized.layers = Array.from({ length: compositionLimits.layers + 1 }, (_, i) => ({
    id: 'layer' + i,
    surface: 'wash',
  }))
  assert.throws(() => inspect(oversized), { path: '/layers' })
})

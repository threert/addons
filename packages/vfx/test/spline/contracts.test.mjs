import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, compileLibrary, EffectError } from '../../src/index.ts'
import { createProgramResources } from '../../src/webgpu/program.ts'
import { universalSpec } from '../../src/webgpu/materials/spec.ts'
import { assets, definition, look } from './fixture.ts'
import { band, programDefinition, trailDefinition } from './program.ts'

function rejects(d, res, pointer) {
  assert.throws(
    () => compileEffect(d, res),
    e => {
      assert(e instanceof EffectError)
      assert.equal(e.pointer, pointer, e.message)
      return true
    },
    'expected ' + pointer,
  )
}
test('exact spline pointers include the segment index, control index and escaped unknown field', t => {
  const a = assets()
  t.after(() => a.dispose())
  const bad = (part, change) => {
    const d = structuredClone(definition())
    change(d.paths.route)
    rejects(d, a.resources, '/paths/route/' + part)
  }
  bad('segments', s => delete s.segments)
  bad('segments', s => (s.segments = []))
  bad('segments', s => (s.segments = Array.from({ length: 129 }, () => s.segments[0])))
  bad('segments/0/controls', s => (s.segments[0].controls = []))
  bad('segments/1/controls', s => (s.segments[1].controls.length = 1))
  bad('segments/1/controls/0/binding', s => (s.segments[1].controls[0] = { binding: 'missing' }))
  bad('segments/1/controls/1/2', s => (s.segments[1].controls[1][2] = 'bad'))
  bad('segments/1/kind', s => (s.segments[1].kind = 'quad'))
  bad('segments/2/a~0~1b', s => (s.segments[2]['a~/b'] = 0))
  bad('segments/2/to', s => delete s.segments[2].to)
  bad('closed', s => (s.closed = 1))
  bad('arcLength', s => (s.arcLength = 0))
  bad('up', s => (s.up = [0, 0, 0]))
  bad('to', s => (s.to = [0, 0, 1]))
})
test('a ribbon is either a swept pair or a beam with an explicit path and material', t => {
  const a = assets()
  t.after(() => a.dispose())
  const bad = (part, change) => {
    const d = definition()
    change(d.layers.beam)
    rejects(d, a.resources, '/layers/beam/' + part)
  }
  for (const [field, value] of [
    ['path', 'unknown'],
    ['material', 'unknown'],
    ['facing', 'tangent'],
    ['segments', 0],
    ['segments', 1025],
    ['segments', 2.5],
    ['unknown', false],
    ['bindings', null],
  ]) {
    bad('settings/' + field, l => (l.settings[field] = value))
  }
  for (const [field, value] of [
    ['tileLength', 0],
    ['tileLength', -1],
    ['tileLength', 1e-70],
    ['offset', '0'],
    ['scroll', 1e80],
    ['extra', 0],
  ]) {
    bad('settings/uv/' + field, l => (l.settings.uv = { [field]: value }))
  }
  bad('inputs/from', l => (l.inputs.from = [0, 0, 0]))
  bad('inputs/to', l => (l.inputs.to = [0, 0, 0]))
  bad('inputs/width', l => delete l.inputs.width)
  bad('inputs/width', l => (l.inputs.width = [1, 1, 1]))
  bad('inputs/progress', l => (l.inputs.progress = [1, 0, 0]))
  bad('inputs/progress', l => {
    delete l.settings
    Object.assign(l.inputs, { from: [0, 0, 0], to: [1, 0, 0], progress: 0.2 })
  })
})
test('beam dependencies and frozen source snapshots survive nested compilation', t => {
  const a = assets()
  t.after(() => a.dispose())
  const child = structuredClone(definition())
  const root = { id: 'Root', parts: { child: { effect: 'Spline' } } }
  const programs = compileLibrary([root, child], a.resources)
  for (const p of programs.values())
    assert.deepEqual(p.resources, { materials: ['Glass'], meshes: [], fields: [] })
  child.paths.route.segments[1].controls[0][0] = 40
  child.layers.beam.settings.material = 'missing'
  const p = programs.get('Root').parts.child.program
  assert.equal(p.definition.paths.route.segments[1].controls[0][0], 0.11)
  assert.equal(p.layers.beam.settings.material, 'Glass')
  assert(Object.isFrozen(p.definition.paths.route.segments))
  assert(Object.isFrozen(p.layers.beam.settings))
})

test('shared material plan links constants, phase, curves and play parameters', t => {
  const a = createProgramResources([band])
  t.after(() => a.dispose())
  const d = programDefinition(),
    p = compileEffect(d, a.resources)
  assert.deepEqual(p.resources.materials, ['Band'])
  assert.deepEqual(p.materialPlan.parameters, ['brightness', 'dye'])
  const rows = p.materialPlan.bindings
  assert.equal(rows.length, 10)
  for (const name of ['upper', 'lower']) {
    const keys = rows.filter(r => r.layer === name && r.output === 'main').map(r => [r.input, r.source])
    assert.deepEqual(Object.fromEntries(keys), {
      lift: 'constant',
      phase: 'phase',
      fade: 'curve',
      level: 'param',
      dye: 'param',
    })
  }
  assert.deepEqual(p.materialPlan.specs.Band, band.spec)
})
test('beam errors name the incompatible material port and the authored play parameter', t => {
  const a = createProgramResources([band])
  t.after(() => a.dispose())
  for (const [name, value, suffix = ''] of [
    ['alien', 0],
    ['phase', { particle: 'age' }],
    ['level', { attribute: 'unknown' }],
    ['phase', { field: 'foo' }],
    [
      'dye',
      {
        curve: [
          [0, 1],
          [1, 0],
        ],
      },
    ],
    ['dye', [1, 1]],
    ['dye', 1],
    [
      'phase',
      {
        curve: [
          [0, 0],
          [1, 1],
        ],
        sample: 'stepStart',
      },
      '/sample',
    ],
    ['lift', 0.46],
    ['lift', { particle: 'phase' }],
    ['lift', { param: 'brightness' }, '/param'],
    ['dye', { param: 'missing' }, '/param'],
    ['level', { param: 'dye' }, '/param'],
  ]) {
    const d = programDefinition()
    d.layers.upper.settings.bindings[name] = value
    rejects(d, a.resources, '/layers/upper/settings/bindings/' + name + suffix)
  }
  const requirements = { ...band.spec.requirements, attributes: ['position', 'tangent'] }
  const b = createProgramResources([{ ...band, spec: { ...band.spec, requirements } }])
  t.after(() => b.dispose())
  rejects(programDefinition(), b.resources, '/layers/upper/settings/material')
})

test('Universal and custom programs use the same typed ports for beams and trail outputs', () => {
  const raw = look()
  const res = { materials: new Map([['Glass', raw]]), meshes: new Set() }
  rejects(definition(), res, '/layers/beam/settings/material')
  res.materials.set('Glass', universalSpec(raw))
  const bindings = {
    uvOffsetU: { particle: 'phase' },
    gain: {
      curve: [
        [0, 0.5],
        [1, 1],
      ],
    },
    alpha: 0.7,
  }
  const expected = ['phase', 'curve', 'constant']
  const compiled = compileEffect(definition(undefined, { bindings }), res)
  assert.deepEqual(
    compiled.materialPlan.bindings.map(r => r.source),
    expected,
  )
  assert.equal(compiled.materialPlan.specs.Glass.family, 'threert/universal')
  const d = trailDefinition(),
    profile = d.layers.unit.settings
  profile.output.material = 'Glass'
  profile.output.bindings = bindings
  delete profile.outputs
  const trail = compileEffect(d, res)
  assert.deepEqual(
    trail.materialPlan.bindings.map(r => r.source),
    expected,
  )
  profile.output.bindings = {
    gain: {
      curve: [
        [0, 0.1],
        [1, 1],
      ],
      sample: 'stepStart',
    },
  }
  rejects(d, res, '/layers/unit/settings/output/bindings/gain/sample')
  for (const read of [{ attribute: 'amount' }, { field: 'smoke' }, { particle: 'age' }]) {
    profile.output.bindings = { gain: read }
    rejects(d, res, '/layers/unit/settings/output/bindings/gain')
  }
})

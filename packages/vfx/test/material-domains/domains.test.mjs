import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { inspectCompositionProgram } from '@threert/materials/authoring'
import { materialDomains } from '@threert/materials/catalog'
import { materialCompatibility } from '../../src/compatibility.ts'
import { capturePrograms } from '../../src/webgpu/program.ts'
import { snapshotSpec } from '../../src/materials.ts'

const document = JSON.parse(readFileSync(new URL('Receiver.library.json', import.meta.url), 'utf8'))
const source = id => structuredClone(document.materials[id].source)
const inspect = (id, options = {}) => inspectCompositionProgram(source(id), { id, ...options })
const fail = path => e => (e.pointer ?? e.path) === path
const projected = { output: 'mesh', attributes: ['position'], sceneColor: true, sceneDepth: true }

test('scene contracts follow authored and implicit reads', () => {
  const rows = Object.keys(document.materials).map(id => inspect(id))
  assert.deepEqual(
    rows.map(row => row.domain.domain),
    materialDomains,
  )
  for (const { spec, domain } of rows) {
    assert.equal(spec.domain, domain.domain)
    assert(spec.requirements.sceneDepth && spec.requirements.sceneColor)
    assert(spec.requirements.semantics.includes('screenUV'))
    assert(spec.requirements.usesFragmentDerivatives)
    assert.deepEqual(snapshotSpec(spec, '/program'), spec)
    assert.equal(spec.render.depthWrite, domain.domain === 'surface')
    assert.equal(spec.render.colorWrite, true)
    assert(Object.isFrozen(domain))
    assert.equal(JSON.stringify(domain), JSON.stringify(structuredClone(domain)))
  }
  for (const id of ['Grade', 'Seal']) {
    const { spec } = inspect(id, { attributes: ['position'] })
    assert.deepEqual(spec.requirements.outputs, ['mesh'])
    assert.deepEqual(spec.requirements.attributes, ['position'])
    assert.equal(spec.render.depthTest, id === 'Grade' ? 'always' : 'less-equal')
    assert.deepEqual(materialCompatibility(spec, { ...projected, domain: spec.domain }).diagnostics, [])
    assert.equal(materialCompatibility(spec, projected).diagnostics[0].pointer, '/domain')
    assert.equal(
      materialCompatibility(spec, { ...projected, domain: 'distortion' }).diagnostics[0].pointer,
      '/domain',
    )
  }
  const { spec } = inspect('Ripple')
  assert(spec.requirements.semantics.includes('eyeDepth'))
  assert.deepEqual(
    materialCompatibility(spec, { output: 'sprite' }).diagnostics.map(d => d.code),
    ['sceneColor', 'sceneDepth'],
  )
  assert(materialCompatibility(spec, { ...projected, output: 'sprite' }).ok)
  const d = source('Ripple')
  d.offset = [0.2, 0]
  delete d.parameters
  delete d.nodes
  const solid = structuredClone(d)
  delete solid.offset
  delete solid.domain
  assert.notEqual(inspectCompositionProgram(d).spec.variant, inspectCompositionProgram(solid).spec.variant)
})

test('screen reconstruction requests only the attachments in use', () => {
  const base = source('Grade')
  delete base.parameters
  delete base.nodes
  base.surfaces.image = { color: [0.2, 0.3, 0.4] }
  let r = inspectCompositionProgram(base).spec.requirements
  assert(!r.sceneDepth && !r.sceneColor)
  assert(!r.usesFragmentDerivatives)
  for (const input of ['normal', 'position', 'view']) {
    base.surfaces.image = { color: { input } }
    r = inspectCompositionProgram(base).spec.requirements
    assert.equal(!!r.sceneDepth, input !== 'view')
    assert.equal(!!r.usesFragmentDerivatives, input === 'normal')
    assert(!r.sceneColor)
  }
  base.surfaces.image = { color: [1, 1, 1], opacity: { input: 'depth' } }
  assert(inspectCompositionProgram(base).spec.requirements.sceneDepth)
})

test('invalid domains, offsets, mesh inputs and pass states have source-relative diagnostics', () => {
  for (const [id, edit, path] of [
    [
      'Ripple',
      s => {
        s.domain = 'fog'
      },
      '/domain',
    ],
    [
      'Ripple',
      s => {
        delete s.offset
      },
      '/offset',
    ],
    [
      'Ripple',
      s => {
        s.offset = [1, 2, 3]
      },
      '/offset',
    ],
    [
      'Ripple',
      s => {
        s.offset = { param: 'shift' }
      },
      '/offset',
    ],
    [
      'Seal',
      s => {
        s.offset = [0, 0]
      },
      '/offset',
    ],
    [
      'Grade',
      s => {
        s.model = 'physical'
      },
      '/model',
    ],
    [
      'Grade',
      s => {
        s.streams = [{ attribute: 'color', stage: 'fragment', type: 'vec4' }]
      },
      '/streams',
    ],
    [
      'Seal',
      s => {
        s.vertex = { displacement: { space: 'normal', value: 0.1, limit: 1 } }
      },
      '/vertex',
    ],
    [
      'Grade',
      s => {
        s.nodes.range.scene = 'surface'
      },
      '/nodes/range/scene',
    ],
    [
      'Grade',
      s => {
        s.nodes.range.uv = [0.1, 0.3, 0.5]
      },
      '/nodes/range/uv',
    ],
  ]) {
    const input = source(id)
    edit(input)
    assert.throws(() => inspectCompositionProgram(input), fail(path), id + ' ' + path)
  }
  for (const id of ['Grade', 'Ripple', 'Seal']) {
    for (const [name, value] of [
      ['depthWrite', true],
      ['colorWrite', false],
    ]) {
      assert.throws(() => inspect(id, { render: { [name]: value } }), fail('/options/render/' + name))
    }
    assert.equal(inspect(id, { render: { blend: 'opaque' } }).spec.render.depthWrite, false)
  }
  assert.throws(
    () => inspect('Grade', { render: { depthTest: 'greater' } }),
    fail('/options/render/depthTest'),
  )
  assert.throws(() => inspect('Grade', { render: { side: 'back' } }), fail('/options/render/side'))
})

test('foreign factories cannot evade projection or scene resource constraints', () => {
  const create = () => {
    throw Error('no graph allocation during validation')
  }
  for (const id of ['Grade', 'Seal']) {
    const { spec } = inspect(id)
    assert.throws(() => capturePrograms([{ spec, create, vertex() {} }]), fail('/programs/0/vertex'))
    const broken = structuredClone(spec)
    broken.render.depthWrite = true
    assert.throws(
      () => capturePrograms([{ spec: broken, create }]),
      fail('/programs/0/spec/render/depthWrite'),
    )
  }
  for (const field of ['sceneDepth', 'sceneColor']) {
    const spec = structuredClone(inspect('Ripple').spec)
    delete spec.requirements[field]
    assert.throws(() => capturePrograms([{ spec, create }]), fail('/programs/0/spec/requirements/' + field))
  }
})

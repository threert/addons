import test from 'node:test'
import Ajv2020 from 'ajv/dist/2020.js'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { bindingSchemaFor, link } from '@threert/authoring/link'
import { librarySchema, parameterCollectionSchema, catalogTextureBindingsSchema } from '@threert/authoring'
import { catalogTextureInputs } from '@threert/materials/catalog'

const path = fileURLToPath(new URL('../../vfx/test/scopes/Forge.library.json', import.meta.url))
const cli = fileURLToPath(new URL('../tools/link.mjs', import.meta.url))
const run = (...args) => {
  const result = spawnSync(process.execPath, [cli, path, ...args], { encoding: 'utf8', windowsHide: true })
  assert.ifError(result.error)
  return { status: result.status, data: JSON.parse(result.status ? result.stderr : result.stdout) }
}
const name = 'SM_FX_TubeFlare'
const doc = JSON.parse(readFileSync(path, 'utf8'))
test('CLI resolves the external mesh by name and lists program slots and referenced parameter levels', () => {
  const { status, data } = run('--mesh', name)
  assert.equal(status, 0)
  assert.deepEqual(data.globals, doc.globals)
  assert.equal(data.effects.Forge.params.wind.global, 'wind')
  assert.deepEqual(data.effects.Forge.resources.meshes, [name])
  assert.equal(data.materials.Alloy.textures.stencil.resource, 'Motif')
  assert.equal(data.materials.Ember.textures.maskMap.resource, 'Motif')
  assert.equal(data.materials.Alloy.render.side, 'double')
  for (const [args, pointer] of [
    [[], '/effects/0/layers/unit/settings/outputs/alloy/shape/mesh'],
    [['--mesh', 'bad key'], '/mesh/0'],
    [['--mesh', name, '--mesh', name], '/mesh/1'],
  ]) {
    const result = run(...args)
    assert.equal(result.status, 1)
    assert.equal(result.data.errors[0].pointer, pointer)
  }
})
test('layer inputs stay discoverable before an external mesh has been loaded', () => {
  const schema = bindingSchemaFor(doc, { bindings: 'Alloy', effect: 'Forge', output: 'mesh' })
  const values = doc.effects[0].layers.unit.settings.outputs.alloy.bindings
  assert.deepEqual(schema.parse(values), values)
  assert.equal(schema.safeParse({ ...values, paint: { param: 'wind' } }).success, false)
  const bad = structuredClone(doc)
  bad.effects[0].params.wind.global = 'heat'
  assert.throws(
    () => link(bad, { materials: new Map(), meshes: new Set([name]) }),
    e => e.issues?.some(i => i.path.join('/') === 'effects/0/params/wind/global'),
  )
})

test('pool views use the selected geometry and restrict reads to GPU data before loading a model', () => {
  const query = ['--bindings', 'Alloy', '--effect', 'Forge', '--output', 'pool', '--pool-geometry', 'mesh']
  const { status, data } = run(...query)
  assert.equal(status, 0)
  const accepts = new Ajv2020({ strict: true }).compile(data)
  assert(accepts(doc.effects[0].layers.unit.settings.outputs.alloy.bindings))
  assert(!accepts({ coverage: { table: 'temperature', column: 'red' } }))
  assert(!accepts({ paint: { param: 'wind' } }))
  const strip = run('--bindings', 'Alloy', '--output', 'pool', '--pool-geometry', 'trail')
  assert.equal(strip.status, 0)
  const stripBindings = new Ajv2020({ strict: true }).compile(strip.data)
  assert(
    stripBindings({
      age: { particle: 'phase' },
      coverage: {
        curve: [
          [0, 1],
          [1, 0],
        ],
      },
    }),
  )
  assert(!stripBindings({ age: { attribute: 'temperature' } }))
  assert(!stripBindings({ age: { particle: 'age' } }))
  for (const [shape, kind] of [
    ['beam', 'pool'],
    ['mesh', 'mesh'],
  ]) {
    const result = run('--bindings', 'Alloy', '--output', kind, '--pool-geometry', shape)
    assert.equal(result.status, 1)
    assert.equal(result.data.errors[0].pointer, '/poolGeometry')
  }
})

test('the shared texture table accepts aliases and rejects conflicting catalog and layer color spaces', () => {
  assert.deepEqual(Object.keys(catalogTextureBindingsSchema.shape), Object.keys(catalogTextureInputs))
  assert(librarySchema.safeParse(doc).success)
  const bad = structuredClone(doc)
  bad.materials.Ember.textures.maskMap = 'Weave'
  const invalid = path =>
    assert.throws(
      () => link(bad, { meshes: new Set([name]), materials: new Map() }),
      e => e.issues?.some(i => i.path.join('/') === path && i.message.includes('Weave')),
    )
  invalid('materials/Alloy/source/textures/fabric/resource')
  bad.materials = { Alloy: bad.materials.Alloy, Ember: bad.materials.Ember }
  invalid('materials/Ember/textures/maskMap')
  bad.materials.Ember.textures = { albedoMap: 'Weave' }
  assert(librarySchema.safeParse(bad).success)
})

test('globals are checked before record projection and no accessor can run', () => {
  const invalid = (layout, name) => {
    const parsed = parameterCollectionSchema.safeParse(layout)
    assert(!parsed.success && parsed.error.issues[0].path.join('/') === name)
    const library = librarySchema.safeParse({ ...doc, globals: layout })
    assert(!library.success && library.error.issues[0].path.join('/') === 'globals/' + name)
  }
  const read = () => {
    throw Error('getter invoked')
  }
  invalid({ ...doc.globals, ['__proto__']: doc.globals.wind }, '__proto__')
  invalid(
    {
      ...doc.globals,
      get other() {
        return read()
      },
    },
    'other',
  )
  invalid(
    {
      ...doc.globals,
      wind: {
        ...doc.globals.wind,
        get default() {
          return read()
        },
      },
    },
    'wind/default',
  )
  const vector = [0, 1, 0]
  Object.defineProperty(vector, '2', { get: read })
  invalid({ ...doc.globals, wind: { ...doc.globals.wind, default: vector } }, 'wind/default/2')
})

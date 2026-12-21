import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { bindingSchemaFor, link, report } from '@threert/authoring/link'
import { librarySchema, parameterCollectionSchema, catalogTextureBindingsSchema } from '@threert/authoring'
import { catalogTextureInputs } from '@threert/materials/catalog'

const path = fileURLToPath(new URL('../../vfx/test/scopes/Forge.library.json', import.meta.url))
const name = 'SM_FX_TubeFlare'
const doc = JSON.parse(readFileSync(path, 'utf8'))
test('The linker resolves external mesh and parameter slots', () => {
  const data = report(link(doc, { meshes: new Set([name]), materials: new Map() }))
  assert.deepEqual(data.globals, doc.globals)
  assert.equal(data.effects.Forge.params.wind.global, 'wind')
  assert.deepEqual(data.effects.Forge.resources.meshes, [name])
  assert.equal(data.materials.Alloy.textures.stencil.resource, 'Motif')
  assert.equal(data.materials.Ember.textures.maskMap.resource, 'Motif')
  assert.equal(data.materials.Alloy.render.side, 'double')
  assert.throws(() => link(doc), { pointer: '/effects/0/layers/unit/settings/outputs/alloy/shape/mesh' })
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
  const schema = poolGeometry =>
    bindingSchemaFor(doc, { bindings: 'Alloy', effect: 'Forge', output: 'pool', poolGeometry })
  const mesh = schema('mesh')
  const accepts = value => mesh.safeParse(value).success
  assert(accepts(doc.effects[0].layers.unit.settings.outputs.alloy.bindings))
  assert(!accepts({ coverage: { table: 'temperature', column: 'red' } }))
  assert(!accepts({ paint: { param: 'wind' } }))
  const strip = schema('trail')
  const stripBindings = value => strip.safeParse(value).success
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
    assert.throws(() => bindingSchemaFor(doc, { bindings: 'Alloy', output: kind, poolGeometry: shape }))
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

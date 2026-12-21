import { project } from './projection.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Ajv2020 from 'ajv/dist/2020.js'
import {
  librarySchema,
  materialBsdfSchema,
  behaviorLibrarySchema,
  fluidSchema,
  volumeSchema,
} from '@threert/authoring'
import { link, bindingSchemaFor } from '@threert/authoring/link'
const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
const fixture = file => read('../../vfx/test/' + file)
const wet = () => fixture('bsdf/WetMetal.library.json')
const compile = schema => new Ajv2020({ strict: true }).compile(schema)
function check(zod, value) {
  const test = compile(project(zod))
  const data = JSON.parse(JSON.stringify(value))
  assert(test(data), JSON.stringify(test.errors?.slice(0, 2)))
  assert.deepEqual(zod.parse(data), value)
  assert(!test({ ...data, typo: true }))
  assert(!zod.safeParse({ ...data, typo: true }).success)
}

test('public Zod and in-memory projections agree on physical materials, behavior, fluid and optical documents', () => {
  check(materialBsdfSchema, wet().materials.WetMetal.source)
  check(behaviorLibrarySchema, fixture('behavior-library/Flight.behaviors.json'))
  check(fluidSchema, {
    format: 'threert.fluid/1',
    min: [-1, 0, -1],
    max: [1, 2, 1],
    resolution: [20, 24, 20],
    sources: [{ position: [0, 0.12, 0], radius: 0.2, temperature: 2, density: 3 }],
  })
  check(volumeSchema, {
    format: 'threert.volume/1',
    steps: 48,
    extinction: 1.4,
    albedo: [0.78, 0.72, 0.74],
    flame: [3, 0.35, 0.04],
    lightColor: [3, 3, 3],
    shadowSteps: 4,
  })
})

test('RGB absorption per millimetre links from live effect data with the same unit and binding schema', () => {
  const doc = wet(),
    root = doc.effects[0]
  root.params.pigment = {
    type: 'vec3',
    unit: '1/mm',
    read: 'live',
    range: [0, 2],
    default: [0.12, 0.17, 0.1],
  }
  const { bindings } = root.layers.plate.settings.output
  bindings.pigment = { param: 'pigment' }
  check(librarySchema, doc)
  assert.deepEqual(link(doc).document, doc)
  const schema = bindingSchemaFor(doc, { bindings: 'WetMetal', effect: 'Puddle', output: 'sprite' })
  assert(schema.safeParse(bindings).success)
  root.params.pigment.unit = 'mm'
  assert.throws(() => link(doc), {
    pointer: '/effects/0/layers/plate/settings/output/bindings/pigment/param',
  })
})

test('a BSDF coverage mask cannot also be an sRGB albedo across material families', () => {
  const doc = wet()
  doc.materials.Rock = { source: { type: 'RockMaterial@1', inputs: {} }, textures: { albedoMap: 'WetMask' } }
  const checked = librarySchema.safeParse(doc)
  assert(!checked.success)
  assert(checked.error.issues.some(i => i.path.join('/') === 'materials/Rock/textures/albedoMap'))
  doc.materials.Rock.textures = { maskMap: 'WetMask' }
  assert.deepEqual(librarySchema.parse(doc), doc)
})

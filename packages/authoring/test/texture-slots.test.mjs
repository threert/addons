import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Ajv2020 from 'ajv/dist/2020.js'
import { bindingsFor } from '../src/bindings.ts'
import { materialProgramSchema, materialTextureSlotSchema } from '../src/ports.ts'
import { catalogTextureBindingsSchema } from '../src/library.ts'
import { inspectMaterialProgram } from '@threert/materials/catalog'
import { readTextureSlots } from '@threert/materials/authoring'
import { snapshotSpec } from '@threert/vfx'
import { linkMaterialInputs } from '@threert/vfx/authoring'

const source = { type: 'RockMaterial@1', inputs: {} }
const textures = { albedoMap: 'mineral', maskMap: 'fracture' }
const { spec } = inspectMaterialProgram(source, { textures })
const slot = spec.textures.albedoMap
const generated = new Ajv2020({ strict: true }).compile(
  JSON.parse(readFileSync(new URL('../schemas/material-program.schema.json', import.meta.url), 'utf8')),
)

test('catalog, generated spec, authoring and runtime agree on separate texture declarations', () => {
  assert.deepEqual(catalogTextureBindingsSchema.parse(textures), textures)
  assert.deepEqual(materialTextureSlotSchema.parse(slot), slot)
  assert.deepEqual(materialProgramSchema.parse(spec), spec)
  assert.deepEqual(snapshotSpec(spec), spec)
  assert(generated(spec), JSON.stringify(generated.errors))
  for (const bad of [
    {},
    { maskMap: 'other/asset' },
    { maskMap: 'shared', albedoMap: 'shared' },
    { albedoMap: { param: 'diffuse' } },
    { normalMap: 'stone' },
  ]) {
    assert(!catalogTextureBindingsSchema.safeParse(bad).success)
    assert.throws(() => inspectMaterialProgram(source, { textures: bad }))
  }
  const binding = bindingsFor(spec, { output: 'mesh' })
  assert.deepEqual(binding.parse({ tint: [0.3, 0.4, 0.7] }), { tint: [0.3, 0.4, 0.7] })
  for (const value of ['mineral', { param: 'mineral' }, { particle: 'tint' }, [0, 0, 0]]) {
    const invalid = { albedoMap: value }
    assert(!binding.safeParse(invalid).success)
    assert.throws(() => linkMaterialInputs(spec, invalid, {}, '/output', false), {
      pointer: '/output/bindings/albedoMap',
    })
  }
})

test('texture declarations enforce strict names, shape and matching color spaces', () => {
  const linear = { ...slot, colorSpace: 'linear-srgb' }
  for (const valid of [
    { map: linear },
    { map: { ...slot, stage: 'vertex' } },
    { map: { ...slot, stage: 'both' } },
    { a: linear, b: linear },
    spec.textures,
  ]) {
    const program = { ...spec, textures: valid }
    assert.deepEqual(readTextureSlots(valid), valid)
    assert.deepEqual(materialProgramSchema.parse(program), snapshotSpec(program))
    assert(generated(program), JSON.stringify(generated.errors))
  }
  for (const [invalid, path] of [
    [{}, ''],
    [{ map: { ...slot, colorSpace: 'rgb' } }, '/map/colorSpace'],
    [{ map: { ...slot, stage: 'compute' } }, '/map/stage'],
    [{ map: { ...slot, type: 'vec4' } }, '/map/type'],
    [{ map: { ...slot, resource: 'constructor' } }, '/map/resource'],
    [{ map: { ...slot, unexpected: true } }, '/map/unexpected'],
    [{ ['__proto__']: slot }, '/__proto__'],
  ]) {
    const program = { ...spec, textures: invalid }
    assert(!generated(program))
    assert(!materialProgramSchema.safeParse(program).success)
    assert.throws(() => readTextureSlots(invalid), { path: '/textures' + path })
    assert.throws(() => snapshotSpec(program), { pointer: '/material/textures' + path })
  }
  for (const [invalid, path] of [
    [{ tint: slot }, '/tint'],
    [{ a: slot, b: linear }, '/b/colorSpace'],
  ]) {
    const program = { ...spec, textures: invalid }
    const result = materialProgramSchema.safeParse(program)
    assert(!result.success && result.error.issues.some(i => i.path.join('/') === 'textures' + path))
    assert.throws(() => snapshotSpec(program), { pointer: '/material/textures' + path })
  }
})

test('the signed energy drift and linear tint bind independently as vectors', () => {
  const { spec } = inspectMaterialProgram({ type: 'EnergyMaterial@1', inputs: { flowDirection: [-1, 0, 1] } })
  const values = { tint: [1, 0.4, 0.2], flowDirection: [-0.25, 1, 0] }
  const schema = bindingsFor(spec, { output: 'sprite' })
  assert.deepEqual(schema.parse(values), values)
  assert.equal(linkMaterialInputs(spec, values, {}, '/output', false).bindings.length, 2)
  for (const invalid of [
    { tint: [-1, 0, 1] },
    { flowDirection: [-1, 0, 1.1] },
    { flowDirection: 1 },
    { flowDirection: [1, 0] },
  ]) {
    assert(!schema.safeParse(invalid).success)
    assert.throws(() => linkMaterialInputs(spec, invalid, {}, '/output', false))
  }
})

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DataTexture, MeshPhysicalMaterial, MeshStandardMaterial } from 'three/webgpu'
import { float, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { librarySchema, materialAssetSchema, materialCompositionSchema } from '@threert/authoring'
import { link } from '@threert/authoring/link'
import {
  COMPOSITION_FORMAT,
  COMPOSITION_ASSET_FORMAT,
  inspectCompositionProgram as inspect,
  validateCompositionAssets,
} from '@threert/materials/authoring'
import { createCompositionProgram, createCompositionStack } from '@threert/materials/programs'
import { blend, LayeredMaterial } from '@threert/materials'

const doc = JSON.parse(readFileSync(new URL('Finish.library.json', import.meta.url), 'utf8'))
const source = (surface, layer = {}) => ({
  format: COMPOSITION_FORMAT,
  model: 'physical',
  surfaces: { coat: surface },
  layers: [{ id: 'finish', surface: 'coat', ...layer }],
})
const context = () => ({
  inputs: {},
  time: float(0),
  uv: vec2(0),
  position: vec3(0),
  normal: vec3(0, 0, 1),
  view: vec3(0, 0, 1),
  depth: float(3),
  tint: vec4(1),
})
const optics = {
  iridescence: 0.8,
  iridescenceThickness: 322,
  sheenColor: [0.8, 0.2, 0],
  sheenRoughness: 0.34,
}
const keys = ['iridescenceNode', 'iridescenceThicknessNode', 'sheenNode', 'sheenRoughnessNode']
const defaults = material => {
  for (const key of keys) assert.equal(material[key], null, key)
}

test('Linked film and cloth retain units, widths and immutable source across JSON round trips', () => {
  const plan = link(librarySchema.parse(doc)).plans.get('Finish')
  assert.deepEqual(plan.dependencies, ['Film'])
  assert.deepEqual(JSON.parse(JSON.stringify(plan.source)), doc.materials.Finish.source)
  assert.equal(plan.spec.parameters.thickness.unit, 'nm')
  assert.equal(plan.spec.parameters.thread.type, 'color')
  assert(Object.values(plan.spec.parameters).every(p => p.stage === 'fragment' && p.animatable))
  assert.equal(plan.layers[1].fields.iridescenceThickness.value.param, 'thickness')
  assert.equal(plan.layers[2].fields.sheenColor.type, 'vec3')
  assert(Object.isFrozen(plan.layers[1].fields.iridescenceThickness))
  const next = structuredClone(doc)
  next.materials.Finish.source.parameters.thickness.default = 550
  assert.equal(link(next).plans.get('Finish').spec.variant, plan.spec.variant)
  assert.notEqual(
    inspect(source(optics)).spec.variant,
    inspect(source({ ...optics, iridescenceThickness: 323 })).spec.variant,
  )
})

test('Literal bounds and errors agree for saved surfaces, standalone assets, deferred imports and direct graph inspection', () => {
  for (const n of [0, 1, 314.5, 10000]) {
    const s = source({ ...optics, iridescenceThickness: n, sheenRoughness: 0 })
    assert.equal(inspect(s).layers[0].fields.iridescenceThickness.value, n)
    assert.deepEqual(materialCompositionSchema.parse(s), s)
  }
  for (const [field, value, suffix = ''] of [
    ['iridescence', -1],
    ['iridescence', 1.1],
    ['iridescenceThickness', -0.1],
    ['iridescenceThickness', 10001],
    ['iridescenceThickness', [1, 2]],
    ['sheenColor', 0.2],
    ['sheenColor', [0, 1, 0, 1]],
    ['sheenColor', [0, -0.1, 0], '/1'],
    ['sheenColor', [1, 0, 1.2], '/2'],
    ['sheenRoughness', 1.1],
  ]) {
    const output = { [field]: value },
      s = source(output),
      path = '/surfaces/coat/' + field + suffix
    assert.throws(() => inspect(s), { path })
    const result = materialCompositionSchema.safeParse(s)
    assert.equal(result.success, false)
    assert.equal('/' + result.error.issues[0].path.join('/'), path)
    const asset = { format: COMPOSITION_ASSET_FORMAT, kind: 'layer', inputs: {}, nodes: {}, output }
    assert.throws(() => validateCompositionAssets({ Optics: asset }), {
      path: '/assets/Optics/output/' + field + suffix,
    })
    for (const [schema, entry] of [
      [materialCompositionSchema, s],
      [materialAssetSchema, asset],
    ]) {
      assert.equal(
        schema.safeParse({ ...entry, imports: doc.materials.Finish.source.imports }).success,
        false,
      )
    }
  }
  for (const [field, value] of Object.entries(optics)) {
    const s = { ...source({ [field]: value }), model: 'unlit' }
    assert.throws(() => inspect(s), { path: '/surfaces/coat/' + field })
    assert(!materialCompositionSchema.safeParse(s).success)
  }
  const invalid = structuredClone(doc)
  invalid.materials.Finish.source.model = 'unlit'
  delete invalid.materials.Finish.source.surfaces.primer.metalness
  delete invalid.materials.Finish.source.surfaces.primer.roughness
  assert.throws(() => inspect(invalid.materials.Finish.source, { assets: invalid.materialAssets }), {
    path: '/assets/Film/output/iridescence',
  })
  const linked = librarySchema.safeParse(invalid)
  assert(
    !linked.success &&
      linked.error.issues.some(i => i.path.join('/') === 'materialAssets/Film/output/iridescence'),
  )
})

test('Absent, masked and static zero terms leave native shader features off, including inherited masks', () => {
  const level = { type: 'float', unit: 'ratio', min: 0, max: 1, default: 1 }
  const sealed = {
    ...source({ call: 'seal', inputs: { amount: 1, nm: 325, coverage: 0 } }, { mask: { param: 'level' } }),
    parameters: { level },
    imports: { seal: { asset: 'Film', kind: 'layer' } },
  }
  for (const s of [
    source({ roughness: 0.38 }),
    source({ sheenRoughness: 0.4, iridescenceThickness: 500 }),
    source({ ...optics, iridescence: 0, sheenColor: [0, 0, 0] }, { mask: 0.45 }),
    source(optics, { mask: 0 }),
    { ...source(optics, { mask: { param: 'level' }, strength: 0 }), parameters: { level } },
    sealed,
  ]) {
    const mat = createCompositionProgram(s, { assets: doc.materialAssets }).create(context())
    defaults(mat)
    assert(!mat.useIridescence && !mat.useSheen)
    mat.dispose()
  }
  const live = { ...source(optics, { strength: { param: 'level' } }), parameters: { level } }
  const mat = createCompositionProgram(live).create({ ...context(), inputs: { level: uniform(0) } })
  assert(mat.useIridescence && mat.useSheen)
  assert(keys.every(key => mat[key]?.isNode))
  mat.dispose()
  const host = new MeshStandardMaterial()
  const disabled = new LayeredMaterial(host, base =>
    blend(base, { sheenColor: '#000000', iridescence: 0 }, 0.2),
  )
  defaults(disabled)
  const active = new LayeredMaterial(host, base => blend(base, { sheenColor: '#ff0088', iridescence: 0.5 }))
  assert(active.useSheen && active.useIridescence)
  assert.equal(active.sheenRoughnessNode, null)
  assert.equal(active.iridescenceThicknessNode, null)
  for (const invalid of [
    { iridescenceThickness: -1 },
    { iridescenceThickness: 10001 },
    { sheenRoughness: 2 },
  ]) {
    assert.throws(() => new LayeredMaterial(host, base => blend(base, invalid)), RangeError)
  }
  active.dispose()
  disabled.dispose()
  host.dispose()
})

test('Partial layers, cloning, copying and disposal preserve native physical maps and host ownership', () => {
  const map = new DataTexture(),
    host = new MeshPhysicalMaterial({
      iridescence: 0.47,
      iridescenceMap: map,
      iridescenceThicknessMap: map,
      iridescenceIOR: 1.65,
      sheen: 0.63,
      sheenColor: 0x4682a1,
      sheenColorMap: map,
      sheenRoughnessMap: map,
    })
  let disposed = 0
  for (const borrowed of [map, host]) borrowed.addEventListener('dispose', () => disposed++)
  const s = source({ iridescenceThickness: 390, sheenRoughness: 0 }, { mask: 0.25 })
  const stack = createCompositionStack(host, s, context())
  assert.equal(stack.select(), host)
  const partial = stack.select('finish'),
    clone = partial.clone()
  for (const m of [partial, clone]) {
    assert.equal(m.iridescenceNode, null)
    assert.equal(m.sheenNode, null)
    assert(m.iridescenceThicknessNode?.isNode && m.sheenRoughnessNode?.isNode)
    assert.equal(m.iridescenceIOR, host.iridescenceIOR)
    for (const field of ['iridescenceMap', 'iridescenceThicknessMap', 'sheenColorMap', 'sheenRoughnessMap'])
      assert.equal(m[field], map)
  }
  const dormant = new LayeredMaterial(host, b =>
    blend(b, { iridescence: 1, sheenColor: '#ff0088' }, float(0)),
  )
  defaults(dormant)
  clone.copy(dormant)
  defaults(clone)
  assert(clone.useIridescence && clone.useSheen)
  assert.equal(host.iridescence, 0.47)
  assert.equal(host.sheen, 0.63)
  clone.dispose()
  dormant.dispose()
  stack.dispose()
  assert.equal(disposed, 0)
  map.dispose()
  host.dispose()
})

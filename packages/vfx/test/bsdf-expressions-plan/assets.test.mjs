import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMaterialLibrary } from '@threert/materials/programs'
import {
  createBsdfMeshMaterial,
  prepareBsdfReference,
  prepareBsdfTransmission,
} from '@threert/materials/programs'
import { vec4 } from 'three/tsl'
import { BSDF_FORMAT as format } from '@threert/materials/authoring'
import { COMPOSITION_ASSET_FORMAT } from '@threert/materials/authoring'

const gate = output => ({
  format: COMPOSITION_ASSET_FORMAT,
  kind: 'mask',
  inputs: {},
  nodes: {},
  output,
})
const base = { color: [1, 1, 1], roughness: 0.25, metalness: 0, transmission: 0.8 }
const surface = { color: [0.8, 0.5, 0.3], roughness: 0.4, metalness: 1 }
const source = {
  format,
  base,
  imports: { gate: { kind: 'mask', asset: 'Gate' } },
  nodes: { weight: { call: 'gate', inputs: {} } },
  layers: [{ kind: 'mix', id: 'metal', coverage: { node: 'weight' }, surface }],
}

test('Replacing a folded shared mask relinks exactly its users and restores the correct transmission pass', () => {
  const library = createMaterialLibrary(
    { Shield: { source }, Bare: { source: { format, base, layers: [] } } },
    { Gate: gate(0), Spare: gate(0) },
  )
  const first = library.programs.Shield
  assert.deepEqual(first.spec.dependencies, ['Gate'])
  assert.equal(first.spec.requirements.lighting, 'transmission')
  assert.equal(first.spec.variant, library.programs.Bare.spec.variant)
  assert.equal(first.instructions.length, 0)
  const ignored = library.replaceAssets({ Gate: gate(0), Spare: gate(1) })
  assert.deepEqual(ignored.changed, [])
  const metal = ignored.replaceAssets({ Gate: gate(1) })
  assert.deepEqual(metal.changed, ['Shield'])
  assert.equal(metal.programs.Bare, library.programs.Bare)
  assert.equal(metal.programs.Shield.baseId, 'metal')
  assert.equal(metal.programs.Shield.spec.requirements.lighting, 'lit')
  assert.deepEqual(metal.programs.Shield.spec.render.resources, [])
  assert.deepEqual(metal.programs.Shield.spec.dependencies, ['Gate'])
  const partly = metal.replaceAssets({ Gate: gate(0.4) })
  assert.deepEqual(partly.changed, ['Shield'])
  assert.equal(partly.programs.Shield.lobeCount, 2)
  assert.equal(partly.programs.Shield.spec.requirements.lighting, 'transmission')
  const lean = partly.programs.Shield.withMaxLobes(1)
  assert.deepEqual(lean.spec.dependencies, ['Gate'])
  assert.equal(lean.merged[0].id, 'metal')
  assert.throws(() => partly.replaceAssets({}), { path: '/materials/Shield/source/imports/gate/asset' })
  assert.equal(first.spec.requirements.lighting, 'transmission')
  assert.equal(first.lobeCount, 1)
})

test('A shared zero transmission and a bare dielectric with the same variant use identical IOR bounds', () => {
  const dielectric = { color: [0.45, 0.81, 0.4], roughness: 0.58, metalness: 0, ior: { input: 'time' } }
  const plain = { format, base: dielectric, layers: [] }
  const folded = {
    ...plain,
    imports: source.imports,
    nodes: source.nodes,
    base: { ...dielectric, transmission: { node: 'weight' } },
  }
  const library = createMaterialLibrary(
    { Clear: { source: plain }, Closed: { source: folded } },
    { Gate: gate(0) },
  )
  const { Clear, Closed } = library.programs
  assert.equal(Clear.spec.variant, Closed.spec.variant)
  assert.equal(Closed.spec.requirements.lighting, 'lit')
  const normal = [0, 0, 1]
  const shade = (plan, time) => prepareBsdfReference(plan, { time })(normal, normal)
  for (const eta of [1.45, 2.5, 2.95, 3.1]) assert.deepEqual(shade(Clear, eta), shade(Closed, eta))
  assert.notDeepEqual(shade(Clear, 2.5), shade(Clear, 2.95))
  const open = library.replaceAssets({ Gate: gate(1) }).programs.Closed
  assert.equal(open.spec.requirements.lighting, 'transmission')
  assert.deepEqual(shade(open, 2.5), shade(open, 2.95))
})

test('Folded zero dispersion uses one background sample, live or reloaded controls keep RGB rays', () => {
  const plain = { format, base, layers: [] }
  const folded = {
    ...plain,
    imports: source.imports,
    nodes: source.nodes,
    base: { ...base, dispersion: { node: 'weight' } },
  }
  const dynamic = {
    ...plain,
    parameters: { spread: { type: 'float', unit: 'ratio', min: 0, max: 1, default: 0 } },
    base: { ...base, dispersion: { param: 'spread' } },
  }
  const library = createMaterialLibrary(
    { Plain: { source: plain }, Fixed: { source: folded }, Live: { source: dynamic } },
    { Gate: gate(0) },
  )
  const { Plain, Fixed, Live } = library.programs
  assert.deepEqual(Fixed.source, folded)
  assert.equal(Fixed.spec.variant, Plain.spec.variant)
  assert.deepEqual(Fixed.spec.dependencies, ['Gate'])
  const active = library.replaceAssets({ Gate: gate(0.7) }).programs.Fixed
  for (const [program, expected] of [
    [Plain, 1],
    [Fixed, 1],
    [Live, 3],
    [active, 3],
  ]) {
    const { rays } = prepareBsdfTransmission(program)([0, 0, 1])
    assert.equal(rays.length, expected)
    let samples = 0
    const material = createBsdfMeshMaterial(program, {
      sceneColor() {
        samples++
        return vec4(1)
      },
    })
    try {
      assert.equal(samples, expected)
      assert.equal(material.useDispersion, expected === 3)
    } finally {
      material.dispose()
    }
  }
})

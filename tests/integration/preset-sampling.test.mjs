import assert from 'node:assert/strict'
import test from 'node:test'
import { link, report } from '@threert/authoring/link'
import { inspectMaterialProgram } from '@threert/materials/catalog'
import foundry from '../../examples/foundry/library.ts'

test('linking and reporting preserve preset and instance read counts, including unknown totals', () => {
  const document = structuredClone(foundry)
  document.materials.plasma.textures = { albedoMap: 'body', maskMap: 'holes' }
  document.materials.basalt.textures = { maskMap: 'holes' }
  document.materials.skin = { source: { type: 'SkinMaterial@1', inputs: {} } }
  document.materials.crystal = { source: { type: 'CrystalMaterial@1', inputs: {} } }
  const linked = link(document)
  const { materials } = report(linked)
  for (const [id, { source, ...options }] of Object.entries(document.materials)) {
    const expected = inspectMaterialProgram(source, { ...options, id }).spec.requirements
    assert.deepEqual(linked.plans.get(id).spec.requirements, expected)
    assert.deepEqual(materials[id].requirements, expected)
  }
  const reads = (effect, id) => linked.effects.get(effect).materialPlan.specs[id].requirements.sampling
  assert.deepEqual(reads('HeatedPair', 'plasma'), { vertex: 0, fragment: 2, sceneColor: 0, sceneDepth: 0 })
  assert.deepEqual(reads('CoolingStone', 'basalt'), { vertex: 0, fragment: 1, sceneColor: 0, sceneDepth: 0 })
  for (const id of ['skin', 'crystal']) assert(!Object.hasOwn(materials[id].requirements, 'sampling'))
})

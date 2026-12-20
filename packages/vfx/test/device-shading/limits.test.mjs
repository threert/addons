import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { captureMaterialBudget, materialLobeLimit, variantBudgets } from '../../src/index.ts'
import { capturePrograms, createProgramResources, fitMaterialProgram } from '../../src/webgpu/program.ts'
import { prepareVariantLibrary } from '../../src/webgpu/analysis/build.ts'
import { spec } from '../spec.ts'
import { selectLibrary, prepareLibrary } from '../../../../examples/foundry/host.ts'
import { MaterialTextures } from '@threert/materials'
import { tile } from '../material-layers/measure.ts'
import * as T from 'three/webgpu'
const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
const cap = lobes => ({ each: { lobes } })
const candidate = (lobes = 4) => ({
  spec: { ...spec('A'), variant: 'optics' + lobes },
  lobeCount: lobes,
  create() {
    throw Error('Unrequested constructor')
  },
  withMaxLobes(limit) {
    return candidate(Math.min(this.lobeCount, limit))
  },
})
test('only a declared layered program can specialize and it must preserve identity', () => {
  const full = candidate()
  const [captured] = capturePrograms([full])
  full.withMaxLobes = () => {
    throw Error('Late mutation')
  }
  assert.equal(fitMaterialProgram(captured, cap(2)).lobeCount, 2)
  assert.equal(fitMaterialProgram(captured, cap(4)), captured)
  assert.equal(fitMaterialProgram(captured), captured)
  assert.equal(captured.lobeCount, 4)
  for (const v of [0, -1, 1.2, null, true, '3'])
    assert.throws(() => capturePrograms([{ ...full, lobeCount: v }]), { pointer: '/programs/0/lobeCount' })
  assert.throws(() => capturePrograms([{ ...full, lobeCount: undefined }]), {
    pointer: '/programs/0/withMaxLobes',
  })
  assert.throws(() => capturePrograms([{ ...full, withMaxLobes: 42 }]), {
    pointer: '/programs/0/withMaxLobes',
  })
  for (const withMaxLobes of [
    undefined,
    () => candidate(),
    () => ({ ...candidate(2), spec: spec('B') }),
    () => ({ ...candidate(2), spec: { ...spec('A'), family: 'Alien' } }),
    () => ({ spec: spec('A'), create() {} }),
  ]) {
    const [bad] = capturePrograms([{ ...candidate(), withMaxLobes }])
    assert.throws(() => fitMaterialProgram(bad, cap(2)), { pointer: '/materialBudget/each/lobes' })
  }
  const plain = { spec: spec('A'), create() {} }
  assert.equal(fitMaterialProgram(plain, cap(0)), plain)
  assert.throws(() => fitMaterialProgram(captured, cap(0)), { pointer: '/materialBudget/each/lobes' })
})
test('host and profile restrictions compose and never overwrite one another', () => {
  const profile = captureMaterialBudget({
    materials: { A: { lobes: 1 }, B: { lobes: 4 } },
    each: { lobes: 3 },
  })
  const host = { each: { lobes: 2, draws: 5 }, materials: { B: { lobes: 3 } } }
  const { materialBudget } = variantBudgets({ materialBudget: profile }, undefined, undefined, host)
  host.each.lobes = 1
  assert.equal(materialLobeLimit(materialBudget, 'A').limit, 1)
  assert.equal(materialLobeLimit(materialBudget, 'B').limit, 2)
  assert.equal(materialLobeLimit(materialBudget, 'C').limit, 2)
  assert.equal(materialBudget.each.draws, 5)
  assert.equal(profile.materials.B.lobes, 4)
})
test('borrowed source and direct bindings use the same limits without damaging the host on failure', async () => {
  const [original] = capturePrograms([candidate()])
  const lib = createProgramResources([original])
  const run = (assets, programs, budget) =>
    prepareVariantLibrary([], assets, programs, undefined, {}, new AbortController().signal, budget)
  try {
    for (const source of [false, true]) {
      const view = await run(source ? lib : undefined, source ? [] : [original], cap(2))
      assert.equal(view.resources.programs.get('A').lobeCount, 2)
      assert.equal(view.resources.resources.materials.get('A').variant, 'optics2')
      view.owned.dispose()
      assert(view.resources.disposed && !lib.disposed)
      await assert.rejects(() => run(source ? lib : undefined, source ? [] : [original], cap(0)), {
        pointer: '/materialBudget/each/lobes',
      })
      assert.equal(lib.programs.get('A').lobeCount, 4)
      assert.equal(lib.resources.materials.get('A').variant, 'optics4')
      assert(!lib.disposed)
    }
  } finally {
    lib.dispose()
  }
})
test('selection freezes layer limits, defaults and masks before clients mutate their document', () => {
  const doc = read('../bsdf/WetMetal.library.json'),
    profile = { ...read('tiers.json'), tier: 'Balanced' }
  const selection = selectLibrary(doc, profile, { webgpu: true, compute: true })
  const tex = tile([0, 0, 0, 255, 255, 0, 0, 255], T.NoColorSpace)
  const table = new MaterialTextures({ WetMask: tex })
  try {
    const full = prepareLibrary(doc, table).programs[0]
    profile.tiers[1].materialBudget.materials.WetMetal.lobes = 1
    doc.materials.WetMetal.source.base.roughness = 0.97
    const limited = selection.prepare(table).programs[0]
    assert.equal(limited.lobeCount, 2)
    assert.equal(limited.spec.variant, full.withMaxLobes(2).spec.variant)
    assert.equal(limited.spec.textures.puddles.resource, 'WetMask')
    assert.deepEqual(limited.spec.ports, full.spec.ports)
    assert.equal(full.lobeCount, 3)
  } finally {
    table.dispose()
    tex.dispose()
  }
})

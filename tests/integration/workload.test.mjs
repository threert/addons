import assert from 'node:assert/strict'
import test from 'node:test'
import { link, report } from '@threert/authoring/link'
import { particleWorkloadSchema, materialProgramSchema } from '@threert/authoring'
import { prewarmReadCounts, planParticleWorkload, snapshotSpec } from '@threert/vfx'
import library from '../../examples/foundry/library.ts'

const input = { width: 100, height: 100, plays: { HeatedPair: 3, CoolingStone: 2 }, pixelsPerParticle: 625 }
const shaders = prewarmReadCounts([
  { material: 'plasma', textureReadsPerVertex: 1, textureReadsPerFragment: 2 },
  { material: 'plasma', textureReadsPerVertex: 0, textureReadsPerFragment: 3 },
  { material: null, textureReadsPerVertex: 220, textureReadsPerFragment: 220 },
])
const linked = link(library)

test('material workload counts instances, output area and both stages across views', () => {
  const workload = { ...input, shaderReads: shaders }
  const result = report(linked, { workload, device: { views: 2, maxPlays: 10 } })
  assert.equal(result.executionProfile.maxPlays, 10)
  const p = result.workload
  assert.equal(p.plays, 5)
  assert.equal(p.fragments, 10000)
  assert.equal(p.vertices, 64)
  assert.equal(p.overdraw, 0.5)
  assert.equal(p.textureReads, 48 + 7500 * 3)
  assert.deepEqual(
    p.materials.map(m => [m.material, m.instances, m.source]),
    [
      ['plasma', 6, 'prewarm'],
      ['basalt', 2, 'declared'],
    ],
  )
  assert.equal(p.fits, true)
  assert.equal(p.materials[0].vertexReads, 48)
  assert.equal(p.materials[0].fragmentReads, 22500)
  assert(Object.isFrozen(p.materials))
})

test('select the first supported tier that fits the concurrent shaded area and reads', () => {
  const source = structuredClone(library)
  source.materials.simple = structuredClone(source.materials.plasma)
  const l = link(source)
  const variantProfile = {
    entries: ['HeatedPair'],
    tiers: [
      { id: 'unavailable', requires: { maxTextureDimension2D: 32768 } },
      { id: 'detail' },
      { id: 'light', materials: { plasma: 'simple' } },
    ],
  }
  const workload = {
    ...input,
    plays: { HeatedPair: 4 },
    shaderReads: shaders,
    pixelsByMaterial: { simple: 100 },
    budget: { overdraw: 0.1, textureReads: 0 },
  }
  const selected = report(l, { variantProfile, workload })
  assert.equal(selected.build.tier, 'light')
  assert.equal(selected.workload.fragments, 800)
  assert.equal(selected.workload.textureReads, 0)
  assert.deepEqual(
    selected.workload.attempts.map(a => a.tier),
    ['detail', 'light'],
  )
  assert.deepEqual(
    selected.workload.attempts[0].violations.map(v => v.counter),
    ['overdraw', 'textureReads'],
  )
  assert.equal(selected.workload.materials[0].material, 'simple')
  assert.throws(() => report(l, { variantProfile: { ...variantProfile, tier: 'detail' }, workload }), {
    pointer: '/workload/budget/overdraw',
  })
  assert.equal(l.document.effects[0].layers.cores.settings.output.material, 'plasma')
})
test('nested effects and multiple outputs count each visible draw exactly once', () => {
  const doc = structuredClone(library)
  const settings = doc.effects[0].layers.cores.settings
  settings.outputs = { another: structuredClone(settings.output) }
  doc.effects.push({
    id: 'Duo',
    parts: { first: { effect: 'HeatedPair' }, second: { effect: 'HeatedPair' } },
  })
  const workload = { ...input, plays: { Duo: 2 }, shaderReads: shaders }
  const out = report(link(doc), { workload, variantProfile: { entries: ['Duo'] } })
  assert.equal(out.workload.materials[0].instances, 16)
  assert.equal(out.workload.overdraw, 1)
  assert.equal(out.workload.textureReads, 64 + 30000)
  settings.outputs.another.visible = false
  assert.equal(report(link(doc), { workload }).workload.overdraw, 0.5)
})
test('shader costs are unknown until declared or supplied, including zero-read variants', () => {
  const p = linked.effects.get('HeatedPair')
  const spec = structuredClone(p.materialPlan.specs.plasma)
  delete spec.requirements.sampling
  const program = { ...p, materialPlan: { ...p.materialPlan, specs: { plasma: spec } } }
  const workload = { ...input, plays: { HeatedPair: 1 }, budget: { textureReads: 20000 } }
  const missing = planParticleWorkload([program], workload)
  assert.equal(missing.projection.textureReads, null)
  assert.equal(missing.projection.fits, false)
  assert.equal(missing.projection.materials[0].source, 'unknown')
  spec.requirements.sampling = { vertex: 1, fragment: 2, sceneColor: 3, sceneDepth: 4 }
  const counted = planParticleWorkload([program], workload).projection
  assert.equal(counted.textureReads, 8 + 1250 * 9)
  assert(counted.fits)
  for (const bad of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    spec.requirements.sampling.sceneDepth = bad
    assert.equal(materialProgramSchema.safeParse(spec).success, false)
    assert.throws(() => snapshotSpec(spec), { pointer: '/material/requirements/sampling/sceneDepth' })
  }
})
test('concurrency and invalid coverage fail before planning', () => {
  assert(particleWorkloadSchema.safeParse(input).success)
  assert.throws(() => report(linked, { workload: input, device: { maxPlays: 4 } }), { pointer: '/maxPlays' })
  assert.throws(
    () =>
      report(linked, {
        workload: input,
        device: { pool: { mode: 'auto', concurrency: { expectedPlays: 1 } } },
      }),
    { pointer: '/pool/concurrency/expectedPlays' },
  )
  assert.throws(() => report(linked, { workload: { ...input, plays: { absent: 1 } } }), {
    pointer: '/workload/plays/absent',
  })
  const programs = [...linked.effects.values()]
  for (const wrong of [
    { plays: {} },
    { plays: { HeatedPair: 1.1 } },
    { pixelsPerParticle: -1 },
    { budget: { readz: 1 } },
    { width: 0 },
  ]) {
    const bad = { ...input, ...wrong }
    assert(!particleWorkloadSchema.safeParse(bad).success)
    assert.throws(() => planParticleWorkload(programs, bad))
  }
})

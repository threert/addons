import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Ajv2020 from 'ajv/dist/2020.js'
import {
  variantProfileSchema,
  burstServiceSchema,
  diffusionSchema,
  materialBsdfSchema,
} from '@threert/authoring'
import { link, report } from '@threert/authoring/link'
import { captureBurstService, captureVariantProfile } from '@threert/vfx'
import { resolveDiffusion } from '@threert/materials/authoring'
const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
const testFile = file => read('../../vfx/test/' + file)
const wet = () => testFile('bsdf/WetMetal.library.json')
const profile = tier => ({ ...testFile('device-shading/tiers.json'), tier })
function roundtrip(name, schema, parse, value, invalid) {
  const validate = new Ajv2020({ strict: true }).compile(read('../schemas/' + name + '.schema.json'))
  const data = structuredClone(value)
  assert(validate(data), JSON.stringify(validate.errors))
  assert.deepEqual(schema.parse(data), data)
  const result = parse(data)
  assert.deepEqual(data, value)
  for (const bad of [...invalid, { ...data, unexpected: true }]) {
    assert(!schema.safeParse(bad).success, 'Zod accepted ' + JSON.stringify(bad))
    assert(!validate(bad), 'JSON accepted ' + JSON.stringify(bad))
    assert.throws(() => parse(bad))
  }
  return result
}
test('effect grouping and diffusion use strict, independent WebGPU and Zod definitions', () => {
  const burst = {
    cellSize: 3,
    maxCells: 32,
    maxPending: 1024,
    idleSeconds: 0.8,
    eventHistory: 512,
    effects: {
      Splash: { signal: 'impact', position: 'contact', priority: 1, seed: 73, maxActivations: 128 },
    },
  }
  const frozen = roundtrip('burst-service', burstServiceSchema, captureBurstService, burst, [
    { ...burst, cellSize: 0 },
    { ...burst, maxCells: 4097 },
    { ...burst, maxPending: 1.5 },
    { ...burst, effects: {} },
    { ...burst, effects: { Splash: { signal: 'impact', seed: -1 } } },
    { ...burst, eventHistory: 65537 },
  ])
  assert(Object.isFrozen(frozen.effects.Splash))
  const profile = {
    format: 'threert.diffusion/1',
    distanceMm: [1.25, 0.47, 0.24],
    millimetersPerUnit: 1000,
    strength: 0.73,
    samples: 49,
    depthFalloffMm: 3,
    normalThreshold: 0.3,
  }
  const settings = roundtrip('diffusion', diffusionSchema, resolveDiffusion, profile, [
    { ...profile, samples: 130 },
    { ...profile, distanceMm: [0.1, 0, 0.2] },
    { ...profile, normalThreshold: 1 },
    { ...profile, strength: 1.01 },
    { ...profile, depthFalloffMm: 0 },
    { ...profile, format: 'unknown' },
  ])
  assert.deepEqual(settings, profile)
})
test('per-tier lobe ceilings are enforced by CLI planning without changing catalog or retained controls', () => {
  const source = wet(),
    linked = link(source)
  const cases = [
    ['Full', 3, [], ['patina', 'water']],
    ['Balanced', 2, ['patina'], ['water']],
    ['Lean', 1, ['patina', 'water'], []],
  ]
  const variants = new Set()
  for (const [id, lobes, merged, layers] of cases) {
    const tier = profile(id)
    const parsed = roundtrip('variant-profile', variantProfileSchema, captureVariantProfile, tier, [
      ...[-1, 0.33, '1', true].map(value => ({
        tiers: [{ id: 'Invalid', materialBudget: { each: { lobes: value } } }],
      })),
    ])
    const plan = report(linked, { variantProfile: parsed })
    const mat = plan.materials.WetMetal
    assert.deepEqual(mat.scattering, { lobes, base: 'base', merged, layers })
    assert.equal(mat.textures.puddles.resource, 'WetMask')
    assert.deepEqual(mat.ports, linked.plans.get('WetMetal').spec.ports)
    assert.equal(plan.variants.groups[0].variant, mat.variant)
    assert.equal(plan.build.tier, id)
    variants.add(mat.variant)
  }
  assert.equal(variants.size, 3)
  assert.equal(linked.plans.get('WetMetal').lobeCount, 3)
  assert.deepEqual(linked.document, source)
  assert.deepEqual(source, wet())
})
test('author, device and per-material ceilings apply to final ids using the tighter bound', () => {
  const doc = wet()
  doc.materials.Target = structuredClone(doc.materials.WetMetal)
  doc.materials.Target.source.maxLobes = 2
  const linked = link(doc)
  const get = (lobes, name = 'Target') => ({
    tiers: [
      {
        id: 'Compact',
        materials: { WetMetal: 'Target' },
        materialBudget: { each: { lobes: 5 }, materials: { [name]: { lobes } } },
      },
    ],
  })
  const device = { materialBudget: { each: { lobes: 1 } } }
  const high = report(linked, { variantProfile: get(4) })
  assert.deepEqual(Object.keys(high.materials), ['Target'])
  assert.equal(high.materials.Target.scattering.lobes, 2)
  const low = report(linked, { variantProfile: get(3), device })
  assert.equal(low.materials.Target.scattering.lobes, 1)
  assert.deepEqual(low.materials.Target.scattering.merged, ['patina', 'water'])
  assert.equal(report(linked, { device }).materials.WetMetal.scattering.lobes, 1)
  assert.throws(() => report(linked, { variantProfile: get(0) }), {
    pointer: '/materialBudget/materials/Target/lobes',
  })
  assert.throws(() => report(linked, { variantProfile: get(1, 'WetMetal') }), {
    pointer: '/materialBudget/materials/WetMetal',
  })
  assert.equal(report(linked, { variantProfile: get(1) }).materials.Target.scattering.lobes, 1)
})
test('normal and tangent maps, independent coat rotations, and RGB coefficient ports survive library linkage', () => {
  const doc = wet(),
    source = doc.materials.WetMetal.source
  source.textures.frameMap = { ...source.textures.puddles, resource: 'Frame' }
  source.parameters.angle = { type: 'float', unit: 'radians', min: -2, max: 2, default: 0.3 }
  Object.assign(source.base, {
    anisotropy: 0.69,
    rotation: { param: 'angle' },
    tangentMap: { texture: 'frameMap', strengthChannel: 'b' },
  })
  Object.assign(source.layers[1], {
    anisotropy: 0.27,
    rotation: -0.4,
    normalMap: { texture: 'frameMap', encoding: 'rg', uv: { scale: [3, -2], rotation: 0.7 } },
  })
  const validate = new Ajv2020({ strict: true }).compile(read('../schemas/material-bsdf.schema.json'))
  assert(validate(source), JSON.stringify(validate.errors))
  assert.deepEqual(materialBsdfSchema.parse(source), source)
  const linked = link(doc)
  for (const id of ['Full', 'Balanced', 'Lean']) {
    const mat = report(linked, { variantProfile: profile(id) }).materials.WetMetal
    assert.equal(mat.textures.frameMap.resource, 'Frame')
    assert(mat.ports.includes('angle'))
    assert(mat.requirements.attributes.includes('uv'))
  }
  source.layers[1].normalMap.uv.scale[1] = 0
  assert(!validate(source) && !materialBsdfSchema.safeParse(source).success)
})
test('authoring report exposes stateless capabilities without retaining program internals', () => {
  const src = wet(),
    effect = src.effects[0]
  const solo = report(link(src)).effects.Puddle.stateless
  assert(solo.ok && solo.cost.dispatches === 0 && solo.cost.particles === 1)
  assert.equal(solo.layers, undefined)
  effect.layers.flakes = structuredClone(effect.layers.plate)
  effect.layers.flakes.settings.motion.limit = {
    speed: 2,
    dampen: 0.45,
    drag: 2,
    bySize: false,
    bySpeed: false,
  }
  effect.timeline.spray = { kind: 'burst', layer: 'flakes', count: 12 }
  const mixed = report(link(src)).effects.Puddle.stateless
  assert(!mixed.ok && !mixed.cost)
  assert.deepEqual(mixed.partition, { stateless: ['plate'], runtime: ['flakes'] })
  assert.equal(mixed.reasons[0].pointer, '/layers/flakes/settings/motion/limit')
})

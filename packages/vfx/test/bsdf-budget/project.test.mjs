import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { inspectBsdfProgram as inspect } from '@threert/materials/authoring'
import { simplifyBsdfValues as project } from '@threert/materials/cpu'
import { materials } from './cases.ts'

const wet = JSON.parse(readFileSync(new URL('../bsdf/WetMetal.library.json', import.meta.url))).materials
  .WetMetal.source
const close = (a, b, epsilon = 1e-10) => assert(Math.abs(a - b) < epsilon, a + ' and ' + b)
const coat = (optical, coverage = 0.71) => ({ kind: 'coat', optical, coverage })
const mix = (optical, coverage = 0.37) => ({ kind: 'mix', optical, coverage })
const metal = { color: [0.85, 0.41, 0.13], roughness: 0.35, eta: 1.5, metalness: 1 }
const paint = { color: [0.23, 0.62, 0.71], roughness: 0.69, eta: 1.43, metalness: 0 }
const glass = { roughness: 0.25, eta: 1.6, thickness: 2, absorption: [0.08, 0.37, 0.48] }
const f0 = s => ((s.eta - 1) / (s.eta + 1)) ** 2
const diffuse = (s, i) => s.color[i] * (1 - s.metalness) * (1 - f0(s)) ** 2
const specular = (s, i) => s.metalness * (s.metalColor ?? s.color)[i] + (1 - s.metalness) * f0(s)
const fold = (base, ...layers) => project({ base, layers }, layers.length).base

test('A lower device or asset cap preserves every live layer in order and keeps the cache key structural', () => {
  for (const { source } of materials(wet)) {
    const full = inspect(source)
    assert.deepEqual(full.merged, [])
    for (let cap = 1; cap <= 8; cap++) {
      const p = inspect(source, { maxLobes: cap })
      assert.equal(p.lobeCount, Math.min(cap, 1 + source.layers.length))
      assert.equal(p.lobeCount, p.layers.length + 1)
      assert.deepEqual([...p.merged, ...p.layers], source.layers)
      assert(Object.isFrozen(p.merged))
      assert.deepEqual(p.skipped, [])
      assert.deepEqual(p.spec.parameters, full.spec.parameters)
      assert.deepEqual(p.spec.requirements, full.spec.requirements)
      assert.deepEqual(p.spec.textures, full.spec.textures)
      assert.deepEqual(p.spec, inspect({ ...source, maxLobes: cap }).spec)
      assert.equal(p.spec.variant === full.spec.variant, cap >= full.lobeCount)
    }
  }
  const reduced = inspect(wet, { maxLobes: 1 })
  const edited = structuredClone(wet)
  edited.layers[0].surface.roughness = 0.76
  assert.notEqual(reduced.spec.variant, inspect(edited, { maxLobes: 1 }).spec.variant)
  const altered = structuredClone(wet)
  altered.parameters.wet.default = 0.13
  assert.equal(reduced.spec.variant, inspect(altered, { maxLobes: 1 }).spec.variant)
  for (const maxLobes of [-1, 0, 1.2, 9, Infinity, '2', null]) {
    assert.throws(() => inspect(wet, { maxLobes }), { path: '/options/maxLobes' })
  }
})

test('Cull hidden terms before merging and retain frame textures only if a corresponding layer contributes', () => {
  const base = wet.base
  const brush = { ...wet.layers[0], coverage: 0.8, surface: { ...base, tangentMap: { texture: 'puddles' } } }
  const source = { format: wet.format, base, layers: [brush], textures: wet.textures }
  const limited = inspect(source, { maxLobes: 1 })
  assert.deepEqual(limited.spec.textures, wet.textures)
  assert.throws(() => inspect(source, { maxLobes: 1, attributes: ['position', 'normal'] }), {
    code: 'MISSING_ATTRIBUTE',
  })
  const reveal = { ...brush, id: 'opaque', coverage: 1, surface: base }
  const hidden = inspect(
    { ...source, layers: [brush, reveal, { ...brush, id: 'hidden', coverage: 0 }] },
    { maxLobes: 1 },
  )
  assert.equal(hidden.baseId, 'opaque')
  assert.equal(hidden.lobeCount, 1)
  assert.equal(hidden.spec.textures, undefined)
  assert.deepEqual(hidden.merged, [])
  assert.deepEqual(
    hidden.skipped.map(s => s.reason),
    ['occluded', 'occluded', 'zero'],
  )
})

test('Mix conserves normal-incidence diffuse and specular energy independently, including a tinted conductor', () => {
  const input = { base: metal, layers: [mix(paint)] }
  assert.equal(project(input, 0), input)
  assert.equal(fold(metal, mix(paint, 0)), metal)
  assert.equal(fold(metal, mix(paint, 1)), paint)
  const patina = { ...paint, metalness: 0.31 }
  for (const w of [0.0001, 0.12, 0.5, 0.89, 0.9999]) {
    const result = fold(metal, mix(patina, w))
    for (const channel of [0, 1, 2])
      for (const response of [diffuse, specular]) {
        close(response(result, channel), response(metal, channel) * (1 - w) + response(patina, channel) * w)
      }
    assert(result.roughness > metal.roughness && result.roughness < patina.roughness)
  }
  const equal = fold(paint, mix(paint))
  close(equal.roughness, paint.roughness)
  close(equal.eta, paint.eta)
})

test('Merged coats keep their own reflection, two-pass Beer absorption and exact zero or matched boundaries', () => {
  assert.equal(fold(metal, coat(glass, 0)), metal)
  assert.equal(fold(metal, coat({ ...glass, eta: 1, thickness: 0 })), metal)
  for (const weight of [0.12, 0.73, 1]) {
    const coated = fold(metal, coat(glass, weight))
    const matte = fold(paint, coat(glass, weight))
    for (let i = 0; i < 3; ++i) {
      const through = Math.exp(-2 * glass.thickness * glass.absorption[i]) * (1 - f0(glass)) ** 2
      const transmitted = 1 - weight + weight * through
      close(specular(coated, i), weight * f0(glass) + transmitted * specular(metal, i))
      close(diffuse(matte, i), diffuse(paint, i) * transmitted)
    }
  }
  const opaque = fold(metal, coat({ ...glass, thickness: 1000, absorption: [10000, 10000, 10000] }, 1))
  close(opaque.roughness, glass.roughness)
  for (const c of [0, 1, 2]) close(specular(opaque, c), f0(glass))
})

test('Reversed brush axes agree, crossed equal axes cancel, and seven rotations leave a finite orthogonal frame', () => {
  const framed = (tangent, normal = [0, 0, 1]) => ({ ...metal, frame: { normal, tangent, anisotropy: 0.76 } })
  const base = framed([1, 0, 0])
  close(fold(base, mix(framed([-1, 0, 0]), 0.5)).frame.anisotropy, 0.76)
  const crossed = fold(base, mix(framed([0, -1, 0]), 0.5))
  close(crossed.frame.anisotropy, 0)
  const narrow = base.roughness ** 2,
    broad = narrow + (1 - narrow) * 0.76 ** 2
  close(crossed.roughness ** 2, (narrow + broad) / 2)
  const extreme = fold(
    base,
    ...Array.from({ length: 7 }, (_, i) =>
      mix(framed([0, i % 2 ? -1 : 1, 0], [i % 2 ? -0.8 : 0.8, 0, 0.6]), 0.12 * (i + 1)),
    ),
  )
  const { normal, tangent, anisotropy } = extreme.frame
  close(Math.hypot(...normal), 1)
  close(Math.hypot(...tangent), 1)
  close(
    normal.reduce((v, x, i) => v + x * tangent[i], 0),
    0,
  )
  assert(anisotropy >= 0 && anisotropy <= 1)
})

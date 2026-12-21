import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DataTexture, SRGBColorSpace } from 'three/webgpu'
import { uniform } from 'three/tsl'
import { MaterialTextures } from '@threert/materials'
import {
  inspectBsdfProgram as inspect,
  createBsdfProgram,
  createBsdfMeshMaterial,
  prepareBsdfReference,
} from '@threert/materials/programs'
import { bytes, discarded, errors, eye, materials, samples, texels } from './cases.ts'

const wet = JSON.parse(readFileSync(new URL('../bsdf/WetMetal.library.json', import.meta.url))).materials
  .WetMetal.source
const scenes = materials(wet)
function point(plan, settings, texel) {
  const inputs = Object.fromEntries(
    Object.entries(settings).filter(([name]) => plan.spec.ports.includes(name)),
  )
  return prepareBsdfReference(plan, { inputs, ...(plan.spec.textures && { masks: { puddles: texel } }) })
}

test('Every constrained tier improves directional RGB on copper, brushed bronze and masked glaze', t => {
  for (const item of scenes) {
    const full = inspect(item.source),
      count = full.lobeCount
    const explicit = inspect(item.source, { maxLobes: count })
    assert.deepEqual(full, explicit)
    for (let cap = 1; cap < count; cap++) {
      const projected = inspect(item.source, { maxLobes: cap })
      const control = inspect(discarded(item.source, cap))
      const reduced = errors(),
        removed = errors()
      assert.equal(projected.lobeCount, control.lobeCount)
      for (const s of item.settings)
        for (const texel of texels) {
          const [original, merged, dropped] = [full, projected, control].map(p => point(p, s, texel))
          for (const { light, view } of samples) {
            const [truth, fit, old] = [original, merged, dropped].map(f => f(light, eye(view)))
            for (let c = 0; c < 3; c++) {
              if (item.name === 'Enamel' && texel === texels[0])
                assert.equal(truth.reflected[c], fit.reflected[c])
              assert(Number.isFinite(fit.reflected[c]) && fit.reflected[c] >= 0)
              reduced.add(c, fit.reflected[c] - truth.reflected[c])
              removed.add(c, old.reflected[c] - truth.reflected[c])
            }
          }
        }
      const merge = reduced.result(),
        drop = removed.result()
      t.diagnostic(JSON.stringify({ scene: item.name, cap, merge, drop }))
      assert(merge.mae < drop.mae, item.name + '/' + cap)
    }
  }
})

test('Budget specialization keeps texture leases and live inputs, with actual lighting and cache separation', () => {
  const raw = new DataTexture(Uint8Array.from(bytes), 4, 1),
    gamma = new DataTexture()
  gamma.colorSpace = SRGBColorSpace
  let disposed = 0
  raw.addEventListener('dispose', () => disposed++)
  const table = new MaterialTextures({ WetMask: raw })
  const program = createBsdfProgram(wet, { id: 'Lacquer' }, table)
  const low = program.withMaxLobes(1)
  assert.equal(low.spec.id, program.spec.id)
  assert.equal(low.withMaxLobes(3), low)
  assert.equal(program.withMaxLobes(8), program)
  assert.throws(() => program.withMaxLobes(0))
  assert.throws(() => createBsdfProgram(wet, { maxLobes: 1 }), { code: 'MISSING_TEXTURES' })
  assert.throws(() => prepareBsdfReference(low), { path: '/sample/masks/puddles' })
  const wetness = uniform(0)
  const draws = [program, program.withMaxLobes(2), low].map(p =>
    createBsdfMeshMaterial(p, { inputs: { wet: wetness } }),
  )
  assert.deepEqual(
    draws.map(m => m.setupLightingModel().optics.length),
    [3, 2, 1],
  )
  const copy = draws[2].clone()
  assert.equal(copy.setupLightingModel().optics.length, 1)
  assert.equal(table.stats.references, 3)
  assert.throws(() => table.set('WetMask', gamma), { code: 'INVALID_TEXTURE_SPACE' })
  wetness.value = 0.95
  for (const draw of draws) draw.dispose()
  assert.equal(table.stats.references, 1)
  copy.dispose()
  assert.equal(table.stats.references, 0)
  table.dispose()
  assert.equal(disposed, 0)
  raw.dispose()
  gamma.dispose()
})

test('Seven nested coats reduce to a finite reciprocal lobe at extreme optical depth', () => {
  const source = {
    format: wet.format,
    base: wet.base,
    layers: Array.from({ length: 7 }, (_, i) => ({
      kind: 'coat',
      id: 'film' + i,
      coverage: i === 6 ? 1 : 0.75,
      thicknessMm: 1000,
      absorptionPerMm: i === 6 ? [10000, 10000, 10000] : [10000, 0, 1],
      roughness: 0.5,
      ior: 3,
    })),
  }
  const plan = inspect(source, { maxLobes: 1 })
  assert.equal(plan.merged.length, 7)
  const f = prepareBsdfReference(plan)
  for (const { view, light } of samples) {
    const a = f(eye(view), light).brdf
    const b = f(light, eye(view)).brdf
    for (let i = 0; i < 3; i++) {
      assert(Number.isFinite(a[i]) && a[i] >= 0)
      assert(Math.abs(a[i] - b[i]) < 1e-10)
    }
  }
})

test('White-furnace quadrature stays nonnegative and bounded after fusion', t => {
  const rows = 44,
    columns = 84
  let peak = 0,
    count = 0
  for (const item of scenes)
    for (const maxLobes of [1, 2]) {
      const p = inspect(item.source, { maxLobes })
      // Avoid unresolved mirror spikes in a uniform midpoint quadrature.
      const f = point(p, item.settings[1], texels[3])
      for (const inclination of [0, 0.66, 1.32]) {
        const wo = eye(inclination),
          sum = [0, 0, 0]
        for (let y = 0; y < rows; y++)
          for (let x = 0; x < columns; x++) {
            const z = (y + 0.5) / rows,
              phi = ((x + 0.5) * 2 * Math.PI) / columns
            const radius = Math.sqrt(1 - z * z)
            const wi = [radius * Math.cos(phi), radius * Math.sin(phi), z]
            const response = f(wi, wo)
            if (!x) {
              const reversed = f(wo, wi)
              assert(response.brdf.every((v, c) => Math.abs(v - reversed.brdf[c]) < 1e-10))
            }
            for (let c = 0; c < 3; c++) {
              assert(response.reflected[c] >= 0)
              sum[c] += response.reflected[c]
            }
            count++
          }
        for (const channel of sum) {
          const energy = (channel * 2 * Math.PI) / (rows * columns)
          assert(energy > 0 && energy <= 1)
          peak = Math.max(peak, energy)
        }
      }
    }
  t.diagnostic(JSON.stringify({ count, peak }))
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { vec4 } from 'three/tsl'
import {
  BSDF_FORMAT,
  bsdfLimits,
  createBsdfMeshMaterial,
  createBsdfProgram,
  inspectBsdfProgram,
  prepareBsdfReference,
  prepareBsdfTransmission,
  type BsdfMedium,
  type BsdfRGB,
  type MaterialBsdf,
} from '@threert/materials/programs'

const normal: BsdfRGB = [0, 0, 1]
const clear: BsdfMedium = { id: 'glass', ior: 1.5, thicknessMm: 2, absorptionPerMm: [0, 0, 0] }
const haze: BsdfMedium = {
  ...clear,
  id: 'haze',
  absorptionPerMm: [0.1, 0.2, 0.3],
  scatteringPerMm: [1, 2, 3],
  forwardFraction: 0.75,
}
function document(media: readonly BsdfMedium[], fields: Partial<MaterialBsdf['base']> = {}): MaterialBsdf {
  return {
    format: BSDF_FORMAT,
    base: { color: [1, 1, 1], ior: 1.5, transmission: 1, roughness: 0.36, metalness: 0, media, ...fields },
    layers: [],
  }
}
const trace = (source: MaterialBsdf, view: BsdfRGB = normal) =>
  prepareBsdfTransmission(inspectBsdfProgram(source))(view)
const near = (actual: number, expected: number, tol = 1e-10) =>
  assert(Math.abs(actual - expected) < tol, actual + ' vs ' + expected)
const equal = (a: BsdfRGB, b: BsdfRGB) => a.forEach((x, i) => near(x, b[i]))

test('An absorbing substrate, two dielectric boundaries and forward scattering share one energy budget', () => {
  const substrate = { thickness: 2, attenuationColor: [0.5, 1, 1] as const, attenuationDistance: 2 }
  const result = trace(document([haze, { ...clear, ior: 1 }], substrate))
  near(result.rays[0].length, 2.004)
  equal(result.rays[0].offset, [0, 0, -2.004])
  const segments = result.rays[0].segments!
  assert.deepEqual(
    segments.map(s => s.id),
    ['haze', 'glass'],
  )
  near(segments[0].interfaceTransmission, 1)
  near(segments[1].interfaceTransmission, 0.96)
  for (const [i, channel] of result.transmittance.entries()) {
    const factor = substrate.attenuationColor[i] * 0.96 ** 2 * Math.exp(-0.2 * (i + 1))
    near(result.direct![i], factor * Math.exp(-2 * (i + 1)))
    near(channel, factor * Math.exp(-0.5 * (i + 1)))
    near(result.direct![i] + result.scattered![i], channel)
  }
  const split = trace(
    document(
      [
        { ...haze, thicknessMm: 0.25 },
        { ...haze, id: 'mist', thicknessMm: 1.75 },
        { ...clear, ior: 1 },
      ],
      substrate,
    ),
  )
  equal(split.transmittance, result.transmittance)
  equal(split.direct!, result.direct!)
})

test('Parallel regions obey Snell refraction, respect interface order and stop at total internal reflection', () => {
  const view: BsdfRGB = [0.6, 0, 0.8]
  const result = trace(document([clear]), view)
  const cosine = Math.sqrt(1 - (0.6 / 1.5) ** 2)
  near(result.rays[0].segments![0].lengthMm, 2 / cosine)
  equal(result.rays[0].offset, [(-0.002 * 0.6) / (cosine * 1.5), 0, -0.002])
  const other = { ...clear, id: 'water', ior: 1.33 }
  assert.notEqual(
    trace(document([clear, other])).transmittance[0],
    trace(document([other, clear])).transmittance[0],
  )
  const air = { ...clear, id: 'air', ior: 0.5 }
  const blocked = trace(document([clear, air, haze]), view)
  equal(blocked.transmittance, [0, 0, 0])
  assert.equal(blocked.rays[0].segments?.length, 2)
  assert.equal(blocked.rays[0].segments?.[1].totalInternalReflection, true)
  equal(trace(document([clear, { ...air, thicknessMm: 0 }]), view).transmittance, result.transmittance)
})

test('Integrated reflected and transmitted energy stays bounded at multiple lobe budgets', () => {
  const doc: MaterialBsdf = {
    ...document([haze], { transmission: 0.7 }),
    layers: [
      {
        id: 'shell',
        kind: 'coat',
        ior: 1.4,
        coverage: 0.7,
        roughness: 0.38,
        thicknessMm: 0.5,
        absorptionPerMm: [0.1, 0.1, 0.1],
      },
    ],
  }
  for (const maxLobes of [1, 2]) {
    const program = inspectBsdfProgram(doc, { maxLobes })
    const reflect = prepareBsdfReference(program)
    const total = [...prepareBsdfTransmission(program)(normal).transmittance]
    const steps = 1024
    for (let j = 0; j < steps; j++) {
      const z = (j + 0.5) / steps
      const light: BsdfRGB = [Math.sqrt(1 - z * z), 0, z]
      reflect(light, normal).reflected.forEach((v, i) => {
        total[i] += (v * 2 * Math.PI) / steps
      })
    }
    assert(total.every(v => v > 0 && v <= 1))
  }
  const opaque: MaterialBsdf = {
    ...doc,
    layers: [
      { id: 'paint', kind: 'mix', coverage: 1, surface: { color: [1, 0, 0], roughness: 0.9, metalness: 0 } },
    ],
  }
  assert.equal(inspectBsdfProgram(opaque).spec.requirements.sampling?.sceneColor, 0)
  assert.deepEqual(trace(opaque).rays, [])
})

test('Only live scattering takes a second sample per dispersed ray, regardless of the number of regions', () => {
  const black: BsdfRGB = [0, 0, 0]
  for (const [m, taps] of [
    [haze, 2],
    [{ ...haze, forwardFraction: 0 }, 1],
    [{ ...haze, scatteringPerMm: black }, 1],
    [{ ...haze, thicknessMm: 0 }, 1],
  ] as const) {
    for (const dispersion of [0, 0.8]) {
      const program = createBsdfProgram(document([m, clear], { dispersion }))
      let reads = 0
      const material = createBsdfMeshMaterial(program, {
        sceneColor: () => {
          reads++
          return vec4(1)
        },
      })
      material.dispose()
      assert.equal(reads, (dispersion ? 3 : 1) * taps)
      assert.deepEqual(program.spec.requirements.sampling, {
        vertex: 0,
        fragment: 0,
        sceneDepth: 0,
        sceneColor: reads,
      })
    }
  }
  const renamed = inspectBsdfProgram(document([{ ...haze, id: 'fog' }]))
  assert.equal(renamed.spec.variant, inspectBsdfProgram(document([haze])).spec.variant)
  const saturated = trace(document([{ ...haze, absorptionPerMm: [10000, 10000, 10000], thicknessMm: 1000 }]))
  equal(saturated.transmittance, black)
})

test('A packed texture can drive a frame, a mask and a medium without duplicate UV reads', () => {
  const doc: MaterialBsdf = {
    ...document([{ ...clear, scatteringPerMm: { node: 'data', channels: 'rgb' } }], {
      normalMap: { texture: 'packed' },
    }),
    textures: { packed: { resource: 'image', type: 'texture2d', stage: 'fragment', colorSpace: 'none' } },
    nodes: { data: { sample: 'packed', uv: { input: 'uv' } } },
    layers: [
      {
        kind: 'mix',
        id: 'paint',
        coverage: 0.5,
        mask: { texture: 'packed', channel: 'a' },
        surface: { color: [0, 1, 0], roughness: 0.8, metalness: 0 },
      },
    ],
  }
  const program = inspectBsdfProgram(doc)
  assert.equal(program.spec.requirements.sampling?.fragment, 1)
  let reads = 0
  const result = prepareBsdfTransmission(program, {}, () => {
    reads++
    return [0.5, 0.5, 1, 0]
  })(normal)
  assert.equal(reads, 1)
  near(result.transmittance[0], 0.96 * Math.exp(-0.5))
  const tiled = inspectBsdfProgram({
    ...doc,
    base: { ...doc.base, normalMap: { texture: 'packed', uv: { scale: [2, 2] } } },
  })
  assert.equal(tiled.spec.requirements.sampling?.fragment, 2)
})

test('Every region is validated before culling, including duplicates and incorrect physical units', () => {
  const fail = (input: unknown, path: string) => assert.throws(() => inspectBsdfProgram(input), { path })
  fail(document([]), '/base/media')
  fail(
    document(Array.from({ length: bsdfLimits.media + 1 }, (_, i) => ({ ...clear, id: 'region' + i }))),
    '/base/media',
  )
  fail(document([clear, clear]), '/base/media/1/id')
  fail(document([clear], { transmission: 0 }), '/base/media')
  fail(document([{ ...clear, thicknessMm: 0, ior: 0 }]), '/base/media/0/ior')
  fail(document([{ ...clear, forwardFraction: 0.8 }]), '/base/media/0/forwardFraction')
  fail(
    {
      ...document([{ ...haze, scatteringPerMm: { param: 'coeff' } }]),
      parameters: { coeff: { type: 'vec3', unit: 'mm', default: [1, 1, 1], min: 0, max: 2 } },
    },
    '/base/media/0/scatteringPerMm/param',
  )
})

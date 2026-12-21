import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DataTexture } from 'three/webgpu'
import { float, vec3, vec4 } from 'three/tsl'
import { MaterialTextures } from '@threert/materials'
import {
  createBsdfMeshMaterial,
  createBsdfProgram,
  inspectBsdfProgram as inspect,
  prepareBsdfReference as reflect,
  prepareBsdfTransmission as transmit,
} from '@threert/materials/programs'

const doc = JSON.parse(readFileSync(new URL('Crystal.library.json', import.meta.url), 'utf8'))
const source = doc.materials.Crystal.source
const budgets = [3, 2, 1]
const normal = [0, 0, 1]
const point = (r, g, inputs = {}) => ({ masks: { pattern: [r, g, 0.63, 1] }, inputs })
const eye = cosine => [Math.sqrt(1 - cosine ** 2), 0, cosine]
const f0 = n => ((n - 1) / (n + 1)) ** 2
function close(actual, expected, eps = 2e-12) {
  assert.equal(actual.length, expected.length)
  actual.forEach((x, i) => assert(Math.abs(x - expected[i]) <= eps, x + ' != ' + expected[i]))
}

test('An independent normal-incidence calculation resolves RGB glass, metal holes and single-pass finish', () => {
  const defaults = Object.fromEntries(Object.entries(source.parameters).map(([k, p]) => [k, p.default]))
  const coat = source.layers[1]
  for (const maxLobes of budgets) {
    const plan = inspect(source, { maxLobes })
    for (const [r, g] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [0.46, 0.83],
      [1, 1],
    ]) {
      for (const adjustments of [
        {},
        { inlay: 1, polish: 0 },
        { transmission: 0 },
        {
          transmission: 0.67,
          thickness: 0.24,
          attenuationDistance: 1.2,
          attenuationColor: [0.45, 0.1, 1],
          ior: 1.39,
        },
      ]) {
        const p = { ...defaults, ...adjustments }
        const k = p.transmission * (1 - f0(p.ior)) * (1 - p.inlay * r)
        const expected = source.base.color.map((channel, i) => {
          const glass = p.attenuationColor[i] ** (p.thickness / p.attenuationDistance)
          const finish = (1 - f0(coat.ior)) * Math.exp(-coat.thicknessMm * coat.absorptionPerMm[i])
          return channel * k * glass * (1 - p.polish * g * (1 - finish))
        })
        close(transmit(plan, point(r, g, adjustments))(normal).transmittance, expected)
      }
    }
  }
})

test('Budget reduction keeps the original crystal rays and mask-controlled transmission at oblique angles', () => {
  const plans = budgets.map(maxLobes => inspect(source, { maxLobes }))
  for (const [r, g] of [
    [0, 0],
    [0.25, 0.82],
    [0.85, 0.1],
    [1, 1],
  ]) {
    const sample = point(r, g, { inlay: 1 })
    const [full, ...reduced] = plans.map(plan => transmit(plan, sample))
    for (const z of [1, 0.84, 0.45, 0.23, 0.08]) {
      const view = eye(z)
      const expected = full(view)
      if (r === 1) close(expected.transmittance, [0, 0, 0])
      else assert(expected.transmittance.every(x => x > 0))
      for (const trace of reduced) {
        const actual = trace(view)
        assert.deepEqual(actual.rays, expected.rays)
        close(actual.transmittance, expected.transmittance)
      }
    }
  }
})

test('Back-facing fitted normals cannot consume the uncovered crystal energy at a grazing view', () => {
  const data = structuredClone(source)
  data.layers[0].surface.normal = data.layers[1].normal = [-0.42, 0, 0.91]
  const sample = point(0.5, 0.5)
  const view = [0.98, 0, 0.18]
  const [expected, ...reduced] = budgets.map(maxLobes => transmit(inspect(data, { maxLobes }), sample)(view))
  assert(expected.transmittance.every(x => x > 0.07))
  for (const actual of reduced) close(actual.transmittance, expected.transmittance)
})

test('A live metal endpoint keeps the original conductor F0 and leaves no dielectric transmission', () => {
  const data = structuredClone(source)
  data.base.metalness = { param: 'alloy' }
  data.parameters.alloy = { type: 'float', unit: 'ratio', min: 0, max: 1, default: 1 }
  const light = [0.28, -0.51, 0.86],
    view = eye(0.68)
  for (const maxLobes of budgets) {
    const plan = inspect(data, { maxLobes })
    const samples = [0, 0.35, 1].map(transmission => point(0.43, 0.24, { transmission }))
    const control = reflect(plan, samples[0])(light, view)
    for (const sample of samples) {
      close(transmit(plan, sample)(view).transmittance, [0, 0, 0])
      close(reflect(plan, sample)(light, view).specular, control.specular)
    }
    const both = point(0, 0, { alloy: 0.38, transmission: 0.77 })
    const glass = point(0, 0, { alloy: 0, transmission: 0.77 })
    close(
      transmit(plan, both)(view).transmittance,
      transmit(plan, glass)(view).transmittance.map(x => x * 0.62),
    )
  }
})

test('Native material specialization preserves live optics and texture leases, inert variants never sample', () => {
  const texture = new DataTexture(new Uint8Array([128, 180, 0, 255]), 1, 1)
  const table = new MaterialTextures({ InlayMask: texture })
  const program = createBsdfProgram(source, {}, table)
  let calls = 0
  const sceneColor = () => {
    calls++
    return vec4(1)
  }
  try {
    for (const maxLobes of budgets) {
      const tier = program.withMaxLobes(maxLobes)
      const inputs = { transmission: float(0), attenuationColor: vec3(0.2, 0.6, 0.95) }
      const material = createBsdfMeshMaterial(tier, { inputs, sceneColor })
      try {
        assert.equal(tier.lobeCount, maxLobes)
        assert.equal(material.useTransmission, true)
        assert.equal(material.useDispersion, true)
        for (const key of [
          'transmission',
          'ior',
          'thickness',
          'dispersion',
          'attenuationColor',
          'attenuationDistance',
        ]) {
          assert(material[key + 'Node']?.isNode, key)
        }
        assert.equal(table.stats.references, 1)
      } finally {
        material.dispose()
      }
      assert.equal(table.stats.references, 0)
      assert.throws(() => createBsdfMeshMaterial(tier, { sceneColor: () => vec3(1) }), {
        path: '/context/sceneColor',
      })
      assert.equal(table.stats.references, 0)
    }
    assert.equal(calls, 9)
    const plain = {
      format: source.format,
      base: { color: [1, 1, 1], roughness: 0.2, metalness: 0 },
      layers: [],
    }
    for (const fields of [{}, { transmission: 0, dispersion: 1 }, { transmission: 1, metalness: 1 }]) {
      const opaque = createBsdfProgram({ ...plain, base: { ...plain.base, ...fields } })
      const material = createBsdfMeshMaterial(opaque, { sceneColor })
      assert.equal(material.useTransmission, false)
      assert.equal(material.transmissionNode, null)
      assert.equal(calls, 9)
      material.dispose()
    }
    const single = createBsdfProgram({ ...plain, base: { ...plain.base, transmission: 1, dispersion: 0 } })
    const material = createBsdfMeshMaterial(single, { sceneColor })
    assert.equal(material.useDispersion, false)
    assert.equal(calls, 10)
    material.dispose()
  } finally {
    table.dispose()
    texture.dispose()
  }
})

test('White furnace bounds hemispherical front reflection plus one background path at all three tiers', t => {
  // Keep peaks broad enough to resolve by uniform midpoint integration in
  // (cosine, azimuth). A white background contributes once per viewing ray.
  const white = structuredClone(source)
  Object.assign(white.base, { color: [1, 1, 1], roughness: 0.42 })
  Object.assign(white.layers[0].surface, { color: [1, 1, 1], roughness: 0.51 })
  Object.assign(white.layers[1], { roughness: 0.48, absorptionPerMm: [0, 0, 0] })
  const rows = 48,
    cols = 80
  const incident = []
  for (let row = 0; row < rows; row++) {
    const z = (row + 0.5) / rows,
      radius = Math.sqrt(1 - z * z)
    for (let col = 0; col < cols; col++) {
      const phi = (2 * Math.PI * (col + 0.5)) / cols
      incident.push([radius * Math.cos(phi), radius * Math.sin(phi), z])
    }
  }
  let peak = 0,
    count = 0
  const cases = [
    [0, 0, 1],
    [0.33, 0.9, 0.8, -0.42],
    [0.83, 0.5, 0.5],
    [0.12, 0.83, 0.95, 0.42],
    [1, 1, 1],
  ]
  for (const [r, g, transmission, tilt] of cases) {
    const stack = structuredClone(white)
    if (tilt) {
      stack.layers[0].surface.normal = [tilt, 0, 0.91]
      stack.layers[1].normal = [-0.16, 0.32, 0.94]
    }
    for (const maxLobes of budgets) {
      const plan = inspect(stack, { maxLobes })
      const sample = point(r, g, { inlay: 1, polish: 1, transmission, attenuationDistance: 0 })
      const front = reflect(plan, sample),
        behind = transmit(plan, sample)
      for (const z of [1, 0.78, 0.45, 0.21, 0.1]) {
        const view = eye(z)
        const sum = [0, 0, 0]
        for (const light of incident) {
          const { reflected } = front(light, view)
          for (let c = 0; c < 3; c++) sum[c] += reflected[c]
          count++
        }
        const transmitted = behind(view).transmittance
        for (let c = 0; c < 3; c++) {
          const total = transmitted[c] + sum[c] * ((2 * Math.PI) / incident.length)
          assert(total >= 0 && total <= 1.002, JSON.stringify({ total, r, g, z, transmission, maxLobes }))
          if (r === 0 && g === 0 && z === 1) assert(total > 0.99)
          peak = Math.max(total, peak)
        }
      }
    }
  }
  t.diagnostic(count + ' incident directions, peak white response ' + peak.toFixed(6))
})

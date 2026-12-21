import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { DataTexture } from 'three/webgpu'
import { float, vec2, vec3, vec4 } from 'three/tsl'
import { materialBsdfSchema } from '@threert/authoring'
import { link } from '@threert/authoring/link'
import { MaterialTextures } from '@threert/materials'
import { MaterialProgramCache } from '@threert/materials/programs'
import {
  BSDF_FORMAT,
  createBsdfMeshMaterial,
  createBsdfProgram,
  inspectBsdfProgram as inspect,
  prepareBsdfReference,
  prepareBsdfTransmission,
} from '@threert/materials/programs'

const doc = JSON.parse(readFileSync(new URL('Prism.library.json', import.meta.url), 'utf8'))
const source = doc.materials.Prism.source
const normal = [0, 0, 1],
  view = [-0.2, 0.18, 0.9],
  light = [0.3, -0.1, 0.93]
const clear = { color: [1, 1, 1], roughness: 0.26, metalness: 0, ior: 1.5, thickness: 0.7, transmission: 1 }
const stack = (extra = {}, layers = []) => ({ format: BSDF_FORMAT, base: { ...clear, ...extra }, layers })
const trace = (extra, sample) => prepareBsdfTransmission(inspect(stack(extra)), sample)
const near = (x, y, eps = 1e-10) => assert(Math.abs(x - y) < eps * Math.max(1, x, y), x + ' vs ' + y)
const close = (a, b) => a.forEach((v, i) => near(v, b[i]))
const dot = (a, b) => a.reduce((r, v, i) => r + v * b[i], 0)
const normalize = v => v.map(k => k / Math.hypot(...v))

test('Authored prism links all live controls and classifies the native backdrop before drawing', () => {
  assert.deepEqual(link(doc).document, doc)
  assert.deepEqual(materialBsdfSchema.parse(source), source)
  for (const maxLobes of [3, 2, 1]) {
    const { spec } = inspect(source, { maxLobes })
    assert.equal(spec.requirements.lighting, 'transmission')
    assert.equal(spec.requirements.sceneColor, undefined)
    assert.equal(spec.render.resources[0].kind, 'opaque-backdrop')
    assert.equal(spec.render.blend, 'opaque')
    assert.equal(spec.parameters.depth.unit, 'localUnits')
    assert.equal(spec.parameters.distance.unit, 'worldUnits')
    assert.equal(spec.parameters.absorb.unit, 'linear-srgb')
  }
  const opaque = inspect(stack({ transmission: 0 }))
  const metal = inspect(stack({ metalness: 1 }))
  for (const p of [opaque, metal]) {
    assert.equal(p.spec.requirements.lighting, 'lit')
    assert.deepEqual(p.spec.render.resources, [])
    assert.deepEqual(prepareBsdfTransmission(p)(normal), { transmittance: [0, 0, 0], rays: [] })
  }
  const dynamic = structuredClone(source)
  dynamic.parameters.amount.default = 0
  dynamic.parameters.metallic.default = 1
  assert.equal(inspect(dynamic).spec.requirements.lighting, 'transmission')
})

test('Snell direction, channel spread, model scale, local thickness and Beer distance agree independently', () => {
  const c = [0.16, 0.64, 1],
    scale = [2, 0.71, 1.4],
    eta = 1.73
  const wo = normalize([0.48, 0.39, 0.78]),
    radial = Math.hypot(wo[0], wo[1])
  const result = trace({ ior: eta, dispersion: 0.94, attenuationColor: c, attenuationDistance: 1.42 })(
    wo,
    normal,
    scale,
  )
  assert.deepEqual(
    result.rays.map(r => r.channel),
    ['r', 'g', 'b'],
  )
  for (const [i, ray] of result.rays.entries()) {
    near(ray.ior, eta + (i - 1) * 0.025 * 0.94 * (eta - 1))
    const d = ray.offset.map((x, k) => x / (clear.thickness * scale[k]))
    const refracted = Math.asin(radial / ray.ior)
    near(Math.acos(-d[2]), refracted)
    near(d[0] * wo[1] - d[1] * wo[0], 0)
    near(Math.hypot(...d), 1)
    assert(dot(wo, d) < 0)
    near(ray.length, Math.hypot(...ray.offset))
  }
  const plain = trace({ ior: eta, dispersion: 0.94 })(wo, normal, scale)
  close(
    result.transmittance,
    plain.transmittance.map((x, i) => x * c[i] ** (result.rays[i].length / 1.42)),
  )
  const matched = trace({ ior: 1, dispersion: 1 })(wo)
  close(matched.transmittance, [1, 1, 1])
  for (const ray of matched.rays) {
    close(
      ray.offset,
      wo.map(k => -clear.thickness * k),
    )
    near(ray.lodFactor, 0)
  }
  const nondispersive = trace({ dispersion: 0 })(wo)
  assert.equal(nondispersive.rays.length, 1)
  near(nondispersive.rays[0].lodFactor, clear.roughness)
})

test('Thickness zero, zero absorption distance, black channels and speculative back-face samples stay finite', () => {
  const absorb = { attenuationColor: [0, 0.16, 0.81], attenuationDistance: 1 }
  close(trace({ ...absorb, thickness: 0 })(normal).transmittance, [0.96, 0.96, 0.96])
  close(trace({ ...absorb, attenuationDistance: 0 })(normal).transmittance, [0.96, 0.96, 0.96])
  close(trace({ ...absorb, thickness: 1 })(normal).transmittance, [0, 0.96 * 0.16, 0.96 * 0.81])
  close(trace({ ...absorb, thickness: 1 })(normal, normal, [1, 1, 2]).transmittance, [
    0,
    0.96 * 0.16 ** 2,
    0.96 * 0.81 ** 2,
  ])
  const dark = trace({ ior: Math.SQRT2 })([0, 0, -1])
  close(dark.transmittance, [0, 0, 0])
  assert(dark.rays[0].offset.every(Number.isFinite))
  const extreme = trace({ ...absorb, thickness: 1e6, attenuationDistance: 1e-30 })(normal)
  close(extreme.transmittance, [0, 0, 0])
  assert.throws(() => trace({})(normal, normal, [0, -1, 1]), { path: '/scale' })
  assert.throws(() => trace({})(normal, normal, [1, 1]), { path: '/scale' })
  assert.throws(() => trace({})([0, 0, 0]), RangeError)
})

test('A dielectric gives up only diffuse power. Original brass specular survives every transmission setting', () => {
  const tinted = { color: [0.9, 0.5, 0.24], metalness: 0.46 }
  const opaque = prepareBsdfReference(inspect(stack({ ...tinted, transmission: 0 })))(light, view)
  for (const transmission of [0, 0.25, 0.67, 1]) {
    const data = stack({ ...tinted, transmission })
    const current = prepareBsdfReference(inspect(data))(light, view)
    close(current.specular, opaque.specular)
    close(
      current.diffuse,
      opaque.diffuse.map(v => v * (1 - transmission)),
    )
    const volume = prepareBsdfTransmission(inspect(data))(normal)
    close(
      volume.transmittance,
      tinted.color.map(c => 0.96 * c * transmission * (1 - tinted.metalness)),
    )
  }
  for (const maxLobes of [3, 2, 1]) {
    const p = inspect(source, { maxLobes })
    const go = (inputs, r, g) => prepareBsdfTransmission(p, { inputs, masks: { etch: [r, g, 0, 1] } })(view)
    close(go({}, 1, 0.3).transmittance, [0, 0, 0])
    close(go({ metallic: 1 }, 0, 0).transmittance, [0, 0, 0])
    close(go({ amount: 0 }, 0, 0.5).transmittance, [0, 0, 0])
    const clear = go({}, 0, 0),
      coated = go({ film: 1 }, 0, 1),
      partial = go({}, 0.54, 1)
    assert(coated.transmittance.every((v, i) => v > 0 && v < clear.transmittance[i]))
    assert(partial.transmittance.every((v, i) => v > 0 && v < coated.transmittance[i]))
    // A budget merge may alter reflection, but not the ray's origin, direction or dispersion.
    assert.deepEqual(clear.rays, partial.rays)
    assert.deepEqual(clear.rays, go({ angle: 1.8, ink: 0.7 }, 1, 0).rays)
  }
})

test('An independent base normal map steers refraction. The mix axis does not bend the crystal', () => {
  const map = { texture: 'etch', encoding: 'rg', uv: { scale: [-1, 1], offset: [1, 0] } }
  const data = { ...stack({ normalMap: map }), textures: source.textures }
  const calls = []
  const sample = { uv: [0.2, 0.75], tangent: [0, 1, 0, -1] }
  const value = prepareBsdfTransmission(inspect(data), sample, (key, uv) => {
    calls.push({ key, uv })
    return [0.75, 0.5, 1, 1]
  })(normal)
  assert.deepEqual(calls, [{ key: 'etch', uv: [0.8, 0.75] }])
  const rotated = trace({ normal: [0, -0.5, Math.sqrt(0.75)] })(normal)
  close(value.rays[0].offset, rotated.rays[0].offset)
  close(value.transmittance, rotated.transmittance)
})

test('Invalid scene samplers release leases. Cloning reuses the scene graph and copying an opaque material disables it', () => {
  const tex = new DataTexture()
  const table = new MaterialTextures({ Etch: tex })
  const program = createBsdfProgram(source, {}, table)
  for (const sceneColor of [null, false, () => vec3(0), () => 0, () => undefined]) {
    assert.throws(() => createBsdfMeshMaterial(program, { sceneColor }), {
      code: 'INVALID_SAMPLER',
      path: '/context/sceneColor',
    })
    assert.equal(table.stats.references, 0)
  }
  assert.throws(
    () =>
      createBsdfMeshMaterial(program, {
        sceneColor() {
          throw new Error('scene offline')
        },
      }),
    /scene offline/,
  )
  assert.equal(table.stats.references, 0)
  let calls = 0
  const sceneColor = (uv, lod) => {
    calls++
    assert(uv.isNode && lod.isNode)
    return vec4(uv, lod, 1)
  }
  const mat = createBsdfMeshMaterial(program, { sceneColor })
  assert.equal(calls, 3)
  const clone = mat.clone()
  assert.equal(calls, 3)
  assert(mat.useTransmission && clone.useTransmission && mat.useDispersion && clone.useDispersion)
  assert.equal(clone.transmissionNode, mat.transmissionNode)
  assert.equal(table.stats.references, 1)
  mat.dispose()
  assert.equal(table.stats.references, 1)
  const opaque = createBsdfMeshMaterial(createBsdfProgram(stack({ transmission: 0 })), { sceneColor })
  clone.copy(opaque)
  assert.equal(calls, 3)
  assert.equal(table.stats.references, 0)
  assert.equal(clone.transmissionNode, null)
  assert.equal(clone.transmission, 0)
  assert(!clone.useTransmission && !clone.useDispersion)
  const mono = createBsdfMeshMaterial(createBsdfProgram(stack()), { sceneColor })
  assert.equal(calls, 4)
  assert(!mono.useDispersion)
  mono.dispose()
  clone.dispose()
  opaque.dispose()
  table.dispose()
  tex.dispose()
})

test('Material cache separates native fallback, sampler identity and a shared method bound to different scene copies', () => {
  const p = createBsdfProgram(stack())
  const cache = new MaterialProgramCache()
  const shared = {
    inputs: {},
    uv: vec2(0.5),
    time: float(0),
    normal: vec3(0, 0, 1),
    view: vec3(0, 0, 1),
    position: vec3(0),
    depth: float(1),
    tint: vec4(1),
  }
  const receivers = []
  function sceneColor() {
    receivers.push(this.label)
    return vec4(1)
  }
  const first = { ...shared, sceneColor, label: 'A' },
    second = { ...shared, sceneColor, label: 'B' }
  const native = cache.acquire(p, shared),
    a = cache.acquire(p, first),
    again = cache.acquire(p, first)
  const b = cache.acquire(p, second)
  assert.notEqual(native.material, a.material)
  assert.equal(a.material, again.material)
  assert.notEqual(a.material, b.material)
  assert.deepEqual(receivers, ['A', 'B'])
  assert.equal(cache.stats.entries, 3)
  for (const lease of [native, a, again, b]) lease.release()
  assert.equal(cache.stats.entries + cache.stats.references, 0)
  cache.dispose()
})

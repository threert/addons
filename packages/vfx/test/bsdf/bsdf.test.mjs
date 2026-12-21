import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DataTexture, NoColorSpace, SRGBColorSpace } from 'three/webgpu'
import { float, vec2, vec3, vec4, uniform } from 'three/tsl'
import { materialProgramSchema } from '@threert/authoring'
import { materialBsdfSchema } from '@threert/authoring'
import { link, report } from '@threert/authoring/link'
import { MaterialTextures } from '@threert/materials'
import { MaterialProgramCache } from '@threert/materials/programs'
import {
  BSDF_FORMAT,
  createBsdfProgram,
  createBsdfMeshMaterial,
  inspectBsdfProgram as inspect,
  prepareBsdfReference,
  evaluateBsdf,
} from '@threert/materials/programs'

const document = JSON.parse(readFileSync(new URL('WetMetal.library.json', import.meta.url), 'utf8'))
const source = document.materials.WetMetal.source
const wet = { masks: { puddles: [1, 0, 0, 1] } }
const normal = [0, 0, 1],
  light = [0.48, -0.07, 0.83],
  eye = [-0.22, 0.02, 0.998]
const brass = { color: [0.91, 0.64, 0.28], roughness: 0.43, metalness: 1 }
const paint = { color: [0.18, 0.064, 0.84], roughness: 0.83, metalness: 0 }
const base = (layers = [], surface = brass) => ({ format: BSDF_FORMAT, base: surface, layers })
const mix = { kind: 'mix', id: 'paint', coverage: 0.43, surface: paint }
const film = {
  kind: 'coat',
  id: 'oil',
  coverage: 0.72,
  ior: 1.52,
  roughness: 0.26,
  thicknessMm: 1.5,
  absorptionPerMm: [0.08, 0.52, 0.4],
}
const reference = (src, sample) => prepareBsdfReference(inspect(src), sample)
const near = (a, b, eps = 1e-11) => assert(Math.abs(a - b) <= eps * Math.max(1, a, b), a + ' vs ' + b)
function close(a, b) {
  a.forEach((v, i) => near(v, b[i]))
}

test('The authoring linker resolves the fixture and all three live pool bindings', () => {
  const linked = link(document)
  assert.deepEqual(linked.document, document)
  const device = JSON.parse(readFileSync(new URL('../tempered/webgpu.json', import.meta.url), 'utf8'))
  const plan = report(linked, { device })
  assert(plan.ok)
  assert.equal(plan.materials.WetMetal.family, 'LayeredBsdfMaterial@1')
  assert.deepEqual(plan.effects.Puddle.bindings.map(b => b.input).sort(), ['oxide', 'waterDepth', 'wet'])
  assert.equal(plan.executionProfile.pool.mode, 'required')
})

test('Strict JSON, physical units, source snapshots and exact diagnostics on inactive layers', () => {
  const raw = structuredClone(source),
    plan = inspect(raw)
  assert.deepEqual(materialBsdfSchema.parse(raw), raw)
  assert.deepEqual(materialProgramSchema.parse(plan.spec), plan.spec)
  raw.layers[0].surface.color[0] = 0.999
  assert.deepEqual(JSON.parse(JSON.stringify(plan.source)), source)
  assert(Object.isFrozen(plan.layers[0].surface.color))
  assert.equal(plan.spec.parameters.waterDepth.unit, 'mm')
  assert.equal(plan.spec.parameters.pigment.unit, '1/mm')
  assert.equal(plan.spec.requirements.lighting, 'lit')
  assert.equal(plan.lobeCount, 3)
  assert.throws(() => inspect(source, { attributes: ['position', 'normal'] }), {
    path: '/geometry/attributes',
  })
  for (const [path, value] of [
    ['base/color/1', 1.01],
    ['base/roughness', -0.01],
    ['layers/1/id', 'patina'],
    ['layers/1/absorptionPerMm/param', 'wet'],
    ['layers/1/thicknessMm/param', 'wet'],
    ['layers/1/mask/texture', 'missing'],
    ['layers/1/mask/channel', 'x'],
    ['layers/1/ior', 0.999],
    ['layers/1/absorptionPerMm', [0, 1]],
    ['layers/1/coverage', 1.1],
    ['layers/1/thicknessMm', -1],
    ['textures/puddles/colorSpace', 'srgb'],
    ['textures/puddles/stage', 'vertex'],
    ['maxLobes', 0],
    ['maxLobes', 1.5],
    ['maxLobes', 9],
    ['base/normal', [0, 0, 0]],
  ]) {
    const data = structuredClone(source)
    const keys = path.split('/'),
      last = keys.pop()
    keys.reduce((parent, k) => parent[k], data)[last] = value
    assert.throws(() => inspect(data, { maxLobes: 1 }), { path: '/' + path })
    const parsed = materialBsdfSchema.safeParse(data)
    assert.equal(parsed.success, false)
    assert.equal(parsed.error.issues[0].path.join('/'), path)
  }
  const trap = Object.defineProperty(structuredClone(source), 'format', {
    get() {
      throw Error('called')
    },
  })
  assert.throws(() => inspect(trap), { path: '/format', code: 'INVALID_JSON' })
  assert.equal(materialBsdfSchema.safeParse(trap).success, false)
})

test('Coverage interpolates distinct light responses, including endpoints and reciprocal views', () => {
  const a = reference(base())(light, eye),
    b = reference(base([], paint))(light, eye)
  for (const coverage of [0, 0.125, 0.5, 0.8, 1]) {
    const plan = inspect(base([{ ...mix, coverage }]))
    const result = evaluateBsdf(plan, light, eye)
    for (const key of ['diffuse', 'specular', 'brdf', 'reflected']) {
      close(
        result[key],
        a[key].map((v, i) => v * (1 - coverage) + b[key][i] * coverage),
      )
    }
  }
  const both = reference(base([mix, film]))
  close(both(light, eye).brdf, both(eye, light).brdf)
  assert.notDeepEqual(both(light, eye).brdf, reference(base([film, mix]))(light, eye).brdf)
  assert.deepEqual(both([0, 0, -1], eye).reflected, [0, 0, 0])
  assert.throws(() => both([0, 0, 0], eye), RangeError)
  const flat = {
    color: brass.color.map((v, i) => v * 0.57 + paint.color[i] * 0.43),
    roughness: 0.57 * brass.roughness + 0.43 * paint.roughness,
    metalness: 0.57,
  }
  const averaged = reference(base([], flat))(normal, normal)
  const distinct = reference(base([mix]))(normal, normal)
  assert(Math.abs(averaged.brdf[0] - distinct.brdf[0]) > 0.1)
})

test('Matched interfaces disappear, two oblique paths absorb independently and reflectance survives an opaque film', () => {
  const neutral = { ...film, coverage: 1, ior: 1, thicknessMm: 0 }
  const substrate = reference(base())
  const bare = substrate(light, eye).brdf
  close(reference(base([neutral]))(light, eye).brdf, bare)
  const thicknessMm = 2.35
  const filtered = reference(base([{ ...neutral, thicknessMm }]))(light, eye).brdf
  const length = thicknessMm * (Math.hypot(...light) / light[2] + Math.hypot(...eye) / eye[2])
  close(
    filtered,
    bare.map((v, i) => v * Math.exp(-length * film.absorptionPerMm[i])),
  )
  const opaque = { ...film, thicknessMm: 1000, coverage: 1 }
  const onlyFilm = reference(base([opaque]))(normal, normal)
  const f0 = ((film.ior - 1) / (film.ior + 1)) ** 2
  close(onlyFilm.specular, Array(3).fill(f0 / (4 * Math.PI * film.roughness ** 4)))
  close(onlyFilm.diffuse, [0, 0, 0])
  const response = reference(source, wet)(light, eye)
  const clamped = reference(source, { ...wet, inputs: { wet: 3 } })(light, eye)
  close(response.brdf, clamped.brdf)
  const dark = reference(source, { ...wet, inputs: { wet: 0 } })(light, eye)
  close(reference(source, { masks: { puddles: [0, 0, 1, 1] } })(light, eye).brdf, dark.brdf)
  assert.throws(() => reference(source), { path: '/sample/masks/puddles' })
})

test('The budget merges visible layers while occlusion and inert layers can remove resources', () => {
  const low = inspect(source, { maxLobes: 1 })
  assert.equal(low.lobeCount, 1)
  assert.deepEqual(
    low.merged.map(l => l.id),
    ['patina', 'water'],
  )
  assert.deepEqual(low.spec.textures, source.textures)
  assert(low.spec.requirements.attributes.includes('uv'))
  assert.deepEqual(low.spec.ports, inspect(source).spec.ports)
  const middle = inspect(source, { maxLobes: 2 })
  assert.equal(middle.layers[0].id, 'water')
  assert.deepEqual(
    middle.merged.map(l => l.id),
    ['patina'],
  )
  assert.deepEqual(middle.skipped, [])
  assert.deepEqual(inspect({ ...source, maxLobes: 1 }, { maxLobes: 3 }).spec, low.spec)
  assert.equal(inspect(base([{ ...mix, coverage: 0 }])).spec.variant, inspect(base()).spec.variant)
  const hidden = inspect(base([film, { ...mix, coverage: 1 }]))
  assert.equal(hidden.baseId, 'paint')
  assert.equal(hidden.lobeCount, 1)
  assert.equal(hidden.spec.variant, inspect(base([], paint)).spec.variant)
  assert.deepEqual(
    hidden.skipped.map(s => s.id),
    ['base', 'oil'],
  )
  assert.notEqual(middle.spec.variant, low.spec.variant)
  const defaultWet = structuredClone(source)
  defaultWet.parameters.wet.default = 0.2
  assert.equal(inspect(defaultWet).spec.variant, inspect(source).spec.variant)
  assert.throws(() => inspect(base(Array.from({ length: 8 }, (_, i) => ({ ...mix, id: 'paint' + i })))), {
    path: '/layers',
  })
})

test('Texture leases, program cache and independent material draws follow the host lifecycle', () => {
  const texture = new DataTexture(),
    other = new DataTexture()
  texture.colorSpace = NoColorSpace
  other.colorSpace = SRGBColorSpace
  let disposed = 0
  texture.addEventListener('dispose', () => disposed++)
  const table = new MaterialTextures({ WetMask: texture })
  const program = createBsdfProgram(source, {}, table)
  assert.throws(() => createBsdfProgram(source), { code: 'MISSING_TEXTURES' })
  assert.throws(() => createBsdfMeshMaterial(program, { inputs: { wet: vec3(1) } }), { path: '/inputs/wet' })
  assert.throws(() => table.set('WetMask', other), { code: 'INVALID_TEXTURE_SPACE' })
  const context = {
    inputs: { wet: uniform(0.3) },
    time: float(0),
    uv: vec2(0),
    tint: vec4(1),
    normal: vec3(0, 0, 1),
    view: vec3(0, 0, 1),
    depth: float(1),
    position: vec3(0),
  }
  const cache = new MaterialProgramCache()
  const a = cache.acquire(program, context),
    b = cache.acquire(createBsdfProgram(source, {}, table), context)
  assert.equal(a.material, b.material)
  const standalone = createBsdfMeshMaterial(program)
  const reduced = createBsdfMeshMaterial(createBsdfProgram(source, { maxLobes: 1 }, table))
  assert.notEqual(a.material, standalone)
  assert.equal(table.stats.references, 3)
  a.release()
  assert.equal(table.stats.references, 3)
  b.release()
  const cloned = standalone.clone()
  assert.equal(table.stats.references, 2)
  reduced.copy(cloned)
  standalone.dispose()
  cloned.dispose()
  cloned.dispose()
  assert.equal(table.stats.references, 1)
  reduced.dispose()
  assert.equal(table.stats.references, 0)
  cache.dispose()
  table.dispose()
  assert.equal(disposed, 0)
  texture.dispose()
  other.dispose()
})

test('White furnace quadrature bounds hemispherical return with mixed metals and seven clear layers', t => {
  // Midpoints in (cosine, azimuth), so dω = dμ dφ. Include a white Lambertian
  // control and avoid claiming uniform quadrature resolves mirror-like spikes.
  const white = { color: [1, 1, 1], metalness: 0, roughness: 0.38, ior: 1 }
  const dielectric = { ...white, ior: 1.52 }
  const conductor = { ...white, metalness: 1, roughness: 0.51 }
  const transparent = { ...film, ior: 1.333, coverage: 1, roughness: 0.39, absorptionPerMm: [0, 0, 0] }
  const coats = Array.from({ length: 7 }, (_, i) => ({
    ...transparent,
    id: 'coat' + i,
    coverage: i % 2 ? 0.83 : 0.95,
    ior: 1.16 + i * 0.07,
    roughness: 0.34 + 0.064 * i,
  }))
  const scenes = [
    base([], white),
    base([], dielectric),
    base([], conductor),
    base([transparent], conductor),
    base([mix, { ...film, roughness: 0.48 }], white),
    base(coats, dielectric),
  ]
  const rows = 80,
    columns = 128
  const views = [1, 0.81, 0.56, 0.22, 0.08]
  let peak = 0,
    total = 0
  for (const [j, data] of scenes.entries()) {
    const f = reference(data)
    for (const mu of views) {
      const v = [Math.sqrt(1 - mu * mu), 0, mu],
        sum = [0, 0, 0]
      for (let i = 0; i < rows; i++) {
        const z = (i + 0.5) / rows,
          radius = Math.sqrt(1 - z * z)
        for (let p = 0; p < columns; p++) {
          const phi = ((p + 0.5) / columns) * 2 * Math.PI
          const l = [Math.cos(phi) * radius, Math.sin(phi) * radius, z]
          const response = f(l, v)
          for (let c = 0; c < 3; c++) sum[c] += response.reflected[c]
          if (p === 0) close(response.brdf, f(v, l).brdf)
          total++
        }
      }
      for (const channel of sum) {
        const energy = (channel * 2 * Math.PI) / (rows * columns)
        if (j === 0) near(energy, 1)
        else peak = Math.max(peak, energy)
        assert(energy >= 0 && energy <= 1 + 1e-9, 'Out-of-range energy ' + energy)
      }
    }
  }
  t.diagnostic(JSON.stringify({ cases: scenes.length * views.length, total, peakExcludingLambertian: peak }))
})

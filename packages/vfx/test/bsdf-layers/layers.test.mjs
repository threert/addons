import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { DataTexture } from 'three/webgpu'
import { vec3, vec4 } from 'three/tsl'
import { materialBsdfSchema } from '@threert/authoring'
import { materialProgramSchema } from '@threert/authoring'
import { link } from '@threert/authoring/link'
import { MaterialTextures } from '@threert/materials'
import {
  BSDF_FORMAT,
  createBsdfProgram,
  createBsdfMeshMaterial,
  inspectBsdfProgram as inspect,
  prepareBsdfReference,
} from '@threert/materials/programs'
import { sample, tiles } from './maps.ts'

const doc = JSON.parse(readFileSync(new URL('Lacquer.library.json', import.meta.url), 'utf8'))
const source = doc.materials.Lacquer.source
const n = [0, 0, 1],
  eye = [-0.24, -0.13, 0.95],
  wi = [0.58, 0.12, 0.91]
const metal = { color: [0.88, 0.34, 0.15], metalness: 1, roughness: 0.38, anisotropy: 0.8 }
const coat = {
  kind: 'coat',
  id: 'water',
  coverage: 0.71,
  ior: 1.42,
  roughness: 0.28,
  anisotropy: 0.72,
  thicknessMm: 1,
  absorptionPerMm: [0.03, 0.1, 0.19],
}
const stack = (base = metal, layers = []) => ({ format: BSDF_FORMAT, base, layers })
const point = (data, options = {}, sampler) => prepareBsdfReference(inspect(data), options, sampler)
const near = (a, b, eps = 1e-10) => assert(Math.abs(a - b) <= eps * Math.max(1, a, b), a + ' vs ' + b)
const close = (a, b, eps) => a.forEach((x, i) => near(x, b[i], eps))

test('Authored frame contracts round-trip through Zod, the linker, validation and static culling', () => {
  const result = link(doc, { materials: new Map(), meshes: new Set(['Coupon']) })
  assert.deepEqual(result.document, doc)
  const plan = inspect(source)
  assert.deepEqual(materialBsdfSchema.parse(source), source)
  assert.deepEqual(materialProgramSchema.parse(plan.spec), plan.spec)
  assert.deepEqual(plan.spec.requirements.attributes, ['position', 'normal', 'uv'])
  assert(plan.spec.requirements.semantics.includes('worldPosition'))
  assert.equal(plan.spec.parameters.brushAngle.unit, 'radians')
  assert.equal(plan.spec.parameters.grainHeight.unit, 'ratio')
  assert(Object.isFrozen(plan.source.layers[0].surface.normalMap.uv.offset))
  const plain = { color: [0.5, 0.5, 0.5], roughness: 0.4, metalness: 0 }
  const hidden = inspect({
    ...stack({ ...metal, normalMap: { texture: 'detail' } }, [
      { kind: 'mix', coverage: 1, id: 'opaque', surface: plain },
    ]),
    textures: { detail: source.textures.detail },
  })
  assert.equal(hidden.spec.textures, undefined)
  assert.deepEqual(hidden.spec.requirements.attributes, ['position', 'normal'])
  assert.equal(hidden.spec.variant, inspect(stack(plain)).spec.variant)
  assert.throws(() => inspect(stack(), { attributes: ['position', 'normal'] }), {
    path: '/geometry/attributes',
  })
  for (const [path, value] of [
    ['base/normal', [0, 0, 0]],
    ['base/tangent', [0, 0, 0]],
    ['base/tangent', [0.025, -0.05, 1]],
    ['base/normal', [0, 0, -0.7]],
    ['base/normal/1', -1.1],
    ['base/normalMap/uv/scale/0', 0],
    ['base/normalMap/uv/offset', [0.5]],
    ['base/normalMap/uv/rotation', 300],
    ['base/tangentMap/strengthChannel', 'r'],
    ['base/tangentMap/uv', 0],
    ['base/normalMap/scale', 8.5],
    ['base/tangentMap/texture', 'unknown'],
    ['base/normalMap/encoding', 'bc5'],
    ['base/rotation/param', 'wet'],
    ['layers/0/surface/anisotropy', 1.01],
    ['layers/0/surface/normalMap/encoding', 'xyz'],
    ['layers/1/anisotropy', -0.3],
    ['layers/1/normalMap/texture', 'none'],
    ['layers/1/rotation/param', 'brushPower'],
    ['layers/1/tangentMap/uv/scale/1', 1e-9],
  ]) {
    const bad = structuredClone(source),
      keys = path.split('/'),
      last = keys.pop()
    bad.layers[1].coverage = 0
    bad.layers[1].tangentMap.uv.scale = [1, 1]
    keys.reduce((p, k) => (p[k] ??= {}), bad)[last] = value
    assert.throws(() => inspect(bad, { maxLobes: 1 }), { path: '/' + path })
    const result = materialBsdfSchema.safeParse(bad)
    assert.equal(result.success, false)
    assert.equal(result.error.issues[0].path.join('/'), path)
  }
})

test('A specialized program preserves immutable settings, textures, dynamic ports and budget monotonicity', () => {
  const resources = Object.fromEntries(Object.keys(tiles).map(k => [k, new DataTexture()]))
  const table = new MaterialTextures(resources)
  const data = structuredClone(source)
  const options = {
    id: 'Test',
    attributes: ['position', 'normal', 'uv'],
    render: { side: 'double', queue: 2199 },
  }
  const full = createBsdfProgram(data, options, table)
  data.base.color[0] = 0
  options.id = 'Changed'
  options.render.side = 'front'
  options.attributes.length = 0
  assert.throws(() => createBsdfMeshMaterial(full, { tangent: vec3(1) }), { path: '/tangent' })
  const half = full.withMaxLobes(2),
    low = half.withMaxLobes(1)
  for (const invalid of [0, -1, 9, NaN, '1', 1.5, Infinity, null, undefined]) {
    assert.throws(() => low.withMaxLobes(invalid), { path: '/options/maxLobes' })
  }
  assert.equal(half.withMaxLobes(3), half)
  assert.equal(low.withMaxLobes(1), low)
  assert.equal(full.withMaxLobes(8), full)
  assert.equal(low.withMaxLobes(8), low)
  assert.deepEqual(
    low.merged.map(l => l.id),
    ['ink', 'film'],
  )
  assert.deepEqual(
    half.layers.map(l => l.id),
    ['film'],
  )
  assert.deepEqual(low.source, source)
  assert.deepEqual(low.spec.render, full.spec.render)
  assert.equal(low.spec.id, 'Test')
  assert.deepEqual(low.spec.textures, full.spec.textures)
  assert.deepEqual(low.spec.parameters, full.spec.parameters)
  assert.notEqual(low.spec.variant, half.spec.variant)
  assert.notEqual(half.spec.variant, full.spec.variant)
  assert.equal(low.spec.variant, full.withMaxLobes(1).spec.variant)
  assert(Object.isFrozen(low))
  const draws = [full, half, low].map(p => createBsdfMeshMaterial(p, { tangent: vec4(1, 0, 0, -1) }))
  assert.equal(table.stats.references, 3)
  for (const material of draws) material.dispose()
  assert.equal(table.stats.references, 0)
  table.dispose()
  for (const t of Object.values(resources)) t.dispose()
})

test('Anisotropic GGX matches its normal-incidence value and follows both brush and host axes', () => {
  const f = point(stack())
  const y = metal.roughness ** 2,
    x = y + (1 - y) * metal.anisotropy ** 2
  close(
    f(n, n).brdf,
    metal.color.map(k => k / (4 * Math.PI * x * y)),
  )
  const L = [0.48, 0, 0.92],
    R = [0, 0.48, 0.92]
  const long = f(L, n).brdf,
    short = f(R, n).brdf
  assert(long[0] > 5 * short[0])
  for (const axis of [{ tangent: [0, 1, 0] }, { rotation: Math.PI / 2 }]) {
    const turned = point(stack({ ...metal, ...axis }))
    close(turned(R, n).brdf, long)
    close(turned(L, n).brdf, short)
  }
  close(point(stack(), { tangent: [0, 1, 0, -1] })(R, n).brdf, long)
  close(point(stack({ ...metal, rotation: Math.PI }))(wi, eye).brdf, f(wi, eye).brdf)
  close(point(stack(), { tangent: [0, 0, 1, 1] })(L, n).brdf, long)
  const plain = { ...metal, anisotropy: 0 }
  const { anisotropy, ...legacy } = plain
  close(point(stack(plain))(wi, eye).brdf, point(stack(legacy))(wi, eye).brdf)
  const black = { color: [0, 0, 0], roughness: 0.9, metalness: 0, ior: 1 }
  for (const kind of ['mix', 'coat']) {
    const layer = kind === 'mix' ? { kind, coverage: 0.4, id: 'metal', surface: metal } : coat
    const response = point(stack(black, [layer]))
    assert(response(L, n).brdf[0] > 5 * response(R, n).brdf[0])
    close(response(wi, eye).brdf, response(eye, wi).brdf)
  }
})

test('Normal and tangent maps use transformed UVs, signed axes, strength and independent layer masks', () => {
  const tex = source.textures.detail
  const mapped = frame => ({ ...stack({ ...metal, ...frame }), textures: { detail: tex } })
  const calls = []
  const reader = (key, uv) => {
    calls.push({ key, uv })
    return [0.6, 0.5, 0, 1]
  }
  const options = { uv: [0.2, 0.35] }
  const detail = {
    texture: 'detail',
    encoding: 'rg',
    uv: { scale: [2, 0.5], rotation: Math.PI / 2, offset: [0.5, 0.1] },
  }
  const samplePoint = point(mapped({ normalMap: detail }), options, reader)
  const expected = point(stack({ ...metal, normal: [0, -0.2, Math.sqrt(0.96)] }))
  close(samplePoint(wi, eye).brdf, expected(wi, eye).brdf)
  close(samplePoint(eye, wi).brdf, expected(wi, eye).brdf)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].key, 'detail')
  close(calls[0].uv, [0.325, 0.5])
  const mirrored = { ...detail, uv: { scale: [-1, 1] } }
  close(
    point(mapped({ normalMap: mirrored }), options, reader)(wi, eye).brdf,
    point(stack({ ...metal, normal: [-0.2, 0, Math.sqrt(0.96)] }))(wi, eye).brdf,
  )
  close(
    point(mapped({ normalMap: { ...detail, scale: 0 } }), options, reader)(wi, eye).brdf,
    point(stack())(wi, eye).brdf,
  )
  const encoded = mapped({ tangentMap: { texture: 'detail', strengthChannel: 'b' } })
  close(
    point(encoded, {}, () => [0.5, 1, 0.5, 0])(wi, eye).brdf,
    point(stack({ ...metal, rotation: Math.PI / 2, anisotropy: 0.4 }))(wi, eye).brdf,
  )
  close(point(encoded, {}, () => [0.5, 0.5, 1, 0])(wi, eye).brdf, point(stack())(wi, eye).brdf)
  const evaluate = (uv, inputs) => point(source, { uv, inputs }, sample)(wi, eye).brdf
  close(evaluate([0.3, 0.54], { wet: 0 }), evaluate([0.3, 0.54], { wet: 1, coatAngle: -1 }))
  assert.notDeepEqual(evaluate([0.8, 0.27], { wet: 0 }), evaluate([0.8, 0.27], { wet: 1 }))
  close(evaluate([0.8, 0.27], { grainHeight: 3 }), evaluate([0.8, 0.27], { grainHeight: 5 }))
  assert.throws(() => point(source, { tangent: [1, 0, 0, 0] }, sample), { path: '/sample/tangent/3' })
  assert.throws(() => point(source, { uv: [1] }, sample), { path: '/sample/uv' })
  assert.throws(() => point(encoded, {}, () => [1, 2]), { path: '/sample/masks/detail' })
})

test('Each coating uses its own normal for oblique thickness and the projected response is reciprocal', () => {
  const tilt = [0.32, 0.24, Math.sqrt(0.84)]
  const film = { ...coat, ior: 1, normal: tilt, coverage: 1 }
  const substrate = point(stack())(n, n).brdf
  const front = point(stack(metal, [film]))
  close(
    front(n, n).brdf,
    substrate.map((v, i) => v * Math.exp((-2 * film.absorptionPerMm[i]) / tilt[2])),
  )
  close(front(wi, eye).brdf, front(eye, wi).brdf)
  const dark = point(stack({ ...metal, normal: [1, 0, 0.05] }))
  close(dark([-0.8, 0, 0.1], eye).reflected, [0, 0, 0])
  close(dark([1, 0, -0.01], n).reflected, [0, 0, 0])
  for (const r of [0, 0.045, 0.5, 1])
    for (const anisotropy of [0, 0.1, 1]) {
      const oracle = point(stack({ ...metal, roughness: r, anisotropy, normal: [0, 1, 0] }))
      for (const v of [[1, 0, 0.000001], [-1, 0.1, 0.000001], n, eye]) {
        const result = oracle(v, [0, 1, 0.001])
        assert(result.brdf.every(x => x >= 0 && Number.isFinite(x)))
        close(result.brdf, oracle([0, 1, 0.001], v).brdf)
      }
    }
})

test('White furnace integration covers tilted brushed metal, paint and seven tilted films at several budgets', t => {
  const base = { ...metal, color: [1, 1, 1], normal: [-0.12, 0.16, 1], roughness: 0.46, rotation: 0.41 }
  const paint = { ...base, normal: [0.27, -0.24, 0.93], metalness: 0.17, roughness: 0.68, rotation: 1.7 }
  const layers = Array.from({ length: 7 }, (_, i) => ({
    ...coat,
    id: 'interface' + i,
    normal: [0.19 * Math.cos(i), 0.18 * Math.sin(i), 1],
    coverage: 0.95,
    ior: 1.1 + 0.09 * i,
    absorptionPerMm: [0, 0, 0],
    rotation: i * 0.96,
    roughness: 0.39 + 0.06 * i,
    anisotropy: 0.75 - 0.05 * i,
  }))
  const mix = { kind: 'mix', id: 'paint', coverage: 0.62, surface: paint }
  const data = [
    stack(base),
    stack(base, [mix, layers[0]]),
    stack(base, layers),
    { ...stack(base, layers), maxLobes: 3 },
    { ...stack(base, [mix, ...layers.slice(1)]), maxLobes: 1 },
  ]
  const rows = 72,
    columns = 112,
    views = [1, 0.71, 0.39, 0.12]
  let peak = 0,
    count = 0
  for (const source of data) {
    const f = point(source)
    for (const mu of views) {
      const view = [Math.sqrt(1 - mu * mu), 0, mu],
        sum = [0, 0, 0]
      for (let y = 0; y < rows; y++)
        for (let x = 0; x < columns; x++) {
          const z = (y + 0.5) / rows,
            radius = Math.sqrt(1 - z * z),
            phi = ((x + 0.5) * 2 * Math.PI) / columns
          const light = [Math.cos(phi) * radius, Math.sin(phi) * radius, z]
          const response = f(light, view)
          if (x % 37 === 0) close(response.brdf, f(view, light).brdf)
          for (let i = 0; i < 3; i++) sum[i] += response.reflected[i]
          count++
        }
      for (const value of sum) {
        const energy = (value * 2 * Math.PI) / (rows * columns)
        assert(energy >= 0 && energy <= 1, 'energy ' + energy)
        peak = Math.max(peak, energy)
      }
    }
  }
  t.diagnostic(JSON.stringify({ cases: data.length * views.length, count, peak }))
})

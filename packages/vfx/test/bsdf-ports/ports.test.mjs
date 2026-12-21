import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DataTexture, SRGBColorSpace } from 'three/webgpu'
import { vec3, vec4, float } from 'three/tsl'
import { link } from '@threert/authoring/link'
import { MaterialTextures } from '@threert/materials'
import {
  BSDF_FORMAT,
  bsdfLimits,
  createBsdfMeshMaterial,
  createBsdfProgram,
  inspectBsdfProgram as inspect,
  prepareBsdfReference,
  prepareBsdfEmission,
  prepareBsdfTransmission,
} from '@threert/materials/programs'

const doc = JSON.parse(readFileSync(new URL('Enamel.library.json', import.meta.url), 'utf8'))
const enamel = doc.materials.Enamel.source
const n = [0, 0, 1]
const pigment = [0.29, 0.54, 0.78, 0.84],
  packed = [0.73, 0.4, 0.22, 0.35]
const sample = { tint: [0.83, 0.96, 0.76], uv: [0.38, 0.62], time: 0.5, masks: { pigment, packed } }
const close = (actual, expected, tolerance = 1e-6) => {
  assert.equal(actual.length, expected.length)
  for (const [i, v] of expected.entries())
    assert(Math.abs(actual[i] - v) < tolerance, actual + ' vs ' + expected)
}
const plate = base => ({
  format: BSDF_FORMAT,
  base: { color: [0.4, 0.6, 0.8], metalness: 0, roughness: 0.4, ...base },
  layers: [],
})

test('The original mask and one-way film steer emission at every budget, including an opaque base', () => {
  const t = (packed[3] + 0.17 * sample.time - 0.2) / 0.55
  const w = t * t * (3 - 2 * t) * packed[0]
  const h = sample.uv[0]
  const wanted = [0, 1, 2].map(i => {
    const low = pigment[i] * 2.8 * (1 - w) + [2.8, 0.51, 0.17][i] * w
    const tr = (1 - (0.4 / 2.4) ** 2) * Math.exp(-[0.8, 0.4, 0.2][i] * packed[0])
    return (low * (1 - h + tr * h) + [0.07, 0.16, 0.44][i] * h) * sample.tint[i]
  })
  const original = prepareBsdfEmission(inspect(enamel), sample)
  close(original(n), wanted)
  for (const maxLobes of [3, 2, 1])
    for (const transmission of [0, 0.85]) {
      const data = structuredClone(enamel)
      data.base.transmission = transmission
      data.layers[1].normal = [0.4, -0.2, 1]
      const plan = inspect(data, { maxLobes })
      assert.equal(plan.lobeCount, maxLobes)
      const emit = prepareBsdfEmission(plan, sample)
      const control = prepareBsdfEmission(inspect(data), sample)
      for (const view of [n, [0.3, -0.2, 0.9], [0.86, 0.39, 0.16]]) {
        close(emit(view), control(view), 1e-9)
        assert.notDeepEqual(emit(view), original(view))
      }
      const before = prepareBsdfReference(plan, sample)([0.3, 0.44, 1], n)
      const after = prepareBsdfReference(plan, { ...sample, inputs: { power: 0, wire: [0, 0, 0, 0] } })(
        [0.3, 0.44, 1],
        n,
      )
      assert.deepEqual(before, after)
    }
})

test('Linear sampling obeys UV and mip. Packed channels and a matching legacy mask share a texel', () => {
  const data = structuredClone(enamel)
  data.nodes.ink.uv = { input: 'screenUV' }
  data.nodes.ink.level = 2
  const calls = []
  const read = (key, uv, level) => {
    calls.push([key, uv, level])
    return key === 'pigment' ? pigment : packed
  }
  const compute = prepareBsdfTransmission(inspect(data), { uv: [0.35, 0.4], screenUV: [0.71, 0.19] }, read)
  const { rays } = compute(n)
  assert.equal(calls.length, 2)
  assert.deepEqual(
    calls.find(r => r[0] === 'pigment'),
    ['pigment', [0.71, 0.19], 2],
  )
  assert.deepEqual(
    calls.find(r => r[0] === 'packed'),
    ['packed', [0.35, 0.4], undefined],
  )
  assert(Math.abs(rays[0].length - packed[0] * 1.35) < 1e-6)
  assert(Math.abs(rays[0].lodFactor - packed[1]) < 1e-6)
})

test('A single producer can feed multiple destination ranges without mutating the shared value', () => {
  const data = plate({
    transmission: { node: 'signal' },
    thickness: { node: 'signal' },
    ior: { node: 'signal' },
    roughness: { node: 'signal' },
    emissive: { node: 'glow' },
  })
  data.nodes = {
    signal: { op: 'add', a: { input: 'time' }, b: 0 },
    glow: { op: 'multiply', a: [4, 2, 1], b: { node: 'signal' } },
  }
  const plan = inspect(data)
  const full = prepareBsdfTransmission(plan, { time: 7 })(n)
  assert.equal(full.rays[0].ior, 2.5)
  assert.equal(full.rays[0].length, 7)
  assert.equal(full.rays[0].lodFactor, 1)
  close(
    full.transmittance,
    [0.4, 0.6, 0.8].map(c => c * (1 - (1.5 / 3.5) ** 2)),
  )
  close(prepareBsdfEmission(plan, { time: 7 })(n), [28, 14, 7])
  close(prepareBsdfEmission(plan, { time: 100000 })(n), Array(3).fill(bsdfLimits.emissive))
  close(prepareBsdfEmission(plan, { time: -1 })(n), [0, 0, 0])
  const off = prepareBsdfTransmission(plan, { time: -1 })(n)
  close(off.transmittance, [0, 0, 0])
  assert.equal(off.rays[0].ior, 1)
  assert.equal(off.rays[0].length, 0)
})

test('CPU expressions use current view and normal with distinct position, screen coordinates and depth', () => {
  const data = plate({ emissive: { node: 'result' } })
  data.nodes = {
    mu: { op: 'dot', a: { input: 'view' }, b: { input: 'normal' } },
    screen: { op: 'vec3', components: [{ input: 'screenUV' }, { input: 'depth' }] },
    world: { op: 'add', a: { node: 'screen' }, b: { input: 'position' } },
    result: { op: 'multiply', a: { node: 'world' }, b: { node: 'mu' } },
  }
  const plan = inspect(data)
  const emit = prepareBsdfEmission(plan, { screenUV: [0.32, 0.58], depth: 1.23, position: [0.4, 0.6, 0.8] })
  close(emit(n), [0.72, 1.18, 2.03])
  close(emit([3, 0, 4]), [0.576, 0.944, 1.624])
  close(emit(n, [0, 1, 0]), [0, 0, 0])
  close(emit(n), [0.72, 1.18, 2.03])
  assert.throws(() => prepareBsdfEmission(plan, { position: [0, 2] }), { path: '/sample/position' })
  assert.throws(() => prepareBsdfEmission(plan, { screenUV: 1 }), { path: '/sample/screenUV' })
  assert.throws(() => prepareBsdfEmission(plan, { depth: [] }), { path: '/sample/depth' })
  assert.throws(() => prepareBsdfEmission(plan, { time: 'bad' }), { path: '/sample/time' })
})

test('Linked source, vec4 controls, shared graph, texture space, clone leases and failure cleanup', () => {
  assert.deepEqual(link(doc).document, doc)
  const Pigment = new DataTexture(),
    Packed = new DataTexture()
  Pigment.colorSpace = SRGBColorSpace
  const table = new MaterialTextures({ Pigment, Packed })
  const program = createBsdfProgram(enamel, { id: 'Enamel' }, table)
  const tier = program.withMaxLobes(1)
  assert.equal(tier.instructions.filter(i => 'sample' in i).length, 2)
  assert.equal(tier.lobeCount, 1)
  assert.throws(() => createBsdfMeshMaterial(tier, { inputs: { wire: vec3(1) } }), { path: '/inputs/wire' })
  assert.throws(() => createBsdfMeshMaterial(tier, { time: null }), { path: '/context/time' })
  assert.throws(() => createBsdfMeshMaterial(tier, { time: vec3(1) }), { path: '/context/time' })
  assert.throws(() => createBsdfMeshMaterial(tier, { screenUV: float(0.5) }), { path: '/context/screenUV' })
  assert.throws(() => createBsdfMeshMaterial(tier, { sceneColor: () => float(1) }), {
    path: '/context/sceneColor',
  })
  assert.throws(() => prepareBsdfEmission(tier, { ...sample, inputs: { wire: [4, 2, 1] } }), {
    path: '/sample/inputs/wire',
  })
  assert.equal(table.stats.references, 0)
  const mat = createBsdfMeshMaterial(tier, { inputs: { wire: vec4(1) }, time: float(0.3) })
  assert(mat.emissiveNode?.isNode && mat.transmissionNode?.isNode)
  const twin = mat.clone()
  assert.equal(twin.emissiveNode, mat.emissiveNode)
  mat.dispose()
  assert.equal(table.stats.references, 1)
  assert.throws(() => table.set('Pigment', Packed), { code: 'INVALID_TEXTURE_SPACE' })
  twin.dispose()
  assert.equal(table.stats.references, 0)
  table.dispose()
  Pigment.dispose()
  Packed.dispose()
})

test('Budget specialization keeps original imported function bodies and texture bindings', () => {
  const data = structuredClone(enamel)
  const assets = { Pulse: { ...data.functions.light, format: 'threert.material-asset/1', kind: 'function' } }
  delete data.functions
  data.imports = { light: { asset: 'Pulse', kind: 'function' } }
  const Pigment = new DataTexture(),
    Packed = new DataTexture()
  Pigment.colorSpace = SRGBColorSpace
  const table = new MaterialTextures({ Pigment, Packed })
  const full = createBsdfProgram(data, { id: 'Enamel', assets }, table)
  assets.Pulse.nodes.lit.op = 'invalid'
  data.imports.light.asset = 'Missing'
  const reduced = full.withMaxLobes(1)
  assert.deepEqual(reduced.dependencies, ['Pulse'])
  assert.equal(reduced.withMaxLobes(3), reduced)
  close(prepareBsdfEmission(reduced, sample)(n), prepareBsdfEmission(inspect(enamel), sample)(n))
  const material = createBsdfMeshMaterial(reduced)
  assert.equal(table.stats.references, 1)
  material.dispose()
  table.dispose()
  Pigment.dispose()
  Packed.dispose()
})

test('A single CPU point reports that screen derivatives require neighboring fragments', () => {
  const data = plate({ roughness: { node: 'gradient' } })
  data.nodes = { gradient: { op: 'fwidth', a: { input: 'uv', channels: 'x' } } }
  const program = createBsdfProgram(data)
  const material = createBsdfMeshMaterial(program)
  assert.throws(() => prepareBsdfReference(program), { path: '/instructions/0' })
  material.dispose()
})

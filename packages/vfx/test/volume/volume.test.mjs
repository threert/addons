import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three/webgpu'
import { float, vec4 } from 'three/tsl'
import { volumeSchema } from '@threert/authoring'
import {
  createVolumeField3D,
  createVolumeLayer,
  resolveVolume,
  volumeBounds,
  volumeFormat,
} from '@threert/materials/programs'
import { box, empty, intersect, phase, reference } from './cpu-model.ts'

const ray = { origin: [0, 0, 4], direction: [0, 0, -1], near: 0.1, far: 9 }
const dark = { lightColor: [0, 0, 0], ambient: [0, 0, 0] }
const slab = [1, 0, 0, 0]
const field = { ...box, sample: () => vec4(1, 0, 0, 0) }
const near = (a, b, tolerance = 1e-12) => assert(Math.abs(a - b) <= tolerance, a + ' != ' + b)
test('authored optical coefficients round trip without runtime or scene resources', () => {
  const definition = {
    format: volumeFormat,
    steps: 172,
    shadowSteps: 5,
    lightDirection: [1, 0, 0],
    emission: [2, 3, 4],
  }
  const resolved = resolveVolume(volumeSchema.parse(definition))
  assert.deepEqual(volumeSchema.parse(JSON.parse(JSON.stringify(resolved))), resolved)
  assert(Object.isFrozen(resolved) && Object.isFrozen(resolved.emission))
  for (const patch of [
    { steps: 0 },
    { steps: 513 },
    { steps: 1.2 },
    { shadowSteps: 33 },
    { extinction: -1 },
    { albedo: [1, 0.1, 1.01] },
    { emission: [1, -1, 2] },
    { densityScale: Infinity },
    { flame: [1, 2] },
    { lightDirection: [0, 0, 0] },
    { anisotropy: 1 },
    { temperatureScale: -1 },
    { format: 'old' },
    { mesh: 'typo' },
  ]) {
    const bad = { ...definition, ...patch }
    assert(!volumeSchema.safeParse(bad).success, JSON.stringify(bad))
    assert.throws(
      () => resolveVolume(bad),
      e => e.code === 'INVALID_VOLUME' && e.path.split('/')[1] === Object.keys(patch)[0],
    )
  }
})
test('parallel slabs, clipping, and near-plane locations inside the volume', () => {
  assert.deepEqual(intersect(ray, box), { near: 3, far: 5 })
  assert.deepEqual(intersect({ ...ray, origin: [box.min[0], 0, 0] }, box), { near: 0.1, far: 1 })
  assert.equal(intersect({ ...ray, origin: [-1.4, 0, 4] }, box), null)
  assert.equal(intersect({ ...ray, far: 3 }, box), null)
  assert.deepEqual(intersect({ ...ray, far: 3.45 }, box), { near: 3, far: 3.45 })
  assert.throws(
    () => volumeBounds({ min: [1e9, 0, 0], max: [1e9 + 1, 1, 1] }),
    e => e.path === '/max/0',
  )
})
test('Beer extinction, finite zero-opacity emission, and opaque receiver cutoff', () => {
  for (const extinction of [0, 1e-10, 1e-5, 0.5, 10, 1e4]) {
    const p = resolveVolume({ ...dark, extinction, emission: [0.5, 1.5, 0], steps: 37 })
    const back = [0.25, 0, 1, 1],
      T = Math.exp(-extinction * 2)
    const homogeneous = reference(ray, box, p, slab, back)
    const expected = extinction === 0 ? 2 : -Math.expm1(-extinction * 2) / extinction
    near(homogeneous[0], 0.25 * T + 0.5 * expected)
    near(homogeneous[1], 1.5 * expected)
    near(homogeneous[2], T)
    near(homogeneous[3], 1)
    reference(ray, box, p, () => slab, back).forEach((v, i) => near(v, homogeneous[i]))
    assert.deepEqual(reference({ ...ray, far: 2 }, box, p, slab, back), back)
    assert.deepEqual(reference(ray, box, p, [1, 1, 1, 1]), empty)
  }
})

test('single scattering phase, collinear self shadow and emissive tracer limits', () => {
  near(phase(0, 0), 1 / (4 * Math.PI))
  assert(phase(0.6, 1) > phase(0.6, -1))
  const p = resolveVolume({
    ambient: [0, 0, 0],
    lightDirection: [0, 0, 1],
    lightColor: [4 * Math.PI, 0, 0],
    anisotropy: 0,
    extinction: 1,
    albedo: [1, 1, 1],
    steps: 512,
    shadowSteps: 1,
  })
  near(reference(ray, box, p, slab)[0], (1 - Math.exp(-4)) / 2, 1e-6)
  const fire = resolveVolume({ ...dark, flame: [0.4, 0, 0], hot: [1, 0.75, 0] })
  assert.deepEqual(reference(ray, box, fire, [0, 0.5, 0.5, 0]), [0.7, 0.375, 0, 0])
})
test('uniform edits are atomic and borrowed texture survives either disposal path', () => {
  const texture = new T.Data3DTexture(new Uint8Array(32), 2, 2, 2)
  let borrowed = 0
  texture.addEventListener('dispose', () => borrowed++)
  for (const direct of [true, false]) {
    const layer = createVolumeLayer(createVolumeField3D(texture, box))
    let destroyed = 0
    layer.mesh.geometry.addEventListener('dispose', () => destroyed++)
    const scene = new T.Scene()
    scene.add(layer.mesh)
    const initial = layer.definition
    assert.throws(() => layer.set({ steps: 2, hot: [2, -1, 0] }))
    assert.throws(() => layer.setBounds({ min: [2, 0, 0], max: [1, 1, 1] }))
    assert.equal(layer.definition, initial)
    assert.deepEqual(layer.bounds, box)
    layer.set({ steps: 22 })
    assert.equal(layer.definition.steps, 22)
    assert.equal(layer.definition.extinction, initial.extinction)
    if (direct) layer.material.dispose()
    layer.dispose()
    layer.dispose()
    assert.equal(scene.children.length, 0)
    assert.equal(destroyed, 1)
    assert.throws(() => layer.set({ steps: 1 }), /disposed/)
    assert.equal(borrowed, 0)
  }
  texture.dispose()
  assert.equal(borrowed, 1)
})
test('malformed field and depth providers fail explicitly', () => {
  assert.throws(() => createVolumeLayer({ ...box, sample: null }), /sample/)
  assert.throws(() => createVolumeLayer(field, { scene: { sceneDepth: vec4(1) } }), /INVALID_SAMPLER/)
  assert.throws(
    () => createVolumeLayer(field, { scene: { sampleSceneDepth: () => undefined } }),
    /INVALID_SAMPLER/,
  )
  assert.throws(() => createVolumeLayer(field, { scene: { screenUV: float(0.5) } }), /screenUV/)
  assert.throws(() => createVolumeField3D(new T.Texture(), box), /3D texture/)
  const tex = new T.Data3DTexture(new Uint8Array(8), 2, 2, 2)
  tex.format = T.RedFormat
  assert.throws(() => createVolumeField3D(tex, box, 'fluid'), /RGBA/)
  tex.colorSpace = T.SRGBColorSpace
  assert.throws(() => createVolumeField3D(tex, box), /non-color/)
  tex.dispose()
})

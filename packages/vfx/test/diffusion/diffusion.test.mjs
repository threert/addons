import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three/webgpu'
import { diffusionSchema } from '@threert/authoring'
import {
  createDiffusionPass,
  diffusionFormat,
  diffusionKernel,
  resolveDiffusion,
} from '@threert/materials/programs'
import { referenceTaps, planeReference } from './cpu-model.ts'

test('diffusion settings round trip and reject malformed input atomically', () => {
  const valid = { format: diffusionFormat, distanceMm: [1.25, 0.47, 0.24], samples: 49 }
  const profile = resolveDiffusion(diffusionSchema.parse(valid))
  assert.deepEqual(diffusionSchema.parse(JSON.parse(JSON.stringify(profile))), profile)
  assert(Object.isFrozen(profile) && Object.isFrozen(profile.distanceMm))
  const pass = createDiffusionPass(profile),
    initial = pass.definition
  try {
    for (const patch of [
      { samples: 8 },
      { samples: 130 },
      { samples: 9.2 },
      { strength: 1.001 },
      { distanceMm: [0, 1, 1] },
      { normalThreshold: 1 },
      { depthFalloffMm: 0 },
      { millimetersPerUnit: Infinity },
      { format: 'unknown' },
      { radius: 3 },
    ]) {
      assert(!diffusionSchema.safeParse({ ...valid, ...patch }).success)
      assert.throws(
        () => pass.set(patch),
        e => e.code === 'INVALID_DIFFUSION' && e.path.split('/')[1] === Object.keys(patch)[0],
      )
      assert.equal(pass.definition, initial)
    }
    let reads = 0
    assert.throws(() =>
      pass.set({
        get strength() {
          reads++
          return 0
        },
      }),
    )
    assert.equal(reads, 0)
    pass.set({ strength: 0 })
    assert.equal(pass.definition.strength, 0)
  } finally {
    pass.dispose()
  }
})

test('positive paired quadrature conserves per-band energy, centroid and physical length', () => {
  for (const samples of [9, 32, 49, 97, 129]) {
    const profile = resolveDiffusion({ samples })
    const taps = diffusionKernel(profile),
      reference = referenceTaps(profile)
    assert.equal(taps.length, samples % 2 ? samples : samples - 1)
    for (let k = 0; k < taps.length; k++) {
      const { x, y, weights } = reference[k]
      for (const [j, value] of [x, y, ...weights].entries()) assert(Math.abs(taps[k][j] - value) < 1e-9)
    }
    for (let band = 0; band < 3; band++) {
      let energy = 0,
        x = 0,
        y = 0,
        r = 0
      for (const tap of taps) {
        const w = tap[band + 2]
        assert(Number.isFinite(w) && w >= 0)
        energy += w
        x += w * tap[0]
        y += w * tap[1]
        r += w * Math.hypot(tap[0], tap[1])
      }
      assert(Math.abs(energy - 1) < 1e-12)
      assert(Math.hypot(x, y) < 1e-12)
      // The theoretical first moment of the radial profile is 2.5*d.
      if (samples >= 49)
        assert(Math.abs(r / (2.5 * profile.distanceMm[band]) - 1) < (samples >= 97 ? 0.004 : 0.014))
    }
    const scaled = diffusionKernel({ ...profile, distanceMm: profile.distanceMm.map(v => v * 3) })
    taps.forEach((t, i) => t.forEach((v, c) => assert(Math.abs(scaled[i][c] - v * (c < 2 ? 3 : 1)) < 1e-8)))
  }
})

test('per material bindings borrow assets, update in place and detach on disposal', () => {
  const pass = createDiffusionPass(),
    standard = new T.MeshStandardMaterial(),
    physical = new T.MeshPhysicalNodeMaterial()
  const mask = new T.DataTexture(),
    color = new T.DataTexture()
  color.colorSpace = T.SRGBColorSpace
  let borrowed = 0
  for (const resource of [standard, mask]) resource.addEventListener('dispose', () => borrowed++)
  try {
    assert.equal(pass.render({}), false)
    for (const bad of [
      new T.MeshBasicMaterial(),
      new T.MeshStandardMaterial({ transparent: true }),
      new T.MeshPhysicalMaterial({ transmission: 0.1 }),
      new T.MeshStandardMaterial({ depthWrite: false }),
      Object.assign(new T.MeshStandardNodeMaterial(), { fragmentNode: {} }),
    ]) {
      assert.throws(
        () => pass.register(bad),
        e => e.code === 'INVALID_DIFFUSION' && e.path === '/material',
      )
      bad.dispose()
    }
    assert.equal(pass.size, 0)
    const entry = pass.register(standard, { mask, radiusScale: 2 })
    assert.equal(entry.definition.mask, mask)
    assert(Object.isFrozen(entry.definition))
    assert.throws(() => pass.register(standard))
    const initial = entry.definition
    for (const patch of [
      { mask: color },
      { mask: new T.DepthTexture(1, 1) },
      { mask: {} },
      { strength: -0.03 },
      { mask: undefined },
      { radiusScale: 0 },
      { unknown: 1 },
    ]) {
      assert.throws(
        () => entry.set(patch),
        e => e.code === 'INVALID_DIFFUSION',
      )
      assert.equal(entry.definition, initial)
    }
    entry.set({ mask: null, strength: 0.5 })
    assert.deepEqual(entry.definition, { mask: null, strength: 0.5, radiusScale: 2 })
    const coat = pass.register(physical)
    assert.equal(pass.size, 2)
    physical.dispose()
    assert(coat.disposed)
    assert.equal(pass.size, 1)
    assert.throws(() => coat.set({ strength: 0.8 }), /disposed/)
    pass.dispose()
    pass.dispose()
    entry.dispose()
    assert(entry.disposed && pass.disposed && !pass.size)
    assert.throws(() => pass.set({ strength: 0 }), /disposed/)
    assert.throws(() => pass.render({}), /disposed/)
    assert.equal(borrowed, 0)
  } finally {
    pass.dispose()
    standard.dispose()
    mask.dispose()
    color.dispose()
  }
})

test('invalid or aliased attachments are rejected before modifying renderer state', () => {
  const pass = createDiffusionPass(),
    material = new T.MeshStandardMaterial()
  const camera = new T.PerspectiveCamera(),
    scene = new T.Scene()
  const source = new T.RenderTarget(10, 10, { depthTexture: new T.DepthTexture(10, 10, T.FloatType) })
  const target = new T.RenderTarget(10, 10),
    renderer = { initialized: true, backend: { isWebGPUBackend: true }, xr: { isPresenting: false } }
  const frame = { renderer, scene, camera, source, target }
  pass.register(material)
  const reject = (patch, key) =>
    assert.throws(
      () => pass.render({ ...frame, ...patch }),
      e => e.code === 'INVALID_DIFFUSION' && e.path === '/' + key,
    )
  try {
    reject({ target: source }, 'target')
    reject({ source: target }, 'source')
    reject({ renderer: { ...renderer, reversedDepthBuffer: true } }, 'renderer')
    reject({ renderer: { ...renderer, backend: {} } }, 'renderer')
    reject({ camera: new T.ArrayCamera() }, 'camera')
    reject({ camera: new T.PerspectiveCamera(0) }, 'camera')
    source.samples = 4
    reject({}, 'source')
    source.samples = 0
    source.viewport.x = 1
    reject({}, 'source')
    source.viewport.x = 0
    source.depthTexture.compareFunction = T.LessCompare
    reject({}, 'source')
    source.depthTexture.compareFunction = null
    target.setSize(10, 9)
    reject({}, 'target')
    target.setSize(10, 10)
    scene.overrideMaterial = material
    reject({}, 'scene')
    pass.set({ strength: 0 })
    assert.equal(pass.render({}), false)
  } finally {
    pass.dispose()
    source.dispose()
    target.dispose()
    material.dispose()
  }
})

test('a masked planar emitter spreads long wavelengths, preserves constants, alpha and residual light', () => {
  const p = resolveDiffusion({ strength: 1, distanceMm: [4, 1, 0.25], samples: 129 })
  const width = 81,
    height = 61,
    pixels = width * height
  const center = 30 * width + 40
  const mask = new Float32Array(pixels).fill(1),
    beauty = new Float32Array(4 * pixels).fill(0.125)
  const diffuse = new Float32Array(4 * pixels).fill(1)
  const render = () => planeReference(width, height, 1000, p, mask, beauty, diffuse, 1)
  assert.deepEqual(render(), beauty)
  diffuse.fill(0)
  diffuse.fill(1, center * 4, center * 4 + 3)
  beauty.fill(1.125, center * 4, center * 4 + 3)
  const spread = render()
  assert(spread[center * 4] < spread[center * 4 + 1] && spread[center * 4 + 1] < spread[center * 4 + 2])
  assert(spread[center * 4] > 0.125)
  assert(spread.every((n, i) => n >= 0.125 && (i % 4 !== 3 || n === 0.125)))
  mask[center] = 0
  assert.deepEqual(render(), beauty)
})

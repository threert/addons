import { float, varying, vec3 } from 'three/tsl'
import * as T from 'three/webgpu'
import { createParticlePool, type GpuParticleNodes } from '../../src/webgpu/pool/index.ts'
import { type Audit, check } from './audit.ts'

function material(n: GpuParticleNodes) {
  const m = new T.MeshBasicNodeMaterial()
  const energy = n.inputs.red as T.Node<'float'>
  const blue = n.inputs.blue as T.Node<'uint'>
  const green = n.attributes.ageSum as T.Node<'float'>
  m.colorNode = varying(vec3(energy, green.add(n.time), float(blue).mul(0.2)))
  return m
}

/** Both views draw the exact native buffer last written by the simulation.
 * No CPU visibility or instance count is assigned to the mesh. */
export async function draw(renderer: T.WebGPURenderer, audit: Audit) {
  const target = new T.RenderTarget(256, 128)
  const camera = new T.OrthographicCamera(-1, 1, 0.5, -0.5, 0.01, 100)
  camera.position.z = 3
  const scene = new T.Scene()
  const first = audit.totals.indirectDraws
  const pool = await createParticlePool(renderer, {
    capacity: 32,
    material,
    attributes: {
      ageSum: { type: 'float', init: 0, update: { add: [{ attribute: 'ageSum' }, { particle: 'delta' }] } },
    },
    materialInputs: {
      red: { type: 'float', read: { component: [{ particle: 'tint' }, 0] } },
      blue: { type: 'uint', read: { add: [{ particle: 'index' }, 1] } },
    },
  })
  scene.add(pool.mesh)
  const source = { velocity: [0, 0, 0] as const, count: 1, size: 0.2, lifetime: 1 }
  async function pixels() {
    const before = audit.totals.maps
    renderer.setRenderTarget(target)
    renderer.render(scene, camera)
    renderer.setRenderTarget(null)
    check(before === audit.totals.maps, 'Scene submission mapped a buffer')
    const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 256, 128)
    const pixel = (x: number) => Array.from(data.slice(4 * (64 * 256 + x), 4 * (64 * 256 + x) + 3))
    return { left: pixel(64), right: pixel(192) }
  }
  try {
    const a = pool.emit({ ...source, position: [-0.5, 0, 0], tint: [0.8, 0, 0] })
    pool.emit({ ...source, position: [0.5, 0, 0], tint: [0.1, 0, 0] })
    audit.submit(pool, 0)
    const both = await pixels()
    check(
      both.left[0] > 180 && both.right[0] < 40 && both.left[2] > 44,
      `Custom input was not read in the material ${JSON.stringify(both)}`,
    )
    pool.mesh.position.set(2, 1, 0)
    pool.mesh.scale.set(2, 0.5, 1)
    pool.mesh.rotation.z = 0.5
    pool.kill(a)
    audit.submit(pool, 0.1)
    const right = await pixels()
    check(
      right.left.every(x => x === 0) && right.right[1] >= 50 && right.right[1] <= 52,
      `Incorrect time or stale slot ${JSON.stringify(right)}`,
    )
    camera.position.x = 1
    const second = await pixels()
    check(
      second.right.every(x => x === 0) && second.left.every((x, i) => x === right.right[i]),
      'Second view mismatch',
    )
    camera.position.x = 0
    audit.submit(pool, 1)
    const empty = await pixels()
    check(
      [...empty.left, ...empty.right].every(x => !x),
      'An expired instance remained visible',
    )
    pool.dispose()
    pool.dispose()
    check(!scene.children.length, 'Disposal left a stale mesh')
    const defaults = await createParticlePool(renderer, { capacity: 4 })
    try {
      defaults.emit({ ...source, position: [0.5, 0, 0] })
      audit.submit(defaults, 0)
      scene.add(defaults.mesh)
      const lit = await pixels()
      check(
        lit.right.every(x => x > 100),
        'Default billboard did not render',
      )
    } finally {
      defaults.dispose()
    }
    const draws = audit.totals.indirectDraws - first
    check(draws === 5, `Expected five hardware indirect calls, got ${draws}`)
    return { draws, both, right, second, empty }
  } finally {
    pool.dispose()
    target.dispose()
    renderer.setRenderTarget(null)
  }
}

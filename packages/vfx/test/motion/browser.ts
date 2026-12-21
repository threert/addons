/// <reference types="@webgpu/types" />
import * as T from 'three/webgpu'
import { Fn, float, normalLocal, normalViewGeometry, positionLocal, vec3 } from 'three/tsl'
import { defineMotion } from '../../src/webgpu/motion/index.ts'

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

export async function run() {
  const renderer = new T.WebGPURenderer({ alpha: true, antialias: false })
  await renderer.init()
  check('isWebGPUBackend' in renderer.backend, 'WebGPU required')
  const { device } = renderer.backend as unknown as { device: GPUDevice }
  const { vendor, architecture, isFallbackAdapter } = device.adapterInfo
  check(!isFallbackAdapter, 'Hardware adapter required')
  device.onuncapturederror = e => console.error(e.error.message)
  const width = 128,
    height = 64
  const target = new T.RenderTarget(width, height, { type: T.HalfFloatType })
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-2, 2, 1, -1, 0.1, 10)
  camera.position.z = 4
  renderer.setClearColor(0, 0)
  const material = new T.MeshBasicNodeMaterial()
  material.colorNode = normalViewGeometry.mul(0.4).add(0.5)
  // A nontrivial prior vertex program changes both position and normal.
  const upstream = Fn(() => {
    normalLocal.assign(vec3(normalLocal.xy, normalLocal.z.mul(0.65)).normalize())
    return positionLocal.add(vec3(0.09, 0, 0))
  })()
  material.positionNode = upstream
  const cpuMaterial = new T.MeshBasicNodeMaterial()
  cpuMaterial.colorNode = material.colorNode
  const geometry = new T.SphereGeometry(0.37, 28, 20)
  const reference = geometry.clone()
  const p = reference.getAttribute('position'),
    n = reference.getAttribute('normal')
  const tmp = new T.Vector3()
  for (let i = 0; i < p.count; i++) {
    p.setXYZ(i, p.getX(i) + 0.09, p.getY(i) + p.getX(i) * 0.14 + 0.09 * 0.14, p.getZ(i))
    tmp.set(n.getX(i) - n.getY(i) * 0.14, n.getY(i), n.getZ(i) * 0.65).normalize()
    n.setXYZ(i, tmp.x, tmp.y, tmp.z)
  }
  const cpu = new T.InstancedMesh(reference, cpuMaterial, 3)
  const gpu = new T.InstancedMesh(geometry, material, 3)
  const params = { shift: 0.12 }
  const cpuPlayer = defineMotion({
    sample({ index, time, random, params }, target) {
      target.position.set(index * 1.2 - 1.2 + params.shift, random(7) * 0.34 - 0.17, 0)
      target.rotation.set(0.21, -0.41, time + index * 0.25)
      target.scale.set(1.2, 0.72, 0.8)
    },
  }).bind(cpu, { seed: 1937, params })
  const version = gpu.instanceMatrix.version
  const gpuPlayer = defineMotion({
    gpu({ vertex, normal, index, time, params, random }) {
      return {
        position: vec3(float(index).mul(1.2).sub(1.2).add(params.shift), random(7).mul(0.34).sub(0.17), 0),
        rotation: vec3(0.21, -0.41, time.add(float(index).mul(0.25))),
        scale: vec3(1.2, 0.72, 0.8),
        vertex: vertex.add(vec3(0, vertex.x.mul(0.14), 0)),
        normal: vec3(normal.x.sub(normal.y.mul(0.14)), normal.yz),
      }
    },
  }).bind(gpu, { seed: 1937, params })
  check(
    gpu.material !== material && material.positionNode === upstream && !gpu.frustumCulled,
    'Shared material or culling state corrupted',
  )
  let unsupported = false
  try {
    gpuPlayer.anchor()
  } catch {
    unsupported = true
  }
  check(unsupported, 'GPU anchors must reject unavailable CPU poses')
  const graph = gpu.material.positionNode
  async function draw(mesh: T.Mesh) {
    scene.add(mesh)
    renderer.setRenderTarget(target)
    renderer.render(scene, camera)
    renderer.setRenderTarget(null)
    mesh.removeFromParent()
    const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)
    check(data instanceof Uint16Array, 'Expected RGBA16F')
    return Float32Array.from(data, v => T.DataUtils.fromHalfFloat(v))
  }
  const table = []
  let previous: Float32Array | undefined
  for (const [time, shift] of [
    [0, 0.12],
    [0.73, -0.08],
    [0.73, 0.21],
    [0, 0.12],
  ]) {
    params.shift = shift
    cpuPlayer.seek(time)
    gpuPlayer.seek(time)
    const expected = await draw(cpu),
      actual = await draw(gpu)
    let coverage = 0,
      errors = 0,
      edge = 0,
      max = 0,
      changed = 0
    for (let i = 0; i < actual.length; i += 4) {
      if (actual[i + 3] !== expected[i + 3]) {
        edge++
        continue
      }
      if (actual[i + 3] === 0) continue
      coverage++
      if (previous && actual[i] !== previous[i]) changed++
      const d = Math.max(...[0, 1, 2].map(j => Math.abs(expected[i + j] - actual[i + j])))
      if (d > 0.003) errors++
      max = Math.max(max, d)
    }
    table.push({ time, shift, coverage, errors, edge, max, changed })
    check(
      coverage > 650 && errors <= 3 && edge <= 3 && max < 0.06,
      `Vertex or normal mismatch ${JSON.stringify(table)}`,
    )
    check(!previous || changed > 250, 'Uniform updates had no visible effect')
    previous = actual
  }
  check(
    gpu.instanceMatrix.version === version && gpu.material.positionNode === graph,
    'Per-instance writes or graph rebuild',
  )
  gpuPlayer.dispose()
  cpuPlayer.dispose()
  check(gpu.material === material && gpu.frustumCulled, 'Original target state was not restored')
  cpu.dispose()
  gpu.dispose()
  geometry.dispose()
  reference.dispose()
  material.dispose()
  cpuMaterial.dispose()
  target.dispose()
  renderer.dispose()
  return { vendor, architecture, table }
}

/// <reference types="@webgpu/types" />
import * as T from 'three/webgpu'
import { vec4 } from 'three/tsl'
import { createIsoSurface, createVolumeField3D, type VolumeVector } from '@threert/materials/programs'
import { extractIsoSurface } from '../../src/cpu.ts'

function check(test: unknown, message: string): asserts test {
  if (!test) throw new Error(message)
}

// Quads are appended by independent workgroups. Their internal order and
// winding must match the CPU reference, but the list order is unspecified.
function topology(indices: Uint32Array) {
  const faces = []
  for (let i = 0; i < indices.length; i += 6) faces.push(indices.subarray(i, i + 6).join('/'))
  return faces.sort().join(' ')
}

export async function run() {
  const renderer = new T.WebGPURenderer({ antialias: false, alpha: true })
  await renderer.init()
  check('isWebGPUBackend' in renderer.backend, 'WebGPU required')
  const { device } = renderer.backend as unknown as { device: GPUDevice }
  const { vendor, architecture, isFallbackAdapter } = device.adapterInfo
  check(!isFallbackAdapter, 'Hardware adapter required')
  device.onuncapturederror = event => console.error(event.error.message)
  const resolution = [18, 15, 12] as const
  const [x, y, z] = resolution
  const box = { min: [-1, -1.25, -0.8], max: [1, 1.25, 0.8] } as const
  const data = new Uint16Array(x * y * z * 4)
  const texture = new T.Data3DTexture(data, x, y, z)
  texture.type = T.HalfFloatType
  texture.format = T.RGBAFormat
  function write(offset = 0, emission = 1) {
    for (let i = 0; i < x * y * z; i++) {
      const a = (((i % x) + 0.5) / x - 0.5) * 2 - offset
      const b = (((Math.floor(i / x) % y) + 0.5) / y - 0.5) * 2.5
      const c = ((Math.floor(i / (x * y)) + 0.5) / z - 0.5) * 1.6
      const density = 1 - a * a - b * b - c * c
      const rgba = [density, 0.3 + 0.25 * b, emission * (0.15 + 0.08 * c), a > 0.4 ? 0.75 : 0]
      for (let k = 0; k < 4; k++) data[4 * i + k] = T.DataUtils.toHalfFloat(rgba[k])
    }
    texture.needsUpdate = true
  }
  write()
  const cpu = {
    ...box,
    resolution,
    sample([u, v, w]: VolumeVector) {
      const i = Math.floor(u * x) + x * (Math.floor(v * y) + y * Math.floor(w * z))
      const read = (j: number) => T.DataUtils.fromHalfFloat(data[i * 4 + j])
      return [read(0), read(1), read(2), read(3)] as const
    },
  }
  const field = { ...createVolumeField3D(texture, box, 'fluid'), resolution }
  const surface = await createIsoSurface(renderer, field)
  const { mesh, plan } = surface
  const geometry = mesh.geometry
  const position = geometry.getAttribute('position') as T.BufferAttribute
  const normal = geometry.getAttribute('normal') as T.BufferAttribute
  const tracer = geometry.getAttribute('isoField') as T.BufferAttribute
  const index = geometry.getIndex()!
  const indirect = geometry.getIndirect()!
  const attributes = [position, normal, tracer, index, indirect]
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-1.3, 1.3, 1.3, -1.3, 0.1, 6)
  camera.position.z = 3
  const target = new T.RenderTarget(128, 128, { type: T.HalfFloatType })
  renderer.setClearColor(0, 0)
  scene.add(mesh, new T.AmbientLight(0xffffff, 0.4))
  const light = new T.DirectionalLight(0xffffff, 1.5)
  light.position.set(0.3, 0.6, 1)
  scene.add(light)
  let maxError = 0
  const table: { label: string; indices: number; lit: number; centroid: number }[] = []
  async function verify(label: string) {
    const expected = extractIsoSurface(cpu, { level: surface.level })
    const args = new Uint32Array(await renderer.getArrayBufferAsync(indirect))
    const count = args[0]
    check(
      count === expected.indices.length && count <= plan.maxIndices,
      'Incorrect index count ' + label + ' ' + count + '/' + expected.indices.length,
    )
    check(args.join(',') === [count, 1, 0, 0, 0].join(','), 'Incorrect indirect command')
    if (count) {
      const indices = new Uint32Array(await renderer.getArrayBufferAsync(index), 0, count)
      check(topology(indices) === topology(expected.indices), 'Unexpected connectivity or winding')
      const used = new Set(indices)
      check(used.size === expected.activeCells, 'Incorrect active cell count')
      async function compare(attr: T.BufferAttribute, values: Float32Array, size: number) {
        const actual = new Float32Array(await renderer.getArrayBufferAsync(attr))
        for (const i of used)
          for (let k = 0; k < size; k++) {
            const delta = Math.abs(actual[4 * i + k] - values[size * i + k])
            check(delta < 0.00005, attr.name + ' mismatch at ' + i + ' component ' + k + ': ' + delta)
            maxError = Math.max(maxError, delta)
          }
      }
      await compare(position, expected.positions, 3)
      await compare(normal, expected.normals, 3)
      await compare(tracer, expected.fields, 4)
    }
    renderer.setRenderTarget(target)
    renderer.render(scene, camera)
    renderer.setRenderTarget(null)
    const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 128, 128)
    check(pixels instanceof Uint16Array, 'Expected RGBA16F')
    let lit = 0,
      weight = 0,
      red = 0
    for (let i = 0; i < pixels.length; i += 4) {
      for (let k = 0; k < 4; k++)
        check(Number.isFinite(T.DataUtils.fromHalfFloat(pixels[i + k])), 'Nonfinite shading')
      if (pixels[i] !== 0) {
        lit++
        red += T.DataUtils.fromHalfFloat(pixels[i])
        weight += (i / 4) % 128
      }
    }
    const centroid = lit ? weight / lit : 0
    table.push({ label, indices: count, lit, centroid })
    return { lit, centroid, red }
  }
  const full = await verify('initial')
  check(full.lit > 1200, 'Expected a shaded surface')
  let badLevel = false
  try {
    surface.update(NaN)
  } catch {
    badLevel = true
  }
  check(badLevel && surface.level === plan.level, 'Invalid update changed the level')
  write(0, 0)
  surface.update()
  const unlit = await verify('same shape without emitted light')
  check(
    unlit.lit === full.lit && full.red > unlit.red + full.lit * 0.08,
    'Tracer change did not affect shading independently',
  )
  surface.update(0.78)
  const small = await verify('higher level')
  check(small.lit < full.lit * 0.75 && small.lit > 500, 'Level change did not reduce visible area')
  surface.update(2)
  check((await verify('empty')).lit === 0, 'Empty frame retained previous geometry')
  write(-0.48)
  surface.update(0.5)
  const moved = await verify('changed texture and clipped boundary')
  check(moved.centroid < full.centroid - 14, 'Updated texture was ignored')
  check(geometry.getIndex() === index && geometry.getIndirect() === indirect, 'Reallocated draw buffers')
  let released = 0
  mesh.material.addEventListener('dispose', () => {
    released++
  })
  const backend = renderer.backend as unknown as { has(a: T.BufferAttribute): boolean }
  surface.dispose()
  surface.dispose()
  check(surface.disposed && !mesh.parent && released === 1, 'Invalid disposal')
  check(
    attributes.every(a => !backend.has(a)),
    'Storage buffer retained after disposal',
  )
  let rejected = false
  try {
    surface.update()
  } catch {
    rejected = true
  }
  check(rejected, 'Update after disposal succeeded')
  const borrowed = new T.MeshBasicNodeMaterial()
  borrowed.addEventListener('dispose', () => {
    released++
  })
  const plane = await createIsoSurface(
    renderer,
    {
      ...box,
      resolution,
      sample(q) {
        return vec4(q.x.sub(0.41), 0, 0, 1)
      },
    },
    { material: borrowed, definition: { boundary: 'open', channel: 'distance' } },
  )
  const planeCount = new Uint32Array(
    await renderer.getArrayBufferAsync(plane.mesh.geometry.getIndirect()!),
  )[0]
  check(planeCount === 6 * y * z, 'Open signed distance plane topology')
  plane.dispose()
  check(released === 1, 'Disposed a borrowed material')
  borrowed.dispose()
  texture.dispose()
  target.dispose()
  renderer.dispose()
  return {
    vendor,
    architecture,
    table,
    maxError,
    storageBytes: plan.storageBytes,
    planeCount,
    emittedRedPerPixel: (full.red - unlit.red) / full.lit,
  }
}

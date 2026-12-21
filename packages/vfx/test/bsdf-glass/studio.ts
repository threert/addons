import * as T from 'three/webgpu'
import type { ScenePipeline } from '@threert/vfx/webgpu/runtime'
import { radius, type CrystalShield } from './shield.ts'
import { check } from '../gpu-pool/audit.ts'

export const side = 256
export function studio() {
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.05, 20)
  camera.coordinateSystem = T.WebGPUCoordinateSystem
  camera.position.z = 4
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
  // Studio softboxes, an equirectangular light rig in the same format
  // as the directional BSDF tests, plus three independent physical lights.
  const data = new Uint8Array(128 * 64 * 4)
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 128; x++) {
      const warm = x > 75 && x < 98 && y > 26 && y < 52,
        cool = x > 8 && x < 16 && y > 15 && y < 58
      data.set(
        warm ? [244, 204, 138, 255] : cool ? [120, 203, 254, 255] : [15, 26, 44, 255],
        (y * 128 + x) * 4,
      )
    }
  const env = new T.DataTexture(data, 128, 64)
  env.mapping = T.EquirectangularReflectionMapping
  env.colorSpace = T.LinearSRGBColorSpace
  env.needsUpdate = true
  scene.environment = env
  scene.environmentIntensity = 1.45
  const key = new T.DirectionalLight(0xffead5, 2.4)
  key.position.set(0.44, 0.18, 1)
  const edge = new T.DirectionalLight(0x82caff, 2.15)
  edge.position.set(-1, 0.35, 0.5)
  const fill = new T.PointLight(0x91b8ff, 1.35)
  fill.position.set(-0.7, -0.3, 0.86)
  const grid = new Uint8Array(64 * 64 * 4)
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 64; x++) {
      const line = x % 8 === 0 || y % 8 === 0
      grid.set(
        line ? [28, 61, 83, 255] : ((x >> 3) ^ (y >> 3)) % 2 ? [9, 23, 38, 255] : [6, 11, 20, 255],
        (y * 64 + x) * 4,
      )
    }
  const paint = new T.DataTexture(grid, 64, 64)
  paint.colorSpace = T.LinearSRGBColorSpace
  paint.needsUpdate = true
  const background = new T.Mesh(new T.PlaneGeometry(3, 3), new T.MeshBasicMaterial({ map: paint }))
  background.position.z = -1.9
  const object = new T.Mesh(
    new T.TorusKnotGeometry(0.285, 0.087, 96, 12),
    new T.MeshStandardMaterial({
      color: 0xff9430,
      emissive: new T.Color(0.42, 0.09, 0.025),
      metalness: 0.44,
      roughness: 0.24,
    }),
  )
  object.position.set(-0.26, 0.06, -0.82)
  const wall = new T.Mesh(
    new T.BoxGeometry(0.13, 2.4, 0.05),
    new T.MeshBasicMaterial({ color: new T.Color(4, 0.175, 0.074) }),
  )
  wall.position.set(0.31, 0, 1.32)
  wall.visible = false
  scene.add(key, edge, fill, background, object, wall)
  return {
    camera,
    scene,
    key,
    edge,
    fill,
    env,
    background,
    object,
    wall,
    dispose() {
      scene.clear()
      scene.environment = null
      for (const mesh of [background, object, wall]) {
        mesh.geometry.dispose()
        mesh.material.dispose()
      }
      paint.dispose()
      env.dispose()
    },
  }
}
export type Studio = ReturnType<typeof studio>
export type Picture = Float32Array
export type Read = (source?: T.RenderTarget) => Promise<Picture>
export interface Host extends Studio {
  renderer: T.WebGPURenderer
  target: T.RenderTarget
  pipeline: ScenePipeline
  shield: CrystalShield
  read: Read
}
export function delta(a: Picture, b: Picture, i: number) {
  return Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]))
}
export function difference(a: Picture, b: Picture, mask?: (i: number) => boolean) {
  let samples = 0,
    changed = 0,
    total = 0,
    peak = 0
  check(b.length === a.length, 'Image dimensions do not match')
  for (let i = 0; i < a.length; i += 4) {
    if (mask && !mask(i)) continue
    const d = delta(a, b, i)
    total += d
    peak = Math.max(peak, d)
    if (d > 0.001) changed++
    samples++
  }
  check(samples > 0, 'Empty sample region')
  return { samples, changed, peak, mean: total / samples }
}
export function local(i: number) {
  const x = (((((i / 4) % side) + 0.5) * 2) / side - 1) / radius
  const y = (1 - ((Math.floor(i / 4 / side) + 0.5) * 2) / side) / radius
  return { x, y, r: Math.hypot(x, y) }
}
export const inside = (i: number) => local(i).r < 0.96
export function maskAt(shield: CrystalShield, i: number, channel: number) {
  const { x, y } = local(i)
  const { data, width, height } = shield.maps.CrystalSectors.image
  const u = Math.floor((x + 1) * width * 0.5),
    v = Math.floor((y + 1) * height * 0.5)
  return data![(v * width + u) * 4 + channel]
}

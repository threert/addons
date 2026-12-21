import * as T from 'three/webgpu'
import { uniform } from 'three/tsl'
import { createBsdfProgram, createBsdfMeshMaterial, type BsdfProgram } from '@threert/materials/programs'
import { MaterialTextures } from '@threert/materials'
import type { ScenePipeline } from '@threert/vfx/webgpu/runtime'
import { tiles } from '../bsdf-layers/maps.ts'
import { sectorMap, shieldGeometry, type Tier } from '../bsdf-glass/shield.ts'

function image(data: Uint8Array, width: number, repeat = false) {
  const map = new T.DataTexture(data, width, width)
  map.minFilter = map.magFilter = T.NearestFilter
  if (repeat) map.wrapS = map.wrapT = T.RepeatWrapping
  map.generateMipmaps = false
  map.needsUpdate = true
  return map
}

/** The pigment is sRGB. The packed channels are linear measurements of
 * thickness, microsurface roughness and metal fraction. */
export function enamel(warm = false) {
  const n = 128,
    color = new Uint8Array(n * n * 4),
    data = new Uint8Array(n * n * 4)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (2 * x + 1) / n - 1,
        v = (2 * y + 1) / n - 1,
        r = Math.hypot(u, v)
      const vein = (1 + Math.cos(8 * Math.atan2(v, u) + 17 * r)) * 0.5
      const band = (1 + Math.cos(13 * r - 3 * u)) * 0.5
      const ink = [78 + 80 * band, 158 + 73 * vein, 251 - 31 * band].map(Math.round)
      const start = 4 * (y * n + x)
      color.set(warm ? [ink[2], ink[0], ink[1], 255] : [...ink, 255], start)
      const gauge = Math.round(39 + 211 * (1 - Math.min(r, 1)))
      data.set([warm ? 255 - gauge : gauge, Math.round(20 + 172 * band), Math.round(57 * vein), 255], start)
    }
  const Pigment = image(color, n)
  Pigment.colorSpace = T.SRGBColorSpace
  return { Pigment, Packed: image(data, n) }
}
function inputs(program: BsdfProgram) {
  const defaults = program.spec.parameters
  const scalar = (key: string) => {
    const value = defaults[key]?.default
    if (typeof value !== 'number') throw TypeError('Expected Crystal float ' + key)
    return uniform(value)
  }
  const rgb = defaults.attenuationColor?.default
  if (!Array.isArray(rgb) || rgb.length !== 3) throw TypeError('Expected Crystal attenuation color')
  return {
    transmission: scalar('transmission'),
    ior: scalar('ior'),
    thickness: scalar('thickness'),
    attenuationColor: uniform(new T.Vector3().fromArray(rgb)),
    attenuationDistance: scalar('attenuationDistance'),
    dispersion: scalar('dispersion'),
    roughness: scalar('roughness'),
    bevel: scalar('bevel'),
    metal: scalar('metal'),
    brushAngle: scalar('brushAngle'),
    grain: scalar('grain'),
    film: scalar('film'),
    ripples: scalar('ripples'),
    glow: scalar('glow'),
  }
}

/** All mesh variants and runtime plays share one host-owned texture table.
 * No custom shaders or drawing code are needed for the two emitters. */
export function weatheredCrystal(source: unknown, pipeline?: ScenePipeline) {
  const maps = {
    ...enamel(),
    CrystalSectors: image(sectorMap(), 192),
    MetalNormal: image(Uint8Array.from(tiles.MetalNormal), 2, true),
    FilmNormal: image(Uint8Array.from(tiles.FilmNormal), 2, true),
    Anisotropy: image(Uint8Array.from(tiles.Anisotropy), 2, true),
  }
  const table = new MaterialTextures(maps),
    geometry = shieldGeometry()
  const owned: T.NodeMaterial[] = []
  let closed = false
  function release() {
    if (closed) return
    closed = true
    for (const item of [...owned, table, geometry, ...Object.values(maps)]) item.dispose()
  }
  try {
    const full = createBsdfProgram(source, { id: 'Crystal' }, table)
    const programs = { 1: full.withMaxLobes(1), 2: full.withMaxLobes(2), 3: full }
    const controls = inputs(full),
      time = uniform(0.25)
    const options = { inputs: controls, time }
    function create(tier: Tier) {
      const p = programs[tier]
      const material = pipeline?.createMaterial(p, options) ?? createBsdfMeshMaterial(p, options)
      owned.push(material)
      return material
    }
    const materials = { 3: create(3), 2: create(2), 1: create(1) }
    const mesh = new T.Mesh(geometry, materials[3])
    mesh.renderOrder = full.spec.render.queue
    return {
      mesh,
      programs,
      materials,
      controls,
      maps,
      table,
      time,
      dispose() {
        mesh.removeFromParent()
        release()
      },
    }
  } catch (error) {
    release()
    throw error
  }
}
export type Crystal = ReturnType<typeof weatheredCrystal>

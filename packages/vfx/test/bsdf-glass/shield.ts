import * as T from 'three/webgpu'
import { uniform } from 'three/tsl'
import { createBsdfProgram, createBsdfMeshMaterial, type BsdfProgram } from '@threert/materials/programs'
import { MaterialTextures } from '@threert/materials'
import type { ScenePipeline } from '@threert/vfx/webgpu/runtime'
import { tiles } from '../bsdf-layers/maps.ts'

export type Tier = 1 | 2 | 3
export const tiers = [3, 2, 1] as const
export const radius = 0.91
const size = 192

/** Front projection of the convex cap. RG is a shallow faceted normal.
 * B describes the metal rails and A selects sectors of the clear film. */
export function sectorMap() {
  const bytes = new Uint8Array(size * size * 4)
  const smooth = (edge: number, x: number) => T.MathUtils.smoothstep(x, edge - 0.008, edge + 0.008)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const dx = ((x + 0.5) * 2) / size - 1,
        dy = ((y + 0.5) * 2) / size - 1
      const r = Math.hypot(dx, dy),
        angle = Math.atan2(dy, dx)
      const sector = Math.round((angle * 4) / Math.PI)
      const local = angle - (sector * Math.PI) / 4
      const rail = Math.abs(Math.sin(4 * angle)) * r
      const h = r * Math.cos(local)
      const outer = smooth(0.83, h) * (1 - smooth(0.9, h))
      const rim = smooth(0.955, r)
      const spokes = (1 - smooth(0.05, rail)) * smooth(0.19, r) * (1 - smooth(0.85, h))
      const inner = 1 - smooth(0.025, Math.abs(r - 0.196))
      const etched = Math.max(outer, rim, spokes, inner)
      const film = (sector % 2 === 0 ? 1 : 0) * smooth(0.21, r) * (1 - smooth(0.935, r))
      const tilt = 0.18 * Math.sin(h * 5) + 0.03 * Math.sin(h * 31)
      const ox = tilt * Math.cos(angle - local),
        oy = tilt * Math.sin(angle - local)
      bytes.set(
        [0.5 + 0.5 * ox, 0.5 + 0.5 * oy, etched, film].map(v => Math.round(255 * v)),
        4 * (y * size + x),
      )
    }
  return bytes
}

function image(data: Uint8Array, width: number, repeat = false) {
  const map = new T.DataTexture(data, width, width)
  map.minFilter = map.magFilter = T.NearestFilter
  if (repeat) map.wrapS = map.wrapT = T.RepeatWrapping
  map.generateMipmaps = false
  map.needsUpdate = true
  return map
}
export function shieldGeometry() {
  const mesh = new T.SphereGeometry(radius, 96, 56, 0, Math.PI)
  mesh.scale(1, 1, 0.43)
  const { position, uv } = mesh.attributes
  for (let i = 0; i < position.count; i++)
    uv.setXY(i, 0.5 + position.getX(i) / (2 * radius), 0.5 + position.getY(i) / (2 * radius))
  return mesh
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
  }
}

/** Each tier shares the same authored ports, texture table and live controls.
 * The application borrows mesh.geometry as the CrystalPlate VFX mesh. */
export function createCrystalShield(
  source: unknown,
  options: { pipeline?: ScenePipeline; maxLobes?: Tier } = {},
) {
  const maps = {
    CrystalSectors: image(sectorMap(), size),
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
    const controls = inputs(full)
    function create(cap: Tier) {
      const p = programs[cap]
      const material =
        options.pipeline?.createMaterial(p, { inputs: controls }) ??
        createBsdfMeshMaterial(p, { inputs: controls })
      owned.push(material)
      return material
    }
    const materials = { 3: create(3), 2: create(2), 1: create(1) }
    const mesh = new T.Mesh(geometry, materials[3])
    mesh.name = 'CrystalPlate'
    mesh.renderOrder = full.spec.render.queue
    function setMaxLobes(cap: Tier) {
      if (closed) throw Error('Shield disposed')
      if (!tiers.includes(cap)) throw RangeError('Expected 1, 2 or 3 lobes')
      mesh.material = materials[cap]
    }
    setMaxLobes(options.maxLobes ?? 3)
    return {
      mesh,
      table,
      maps,
      programs,
      materials,
      controls,
      setMaxLobes,
      dispose() {
        mesh.removeFromParent()
        release()
      },
      get disposed() {
        return closed
      },
    }
  } catch (error) {
    release()
    throw error
  }
}
export type CrystalShield = ReturnType<typeof createCrystalShield>

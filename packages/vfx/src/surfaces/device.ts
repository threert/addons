import { check, child } from '../error.ts'
import { id, record } from '../source.ts'
import type { ExecutionCapabilities } from '../execution/index.ts'
import type { EffectProgram, Vec3 } from '../types.ts'

export type MovingPrimitive = 'plane' | 'sphere' | 'box'
export interface MovingLayout {
  readonly surface: string
  readonly kind: MovingPrimitive
  readonly maxSurfaceSpeed?: number
}
export const motionRows = 3
export const defaultPoolSteps = 512
/** Host geometry consumed by device pools. Static planes use the play snapshot. */
export type GpuSurfaceLayout = Readonly<Record<string, 'sdf' | 'skin' | MovingPrimitive>>
export function isPrimitive(value: unknown): value is MovingPrimitive {
  return value === 'plane' || value === 'sphere' || value === 'box'
}

export function validateSurfaceLayout(layout?: GpuSurfaceLayout, depth?: readonly string[]) {
  if (layout === undefined) return
  record(layout, '/gpuSurfaces')
  for (const [key, kind] of Object.entries(layout)) {
    const path = child('/gpuSurfaces', key)
    id(key, path)
    check(
      kind === 'sdf' || kind === 'skin' || isPrimitive(kind),
      path,
      'expected sdf, skin, plane, sphere or box',
    )
    check(!depth?.includes(key), path, 'the same surface cannot supply depth and another receiver')
  }
}

export function preciseGrid(origin: Vec3, spacing: Vec3, dimensions: Vec3) {
  for (let i = 0; i < 3; i++) {
    const a = Math.fround(origin[i]),
      d = Math.fround(spacing[i]),
      n = dimensions[i]
    const b = Math.fround(a + d * (n - 1))
    if (!(d > 0 && Number.isFinite(b) && Math.fround(a + d) > a && Math.fround(b - d) < b)) return false
  }
  return true
}

/** Texture layout on group zero. Depth is a separate group for the advance pipeline. */
export function surfaceLimit(
  sdf: boolean,
  skin: boolean,
  depth: boolean,
  c: Pick<ExecutionCapabilities, 'maxBindingsPerBindGroup' | 'maxSampledTexturesPerShaderStage'>,
) {
  return (
    (c.maxBindingsPerBindGroup ?? 1000) >= (skin ? 8 : sdf ? 7 : 6) &&
    c.maxSampledTexturesPerShaderStage >= Number(sdf) + Number(skin) + Number(depth)
  )
}

export function planSurfaces(
  p: EffectProgram,
  key: string,
  layout: GpuSurfaceLayout | undefined,
  depthNames: readonly string[] | undefined,
  c: ExecutionCapabilities,
) {
  const sim = p.simulation?.layers[key],
    base = child('/layers', key) + '/simulation'
  const definitions = p.surfaces?.definitions
  let skin: string | undefined,
    sdf: string | undefined,
    depth: string | undefined,
    ownedBytes = 0
  let hostPlane: string | undefined
  let movingSurface: MovingLayout | undefined
  let issue: { pointer: string; reason: string } | undefined
  const reject = (pointer: string, reason: string) => {
    issue ??= { pointer, reason }
  }
  if (sim?.spawn) {
    const id = sim.spawn.surface,
      source = definitions?.[id]
    if (source?.kind === 'host' && source.dynamic && layout?.[id] === 'skin') skin = id
    else reject(base + '/spawn', 'device surface launches require a dynamic host surface with a skinned mesh')
  }
  if (sim?.contact) {
    const id = sim.contact.surface,
      source = definitions?.[id]
    if (sim.contact.continuous) {
      const kind = layout?.[id]
      if (source?.kind === 'host' && source.dynamic && isPrimitive(kind)) {
        const { maxSurfaceSpeed } = sim.contact
        movingSurface = Object.freeze({
          surface: id,
          kind,
          ...(maxSurfaceSpeed !== undefined && { maxSurfaceSpeed }),
        })
      } else
        reject(
          base + '/contact/surface',
          'continuous GPU contact requires a dynamic host plane, sphere or box in gpuSurfaces',
        )
    } else if (source?.kind === 'sdf' && source.shape === 'volume') {
      const at = child('/surfaces', id)
      if (Math.max(...source.dimensions) > (c.maxTextureDimension3D ?? 2048))
        reject(at + '/dimensions', 'distance volume exceeds the device texture dimensions')
      if (!preciseGrid(source.origin, source.spacing, source.dimensions))
        reject(at + '/spacing', 'voxel spacing is below device float precision')
      sdf = id
      ownedBytes = source.dimensions.reduce((s, n) => s * n, 4)
    } else if (source?.kind === 'host' && source.dynamic && layout?.[id] === 'sdf') sdf = id
    else if (source?.kind === 'host' && !source.dynamic && layout?.[id] === 'plane') hostPlane = id
    else if (source?.kind === 'host' && source.dynamic && depthNames?.includes(id)) depth = id
    else if (source?.kind !== 'plane')
      reject(
        base + '/contact/surface',
        'requires an authored plane or volume, a static host plane or a dynamic device depth or distance provider',
      )
  }
  if (!surfaceLimit(!!sdf, !!skin, !!depth, c))
    reject('/pool/device', 'insufficient device surface texture bindings')
  return { skin, sdf, depth, hostPlane, movingSurface, ownedBytes, issue }
}

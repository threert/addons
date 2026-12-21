import { copyJSON } from '../instance-source.ts'
import { MaterialError, pointer } from '../parameters.ts'
import { object } from '../composition/checks.ts'
import { evaluateExpressionValues } from '../composition/expression-values.ts'
import { bsdfControls } from './controls.ts'
import { clamp, localFrame, mapUV, rgb, zAxis, type Tangent } from './frame.ts'
import type { BsdfPlan, BsdfRGB as RGB, BsdfSurface, BsdfUV, BsdfUVTransform, BsdfVector } from './plan.ts'
import { simplifyBsdfValues, type BsdfStackValues } from './simplify-values.ts'

type Texel = readonly [number, number, number, number]
/** Linear RGBA at transformed UV. Addressing, decoding sRGB, and filtering are
 * host responsibilities. Explicit levels are in mip units, 0 at full size. */
export type BsdfTextureReader = (slot: string, uv: BsdfUV, level?: number) => Texel

export interface BsdfSample {
  /** Absolute material inputs. Dynamic values clamp to their declared intervals. */
  readonly inputs?: Readonly<Record<string, number | RGB | Texel>>
  /** Pre-filtered linear texels, indexed by slot. A texture reader takes precedence. */
  readonly masks?: Readonly<Record<string, Texel>>
  readonly uv?: BsdfUV
  readonly screenUV?: BsdfUV
  readonly position?: RGB
  readonly time?: number
  readonly depth?: number
  /** Host tangent XYZ in the normal's coordinate system and handedness (+1 or -1). */
  readonly tangent?: Tangent
  readonly tint?: RGB
}

export function vector(x: unknown, n: number, at: string) {
  if (!Array.isArray(x) || x.length !== n || !x.every(v => Number.isFinite(v))) {
    throw new MaterialError(
      'INVALID_BSDF_SAMPLE',
      at,
      x,
      n,
      'Provide the required number of finite components.',
    )
  }
  return x as number[]
}

function finite(x: unknown, at: string) {
  if (typeof x !== 'number' || !Number.isFinite(x)) {
    throw new MaterialError('INVALID_BSDF_SAMPLE', at, x, 'number', 'Provide a finite number.')
  }
  return x
}

// Only graphs reading the actual normal or view must be resolved again
// during an angular sweep. All other expressions and texels stay constant.
function oriented(source: unknown): boolean {
  if (!source || typeof source !== 'object') return false
  if ('input' in source && (source.input === 'view' || source.input === 'normal')) return true
  return Object.values(source).some(oriented)
}

export function preparePoint(plan: BsdfPlan, sample: BsdfSample, reader?: BsdfTextureReader) {
  const s = object(copyJSON(sample, '/sample'), '/sample', [
    'inputs',
    'masks',
    'tint',
    'uv',
    'tangent',
    'screenUV',
    'time',
    'position',
    'depth',
  ])
  const inputs = object(s.inputs === undefined ? {} : s.inputs, '/sample/inputs', plan.spec.ports)
  const masks = object(
    s.masks === undefined ? {} : s.masks,
    '/sample/masks',
    Object.keys(plan.source.textures ?? {}),
  )
  const tint = s.tint === undefined ? [1, 1, 1] : vector(s.tint, 3, '/sample/tint')
  const uv = s.uv === undefined ? ([0, 0] as const) : (vector(s.uv, 2, '/sample/uv') as [number, number])
  const host = {
    uv,
    position: s.position === undefined ? [0, 0, 0] : vector(s.position, 3, '/sample/position'),
    screenUV: s.screenUV === undefined ? [0, 0] : vector(s.screenUV, 2, '/sample/screenUV'),
    time: s.time === undefined ? 0 : finite(s.time, '/sample/time'),
    depth: s.depth === undefined ? 0 : finite(s.depth, '/sample/depth'),
  }
  const tangent =
    s.tangent === undefined ? undefined : (vector(s.tangent, 4, '/sample/tangent') as unknown as Tangent)
  if (tangent && Math.abs(tangent[3]) !== 1) {
    throw new MaterialError(
      'INVALID_BSDF_SAMPLE',
      '/sample/tangent/3',
      tangent[3],
      [-1, 1],
      'Tangent handedness must be +1 or -1.',
    )
  }
  const parameters: Record<string, number | readonly number[]> = {}
  for (const [key, port] of Object.entries(plan.spec.parameters)) {
    const input = Object.hasOwn(inputs, key) ? inputs[key] : port.default
    const at = '/sample/inputs/' + pointer(key)
    parameters[key] =
      port.type === 'float'
        ? clamp(finite(input, at), port.min, port.max)
        : vector(input, port.type === 'vec4' ? 4 : 3, at).map(x => clamp(x, port.min, port.max))
  }

  function resolve(view: RGB, normal: RGB) {
    const cache = new Map<string, Texel>()
    function sample(slot: string, point: BsdfUV, level?: number): Texel {
      const key = slot + ':' + point[0] + ':' + point[1] + ':' + (level ?? '')
      let texel = cache.get(key)
      if (!texel) {
        const value = reader ? reader(slot, point, level) : masks[slot]
        texel = vector(value, 4, '/sample/masks/' + pointer(slot)) as unknown as Texel
        cache.set(key, texel)
      }
      return texel
    }
    function texel(slot: string, transform?: BsdfUVTransform) {
      return sample(slot, mapUV(uv, transform))
    }
    const evaluate = evaluateExpressionValues(plan.instructions, {
      parameters,
      inputs: { ...host, view, normal },
      sample,
    })
    const {
      scalar,
      vector: read,
      medium,
    } = bsdfControls<number, RGB>(plan, {
      constant: x => x,
      constantRGB: c => c,
      scalar: (operand, lo, hi) => clamp(evaluate(operand) as number, lo, hi),
      vector(operand, lo, hi) {
        const c = evaluate(operand) as RGB
        return rgb(i => clamp(c[i], lo, hi))
      },
    })
    function emission(v?: BsdfVector) {
      if (v === undefined) return
      const c = read(v, 'emissive')
      return { emissive: rgb(i => tint[i] * c[i]) }
    }
    function surface(v: BsdfSurface, volume = false): BsdfStackValues['base'] {
      const color = read(v.color)
      return {
        ...localFrame(v, scalar, texel),
        ...emission(v.emissive),
        color: rgb(i => clamp(color[i] * tint[i])),
        roughness: scalar(v.roughness),
        metalness: scalar(v.metalness),
        eta: scalar(v.ior ?? 1.5, volume ? 'volumeIor' : 'ior'),
      }
    }
    const active: BsdfStackValues['layers'] = [...plan.merged, ...plan.layers].map(l => {
      let coverage = scalar(l.coverage)
      if (l.mask) {
        const { texture, channel } = l.mask
        coverage *= clamp(texel(texture)['rgba'.indexOf(channel)])
      }
      return l.kind === 'mix'
        ? { kind: l.kind, coverage, optical: surface(l.surface) }
        : {
            kind: l.kind,
            coverage,
            optical: {
              ...localFrame(l, scalar, texel),
              ...emission(l.emissive),
              eta: scalar(l.ior, 'ior'),
              roughness: scalar(l.roughness),
              absorption: read(l.absorptionPerMm, 'absorptionPerMm'),
              thickness: scalar(l.thicknessMm, 'thicknessMm'),
            },
          }
    })
    const source = surface(plan.base, plan.spec.requirements.lighting === 'transmission')
    const volume =
      plan.spec.requirements.lighting === 'transmission'
        ? {
            base: source,
            merged: active.slice(0, plan.merged.length),
            amount: scalar(plan.base.transmission ?? 0),
            media: plan.base.media?.map(medium),
            thickness: scalar(plan.base.thickness ?? 0, 'thickness'),
            attenuationColor: read(plan.base.attenuationColor ?? [1, 1, 1]),
            attenuationDistance: scalar(plan.base.attenuationDistance ?? 0, 'attenuationDistance'),
            dispersion: plan.base.dispersion ? scalar(plan.base.dispersion) : undefined,
          }
        : undefined
    const base = volume
      ? { ...source, metalColor: source.color, color: rgb(i => source.color[i] * (1 - volume.amount)) }
      : source
    const reduced = simplifyBsdfValues({ base, layers: active }, plan.merged.length)
    return { ...reduced, volume, source, active, tangent }
  }
  if (oriented(plan.expressions) || oriented(plan.instructions)) return resolve
  const point = resolve(zAxis, zAxis)
  return () => point
}

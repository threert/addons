import { copyJSON } from '../instance-source.ts'
import {
  materialRenderState,
  type MaterialProgramSpec,
  type MaterialSemantic,
  type MaterialTextureSlot,
} from '../material-contract.generated.ts'
import { MaterialError, plain, requireAttributes, type Color3 } from '../parameters.ts'
import { readProgramOptions, resolveProgramRender, type MaterialProgramOptions } from '../program-spec.ts'
import { readTextureSlots } from '../texture-slots.ts'
import { choice, expect, id, literal, lookup, object, readParameters } from '../composition/checks.ts'
import { splitGraphOptions } from '../composition/graph.ts'
import type {
  CompositionAssets,
  CompositionFunction,
  CompositionImport,
  CompositionParameter,
} from '../composition/types.ts'
import { bsdfExpressions, type BsdfExpressionPlan, type BsdfNode, type BsdfReference } from './expressions.ts'
import { bsdfGlassControl, bsdfGlassFields, hasTransmission } from './glass.ts'
import { simplifyBsdf } from './simplify.ts'
export { bsdfOperand, type BsdfExpressionPlan, type BsdfNode, type BsdfReference } from './expressions.ts'

export const BSDF_FORMAT = 'threert.material-bsdf/1'
export const bsdfLimits = Object.freeze({
  lobes: 8,
  media: 4,
  minMediumIor: 0.4,
  scatteringPerMm: 10000,
  ior: 3,
  thicknessMm: 1000,
  absorptionPerMm: 10000,
  emissive: 65504,
  normalScale: 8,
  radians: 64 * Math.PI,
  uv: 65536,
  minScale: 1e-6,
})
export type BsdfRGB = Color3
// Derive field swizzles from the shared channel vocabulary. Unswizzled
// producer widths are checked against the resolved graph during planning.
type Channel = NonNullable<BsdfReference['channels']>
type Components<C extends string> = C extends `${infer _}${infer Rest}` ? [unknown, ...Components<Rest>] : []
type Selected<N extends 1 | 3> = { [K in Channel]: Components<K>['length'] extends N ? K : never }[Channel]
export type BsdfScalar = number | (BsdfReference & { readonly channels?: Selected<1> })
export type BsdfVector = BsdfRGB | (BsdfReference & { readonly channels?: Selected<3> })
export type BsdfParameter = CompositionParameter
export type BsdfUV = readonly [number, number]
/** Map UV = R(rotation) * (scale * hostUV) + offset. Angles are radians. */
export interface BsdfUVTransform {
  readonly scale?: BsdfUV
  readonly rotation?: number
  readonly offset?: BsdfUV
}
export interface BsdfFrame {
  /** Unitless directions relative to the host UV frame, normalized when read. */
  readonly normal?: BsdfRGB
  readonly tangent?: BsdfRGB
  readonly normalMap?: {
    readonly texture: string
    /** RGB in [0,1], or RG with positive Z reconstructed. */
    readonly encoding?: 'rgb' | 'rg'
    /** Multiplier on decoded XY. */
    readonly scale?: BsdfScalar
    readonly uv?: BsdfUVTransform
  }
  /** Signed RG direction encoded in [0,1]. Optional strength modulates anisotropy. */
  readonly tangentMap?: {
    readonly texture: string
    readonly strengthChannel?: 'b' | 'a'
    readonly uv?: BsdfUVTransform
  }
  readonly anisotropy?: BsdfScalar
  /** Counter-clockwise rotation of the tangent around the lobe normal, radians. */
  readonly rotation?: BsdfScalar
}
/** Resolved in UV space before projecting onto the actual mesh. */
export interface BsdfLocalFrame<V, F> {
  normal: V
  tangent: V
  anisotropy: F
}
export interface BsdfSurface extends BsdfFrame {
  /** Linear albedo for dielectrics, RGB normal-incidence reflectance for metals. */
  readonly color: BsdfVector
  /** Outgoing linear RGB radiance before the layers above this surface. */
  readonly emissive?: BsdfVector
  readonly roughness: BsdfScalar
  readonly metalness: BsdfScalar
  /** Relative to the incident medium. Defaults to 1.5. */
  readonly ior?: BsdfScalar
}
/** A plane-parallel region after the substrate, in physical millimeters.
 * Indices use the same incident medium as the substrate, so water-to-air
 * transitions can use a relative index below one. */
export interface BsdfMedium {
  readonly id: string
  readonly ior: BsdfScalar
  readonly thicknessMm: BsdfScalar
  readonly absorptionPerMm: BsdfVector
  readonly scatteringPerMm?: BsdfVector
  /** Fraction of scattered light retained in the forward hemisphere. Default 0.5. */
  readonly forwardFraction?: BsdfScalar
}
/** The transmitting IOR is in [1, 2.5]. The reflective-only maximum stays 3. */
export interface BsdfSubstrate extends BsdfSurface {
  /** Fraction of the dielectric share. Defaults to 0. */
  readonly transmission?: BsdfScalar
  /** Object-space thickness in local units. Zero is a thin sheet. */
  readonly thickness?: BsdfScalar
  /** Linear RGB throughput at one attenuation distance. Defaults to white. */
  readonly attenuationColor?: BsdfVector
  /** World units. Zero disables absorption. */
  readonly attenuationDistance?: BsdfScalar
  /** Chromatic dispersion in [0, 1]. Defaults to 0. */
  readonly dispersion?: BsdfScalar
  /** Optical regions in viewing-ray order, from the substrate to the backdrop. */
  readonly media?: readonly BsdfMedium[]
}
export function hasForwardScatter(media?: readonly BsdfMedium[]) {
  return media?.some(m => m.scatteringPerMm && m.forwardFraction !== 0) ?? false
}
export interface BsdfMask {
  readonly texture: string
  readonly channel: 'r' | 'g' | 'b' | 'a'
}
// The shared transmission path belongs to the substrate.
type ReflectiveOnly = { readonly [K in (typeof bsdfGlassFields)[number] | 'media']?: never }
export type BsdfLayer = {
  readonly id: string
  readonly coverage: BsdfScalar
  readonly mask?: BsdfMask
} & ReflectiveOnly &
  (
    | { readonly kind: 'mix'; readonly surface: BsdfSurface & ReflectiveOnly }
    | (BsdfFrame & {
        readonly kind: 'coat'
        readonly roughness: BsdfScalar
        readonly ior: BsdfScalar
        readonly thicknessMm: BsdfScalar
        readonly absorptionPerMm: BsdfVector
        readonly emissive?: BsdfVector
      })
  )
export interface MaterialBsdf {
  readonly format: typeof BSDF_FORMAT
  readonly parameters?: Readonly<Record<string, BsdfParameter>>
  readonly textures?: Readonly<Record<string, MaterialTextureSlot & { readonly stage: 'fragment' | 'both' }>>
  readonly functions?: Readonly<Record<string, CompositionFunction>>
  readonly imports?: Readonly<Record<string, CompositionImport & { readonly kind: 'function' | 'mask' }>>
  readonly nodes?: Readonly<Record<string, BsdfNode>>
  readonly base: BsdfSubstrate
  /** Ordered from the substrate towards the eye. */
  readonly layers: readonly BsdfLayer[]
  /** Includes the visible substrate. Additional slots go to the outermost layers. */
  readonly maxLobes?: number
}
export type BsdfOptions = Pick<MaterialProgramOptions, 'id' | 'attributes' | 'render'> & {
  readonly assets?: CompositionAssets
  /** Optional device-side cap, never increases the authored budget. */
  readonly maxLobes?: number
}
export interface BsdfPlan extends BsdfExpressionPlan {
  readonly source: MaterialBsdf
  readonly spec: MaterialProgramSpec
  readonly origins: Readonly<Record<string, string>>
  readonly base: BsdfSubstrate
  readonly baseId: string
  /** Active inner layers evaluated as one approximate substrate at this budget. */
  readonly merged: readonly BsdfLayer[]
  readonly layers: readonly BsdfLayer[]
  readonly lobeCount: number
  readonly skipped: readonly { readonly id: string; readonly reason: 'zero' | 'occluded' }[]
}
function immutable<T>(v: T): T {
  // Render state can be shallow-frozen before its resource list is visited.
  if (v && typeof v === 'object') {
    for (const value of Object.values(v)) immutable(value)
    if (!Object.isFrozen(v)) Object.freeze(v)
  }
  return v
}
function bad(path: string, value: unknown, expected: unknown, hint: string): never {
  throw new MaterialError('INVALID_BSDF', path, value, expected, hint)
}
export function bsdfBudget(n: unknown, path = '/options/maxLobes') {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > bsdfLimits.lobes) {
    bad(path, n, [1, bsdfLimits.lobes], 'Use a positive integer lobe budget that includes the base layer.')
  }
  return n
}
function simplify(source: MaterialBsdf, cap: number, constant: (v: unknown) => unknown) {
  let base = source.base,
    baseId = 'base'
  const active: BsdfLayer[] = []
  const skipped: BsdfPlan['skipped'][number][] = []
  for (const layer of source.layers) {
    const coverage = constant(layer.coverage)
    if (coverage === 0) skipped.push({ id: layer.id, reason: 'zero' })
    else if (layer.kind === 'mix' && coverage === 1 && !layer.mask) {
      skipped.push({ id: baseId, reason: 'occluded' })
      for (const lower of active) skipped.push({ id: lower.id, reason: 'occluded' })
      active.length = 0
      base = layer.surface
      baseId = layer.id
    } else active.push(layer)
  }
  return { base, baseId, skipped, ...simplifyBsdf(active, cap) }
}

const frameKeys = ['normal', 'tangent', 'normalMap', 'tangentMap', 'anisotropy', 'rotation']
export function frameRead(slot: string, uv?: BsdfUVTransform) {
  return JSON.stringify([slot, uv?.scale, uv?.rotation || undefined, uv?.offset])
}
export function hasBsdfFrame(s: BsdfFrame) {
  return frameKeys.some(k => Object.hasOwn(s, k))
}

function transform(v: unknown, at: string) {
  const uv = object(v, at, ['scale', 'rotation', 'offset'])
  for (const k of ['scale', 'offset'])
    if (uv[k] !== undefined) {
      expect(literal(uv[k], at + '/' + k), at + '/' + k, 'vec2', { min: -bsdfLimits.uv, max: bsdfLimits.uv })
    }
  if (Array.isArray(uv.scale))
    uv.scale.forEach((v, i) => {
      if (Math.abs(v) < bsdfLimits.minScale) {
        bad(
          at + '/scale/' + i,
          v,
          bsdfLimits.minScale,
          'The absolute scale on each UV axis must meet the minimum.',
        )
      }
    })
  if (uv.rotation !== undefined)
    expect(literal(uv.rotation, at + '/rotation'), at + '/rotation', 'float', {
      min: -bsdfLimits.radians,
      max: bsdfLimits.radians,
    })
}

/** Validate the entire document before culling. Changing a tier never exposes unchecked data. */
export function inspectBsdfProgram(input: unknown, options: BsdfOptions = {}): BsdfPlan {
  const { settings: fields, assets } = splitGraphOptions(options)
  const settings = readProgramOptions(fields, ['attributes', 'maxLobes'])
  const { id: name = 'LayeredBsdf', render, attributes } = settings
  if (
    attributes !== undefined &&
    (!Array.isArray(attributes) || attributes.some(a => typeof a !== 'string'))
  ) {
    bad('/options/attributes', attributes, 'string[]', 'Provide an array of mesh attribute names.')
  }
  const raw = object(copyJSON(input), '', [
    'format',
    'parameters',
    'textures',
    'nodes',
    'functions',
    'imports',
    'base',
    'layers',
    'maxLobes',
  ])
  choice(raw.format, [BSDF_FORMAT], '/format')
  const limit = Math.min(
    raw.maxLobes === undefined ? bsdfLimits.lobes : bsdfBudget(raw.maxLobes, '/maxLobes'),
    settings.maxLobes === undefined ? bsdfLimits.lobes : bsdfBudget(settings.maxLobes),
  )
  const parameters = readParameters(raw.parameters)
  const textures = raw.textures === undefined ? {} : readTextureSlots(raw.textures)
  const maps = new Set<string>()
  for (const [key, slot] of Object.entries(textures)) {
    const at = '/textures/' + key
    if (Object.hasOwn(parameters, key))
      bad(at, key, 'distinct names', 'Use distinct names for textures and parameters.')
    choice(slot.stage, ['fragment', 'both'], at + '/stage')
  }
  const { value, constant, finish } = bsdfExpressions(raw, parameters, textures, assets)
  function dataMap(v: unknown, at: string) {
    const name = lookup(textures, v, at)
    choice(textures[name].colorSpace, ['none'], '/textures/' + name + '/colorSpace')
    maps.add(name)
  }
  function boundary(s: Record<string, unknown>, at: string) {
    if (s.emissive !== undefined)
      value(s.emissive, at + '/emissive', 0, bsdfLimits.emissive, 'color', 'linear-srgb')
    for (const key of ['normal', 'tangent']) {
      const v = s[key],
        path = at + '/' + key
      if (v === undefined) continue
      expect(literal(v, path), path, 'vec3', { min: -1, max: 1 })
      if (!Array.isArray(v) || Math.hypot(...v) < 1e-6 || (key === 'normal' && v[2] < 0)) {
        bad(path, v, 'direction', 'Use a nonzero direction. Local normals require a nonnegative Z component.')
      }
    }
    if (Array.isArray(s.tangent)) {
      const [x, y, z] = Array.isArray(s.normal) ? s.normal : [0, 0, 1]
      const [u, v, w] = s.tangent
      if (
        Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u) <=
        1e-5 * Math.hypot(x, y, z) * Math.hypot(u, v, w)
      ) {
        bad(at + '/tangent', s.tangent, 'nonparallel', 'Use a tangent that is not parallel to the normal.')
      }
    }
    if (s.anisotropy !== undefined) value(s.anisotropy, at + '/anisotropy')
    if (s.rotation !== undefined)
      value(s.rotation, at + '/rotation', -bsdfLimits.radians, bsdfLimits.radians, 'float', 'radians')
    for (const key of ['normalMap', 'tangentMap']) {
      if (s[key] === undefined) continue
      const path = at + '/' + key
      const map = object(
        s[key],
        path,
        key === 'normalMap' ? ['texture', 'uv', 'encoding', 'scale'] : ['texture', 'uv', 'strengthChannel'],
      )
      dataMap(map.texture, path + '/texture')
      if (map.uv !== undefined) transform(map.uv, path + '/uv')
      if (map.encoding !== undefined) choice(map.encoding, ['rgb', 'rg'], path + '/encoding')
      if (map.scale !== undefined) value(map.scale, path + '/scale', 0, bsdfLimits.normalScale)
      if (map.strengthChannel !== undefined)
        choice(map.strengthChannel, ['b', 'a'], path + '/strengthChannel')
    }
  }
  function validateMedia(s: Record<string, unknown>, path: string) {
    if (!hasTransmission(s.transmission))
      bad(path, s.media, 'transmission', 'Set a positive transmission or a live transmission input.')
    if (!Array.isArray(s.media) || !s.media.length || s.media.length > bsdfLimits.media)
      bad(path, s.media, [1, bsdfLimits.media], 'List media from the substrate toward the backdrop.')
    const names = new Set<string>()
    for (const [i, layer] of s.media.entries()) {
      const p = path + '/' + i
      const m = object(layer, p, [
        'id',
        'ior',
        'thicknessMm',
        'absorptionPerMm',
        'scatteringPerMm',
        'forwardFraction',
      ])
      const key = id(m.id, p + '/id')
      if (names.has(key)) bad(p + '/id', key, 'unique', 'Use a distinct ID for each medium.')
      names.add(key)
      value(m.ior, p + '/ior', bsdfLimits.minMediumIor, bsdfLimits.ior)
      value(m.thicknessMm, p + '/thicknessMm', 0, bsdfLimits.thicknessMm, 'float', 'mm')
      value(m.absorptionPerMm, p + '/absorptionPerMm', 0, bsdfLimits.absorptionPerMm, 'vec3', '1/mm')
      if (m.scatteringPerMm !== undefined)
        value(m.scatteringPerMm, p + '/scatteringPerMm', 0, bsdfLimits.scatteringPerMm, 'vec3', '1/mm')
      if (m.forwardFraction !== undefined) {
        if (m.scatteringPerMm === undefined)
          bad(
            p + '/forwardFraction',
            m.forwardFraction,
            'scatteringPerMm',
            'Specify the scattering coefficient.',
          )
        value(m.forwardFraction, p + '/forwardFraction')
      }
    }
  }
  function surface(v: unknown, at: string, substrate = false) {
    const s = object(v, at, [
      'color',
      'roughness',
      'metalness',
      'ior',
      'emissive',
      ...frameKeys,
      ...(substrate ? [...bsdfGlassFields, 'media'] : []),
    ])
    if (s.media !== undefined) validateMedia(s, at + '/media')
    boundary(s, at)
    value(s.color, at + '/color', 0, 1, 'color', 'linear-srgb')
    value(s.roughness, at + '/roughness')
    value(s.metalness, at + '/metalness')
    if (substrate)
      for (const key of bsdfGlassFields) {
        if (s[key] === undefined) continue
        const { min, max, unit } = bsdfGlassControl(key)
        value(s[key], at + '/' + key, min, max, key === 'attenuationColor' ? 'color' : 'float', unit)
      }
    if (s.ior !== undefined)
      value(
        s.ior,
        at + '/ior',
        1,
        hasTransmission(s.transmission) ? bsdfGlassControl('ior').max : bsdfLimits.ior,
      )
  }
  function rejectLayerGlass(v: unknown, at: string) {
    if (!plain(v)) return
    for (const key of [...bsdfGlassFields, 'media'])
      if (Object.hasOwn(v, key)) {
        bad(
          at + '/' + key,
          v[key],
          '/base/' + key,
          'Only the base layer supports transmission. Set transmission and volume absorption on base.',
        )
      }
  }
  surface(raw.base, '/base', true)
  if (!Array.isArray(raw.layers) || raw.layers.length >= bsdfLimits.lobes) {
    bad('/layers', raw.layers, [0, bsdfLimits.lobes - 1], 'List the layers from innermost to outermost.')
  }
  const ids = new Set(['base'])
  for (const [i, v] of raw.layers.entries()) {
    const at = '/layers/' + i
    const entry = object(v, at)
    rejectLayerGlass(entry, at)
    const k = id(entry.id, at + '/id')
    if (ids.has(k))
      bad(at + '/id', k, 'unique', 'Use unique layer names. The name base is reserved for the substrate.')
    ids.add(k)
    const common = ['id', 'kind', 'coverage', 'mask']
    value(entry.coverage, at + '/coverage')
    if (entry.mask !== undefined) {
      const m = object(entry.mask, at + '/mask', ['texture', 'channel'])
      dataMap(m.texture, at + '/mask/texture')
      choice(m.channel, ['r', 'g', 'b', 'a'], at + '/mask/channel')
    }
    if (choice(entry.kind, ['mix', 'coat'], at + '/kind') === 'mix') {
      object(v, at, [...common, 'surface'])
      rejectLayerGlass(entry.surface, at + '/surface')
      surface(entry.surface, at + '/surface')
    } else {
      object(v, at, [
        ...common,
        'roughness',
        'ior',
        'thicknessMm',
        'absorptionPerMm',
        'emissive',
        ...frameKeys,
      ])
      boundary(entry, at)
      value(entry.roughness, at + '/roughness')
      value(entry.ior, at + '/ior', 1, bsdfLimits.ior)
      value(entry.thicknessMm, at + '/thicknessMm', 0, bsdfLimits.thicknessMm, 'float', 'mm')
      value(entry.absorptionPerMm, at + '/absorptionPerMm', 0, bsdfLimits.absorptionPerMm, 'vec3', '1/mm')
    }
  }
  const source = raw as unknown as MaterialBsdf
  const plan = simplify(source, limit, constant)
  // A folded zero dispersion must select the same single background sample
  // as a literal zero. Keep the original reference in source for asset edits.
  if (plain(plan.base.dispersion) && constant(plan.base.dispersion) === 0) {
    plan.base = { ...plan.base, dispersion: 0 }
  }
  // A fully promoted opaque mix or a pure metal has no dielectric path. The
  // lobe budget only approximates reflection and never culls transmission.
  const transmission =
    hasTransmission(constant(plan.base.transmission)) && constant(plan.base.metalness) !== 1
  if (plan.base.media) {
    const media = plan.base.media
      .filter(m => constant(m.thicknessMm) !== 0)
      .map(m => {
        const scattering = constant(m.scatteringPerMm)
        if (scattering === undefined || (Array.isArray(scattering) && scattering.every(x => x === 0))) {
          const { scatteringPerMm: _, forwardFraction: _forward, ...clear } = m
          return clear
        }
        return m
      })
    const { media: _, ...surface } = plan.base
    plan.base = transmission && media.length ? { ...surface, media } : surface
  }
  const active = [...plan.merged, ...plan.layers]
  const live = new Set(active.flatMap(l => (l.mask ? [l.mask.texture] : [])))
  const frames = [plan.base, ...active.map(l => (l.kind === 'mix' ? l.surface : l))]
  const directional = frames.some(hasBsdfFrame)
  for (const f of frames) {
    if (f.normalMap) live.add(f.normalMap.texture)
    if (f.tangentMap) live.add(f.tangentMap.texture)
  }
  const variantBase = { ...plan.base, media: plan.base.media?.map(({ id: _, ...medium }) => medium) }
  if (!transmission) {
    for (const field of bsdfGlassFields) delete variantBase[field]
  } else if (variantBase.dispersion === 0) delete variantBase.dispersion
  const { program, samples, inputs, canonical } = finish(maps, [variantBase, ...active])
  const { instructions, dependencies } = program
  // The original mask and frame maps always read UV0. A graph sample can use
  // screen coordinates or a procedural projection without requiring mesh UVs.
  const required = ['position', 'normal', ...(live.size || directional || inputs.has('uv') ? ['uv'] : [])]
  for (const sample of samples) live.add(sample)
  const slots = Object.fromEntries(Object.entries(textures).filter(([k]) => live.has(k)))
  const semantics: MaterialSemantic[] = ['tint', 'worldNormal']
  if (transmission || directional || inputs.has('position')) semantics.push('worldPosition')
  if (transmission || inputs.has('view')) semantics.push('viewDirection')
  if (inputs.has('depth')) semantics.push('eyeDepth')
  if (inputs.has('screenUV')) semantics.push('screenUV')
  if (attributes) requireAttributes(name, required, attributes)
  // Keep the public ports stable across tiers. Only surviving lobes and texture
  // slots contribute instructions. Program cache keys add defaults and resources.
  const ports = Object.keys(parameters)
  const variant = JSON.stringify(
    [
      variantBase,
      ...(plan.merged.length ? [plan.merged.length] : []),
      active.map(({ id: _, ...l }) => l),
      Object.values(parameters).map(p => [p.type, p.unit, p.min, p.max]),
      Object.entries(slots).map(([name, s]) =>
        s.colorSpace === 'none' && s.stage === 'fragment' ? name : [name, s.colorSpace, s.stage],
      ),
      ...(instructions.length ? [instructions] : []),
    ],
    canonical,
  )
  // Count explicit reads after sharing packed channels and identical UV transforms.
  const reads = new Set<string>()
  for (const l of active) if (l.mask) reads.add(frameRead(l.mask.texture))
  for (const f of frames)
    for (const map of [f.normalMap, f.tangentMap]) if (map) reads.add(frameRead(map.texture, map.uv))
  for (const op of instructions)
    if ('sample' in op) {
      const uv = op.uv.value
      const direct =
        !op.level && !op.uv.channels && typeof uv === 'object' && 'input' in uv && uv.input === 'uv'
      reads.add(direct ? frameRead(op.sample) : JSON.stringify(op))
    }
  const sceneColor = transmission
    ? (plan.base.dispersion ? 3 : 1) * (hasForwardScatter(plan.base.media) ? 2 : 1)
    : 0
  const spec: MaterialProgramSpec = {
    id: name,
    family: 'LayeredBsdfMaterial@1',
    variant,
    parameters,
    ports,
    ...(live.size && { textures: slots }),
    ...(dependencies.length && { dependencies }),
    requirements: {
      outputs: ['sprite', 'stretched', 'mesh'],
      semantics,
      sampling: { vertex: 0, fragment: reads.size, sceneColor, sceneDepth: 0 },
      // Instanced volume thickness uses the lengths of the three world axes.
      ...(transmission && constant(plan.base.thickness ?? 0) !== 0 && { customVaryings: 1 }),
      // The standard Three normal/roughness setup can request geometry derivatives.
      attributes: required,
      lighting: transmission ? 'transmission' : 'lit',
      usesFragmentDerivatives: true,
    },
    render: resolveProgramRender(
      materialRenderState({
        localTime: inputs.has('time'),
        ...(transmission && {
          resources: [
            {
              id: 'opaque-backdrop',
              kind: 'opaque-backdrop',
              owner: 'renderer',
              description:
                'The transmission pass samples the screen-space color and mip levels of the opaque background.',
            },
          ],
        }),
      }),
      render,
    ),
  }
  const origins = Object.fromEntries(ports.map(key => [key, '/parameters/' + key + '/default']))
  return immutable({ ...plan, ...program, spec, source, origins })
}

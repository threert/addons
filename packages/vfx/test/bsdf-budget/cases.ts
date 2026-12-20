import type { BsdfRGB, MaterialBsdf } from '@threert/materials/authoring'

export type Settings = Record<string, number>
export type Case = { name: string; source: MaterialBsdf; settings: Settings[] }
const ratio = (value: number) => ({ type: 'float', unit: 'ratio', min: 0, max: 1, default: value }) as const
const length = (value: number) => ({ type: 'float', unit: 'mm', min: 0, max: 5, default: value }) as const
// Four different regions in a single packed texture. Transparent A is still
// usable as coverage because the RGB bytes are uploaded without premultiplication.
export const bytes = [0, 0, 128, 0, 92, 231, 165, 85, 192, 64, 209, 0, 255, 255, 172, 191]
export const texels = [0, 1, 2, 3].map(
  i => bytes.slice(4 * i, 4 * i + 4).map(x => x / 255) as [number, number, number, number],
)
export const samples = [
  { view: 0, light: [0.53, -0.05, 1] },
  { view: 0.25, light: [-0.23, 0.06, 1] },
  { view: -0.46, light: [0.22, -0.46, 1] },
  { view: 0.58, light: [-0.36, 0.25, 1] },
  { view: -0.76, light: [1.4, -0.23, 1] },
  { view: 0.93, light: [-0.6, 0.42, 1] },
  { view: 1.12, light: [0.54, -0.36, 1] },
  { view: -1.19, light: [1.51, 0.36, 1] },
] as const
export const eye = (a: number): BsdfRGB => [Math.sin(a), 0, Math.cos(a)]

export function materials(wet: MaterialBsdf): Case[] {
  return [
    {
      name: 'WetMetal',
      source: wet,
      settings: [
        { wet: 1, waterDepth: 1.2, oxide: 0.24, ripples: 0.21 },
        { wet: 0.43, waterDepth: 0.68, oxide: 0.75, ripples: 0.51 },
        { wet: 0.81, waterDepth: 3.67, oxide: 0.54, ripples: 0.38 },
      ],
    },
    {
      name: 'Brush',
      source: {
        format: wet.format,
        parameters: {
          inlay: ratio(0.63),
          turn: { type: 'float', unit: 'radians', min: -3.15, max: 3.15, default: 0.41 },
          lacquer: ratio(0.71),
        },
        base: { color: [0.31, 0.47, 0.75], metalness: 1, roughness: 0.39, anisotropy: 0.66 },
        layers: [
          {
            kind: 'mix',
            id: 'bronze',
            coverage: { param: 'inlay' },
            surface: {
              color: [0.87, 0.37, 0.095],
              metalness: 1,
              roughness: 0.45,
              normal: [0.04, -0.02, 1],
              tangent: [-1, 0, 0],
              anisotropy: 0.55,
              rotation: { param: 'turn' },
            },
          },
          {
            kind: 'coat',
            id: 'lacquer',
            coverage: { param: 'lacquer' },
            ior: 1.49,
            roughness: 0.32,
            thicknessMm: 0.34,
            absorptionPerMm: [0.05, 0.31, 0.45],
          },
        ],
      },
      settings: [
        { inlay: 0.63, turn: 0.41, lacquer: 0.71 },
        { inlay: 0.34, turn: -0.32, lacquer: 0.49 },
        { inlay: 0.89, turn: 1.3, lacquer: 0.94 },
      ],
    },
    {
      name: 'Enamel',
      source: {
        format: wet.format,
        textures: wet.textures,
        parameters: { stencil: ratio(0.92), depth: length(1.25), dust: ratio(0.64) },
        base: { color: [0.015, 0.22, 0.36], metalness: 0.13, roughness: 0.64 },
        layers: [
          {
            kind: 'mix',
            id: 'ink',
            coverage: { param: 'stencil' },
            mask: { texture: 'puddles', channel: 'r' },
            surface: { color: [0.84, 0.12, 0.04], metalness: 0.04, roughness: 0.48, ior: 1.58 },
          },
          {
            kind: 'coat',
            id: 'glaze',
            coverage: 0.85,
            mask: { texture: 'puddles', channel: 'g' },
            ior: 1.48,
            roughness: 0.37,
            thicknessMm: { param: 'depth' },
            absorptionPerMm: [0.033, 0.32, 0.44],
          },
          {
            kind: 'mix',
            id: 'dust',
            coverage: { param: 'dust' },
            mask: { texture: 'puddles', channel: 'a' },
            surface: { color: [0.94, 0.73, 0.37], metalness: 0.42, roughness: 0.63 },
          },
        ],
      },
      settings: [
        { stencil: 0.92, depth: 1.25, dust: 0.64 },
        { stencil: 0.29, depth: 0.67, dust: 0.88 },
        { stencil: 0.71, depth: 2.15, dust: 0.19 },
      ],
    },
  ]
}

/** Construct the previous discard-only policy solely for the A/B measurement.
 * The compiler must receive a valid document with no orphan declarations. */
export function discarded(source: MaterialBsdf, cap: number): MaterialBsdf {
  const layers = source.layers.slice(Math.max(0, source.layers.length + 1 - cap))
  const params = new Set<string>(),
    maps = new Set<string>()
  function read(v: unknown) {
    if (!v || typeof v !== 'object') return
    if ('param' in v && typeof v.param === 'string') params.add(v.param)
    if ('texture' in v && typeof v.texture === 'string') maps.add(v.texture)
    for (const member of Object.values(v)) read(member)
  }
  read([source.base, ...layers])
  const kept = <T>(values: Readonly<Record<string, T>>, keys: Set<string>) =>
    Object.fromEntries(Object.entries(values).filter(([key]) => keys.has(key)))
  return {
    format: source.format,
    base: source.base,
    layers,
    ...(source.parameters && params.size && { parameters: kept(source.parameters, params) }),
    ...(source.textures && maps.size && { textures: kept(source.textures, maps) }),
  }
}

export function errors() {
  const sum = [0, 0, 0],
    peak = [0, 0, 0]
  let n = 0,
    squared = 0
  return {
    add(channel: number, delta: number) {
      sum[channel] += Math.abs(delta)
      peak[channel] = Math.max(peak[channel], Math.abs(delta))
      squared += delta * delta
      n++
    },
    result() {
      return {
        components: n,
        mae: sum.reduce((a, b) => a + b) / n,
        maeRGB: sum.map(x => (x * 3) / n),
        rmse: Math.sqrt(squared / n),
        peakRGB: peak,
      }
    },
  }
}

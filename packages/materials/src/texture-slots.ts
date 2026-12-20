import { copyJSON } from './instance-source.ts'
import type { MaterialRenderState, MaterialTextureSlot } from './material-contract.generated.ts'
import { MaterialError, plain, pointer } from './parameters.ts'

export type { MaterialTextureSlot }
export type TextureSlots = Readonly<Record<string, MaterialTextureSlot>>

/** Catalog references use the host UV. Sampling and channel semantics are
 * fixed by the slot, not by the name of the image assigned at playback. */
export const catalogTextureInputs = Object.freeze({
  albedoMap: Object.freeze({
    type: 'texture2d',
    colorSpace: 'srgb',
    stage: 'fragment',
    channels: 'rgb',
    description:
      'Samples the base color map at the host UVs, converts it to linear RGB and multiplies it into the surface color.',
  }),
  maskMap: Object.freeze({
    type: 'texture2d',
    colorSpace: 'none',
    stage: 'fragment',
    channels: 'r',
    description: 'Samples the red channel at the host UVs to control alpha clipping or opacity.',
  }),
} as const)
export type CatalogTextureBindings = { readonly [K in keyof typeof catalogTextureInputs]?: string }

/** Masking changes the shader as well as the fixed-function state. */
export function textureMaskMode(render: MaterialRenderState) {
  if (render.blend !== 'opaque') return 'alpha'
  return render.coverage === 'alpha-to-coverage' ? 'coverage' : 'cutout'
}

export function textureId(value: unknown, path: string): string {
  if (
    typeof value === 'string' &&
    /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(value) &&
    !(value in Object.prototype)
  ) {
    return value
  }
  throw new MaterialError(
    'INVALID_TEXTURE_ID',
    path,
    value,
    'identifier',
    'Texture names must start with a letter and contain at most 48 letters, digits, underscores or hyphens.',
  )
}

function dictionary(input: unknown, path: string) {
  const entries = copyJSON(input, path)
  if (!plain(entries) || !Object.keys(entries).length) {
    throw new MaterialError(
      'INVALID_TEXTURES',
      path,
      entries,
      'non-empty dictionary',
      'Declare texture slots by name. Omit textures when no maps are used.',
    )
  }
  return entries
}

const fields = ['type', 'colorSpace', 'resource', 'stage'] as const
const spaces = ['srgb', 'linear-srgb', 'none'] as const

/** Match the generated contract before importing a renderer. Stable key
 * order makes equivalent declarations share a program cache entry. */
export function readTextureSlots(input: unknown, path = '/textures'): TextureSlots {
  const raw = dictionary(input, path)
  const ids = new Map<string, MaterialTextureSlot['colorSpace']>()
  const slots: Record<string, MaterialTextureSlot> = {}
  for (const name of Object.keys(raw)) {
    const at = path + '/' + pointer(name)
    textureId(name, at)
    const slot = raw[name]
    if (!plain(slot))
      throw new MaterialError(
        'INVALID_TEXTURE_SLOT',
        at,
        slot,
        fields,
        'Provide a complete texture slot declaration.',
      )
    for (const key of Object.keys(slot)) {
      if (!fields.some(k => k === key))
        throw new MaterialError(
          'UNKNOWN_FIELD',
          at + '/' + pointer(key),
          slot[key],
          fields,
          'Use only public texture slot fields.',
        )
    }
    if (slot.type !== 'texture2d')
      throw new MaterialError(
        'INVALID_TEXTURE_TYPE',
        at + '/type',
        slot.type,
        'texture2d',
        'Only sampleable 2D textures are supported.',
      )
    if (slot.stage !== 'fragment' && slot.stage !== 'vertex' && slot.stage !== 'both') {
      throw new MaterialError(
        'INVALID_TEXTURE_STAGE',
        at + '/stage',
        slot.stage,
        ['fragment', 'vertex', 'both'],
        'Specify the shader stage that samples the texture.',
      )
    }
    const resource = textureId(slot.resource, at + '/resource')
    const colorSpace = spaces.find(space => space === slot.colorSpace)
    if (colorSpace === undefined || (ids.has(resource) && ids.get(resource) !== colorSpace)) {
      throw new MaterialError(
        'INVALID_TEXTURE_SPACE',
        at + '/colorSpace',
        slot.colorSpace,
        ids.get(resource) ?? spaces,
        'Use one color space per resource.',
      )
    }
    ids.set(resource, colorSpace)
    slots[name] = Object.freeze({
      type: slot.type,
      colorSpace,
      resource,
      stage: slot.stage,
    } satisfies MaterialTextureSlot)
  }
  return Object.freeze(
    Object.fromEntries(
      Object.keys(slots)
        .sort()
        .map(name => [name, slots[name]]),
    ),
  )
}

export function catalogTextureSlots(input: unknown, path = '/options/textures'): TextureSlots {
  const raw = dictionary(input, path)
  const ids = new Set<string>()
  const slots = Object.fromEntries(
    Object.entries(raw).map(([name, id]) => {
      const at = path + '/' + pointer(name)
      if (!Object.hasOwn(catalogTextureInputs, name))
        throw new MaterialError(
          'UNKNOWN_TEXTURE_SLOT',
          at,
          name,
          Object.keys(catalogTextureInputs),
          'Use a texture slot name from the catalog.',
        )
      const resource = textureId(id, at)
      if (ids.has(resource))
        throw new MaterialError(
          'INVALID_TEXTURE_SPACE',
          at,
          resource,
          'distinct albedo and mask IDs',
          'Base color and mask textures use different color spaces. Provide a separate resource for each.',
        )
      ids.add(resource)
      const { type, colorSpace, stage } = catalogTextureInputs[name as keyof typeof catalogTextureInputs]
      return [name, { type, colorSpace, resource, stage }]
    }),
  )
  return readTextureSlots(slots, path)
}

import {
  HalfFloatType,
  LinearSRGBColorSpace,
  NoColorSpace,
  RedFormat,
  RGFormat,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  type Node,
  type NodeMaterial,
  type Texture,
} from 'three/webgpu'
import { uniformTexture } from 'three/tsl'
import { MaterialError, plain, pointer } from './parameters.ts'
import { declaredType } from './program-inputs.ts'
import { readTextureSlots, textureId, type MaterialTextureSlot, type TextureSlots } from './texture-slots.ts'

type Space = MaterialTextureSlot['colorSpace']
type Binding = ReturnType<typeof uniformTexture>
const spaces = { srgb: SRGBColorSpace, 'linear-srgb': LinearSRGBColorSpace, none: NoColorSpace } as const

/** Keep the same WebGPU float/filtering layout across replacements. Explicit
 * color metadata prevents sampling masks through an sRGB transfer function. */
function checkMap(map: Texture, path: string, expected?: Space): Space {
  const rgba = map?.format === RGBAFormat
  if (
    !map?.isTexture ||
    !map.source?.isTextureSource ||
    typeof map.addEventListener !== 'function' ||
    map.isArrayTexture ||
    'isCubeTexture' in map ||
    'isData3DTexture' in map ||
    'isDataArrayTexture' in map ||
    'isCompressedArrayTexture' in map ||
    'isDepthTexture' in map ||
    'isVideoTexture' in map ||
    'isStorageTexture' in map ||
    'isExternalTexture' in map ||
    (map.type !== UnsignedByteType && map.type !== HalfFloatType) ||
    (!rgba && map.format !== RedFormat && map.format !== RGFormat) ||
    (map.colorSpace === SRGBColorSpace && (!rgba || map.type !== UnsignedByteType))
  ) {
    throw new MaterialError(
      'INVALID_TEXTURE',
      path,
      map?.type,
      'filterable 2D R, RG or RGBA',
      'Provide a filterable 2D texture with unsigned 8-bit or half-float channels. Use RGBA8 for sRGB.',
    )
  }
  const space = (Object.keys(spaces) as Space[]).find(key => spaces[key] === map.colorSpace)
  if (!space || (expected !== undefined && expected !== space)) {
    throw new MaterialError(
      'INVALID_TEXTURE_SPACE',
      path + '/colorSpace',
      map.colorSpace,
      expected ?? Object.keys(spaces),
      'Match the color space declared by the texture slot. Use NoColorSpace for masks.',
    )
  }
  // An explicit GPU format bypasses Three's normal type/space conversion.
  // Reject incompatible reinterpretation before it reaches a bind group.
  if (map.internalFormat != null) {
    const channels = rgba ? 'rgba' : map.format === RGFormat ? 'rg' : 'r'
    const format =
      channels + (map.type === HalfFloatType ? '16float' : space === 'srgb' ? '8unorm-srgb' : '8unorm')
    if (String(map.internalFormat) !== format)
      throw new MaterialError(
        'INVALID_TEXTURE',
        path + '/internalFormat',
        map.internalFormat,
        format,
        'Match the GPU format to the texture slot or leave the format unspecified for automatic detection.',
      )
  }
  return space
}

export interface MaterialSampler {
  /** Coordinates already include the host's UV mapping. */
  sample(name: string, uv: Node<'vec2'>, level?: Node<'float'>): Node<'vec4'>
}
export interface MaterialTextureLease extends MaterialSampler {
  /** Transfer this lease to exactly one material until its dispose event. */
  attach(material: NodeMaterial): void
  readonly released: boolean
  /** Stop receiving replacements. Idempotent, never disposes an image. */
  release(): void
}

interface Resource {
  texture: Texture
  space: Space
  readonly bindings: Set<Binding>
  vertex?: Binding
}

function sampler(nodes: Map<string, Binding>, active: () => void): MaterialSampler {
  function sample(name: string, uv: Node<'vec2'>, level?: Node<'float'>) {
    active()
    const path = '/textures/' + pointer(String(name))
    const node = nodes.get(name)
    if (!node)
      throw new MaterialError(
        'UNKNOWN_TEXTURE_SLOT',
        path,
        name,
        [...nodes.keys()],
        'Choose a declared texture slot.',
      )
    const actual = declaredType(uv)
    if (!uv?.isNode || (actual && actual !== 'vec2')) {
      throw new MaterialError(
        'INVALID_NODE',
        path + '/uv',
        actual ?? typeof uv,
        'vec2',
        'Provide a 2D texture coordinate node.',
      )
    }
    if (level !== undefined) {
      const type = declaredType(level)
      if (!level?.isNode || (type && type !== 'float')) {
        throw new MaterialError(
          'INVALID_NODE',
          path + '/level',
          type ?? typeof level,
          'float',
          'Provide a scalar mip level.',
        )
      }
    }
    const base = node.sample(uv)
    const texel = level === undefined ? base : base.level(level.max(0))
    // r188 derives this read-only flag from the explicit UV. Older nodes copy it from the base texture.
    if (texel.updateMatrix) texel.updateMatrix = false
    return texel
  }
  return Object.freeze({ sample })
}

function refs(slots: TextureSlots, table: MaterialTextures | undefined) {
  if (!(table instanceof MaterialTextures)) {
    const declarations = readTextureSlots(slots)
    const name = Object.keys(declarations)[0]
    throw new MaterialError(
      'MISSING_TEXTURES',
      '/textures/' + pointer(name) + '/resource',
      typeof table,
      declarations[name].resource,
      'Pass the host texture registry when creating the program.',
    )
  }
  return table
}

/** Host-owned scope, shared across programs or isolated per material instance.
 * Resources are borrowed. Closing the scope freezes existing draws on the last
 * bound image. The host keeps images alive until all draws are finished. */
export class MaterialTextures {
  readonly #resources = new Map<string, Resource>()
  #references = 0
  #disposed = false

  constructor(initial: Readonly<Record<string, Texture>> = {}) {
    this.setMany(initial)
  }

  /** Commit a group of replacements only if the entire supplied set is valid. */
  setMany(initial: Readonly<Record<string, Texture>>): this {
    this.#open()
    if (!plain(initial))
      throw new MaterialError(
        'INVALID_TEXTURES',
        '/resources',
        typeof initial,
        'texture dictionary',
        'Provide 2D textures keyed by resource ID.',
      )
    const updates = Reflect.ownKeys(initial).map(id => {
      const field = Object.getOwnPropertyDescriptor(initial, id)
      if (typeof id !== 'string' || !field?.enumerable || !('value' in field)) {
        throw new MaterialError(
          'INVALID_TEXTURE',
          '/resources/' + pointer(String(id)),
          typeof id,
          'texture property',
          'Use enumerable data properties.',
        )
      }
      return this.#prepare(id, field.value)
    })
    for (const apply of updates) apply()
    return this
  }

  get stats() {
    return Object.freeze({
      resources: this.#resources.size,
      references: this.#references,
      disposed: this.#disposed,
    })
  }

  #open() {
    if (this.#disposed)
      throw new MaterialError(
        'TEXTURES_DISPOSED',
        '/resources',
        true,
        false,
        'The texture registry has been disposed.',
      )
  }

  /** Validate first, then publish the new object to every live binding. */
  set(id: string, map: Texture): this {
    this.#open()
    this.#prepare(id, map)()
    return this
  }

  #prepare(id: string, map: Texture) {
    const path = '/resources/' + pointer(String(id))
    textureId(id, path)
    const entry = this.#resources.get(id)
    const space = checkMap(map, path, entry?.space)
    return () => {
      if (entry) {
        entry.texture = map
        if (entry.vertex) entry.vertex.value = map
        for (const binding of entry.bindings) binding.value = map
      } else this.#resources.set(id, { texture: map, space, bindings: new Set() })
    }
  }

  #resolve(slots: TextureSlots) {
    this.#open()
    return Object.entries(readTextureSlots(slots)).map(([name, slot]) => {
      const entry = this.#resources.get(slot.resource)
      const path = '/textures/' + pointer(name)
      if (!entry)
        throw new MaterialError(
          'MISSING_TEXTURE',
          path + '/resource',
          slot.resource,
          'registered texture',
          'The host has not registered this texture.',
        )
      checkMap(entry.texture, path, entry.space)
      if (entry.space !== slot.colorSpace)
        throw new MaterialError(
          'INVALID_TEXTURE_SPACE',
          path + '/colorSpace',
          entry.space,
          slot.colorSpace,
          'Match the color space of the resource.',
        )
      return { name, entry }
    })
  }

  check(slots: TextureSlots) {
    this.#resolve(slots)
  }

  /** A vertex graph can be built before a draw exists. One uniform per
   * resource keeps abandoned graphs out of the draw lifecycle. */
  vertexSampler(slots: TextureSlots): MaterialSampler {
    const nodes = new Map<string, Binding>()
    for (const { name, entry } of this.#resolve(slots)) {
      if (slots[name].stage !== 'fragment') nodes.set(name, (entry.vertex ??= uniformTexture(entry.texture)))
    }
    const source = sampler(nodes, () => this.#open())
    return Object.freeze({
      sample(name: string, uv: Node<'vec2'>, level?: Node<'float'>) {
        if (!level)
          throw new MaterialError(
            'MISSING_LEVEL',
            '/textures/' + pointer(name) + '/level',
            undefined,
            'float',
            'Vertex texture sampling requires an explicit mip level.',
          )
        return source.sample(name, uv, level)
      },
    })
  }

  /** Acquire only after validating every slot, including aliases. A separate
   * non-mergeable uniform per slot keeps initially identical images independent. */
  acquire(slots: TextureSlots): MaterialTextureLease {
    const draws = this.#resolve(slots).map(({ name, entry }) => ({
      name,
      entry,
      node: uniformTexture(entry.texture),
    }))
    const nodes = new Map(draws.map(({ name, node }) => [name, node]))
    let released = false
    let owner: NodeMaterial | undefined
    const active = () => {
      if (released)
        throw new MaterialError(
          'TEXTURES_RELEASED',
          '/textures',
          true,
          false,
          'The texture bindings for this draw have been released.',
        )
    }
    const release = () => {
      if (released) return
      released = true
      owner?.removeEventListener('dispose', release)
      owner = undefined
      for (const { entry, node } of draws) entry.bindings.delete(node)
      this.#references--
      draws.length = 0
      nodes.clear()
    }
    for (const { entry, node } of draws) entry.bindings.add(node)
    this.#references++
    return Object.freeze({
      get released() {
        return released
      },
      ...sampler(nodes, active),
      attach(material: NodeMaterial) {
        active()
        if (owner || !material?.isNodeMaterial)
          throw new MaterialError(
            'INVALID_TEXTURE_OWNER',
            '/textures',
            material?.id,
            'one NodeMaterial',
            'Each set of texture bindings can belong to only one node material.',
          )
        material.addEventListener('dispose', release)
        owner = material
      },
      release,
    })
  }

  dispose() {
    this.#disposed = true
    this.#resources.clear()
  }
}

export function checkTextures(slots: TextureSlots, table?: MaterialTextures): void {
  refs(slots, table).check(slots)
}

export function acquireTextures(slots: TextureSlots, table?: MaterialTextures): MaterialTextureLease {
  return refs(slots, table).acquire(slots)
}

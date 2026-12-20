import { NoColorSpace, RepeatWrapping, SRGBColorSpace, type Texture } from 'three/webgpu'

export interface GarmentLayer {
  /** Dye in sRGB #RRGGBB. */
  readonly color: string
  /** Tangent-space OpenGL normal with NoColorSpace. */
  readonly normalMap: Texture
  /** Linear roughness from the red channel. */
  readonly roughnessMap: Texture
  /** sRGB albedo. The tile's local contrast supplies the weave. */
  readonly diffuseMap: Texture
  /** Tile repetitions per unit of atlas UV, positive and finite. */
  readonly repeat: number
}

export interface GarmentOptions {
  /** A linear coverage atlas. R selects the jacket, G the trousers. Black protects the source. */
  readonly mask: Texture
  readonly upper: GarmentLayer
  readonly lower: GarmentLayer
  /** Jacket coverage, 0–1. Defaults to 1. */
  readonly upperMix?: number
  /** Trouser coverage, 0–1. Defaults to 1. */
  readonly lowerMix?: number
  /** Moisture over both mask channels, independent of dye. Defaults to 0. */
  readonly wetness?: number
  /** Textile detail, 0–1. At 0 only the dye is applied. Defaults to 1. */
  readonly detail?: number
}

export function ratio(name: string, value: number) {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError(name + ' must be in [0, 1]')
  return value
}

export function dye(name: string, value: string) {
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value))
    throw new TypeError(name + ' expects sRGB #RRGGBB')
  return Number.parseInt(value.slice(1), 16)
}

function checkTexture(name: string, map: Texture) {
  if (!map?.isTexture) throw new TypeError(name + ' expects a Texture')
}

function checkLayer(name: string, layer: GarmentLayer) {
  if (!layer) throw new TypeError('Missing garment layer ' + name)
  dye(name + 'Color', layer.color)
  for (const key of ['normalMap', 'roughnessMap', 'diffuseMap'] as const)
    checkTexture(name + '.' + key, layer[key])
  if (!Number.isFinite(layer.repeat) || layer.repeat <= 0)
    throw new RangeError(name + '.repeat must be positive and finite')
  return { ...layer }
}

export function garmentInputs(options: GarmentOptions) {
  checkTexture('mask', options?.mask)
  return {
    mask: options.mask,
    upper: checkLayer('upper', options.upper),
    lower: checkLayer('lower', options.lower),
    upperMix: ratio('upperMix', options.upperMix === undefined ? 1 : options.upperMix),
    lowerMix: ratio('lowerMix', options.lowerMix === undefined ? 1 : options.lowerMix),
    wetness: ratio('wetness', options.wetness === undefined ? 0 : options.wetness),
    detail: ratio('detail', options.detail === undefined ? 1 : options.detail),
  }
}

/** Borrow prepared textures. Only make views when sampler or encoding metadata differs. */
export function garmentTextures(inputs: GarmentOptions, atlas: Texture | null) {
  const views = new Map<string, Texture>()
  function view(source: Texture, role: 'mask' | 'data' | 'diffuse') {
    const colorSpace = role === 'diffuse' ? SRGBColorSpace : NoColorSpace
    const tiled = role !== 'mask'
    const flipY = tiled ? source.flipY : (atlas?.flipY ?? source.flipY)
    if (
      source.colorSpace === colorSpace &&
      source.flipY === flipY &&
      (!tiled || (source.wrapS === RepeatWrapping && source.wrapT === RepeatWrapping))
    )
      return source
    const key = source.uuid + '/' + role
    let texture = views.get(key)
    if (!texture) {
      texture = source.clone()
      texture.colorSpace = colorSpace
      texture.flipY = flipY
      if (tiled) texture.wrapS = texture.wrapT = RepeatWrapping
      views.set(key, texture)
    }
    return texture
  }
  function layer(input: GarmentLayer) {
    return {
      ...input,
      normalMap: view(input.normalMap, 'data'),
      roughnessMap: view(input.roughnessMap, 'data'),
      diffuseMap: view(input.diffuseMap, 'diffuse'),
    }
  }
  return {
    mask: view(inputs.mask, 'mask'),
    upper: layer(inputs.upper),
    lower: layer(inputs.lower),
    dispose() {
      for (const view of views.values()) view.dispose()
      views.clear()
    },
  }
}

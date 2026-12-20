import { MeshPhysicalNodeMaterial, MeshStandardMaterial, SRGBColorSpace } from 'three/webgpu'
import {
  diffuseColor,
  metalness,
  mix,
  specularColor,
  specularColorBlended,
  specularF90,
  vec3,
} from 'three/tsl'
import { garmentSurface } from './garment-surface.ts'
import { dye, ratio, type GarmentOptions } from './garment-textures.ts'
export type { GarmentLayer, GarmentOptions } from './garment-textures.ts'

/**
 * Two dyed textile layers on a standard glTF surface. The original atlas,
 * mask and tile textures remain caller-owned. Use a linear mask in the base
 * map's UV space. Red selects the upper garment, green the lower garment.
 * The six live controls update uniforms without changing the shader graph.
 */
export class GarmentMaterial extends MeshPhysicalNodeMaterial {
  #surface: ReturnType<typeof garmentSurface>

  constructor(source: MeshStandardMaterial | GarmentMaterial, options: GarmentOptions) {
    super()
    if (!(source instanceof GarmentMaterial) && !source?.isMeshStandardMaterial) {
      throw new TypeError('GarmentMaterial expects a MeshStandardMaterial')
    }
    // Copy PBR and render settings, retaining the original map references.
    MeshStandardMaterial.prototype.copy.call(this, source)
    this.#surface = garmentSurface(options, this.map, this.color)
    Object.assign(this, this.#surface.nodes)
  }

  // Water fills the gaps around the fibres, reducing the refractive contrast.
  // Keep Standard's exact dry F0 and let the top film carry the grazing sheen.
  override setupSpecular() {
    const f0 = vec3(mix(0.04, 0.009, this.#surface.absorbed))
    specularColor.assign(f0)
    specularColorBlended.assign(mix(f0, diffuseColor.rgb, metalness))
    specularF90.assign(1)
  }

  get upperColor() {
    return this.#surface.inputs.upper.color
  }
  set upperColor(value: string) {
    this.#surface.upperTint.value.setHex(dye('upperColor', value), SRGBColorSpace)
    this.#surface.inputs.upper.color = value
  }
  get lowerColor() {
    return this.#surface.inputs.lower.color
  }
  set lowerColor(value: string) {
    this.#surface.lowerTint.value.setHex(dye('lowerColor', value), SRGBColorSpace)
    this.#surface.inputs.lower.color = value
  }
  get upperMix() {
    return this.#surface.upperMix.value
  }
  set upperMix(value: number) {
    this.#surface.upperMix.value = ratio('upperMix', value)
  }
  get lowerMix() {
    return this.#surface.lowerMix.value
  }
  set lowerMix(value: number) {
    this.#surface.lowerMix.value = ratio('lowerMix', value)
  }
  get wetness() {
    return this.#surface.wetness.value
  }
  set wetness(value: number) {
    this.#surface.wetness.value = ratio('wetness', value)
  }
  get detail() {
    return this.#surface.detail.value
  }
  set detail(value: number) {
    this.#surface.detail.value = ratio('detail', value)
  }

  #snapshot(): GarmentOptions {
    const { mask, upper, lower } = this.#surface.inputs
    const { upperMix, lowerMix, wetness, detail } = this
    return { mask, upper, lower, upperMix, lowerMix, wetness, detail }
  }

  override clone(): this {
    return new GarmentMaterial(this, this.#snapshot()) as this
  }

  override copy(source: this): this {
    if (source === this) return this
    if (!(source instanceof GarmentMaterial))
      throw new TypeError('GarmentMaterial.copy expects a GarmentMaterial')
    MeshStandardMaterial.prototype.copy.call(this, source)
    const next = garmentSurface(source.#snapshot(), this.map, this.color)
    this.#surface.dispose()
    this.#surface = next
    Object.assign(this, next.nodes)
    this.needsUpdate = true
    return this
  }

  override dispose() {
    this.#surface.dispose()
    super.dispose()
  }
}

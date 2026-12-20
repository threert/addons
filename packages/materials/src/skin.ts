import type { MaterialContext } from './program-types.ts'
import { parameter, vectorParameter } from './program-inputs.ts'
import { MeshPhysicalMaterial, MeshPhysicalNodeMaterial, type PhysicalLightingModel } from 'three/webgpu'
import {
  cameraViewMatrix,
  materialClearcoatRoughness,
  materialColor,
  materialRoughness,
  normalWorldGeometry,
  uniform,
  vec4,
} from 'three/tsl'
import { skinDescriptor } from './descriptors/skin.ts'
import { checked, resolveOptions, timeSeconds, type Color3, type Options } from './parameters.ts'
import { acquireSkinDiffusion } from './skin-diffusion.ts'
import { SkinLightingModel, skinSurface } from './skin-nodes.ts'

const spec = skinDescriptor.parameters
export type SkinOptions = Options<typeof spec>

/**
 * Curvature-based preintegrated diffusion for directional, point and spot lights.
 * Environment and area lighting retain Three's physical response. Geometry size,
 * not mesh placement or display scale, sets the physical dimensions in millimetres.
 */
export class SkinMaterial extends MeshPhysicalNodeMaterial {
  static readonly id = skinDescriptor.id
  static readonly parameters = spec

  #tint: Color3
  readonly #mm = uniform(0)
  readonly #radius = uniform(0)
  readonly #scatter = uniform(0)
  readonly #poreSize = uniform(0)
  readonly #pores = uniform(0)
  readonly #oil = uniform(0)
  readonly #variation = uniform(0)
  readonly #lighting
  #time = 0
  #diffusion?: ReturnType<typeof acquireSkinDiffusion>

  constructor(options?: SkinOptions, context?: MaterialContext) {
    super()
    const inputs = resolveOptions(spec, options)
    this.#tint = inputs.tint
    this.color.setRGB(...inputs.tint)
    this.ior = 1.4
    this.roughness = inputs.surfaceRoughness
    this.clearcoatRoughness = inputs.oilRoughness
    this.#mm.value = inputs.millimetersPerUnit
    this.#radius.value = inputs.scatterRadius
    this.#scatter.value = inputs.scatterStrength
    this.#poreSize.value = inputs.poreSize
    this.#pores.value = inputs.poreStrength
    this.#oil.value = inputs.oilStrength
    this.#variation.value = inputs.variation
    this.#lighting = {
      radius: parameter(spec, 'scatterRadius', this.#radius, context),
      strength: parameter(spec, 'scatterStrength', this.#scatter, context),
      normal:
        context && context.normal !== normalWorldGeometry
          ? cameraViewMatrix.mul(vec4(context.normal, 0)).xyz.normalize()
          : undefined,
    }
    const pores = parameter(spec, 'poreStrength', this.#pores, context)
    const oil = parameter(spec, 'oilStrength', this.#oil, context)
    const variation = parameter(spec, 'variation', this.#variation, context)
    const roughness = parameter(spec, 'surfaceRoughness', materialRoughness, context)
    if (context)
      this.clearcoatRoughnessNode = parameter(spec, 'oilRoughness', materialClearcoatRoughness, context)
    const tint = vectorParameter(spec, 'tint', materialColor.rgb, context)
    Object.assign(this, skinSurface(this.#mm, this.#poreSize, pores, oil, variation, roughness, tint))
  }

  override setupLightingModel(): PhysicalLightingModel {
    this.#diffusion ??= acquireSkinDiffusion()
    const { radius, strength, normal } = this.#lighting
    return new SkinLightingModel(
      this.#diffusion.texture,
      radius.div(this.#mm),
      strength,
      undefined,
      undefined,
      normal,
    )
  }

  get tint() {
    return this.#tint
  }
  set tint(value: Color3) {
    this.#tint = checked(spec, 'tint', value)
    this.color.setRGB(...this.#tint)
  }
  get millimetersPerUnit() {
    return this.#mm.value
  }
  get poreSize() {
    return this.#poreSize.value
  }

  get scatterStrength() {
    return this.#scatter.value
  }
  set scatterStrength(value: number) {
    this.#scatter.value = checked(spec, 'scatterStrength', value)
  }
  get scatterRadius() {
    return this.#radius.value
  }
  set scatterRadius(value: number) {
    this.#radius.value = checked(spec, 'scatterRadius', value)
  }
  get surfaceRoughness() {
    return this.roughness
  }
  set surfaceRoughness(value: number) {
    this.roughness = checked(spec, 'surfaceRoughness', value)
  }
  get oilStrength() {
    return this.#oil.value
  }
  set oilStrength(value: number) {
    this.#oil.value = checked(spec, 'oilStrength', value)
  }
  get oilRoughness() {
    return this.clearcoatRoughness
  }
  set oilRoughness(value: number) {
    this.clearcoatRoughness = checked(spec, 'oilRoughness', value)
  }
  get poreStrength() {
    return this.#pores.value
  }
  set poreStrength(value: number) {
    this.#pores.value = checked(spec, 'poreStrength', value)
  }
  get variation() {
    return this.#variation.value
  }
  set variation(value: number) {
    this.#variation.value = checked(spec, 'variation', value)
  }

  get time() {
    return this.#time
  }
  set time(value: number) {
    this.#time = timeSeconds(value)
  }

  override copy(source: this): this {
    if (source === this) return this
    if (!(source instanceof SkinMaterial)) throw new TypeError('SkinMaterial.copy expects a SkinMaterial')
    // Copy the physical properties without replacing this instance's graph or LUT reference.
    MeshPhysicalMaterial.prototype.copy.call(this, source)
    this.#tint = checked(spec, 'tint', source.tint)
    this.#mm.value = source.millimetersPerUnit
    this.#poreSize.value = source.poreSize
    this.#radius.value = source.scatterRadius
    this.#scatter.value = source.scatterStrength
    this.#pores.value = source.poreStrength
    this.#oil.value = source.oilStrength
    this.#variation.value = source.variation
    this.#time = source.time
    return this
  }

  override dispose() {
    this.#diffusion?.release()
    this.#diffusion = undefined
    super.dispose()
  }
}

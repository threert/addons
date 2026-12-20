import {
  MeshPhysicalMaterial,
  MeshPhysicalNodeMaterial,
  MeshStandardMaterial,
  MeshStandardNodeMaterial,
  NoColorSpace,
  type Node,
  type PhysicalLightingModel,
  type Texture,
} from 'three/webgpu'
import {
  materialClearcoat,
  materialClearcoatNormal,
  materialClearcoatRoughness,
  materialNormal,
  materialRoughness,
  mix,
  positionGeometry,
  positionView,
  step,
  texture,
  uniform,
} from 'three/tsl'
import { skinDescriptor } from './descriptors/skin.ts'
import { checked, resolveOptions, type Options } from './parameters.ts'
import { acquireSkinDiffusion } from './skin-diffusion.ts'
import { SkinLightingModel, skinPores } from './skin-nodes.ts'

const skin = skinDescriptor.parameters
const controls = {
  amount: {
    ...skin.scatterStrength,
    default: 1,
    description: 'Overall skin enhancement inside the mask. Set to 0 to restore the original material.',
  },
  scatterRadius: { ...skin.scatterRadius, default: 4 },
  oilStrength: { ...skin.oilStrength, default: 0.16 },
  poreStrength: {
    ...skin.poreStrength,
    default: 0.18,
    description: 'Strength of the pore detail added to the original normals and roughness.',
  },
} as const

export type PortraitOptions = Options<typeof controls> & {
  /** Red channel in the source UV layout. Use NoColorSpace and the matching texture orientation. */
  mask: Texture
  /** Millimetres per rest-pose geometry unit. Metre-based glTF assets use 1000. */
  millimetersPerUnit: number
}

/**
 * Transport the rest-pose height gradient to the deformed tangent plane. Using
 * screen derivatives of both surfaces lets the original normal map keep its
 * tangent basis, even when skinning or facial morphs rotate the surface.
 */
function viewSlope(gradient: Node<'vec3'>) {
  const x = positionGeometry.dFdx()
  const y = positionGeometry.dFdy()
  const u = positionView.dFdx()
  const v = positionView.dFdy()
  const area = u.cross(v)
  const dual = v
    .cross(area)
    .mul(gradient.dot(x))
    .add(area.cross(u).mul(gradient.dot(y)))
  const scale = u
    .dot(u)
    .add(v.dot(v))
    .div(x.dot(x).add(y.dot(y)).max(1e-24))
    .sqrt()
  return dual.mul(scale).div(area.dot(area).max(1e-24))
}

/**
 * Masked skin response over a standard glTF surface. Source maps, UV transforms
 * and the mask remain borrowed. The caller retains ownership of all of them.
 */
export class PortraitMaterial extends MeshPhysicalNodeMaterial {
  readonly #amount = uniform(0)
  readonly #radius = uniform(0)
  readonly #oil = uniform(0)
  readonly #pores = uniform(0)
  readonly #mm = uniform(0)
  readonly #mask
  readonly #coverage: Node<'float'>
  #physical: boolean
  #diffusion?: ReturnType<typeof acquireSkinDiffusion>

  constructor(source: MeshStandardMaterial | PortraitMaterial, options: PortraitOptions) {
    super()
    if (!(source instanceof PortraitMaterial) && !source?.isMeshStandardMaterial) {
      throw new TypeError('PortraitMaterial requires a MeshStandardMaterial')
    }
    if (!options?.mask?.isTexture || options.mask.colorSpace !== NoColorSpace) {
      throw new TypeError('PortraitMaterial.mask requires a NoColorSpace texture')
    }
    const { mask, millimetersPerUnit, ...values } = options
    if (!Number.isFinite(millimetersPerUnit) || millimetersPerUnit <= 0) {
      throw new RangeError('millimetersPerUnit must be positive and finite')
    }
    const inputs = resolveOptions(controls, values)
    this.#physical =
      source instanceof PortraitMaterial
        ? source.#physical
        : 'isMeshPhysicalMaterial' in source && source.isMeshPhysicalMaterial === true
    if (this.#physical) MeshPhysicalMaterial.prototype.copy.call(this, source)
    else MeshStandardMaterial.prototype.copy.call(this, source)

    this.#amount.value = inputs.amount
    this.#radius.value = inputs.scatterRadius
    this.#oil.value = inputs.oilStrength
    this.#pores.value = inputs.poreStrength
    this.#mm.value = millimetersPerUnit
    this.#mask = texture(mask)
    // Do not treat the filtering tail below half a single 8-bit code value as paint.
    const sampled = this.#mask.r.clamp()
    this.#coverage = sampled.mul(step(1 / 510, sampled)).mul(this.#amount)

    // Leave colorNode, opacityNode and AO untouched, including vertex colours
    // and the source texture alpha. All additions share exactly the same mask.
    const strength = this.#coverage.mul(this.#pores)
    const pores = skinPores(positionGeometry.mul(this.#mm).div(0.9))
    const slope = viewSlope(pores.xyz)
    const detailed = materialNormal.sub(slope.mul(strength)).normalize()
    // A varying TSL select would branch before normal-map sampling and dFdx/dFdy.
    // Keep those reads uniform across the entire pixel quad, including the black edge.
    this.normalNode = mix(materialNormal, detailed, strength.sign())
    this.roughnessNode = materialRoughness.add(pores.w.mul(strength).mul(0.055))

    const film = this.#coverage.mul(this.#oil)
    this.clearcoatNode = materialClearcoat.add(materialClearcoat.oneMinus().mul(film))
    const oilRoughness = materialRoughness.mul(0.5).add(0.05).clamp(0.26, 0.48)
    const originalCoat = materialClearcoat.sign()
    this.clearcoatRoughnessNode = mix(
      oilRoughness,
      mix(materialClearcoatRoughness, oilRoughness, film),
      originalCoat,
    )
    this.clearcoatNormalNode = mix(this.normalNode as Node<'vec3'>, materialClearcoatNormal, originalCoat)
  }

  override setupSpecular() {
    if (this.#physical) super.setupSpecular()
    else MeshStandardNodeMaterial.prototype.setupSpecular.call(this)
  }

  override setupLightingModel(): PhysicalLightingModel {
    this.#diffusion ??= acquireSkinDiffusion()
    // Bound the effective angular spread smoothly to 0.30 radians. On sparse
    // facial topology a single sharp triangle near a nostril can otherwise
    // drive the lookup to the final row and leave a visible colour discontinuity.
    return new SkinLightingModel(
      this.#diffusion.texture,
      this.#radius.div(this.#mm),
      this.#coverage,
      this,
      0.3,
    )
  }

  get mask(): Texture {
    return this.#mask.value
  }
  get millimetersPerUnit() {
    return this.#mm.value
  }
  get amount() {
    return this.#amount.value
  }
  set amount(value: number) {
    this.#amount.value = checked(controls, 'amount', value)
  }
  get scatterRadius() {
    return this.#radius.value
  }
  set scatterRadius(value: number) {
    this.#radius.value = checked(controls, 'scatterRadius', value)
  }
  get oilStrength() {
    return this.#oil.value
  }
  set oilStrength(value: number) {
    this.#oil.value = checked(controls, 'oilStrength', value)
  }
  get poreStrength() {
    return this.#pores.value
  }
  set poreStrength(value: number) {
    this.#pores.value = checked(controls, 'poreStrength', value)
  }

  override clone(): this {
    return new PortraitMaterial(this, {
      mask: this.mask,
      millimetersPerUnit: this.millimetersPerUnit,
      amount: this.amount,
      scatterRadius: this.scatterRadius,
      oilStrength: this.oilStrength,
      poreStrength: this.poreStrength,
    }) as this
  }

  override copy(source: this): this {
    if (source === this) return this
    if (!(source instanceof PortraitMaterial))
      throw new TypeError('PortraitMaterial.copy expects a PortraitMaterial')
    MeshPhysicalMaterial.prototype.copy.call(this, source)
    this.#physical = source.#physical
    this.#mask.value = source.mask
    this.#mm.value = source.millimetersPerUnit
    this.#amount.value = source.amount
    this.#radius.value = source.scatterRadius
    this.#oil.value = source.oilStrength
    this.#pores.value = source.poreStrength
    // A copy may introduce maps or change UV channels.
    this.needsUpdate = true
    return this
  }

  override dispose() {
    this.#diffusion?.release()
    this.#diffusion = undefined
    super.dispose()
  }
}

import {
  MeshPhysicalNodeMaterial,
  PhysicalLightingModel,
  type LightingModelDirectInput,
  type LightingModelDirectRectAreaInput,
  type LightingModelReflectedLight,
  type Node,
  type NodeBuilder,
} from 'three/webgpu'
import {
  diffuseContribution,
  float,
  LTC_Evaluate,
  mat3,
  mix,
  normalView,
  positionView,
  positionViewDirection,
  specularColor,
  vec3,
} from 'three/tsl'
import { physicalControl } from './physical.ts'

type Scalar = Node<'float'>
type Vector = Node<'vec3'>

export interface ThinChannels {
  readonly thinTransmission: Scalar
  readonly thinMask: Scalar
  readonly thinColor: Vector
  readonly thinThickness: Scalar
}

// A single diffuse event at the sheet midpoint. Bound grazing paths to
// 20 thicknesses, with a smooth falloff from the two dielectric interfaces.
function secant(mu: Scalar) {
  return mu.max(0.05).reciprocal()
}
function interfacePass(mu: Scalar) {
  const x = mu.oneMinus()
  const x2 = x.mul(x)
  return x2.mul(x2).mul(x).oneMinus()
}

class ThinLighting extends PhysicalLightingModel {
  readonly #weight: Scalar
  readonly #thickness: Scalar
  readonly #logColor: Vector
  readonly #nonzero: Vector
  readonly #exit: Scalar
  readonly #response: Vector
  #back!: Vector

  constructor(material: MeshPhysicalNodeMaterial, weight: Scalar, thickness: Scalar, color: Vector) {
    super(
      material.useClearcoat,
      material.useSheen,
      material.useIridescence,
      material.useAnisotropy,
      material.useTransmission,
      material.useDispersion,
      material.useRetroreflection,
      material.useDiffuseRoughness,
    )
    this.#weight = weight
    this.#thickness = thickness
    this.#logColor = color.max(1e-30).log()
    this.#nonzero = color.sign()
    this.#exit = normalView.dot(positionViewDirection).saturate()
    // Three has already applied the material tint and (1 - metalness).
    const pass = specularColor.rgb.saturate().oneMinus()
    this.#response = diffuseContribution.mul(pass).mul(pass).mul(interfacePass(this.#exit))
  }

  #filter(incident: Scalar) {
    const length = secant(incident).add(secant(this.#exit)).mul(0.5).mul(this.#thickness)
    const absorbed = this.#logColor.mul(length).exp().mul(this.#nonzero)
    // Black absorbs completely for positive thickness. Zero travel always
    // transmits white, including the otherwise indeterminate 0^0 channel.
    return this.#thickness.equal(0).select(vec3(1), absorbed)
  }

  override start(builder: NodeBuilder) {
    this.#back = vec3(0).toVar()
    super.start(builder)
    const { reflectedLight } = builder.context as { reflectedLight: LightingModelReflectedLight }
    const direct = reflectedLight.directDiffuse as Vector
    const indirect = reflectedLight.indirectDiffuse as Vector
    // Split once after accumulating all lights. Never attenuate a previous
    // light again when adding another light. Keep specular and emission intact.
    direct.assign(mix(direct, this.#back.mul(this.#response), this.#weight))
    // The incident directions of ambient/IBL irradiance are unavailable.
    // Assume the same radiance on both sides and use the cosine-weighted mean.
    indirect.mulAssign(mix(vec3(1), this.#filter(float(2 / 3)), this.#weight))
  }

  override direct(data: LightingModelDirectInput, builder: NodeBuilder) {
    const light = data.lightDirection as Vector,
      color = data.lightColor as Vector
    // Exactly opposed directions have no reflection half-vector. Avoid
    // normalize(0) in the native GGX lobe while preserving all rear irradiance.
    const h = light.add(positionViewDirection)
    const valid = h.dot(h).greaterThan(1e-12)
    super.direct(
      {
        ...data,
        lightDirection: valid.select(light, positionViewDirection),
        lightColor: valid.select(color, vec3(0)),
      },
      builder,
    )
    const mu = normalView.dot(light).negate().saturate()
    // Light color already carries point/spot falloff and shadow visibility.
    this.#back.addAssign(
      color
        .mul(mu)
        .mul(1 / Math.PI)
        .mul(interfacePass(mu))
        .mul(this.#filter(mu)),
    )
  }

  override directRectArea(data: LightingModelDirectRectAreaInput, builder: NodeBuilder) {
    super.directRectArea(data, builder)
    const p = data.lightPosition as Vector,
      w = data.halfWidth as Vector,
      h = data.halfHeight as Vector
    const n = normalView.negate(),
      delta = p.sub(positionView)
    const mu = n.dot(delta).div(delta.length().max(1e-7)).saturate()
    // An identity LTC integrates a diffuse rectangle including the 1/pi.
    // Its tangent is arbitrary, so choose one that stays defined head-on.
    const axis = n.y
      .abs()
      .lessThan(0.95)
      .select(vec3(0, 1, 0), vec3(1, 0, 0))
    const integral = LTC_Evaluate({
      N: n,
      V: axis,
      P: positionView,
      mInv: mat3(1, 0, 0, 0, 1, 0, 0, 0, 1),
      p0: p.add(w).sub(h),
      p1: p.sub(w).sub(h),
      p2: p.sub(w).add(h),
      p3: p.add(w).add(h),
    }) as Vector
    this.#back.addAssign(
      (data.lightColor as Vector).mul(integral).mul(interfacePass(mu)).mul(this.#filter(mu)),
    )
  }
}

/** Public node properties participate in Three's cache key and clone/copy.
 * This diffuse path never sets transmissionNode or samples the backdrop. */
export class ThinSurfaceMaterial extends MeshPhysicalNodeMaterial {
  thinTransmissionNode: Scalar | null = null
  thinColorNode: Vector | null = null
  thinThicknessNode: Scalar | null = null

  override setupLightingModel() {
    if (!this.thinTransmissionNode) return super.setupLightingModel()
    return new ThinLighting(this, this.thinTransmissionNode, this.thinThicknessNode!, this.thinColorNode!)
  }
}

export function installThin(material: ThinSurfaceMaterial, out: ThinChannels, disabled: Scalar) {
  const active = out.thinTransmission !== disabled && out.thinMask !== disabled
  // A native SurfaceProgram may return nodes directly, bypassing blend().
  material.thinTransmissionNode = active ? out.thinTransmission.saturate().mul(out.thinMask.saturate()) : null
  material.thinThicknessNode = active
    ? out.thinThickness.clamp(0, physicalControl('thinThickness')!.max!)
    : null
  material.thinColorNode = active ? out.thinColor.saturate() : null
}

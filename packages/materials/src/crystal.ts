import type { MaterialContext } from './program-types.ts'
import { parameter, vectorParameter } from './program-inputs.ts'
import { MeshPhysicalMaterial, MeshPhysicalNodeMaterial, type Node } from 'three/webgpu'
import {
  materialAttenuationDistance,
  materialColor,
  materialIOR,
  materialRoughness,
  materialThickness,
  materialTransmission,
  mix,
  positionLocal,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl'
import { crystalDescriptor } from './descriptors/crystal.ts'
import { checked, resolveOptions, timeSeconds, type Color3, type Options } from './parameters.ts'

const spec = crystalDescriptor.parameters
export type CrystalOptions = Options<typeof spec>

/** Paired growth lines on nested hexagonal pyramids, evaluated in local space without UVs. */
function growthLines(scale: Node<'float'>) {
  const p = positionLocal.mul(scale)
  // Rotate and tilt the growth planes slightly so they also cut across a regular six-sided mesh.
  const x = p.x.add(p.z.mul(0.24)).abs()
  const z = p.z.sub(p.x.mul(0.24)).abs()
  const radius = x.max(x.mul(0.5).add(z.mul(Math.sqrt(3) / 2)))
  const layer = p.y.add(radius.mul(0.76)).add(p.x.mul(0.105)).sub(p.z.mul(0.056))
  const phase = layer.add(layer.mul(1.53).sin().mul(0.16))

  // Integrate each groove over a pixel. Differentiate before fract to avoid seams at wraparound.
  const pixel = phase.fwidth().max(0.0001)
  const half = pixel.mul(0.5)
  const offset = phase.fract().sub(0.5)
  function groove(center: number, width: number) {
    const d = offset.sub(center)
    return d.add(half).min(width).sub(d.sub(half).max(-width)).max(0).div(pixel)
  }
  const pair = groove(0, 0.013).add(groove(0.055, 0.006).mul(0.46))
  const haze = smoothstep(-0.32, -0.06, offset).mul(smoothstep(-0.03, 0.04, offset).oneMinus())
  const swath = p
    .dot(vec3(1.9, 0.93, -1.24))
    .sin()
    .add(
      p
        .dot(vec3(2.3, -1.81, 0.71))
        .cos()
        .mul(0.44),
    )
  const weight = smoothstep(-0.55, 1.08, swath).mul(0.94).add(0.06)
  const visible = smoothstep(0.28, 0.75, pixel).oneMinus()
  // A pale edge and a denser, tinted band on opposite sides of the growth boundary.
  const edge = pair.add(haze.mul(0.095)).min(1).mul(weight).mul(visible)
  const zone = smoothstep(0.01, 0.06, offset).mul(smoothstep(0.08, 0.42, offset).oneMinus())
  return { edge, zone: zone.mul(weight).mul(visible) }
}

/**
 * WebGPU screen-space transmission samples the opaque backdrop. This is a single
 * thickness approximation. It cannot trace internal bounces or off-screen objects.
 * Setting dispersionStrength to 0 at construction avoids three-channel refraction.
 */
export class CrystalMaterial extends MeshPhysicalNodeMaterial {
  static readonly id = crystalDescriptor.id
  static readonly parameters = spec

  #tint: Color3
  #transmission = uniform(0)
  #etchStrength = uniform(0)
  #etchScale = uniform(0)
  #time = 0

  constructor(options?: CrystalOptions, context?: MaterialContext) {
    super()
    const inputs = resolveOptions(spec, options)
    this.#tint = inputs.tint
    this.#updateTint()
    this.attenuationDistance = inputs.absorptionDistance
    this.dispersion = inputs.dispersionStrength
    this.ior = inputs.refractiveIndex
    this.thickness = inputs.volumeThickness
    this.roughness = inputs.surfaceRoughness
    this.#transmission.value = inputs.transmissionAmount
    this.#etchScale.value = inputs.etchScale
    this.#etchStrength.value = inputs.etchStrength

    // Keep the physical transmission path active across zero. Only the uniform changes.
    this.transmission = 1
    if (context) {
      this.iorNode = parameter(spec, 'refractiveIndex', materialIOR, context)
      this.thicknessNode = parameter(spec, 'volumeThickness', materialThickness, context)
    }
    const roughness = parameter(spec, 'surfaceRoughness', materialRoughness, context)
    const amount = parameter(spec, 'transmissionAmount', this.#transmission, context)
    const strength = parameter(spec, 'etchStrength', this.#etchStrength, context)
    const polished = materialTransmission.mul(amount)
    const { edge, zone } = growthLines(this.#etchScale)
    const frost = edge.mul(strength)
    const density = zone.mul(strength).mul(1.65).add(1)
    this.attenuationDistanceNode = materialAttenuationDistance.div(density)
    this.roughnessNode = roughness.add(frost.mul(0.42)).min(1)
    this.transmissionNode = polished.mul(frost.mul(0.78).oneMinus())
    // Clear regions take their colour from volume absorption. Frost scatters white light.
    const tint = vectorParameter(spec, 'tint', materialColor.rgb, context)
    if (context && Object.hasOwn(context.inputs, 'tint')) this.attenuationColorNode = tint.max(1e-6)
    this.colorNode = mix(tint, vec3(1), mix(polished, 1, frost))
  }

  #updateTint() {
    this.color.setRGB(...this.#tint)
    // Three computes log(attenuationColor). Keep zero channels finite even at zero thickness.
    const [r, g, b] = this.#tint
    this.attenuationColor.setRGB(Math.max(r, 1e-6), Math.max(g, 1e-6), Math.max(b, 1e-6))
  }
  get tint() {
    return this.#tint
  }
  set tint(value: Color3) {
    this.#tint = checked(spec, 'tint', value)
    this.#updateTint()
  }
  get absorptionDistance() {
    return this.attenuationDistance
  }
  get dispersionStrength() {
    return this.dispersion
  }
  get etchScale() {
    return this.#etchScale.value
  }

  get surfaceRoughness() {
    return this.roughness
  }
  set surfaceRoughness(value: number) {
    this.roughness = checked(spec, 'surfaceRoughness', value)
  }
  get volumeThickness() {
    return this.thickness
  }
  set volumeThickness(value: number) {
    this.thickness = checked(spec, 'volumeThickness', value)
  }
  get refractiveIndex() {
    return this.ior
  }
  set refractiveIndex(value: number) {
    this.ior = checked(spec, 'refractiveIndex', value)
  }
  get transmissionAmount() {
    return this.#transmission.value
  }
  set transmissionAmount(value: number) {
    this.#transmission.value = checked(spec, 'transmissionAmount', value)
  }
  get etchStrength() {
    return this.#etchStrength.value
  }
  set etchStrength(value: number) {
    this.#etchStrength.value = checked(spec, 'etchStrength', value)
  }

  // Growth lines stay anchored to the mesh. Motion comes from sampled parameter curves.
  get time() {
    return this.#time
  }
  set time(seconds: number) {
    this.#time = timeSeconds(seconds)
  }

  /** Retain the destination's own node graph. Arbitrary replacement nodes are outside the preset contract. */
  override copy(source: CrystalMaterial): this {
    if (source === this) return this
    // NodeMaterial.copy would alias the source's uniforms. Copy the physical fields only.
    MeshPhysicalMaterial.prototype.copy.call(this, source)
    this.#tint = checked(spec, 'tint', source.tint)
    this.#etchScale.value = source.etchScale
    this.#etchStrength.value = source.etchStrength
    this.#transmission.value = source.transmissionAmount
    this.#time = source.time
    return this
  }
}

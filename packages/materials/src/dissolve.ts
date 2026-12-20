import type { MaterialContext } from './program-types.ts'
import { parameter, vectorParameter } from './program-inputs.ts'
import { FrontSide, MeshStandardNodeMaterial, Vector3 } from 'three/webgpu'
import {
  materialRoughness,
  mx_fractal_noise_float,
  mx_noise_float,
  mx_noise_vec3,
  smoothstep,
  uniform,
  vec4,
} from 'three/tsl'
import { dissolveDescriptor } from './descriptors/dissolve.ts'
import { glowBand, localField, readColor } from './fields.ts'
import { checked, resolveOptions, timeSeconds, type Color3, type Options, type Values } from './parameters.ts'

const spec = dissolveDescriptor.parameters
export type DissolveOptions = Options<typeof spec>

function dissolveSurface(context?: MaterialContext) {
  const field = localField()
  const controls = { progress: uniform(0), edgeWidth: uniform(0), edgeGain: uniform(0) }
  const progress = parameter(spec, 'progress', controls.progress, context)
  const edgeWidth = parameter(spec, 'edgeWidth', controls.edgeWidth, context)
  const edgeGain = parameter(spec, 'edgeGain', controls.edgeGain, context)
  const edge = uniform(new Vector3())
  const edgeColor = vectorParameter(spec, 'edgeColor', edge, context)
  const tint = vectorParameter(spec, 'tint', field.tint, context)

  // Neither the view nor the clock participates in clipping. A smooth remap
  // spreads thresholds across the central part of the noise distribution.
  const p = field.point
  const warped = p.add(mx_noise_vec3(p.mul(0.73)).mul(0.46))
  const cloud = mx_fractal_noise_float(warped, 4, 2.13, 0.51)
  const grain = mx_noise_float(p.mul(22.23))
  const flecks = mx_noise_float(p.mul(41.17))
  const height = cloud.add(grain.mul(0.073)).mul(2.7).tanh().mul(0.5).add(0.5)
  const distance = height.sub(progress)
  const maskNode = progress.lessThan(1).and(distance.greaterThanEqual(0))

  const active = smoothstep(0, 0.025, progress).mul(smoothstep(0.975, 1, progress).oneMinus())
  const crust = smoothstep(0, edgeWidth.mul(1.8), distance).oneMinus().mul(active)
  const surface = grain.mul(0.1).add(flecks.mul(0.16)).add(cloud.mul(0.38)).add(0.85)
  const colorNode = vec4(tint.mul(surface).mul(crust.mul(0.78).oneMinus()), 1)
  const roughnessNode = materialRoughness.add(grain.mul(0.14)).add(flecks.mul(0.11)).saturate()

  const plume = mx_noise_float(p.mul(3.2))
    .mul(4.7)
    .add(p.y.mul(4.8))
    .sub((context?.time ?? field.time).mul(5))
  const pulse = plume.sin().mul(0.23).add(0.82)
  const halo = glowBand(distance, edgeWidth.mul(1.37))
  const core = glowBand(distance, edgeWidth.mul(0.37))
  const embers = smoothstep(0.31, 0.72, flecks).mul(halo)
  const glow = edgeColor.mul(halo.mul(0.98)).add(edgeColor.sqrt().mul(core.mul(2.12).add(embers)))
  const emissiveNode = glow.mul(pulse).mul(edgeGain).mul(active)
  return {
    ...field,
    ...controls,
    edgeColor: edge,
    nodes: { maskNode, maskShadowNode: maskNode, colorNode, roughnessNode, emissiveNode },
  }
}

/** Opaque, depth-writing cutout with a separately animated incandescent edge. */
export class DissolveMaterial extends MeshStandardNodeMaterial {
  static readonly id = dissolveDescriptor.id
  static readonly parameters = spec
  readonly #surface

  constructor(options?: DissolveOptions, context?: MaterialContext) {
    super()
    this.#surface = dissolveSurface(context)
    this.#apply(resolveOptions(spec, options))
    this.shadowSide = FrontSide
    this.metalness = 0.32
    this.roughness = 0.43
    Object.assign(this, this.#surface.nodes)
  }

  #apply(values: Values<typeof spec>) {
    const s = this.#surface
    s.progress.value = values.progress
    s.edgeWidth.value = values.edgeWidth
    s.edgeGain.value = values.edgeGain
    s.edgeColor.value.set(...values.edgeColor)
    s.tint.value.set(...values.tint)
    s.scale.value = values.noiseScale
    s.seed.value = values.seed
  }

  get progress() {
    return this.#surface.progress.value
  }
  set progress(x: number) {
    this.#surface.progress.value = checked(spec, 'progress', x)
  }
  get edgeWidth() {
    return this.#surface.edgeWidth.value
  }
  set edgeWidth(x: number) {
    this.#surface.edgeWidth.value = checked(spec, 'edgeWidth', x)
  }
  get edgeGain() {
    return this.#surface.edgeGain.value
  }
  set edgeGain(x: number) {
    this.#surface.edgeGain.value = checked(spec, 'edgeGain', x)
  }
  get edgeColor() {
    return readColor(this.#surface.edgeColor.value)
  }
  set edgeColor(value: Color3) {
    this.#surface.edgeColor.value.set(...checked(spec, 'edgeColor', value))
  }
  get tint() {
    return readColor(this.#surface.tint.value)
  }
  set tint(value: Color3) {
    this.#surface.tint.value.set(...checked(spec, 'tint', value))
  }
  get noiseScale() {
    return this.#surface.scale.value
  }
  get seed() {
    return this.#surface.seed.value
  }
  get time() {
    return this.#surface.time.value
  }
  set time(x: number) {
    this.#surface.time.value = timeSeconds(x)
  }

  // Three's clone() calls copy(). Keep native settings, but reconnect the
  // procedural channels to this object's own uniforms after the shallow copy.
  override copy(source: this): this {
    if (source === this) return this
    if (!(source instanceof DissolveMaterial))
      throw new TypeError('DissolveMaterial.copy expects a DissolveMaterial')
    super.copy(source)
    this.#apply(source)
    this.time = source.time
    Object.assign(this, this.#surface.nodes)
    return this
  }
}

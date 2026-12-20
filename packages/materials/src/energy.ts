import type { MaterialContext } from './program-types.ts'
import { parameter, vectorParameter } from './program-inputs.ts'
import { DoubleSide, MeshBasicNodeMaterial, Vector3 } from 'three/webgpu'
import {
  bool,
  frontFacing,
  hue,
  mx_noise_float,
  mx_noise_vec3,
  normalView,
  positionViewDirection,
  smoothstep,
  uniform,
  vec3,
  vec4,
} from 'three/tsl'
import { energyDescriptor } from './descriptors/energy.ts'
import { glowBand, localField, readColor } from './fields.ts'
import {
  checked,
  resolveOptions,
  timeSeconds,
  type Color3,
  type Options,
  type Values,
  type Vector3Value,
} from './parameters.ts'

const spec = energyDescriptor.parameters
export type EnergyOptions = Options<typeof spec>

function energySurface(context?: MaterialContext) {
  const field = localField()
  const controls = { gain: uniform(0), rimPower: uniform(0), flowDirection: uniform(new Vector3()) }
  const gain = parameter(spec, 'gain', controls.gain, context)
  const rimPower = parameter(spec, 'rimPower', controls.rimPower, context)
  const tint = vectorParameter(spec, 'tint', field.tint, context)
  const direction = vectorParameter(spec, 'flowDirection', controls.flowDirection, context)
  const flowSpeed = uniform(0)
  const p = field.point
  const phase = (context?.time ?? field.time).mul(flowSpeed)

  // The primary and returning currents share the same moving turbulence,
  // with different directions, velocities and widths.
  const drift = direction.mul(phase)
  const warp = mx_noise_vec3(p.mul(0.77).add(drift))
  const q = p.add(warp.mul(0.85))
  const detail = mx_noise_float(q.mul(2.65).sub(drift))
  const eddy = mx_noise_float(q.mul(8.41).add(warp).add(drift.mul(2.3)))
  const main = q
    .dot(vec3(0.25, 0.87, -0.33))
    .add(detail.mul(0.15))
    .add(eddy.mul(0.028))
    .sub(phase)
  const echo = q
    .dot(vec3(-0.58, 1.04, 0.65))
    .add(warp.y.mul(0.47))
    .add(detail.mul(0.16))
    .add(phase.mul(0.64))
  const pulse = smoothstep(-0.34, 0.44, warp.x.add(detail.mul(0.3)))
  const veil = glowBand(main, 0.13, true)
  const crest = glowBand(main, 0.014, true).mul(pulse.mul(0.98).add(0.39))
  const split = main.add(0.055).add(detail.mul(0.155)).sub(eddy.mul(0.048))
  const thread = glowBand(split, 0.006, true).mul(pulse.mul(0.88).add(0.18))
  const braid = glowBand(main.mul(6.2).add(detail.mul(0.69)), 0.044, true).mul(veil)
  const returning = glowBand(echo, 0.027, true).mul(pulse.oneMinus().mul(0.85).add(0.18))
  const sparks = smoothstep(0.48, 0.78, mx_noise_float(p.mul(34).sub(drift.mul(5))))
  const facing = context
    ? context.normal.normalize().dot(context.view.normalize())
    : normalView.dot(positionViewDirection)
  const rim = facing.abs().saturate().oneMinus().pow(rimPower)

  const violet = hue(tint, 1.05)
  const body = hue(tint, 0.47).mul(veil.mul(0.64).add(rim.mul(0.72)).add(0.034))
  const mist = violet.mul(glowBand(echo, 0.17, true).mul(0.18).add(returning.mul(1.16)))
  const stream = tint.mul(crest.mul(1.4).add(thread.mul(1.15)).add(rim.mul(rim).mul(1.62)))
  const glints = sparks.mul(veil.add(0.2)).add(braid.mul(0.5))
  const spark = tint.sqrt().mul(crest.mul(0.48).add(glints).add(rim.pow(4).mul(2.4)))
  const light = body.add(mist).add(stream).add(spark).mul(gain)
  // Compress all channels by the same factor so bright filaments retain hue.
  const peak = light.r.max(light.g).max(light.b)
  const rgb = light.div(peak.mul(0.36).add(1))
  const density = veil
    .mul(0.29)
    .add(crest.mul(0.57))
    .add(thread.mul(0.45))
    .add(glints.mul(0.69))
    .add(returning.mul(0.54))
    .add(rim.mul(1.13))
    .add(0.24)
    .saturate()
  const alpha = density.mul(frontFacing.select(1, 0.42)).mul(smoothstep(0, 0.35, gain))
  const colorNode = vec4(rgb, alpha)
  // A light field must not cast an opaque silhouette when the host mesh has castShadow enabled.
  return { ...field, flowSpeed, ...controls, nodes: { colorNode, maskShadowNode: bool(false) } }
}

/** Unlit two-sided shell, drawn back to front with the native transparency pass. */
export class EnergyMaterial extends MeshBasicNodeMaterial {
  static readonly id = energyDescriptor.id
  static readonly parameters = spec
  readonly #surface

  constructor(options?: EnergyOptions, context?: MaterialContext) {
    super()
    this.#surface = energySurface(context)
    this.#apply(resolveOptions(spec, options))
    this.transparent = true
    this.depthWrite = false
    this.side = DoubleSide
    this.forceSinglePass = false
    Object.assign(this, this.#surface.nodes)
  }

  #apply(values: Values<typeof spec>) {
    const s = this.#surface
    s.gain.value = values.gain
    s.rimPower.value = values.rimPower
    s.tint.value.set(...values.tint)
    s.flowDirection.value.set(...values.flowDirection)
    s.flowSpeed.value = values.flowSpeed
    s.scale.value = values.flowScale
    s.seed.value = values.seed
  }

  get gain() {
    return this.#surface.gain.value
  }
  set gain(x: number) {
    this.#surface.gain.value = checked(spec, 'gain', x)
  }
  get rimPower() {
    return this.#surface.rimPower.value
  }
  set rimPower(x: number) {
    this.#surface.rimPower.value = checked(spec, 'rimPower', x)
  }
  get tint() {
    return readColor(this.#surface.tint.value)
  }
  set tint(value: Color3) {
    this.#surface.tint.value.set(...checked(spec, 'tint', value))
  }
  get flowDirection(): Vector3Value {
    return Object.freeze(this.#surface.flowDirection.value.toArray())
  }
  set flowDirection(value: Vector3Value) {
    this.#surface.flowDirection.value.set(...checked(spec, 'flowDirection', value))
  }
  get flowSpeed() {
    return this.#surface.flowSpeed.value
  }
  get flowScale() {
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

  override copy(source: this): this {
    if (source === this) return this
    if (!(source instanceof EnergyMaterial))
      throw new TypeError('EnergyMaterial.copy expects an EnergyMaterial')
    super.copy(source)
    this.#apply(source)
    this.time = source.time
    Object.assign(this, this.#surface.nodes)
    return this
  }
}

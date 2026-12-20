import type { MaterialContext } from './program-types.ts'
import { parameter, vectorParameter } from './program-inputs.ts'
import {
  Color,
  DoubleSide,
  MeshPhysicalMaterial,
  MeshPhysicalNodeMaterial,
  SRGBColorSpace,
} from 'three/webgpu'
import {
  float,
  materialColor,
  materialOpacity,
  materialRoughness,
  mix,
  normalViewGeometry,
  positionViewDirection,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl'
import { fabricDescriptor } from './descriptors/fabric.ts'
import { fabricFinishes, type FabricPreset } from './fabric-patterns.ts'
import { fabricNormal } from './fabric-yarn.ts'
import {
  checked,
  MaterialError,
  plain,
  resolveOptions,
  timeSeconds,
  type Color3,
  type Options,
  type Values,
} from './parameters.ts'

const spec = fabricDescriptor.parameters

export type FabricOptions = Options<typeof spec> & {
  /** Constructor-only sRGB #RRGGBB shorthand for tint. */
  color?: string
  /** Constructor-only shorthand for surfaceRoughness. */
  roughness?: number
}

function inputs(options?: FabricOptions) {
  if (!plain(options)) return resolveOptions(spec, options)
  const canonical: Record<string, unknown> = { ...options }
  for (const [alias, key] of [
    ['color', 'tint'],
    ['roughness', 'surfaceRoughness'],
  ] as const) {
    if (!Object.hasOwn(options, alias)) continue
    const value = options[alias]
    if (Object.hasOwn(options, key)) {
      throw new MaterialError(
        'ALIAS_CONFLICT',
        '/inputs/' + alias,
        value,
        key,
        'Use either ' + alias + ' or ' + key + ', but not both.',
      )
    }
    if (alias === 'color') {
      if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) {
        throw new MaterialError(
          'PARAM_TYPE',
          '/inputs/color',
          value,
          '#RRGGBB',
          'Use a six-digit hexadecimal sRGB color.',
        )
      }
      canonical.tint = new Color().setHex(Number.parseInt(value.slice(1), 16), SRGBColorSpace).toArray()
    } else {
      canonical.surfaceRoughness = checked({ roughness: spec.surfaceRoughness }, 'roughness', value)
    }
    delete canonical[alias]
  }
  return resolveOptions(spec, canonical)
}

function fabricSurface(preset: FabricPreset, context?: MaterialContext) {
  const controls = { scale: uniform(1), sheen: uniform(0), depth: uniform(1), angle: uniform(0) }
  const scale = parameter(spec, 'weaveScale', controls.scale, context)
  const sheen = parameter(spec, 'fiberSheen', controls.sheen, context)
  const depth = parameter(spec, 'weaveDepth', controls.depth, context)
  const angle = parameter(spec, 'weaveAngle', controls.angle, context)
  const finish = fabricFinishes[preset]
  const open = preset === 'lace' || preset === 'hosiery'
  const leather = preset === 'leather'

  // Rotate the lookup coordinates inversely to the desired textile orientation.
  const radians = angle.mul(Math.PI / 180)
  const c = radians.cos(),
    s = radians.sin()
  const q = (context?.uv ?? uv()).sub(0.5).mul(scale.mul(finish.repeats))
  const p = vec2(q.x.mul(c).add(q.y.mul(s)), q.y.mul(c).sub(q.x.mul(s)))
  const sample = finish.sample(p)
  const normalNode = fabricNormal(q, sample.y, depth)
  const dye = vectorParameter(spec, 'tint', materialColor.rgb, context)
  const natural = mix(dye.sqrt(), vec3(0.91, 0.86, 0.79), 0.42)
  let albedo = mix(dye, natural, sample.z).mul(sample.x)
  if (preset === 'velvet') {
    // Short upright fibres brighten along the silhouette even under soft lighting.
    const facing = context
      ? context.normal.normalize().dot(context.view.normalize())
      : normalViewGeometry.dot(positionViewDirection)
    const edge = facing.abs().saturate().oneMinus().pow(1.8)
    albedo = albedo.mul(edge.mul(sheen).mul(1.85).add(1))
  }

  const r = parameter(spec, 'surfaceRoughness', materialRoughness, context)
  const variation = sample.x
    .oneMinus()
    .mul(leather ? 1.34 : 0.56)
    .clamp(-1, 1)
  const roughnessNode = r.add(r.mul(r.oneMinus()).mul(variation))
  const sheenTint = mix(dye.sqrt(), vec3(1), preset === 'velvet' ? 0.11 : 0.32)
  const sheenNode = sheenTint.mul(sheen).mul(sample.x.mul(0.36).add(0.64).saturate())
  const axis = radians.add(finish.direction)
  const anisotropyNode = finish.anisotropy > 0 ? vec2(axis.cos(), axis.sin()).mul(finish.anisotropy) : null

  // Keep depth writes. With MSAA, subpixel strands also modulate sample coverage.
  const maskNode = open ? sample.w.greaterThan(0.25) : null
  return {
    preset,
    ...controls,
    nodes: {
      colorNode: albedo.saturate(),
      normalNode,
      roughnessNode,
      anisotropyNode,
      sheenNode,
      sheenRoughnessNode: float(finish.sheenRoughness),
      specularIntensityNode: float(finish.specular),
      clearcoatNode: leather ? float(0.15) : null,
      clearcoatNormalNode: leather ? normalNode : null,
      clearcoatRoughnessNode: leather ? roughnessNode.mul(0.68).add(0.05) : null,
      maskNode,
      maskShadowNode: maskNode,
      opacityNode: open ? materialOpacity.mul(sample.w) : null,
      alphaToCoverage: open,
    },
  }
}

/** Double-sided WebGPU textiles. Provide non-degenerate UVs and normals. */
export class FabricMaterial extends MeshPhysicalNodeMaterial {
  static readonly id = fabricDescriptor.id
  static readonly parameters = spec
  #surface: ReturnType<typeof fabricSurface>
  #time = 0

  constructor(options?: FabricOptions, context?: MaterialContext) {
    super()
    const values = inputs(options)
    this.#surface = fabricSurface(values.preset, context)
    this.side = DoubleSide
    this.#apply(values)
  }

  #apply(values: Values<typeof spec>) {
    this.color.setRGB(...values.tint)
    this.roughness = values.surfaceRoughness
    this.#surface.scale.value = values.weaveScale
    this.#surface.sheen.value = values.fiberSheen
    this.#surface.depth.value = values.weaveDepth
    this.#surface.angle.value = values.weaveAngle
    Object.assign(this, this.#surface.nodes)
  }

  get preset() {
    return this.#surface.preset
  }
  get tint(): Color3 {
    return Object.freeze([this.color.r, this.color.g, this.color.b] as const)
  }
  set tint(value: Color3) {
    this.color.setRGB(...checked(spec, 'tint', value))
  }
  get surfaceRoughness() {
    return this.roughness
  }
  set surfaceRoughness(value: number) {
    this.roughness = checked(spec, 'surfaceRoughness', value)
  }
  get weaveScale() {
    return this.#surface.scale.value
  }
  set weaveScale(value: number) {
    this.#surface.scale.value = checked(spec, 'weaveScale', value)
  }
  get fiberSheen() {
    return this.#surface.sheen.value
  }
  set fiberSheen(value: number) {
    this.#surface.sheen.value = checked(spec, 'fiberSheen', value)
  }
  get weaveDepth() {
    return this.#surface.depth.value
  }
  set weaveDepth(value: number) {
    this.#surface.depth.value = checked(spec, 'weaveDepth', value)
  }
  get weaveAngle() {
    return this.#surface.angle.value
  }
  set weaveAngle(value: number) {
    this.#surface.angle.value = checked(spec, 'weaveAngle', value)
  }
  get time() {
    return this.#time
  }
  set time(value: number) {
    this.#time = timeSeconds(value)
  }

  /** Copy the sampled inputs and native settings, retaining independent procedural nodes. */
  override copy(source: this): this {
    if (source === this) return this
    if (!(source instanceof FabricMaterial))
      throw new TypeError('FabricMaterial.copy expects a FabricMaterial')
    // NodeMaterial.copy also copies graph references and reads deprecated r187 getters.
    MeshPhysicalMaterial.prototype.copy.call(this, source)
    if (source.preset !== this.preset) {
      this.#surface = fabricSurface(source.preset)
      this.needsUpdate = true
    }
    this.#apply(source)
    this.time = source.time
    return this
  }
}

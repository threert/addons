import type { MaterialContext } from './program-types.ts'
import { parameter, vectorParameter } from './program-inputs.ts'
import { MeshStandardNodeMaterial, type Node, Vector3 } from 'three/webgpu'
import { positionLocal, uniform, wgslFn } from 'three/tsl'
import { rockDescriptor } from './descriptors/rock.ts'
import { geologicalField, normalFromHeight } from './geology.ts'
import { checked, type Color3, type Options, resolveOptions, timeSeconds } from './parameters.ts'

export type RockOptions = Options<typeof rockDescriptor.parameters>

const rockSurface = wgslFn<Node[]>(
  `
fn trrt_rock(local: vec3f, scale: f32, width: f32, seed: f32, tint: vec3f) -> vec4f {
  let c = trrt_crust(local, scale, width, seed);

  // Fold the sedimentary layers in 3D so a cut through any face reveals the same beds.
  let fold = trrt_geo_noise(c.p * 0.49 - 3.2);
  let bedding = dot(c.p, vec3f(0.21, 0.77, -0.29)) + (fold - 0.5) * 0.82
              + (c.stone - 0.5) * 0.18 + (c.vein - 0.5) * 0.05 + (c.grain - 0.5) * 0.012;
  let bed = trrt_geo_noise(vec3f(c.p.x * 0.41, bedding * 5.1, c.p.z * 0.43));
  let lamina = trrt_geo_noise(vec3f(c.p.x * 0.8, bedding * 21.0, c.p.z * 1.14));
  let quartz = smoothstep(0.72, 0.91, 0.75 * lamina + 0.25 * c.grit) * smoothstep(0.22, 0.6, bed);
  let iron = smoothstep(0.28, 0.76, 0.58 * bed + 0.42 * c.vein);
  let mineral = mix(vec3f(0.74, 0.84, 0.99), vec3f(1.22, 0.98, 0.76), iron);

  let value = 0.18 + c.tone * 0.53 + c.grit * 0.21 + bed * 0.57 + lamina * 0.23;
  let matrix = tint * mineral * value;
  let inclusions = mix(matrix, sqrt(tint) * vec3f(1.03, 1.06, 1.09), quartz * 0.82);
  let albedo = saturate(inclusions * (1.0 - c.cracks * 0.86));
  let relief = c.height * 0.72 + bed * 0.12 + lamina * 0.038 + quartz * 0.018 - c.cracks * 0.054;
  return vec4f(albedo, relief);
}
`,
  [geologicalField],
)

/** Object-local mineral layers, grain and fracture relief without texture maps or UVs. */
export class RockMaterial extends MeshStandardNodeMaterial {
  static readonly id = rockDescriptor.id
  static readonly parameters = rockDescriptor.parameters

  readonly #tint = uniform(new Vector3())
  readonly #scale = uniform(0)
  readonly #roughness = uniform(0)
  readonly #width = uniform(0)
  readonly #seed = uniform(0)
  readonly #nodes
  #time = 0

  constructor(options?: RockOptions, context?: MaterialContext) {
    super()
    const values = resolveOptions(RockMaterial.parameters, options)
    this.#tint.value.set(...values.tint)
    this.#scale.value = values.rockScale
    this.#roughness.value = values.surfaceRoughness
    this.#width.value = values.crackWidth
    this.#seed.value = values.seed

    const width = parameter(RockMaterial.parameters, 'crackWidth', this.#width, context)
    const tint = vectorParameter(RockMaterial.parameters, 'tint', this.#tint, context)
    const surface = (rockSurface(positionLocal, this.#scale, width, this.#seed, tint) as Node<'vec4'>).toVar()
    // Polish the crests and keep recesses matte. The two endpoints stay exact.
    const r = parameter(RockMaterial.parameters, 'surfaceRoughness', this.#roughness, context)
    const variation = surface.w.mul(-0.8).add(0.44).clamp(-1, 1)
    this.#nodes = {
      colorNode: surface.rgb,
      roughnessNode: r.add(r.mul(r.oneMinus()).mul(variation)),
      normalNode: normalFromHeight(surface.w.mul(0.105).div(this.#scale)),
    }
    Object.assign(this, this.#nodes)
  }

  get tint(): Color3 {
    return Object.freeze(this.#tint.value.toArray())
  }
  set tint(value: Color3) {
    this.#tint.value.set(...checked(RockMaterial.parameters, 'tint', value))
  }
  get rockScale() {
    return this.#scale.value
  }
  get surfaceRoughness() {
    return this.#roughness.value
  }
  set surfaceRoughness(value: number) {
    this.#roughness.value = checked(RockMaterial.parameters, 'surfaceRoughness', value)
  }
  get crackWidth() {
    return this.#width.value
  }
  set crackWidth(value: number) {
    this.#width.value = checked(RockMaterial.parameters, 'crackWidth', value)
  }
  get seed() {
    return this.#seed.value
  }
  // Static rock accepts the same sampling clock as animated materials.
  get time() {
    return this.#time
  }
  set time(value: number) {
    this.#time = timeSeconds(value)
  }

  override copy(source: this): this {
    if (source === this) return this
    if (!(source instanceof RockMaterial)) throw new TypeError('RockMaterial.copy expects a RockMaterial')
    super.copy(source)
    Object.assign(this, this.#nodes)
    this.#scale.value = source.rockScale
    this.#tint.value.set(...source.tint)
    this.#seed.value = source.seed
    return this
  }
}

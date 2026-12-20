import type { MaterialContext } from './program-types.ts'
import { parameter } from './program-inputs.ts'
import { MeshStandardNodeMaterial, type Node } from 'three/webgpu'
import { positionLocal, uniform, vec3, wgslFn } from 'three/tsl'
import { lavaDescriptor } from './descriptors/lava.ts'
import { geologicalField, normalFromHeight } from './geology.ts'
import { checked, type Options, resolveOptions, timeSeconds } from './parameters.ts'

export type LavaOptions = Options<typeof lavaDescriptor.parameters>

const lavaSurface = wgslFn<Node[]>(
  `
fn trrt_lava(local: vec3f, scale: f32, width: f32, seed: f32, flow: f32) -> vec3f {
  let c = trrt_crust(local, scale, width, seed);
  let phase = flow * 6.2831853 + c.stone * 4.0 + c.vein * 2.0 + c.grain * 1.35 + local.y * 4.0;
  let pulse = 0.58 + 0.42 * sin(phase);
  let heat = c.cracks * (0.4 + pulse * 0.26 + c.grain * 0.22 + c.grit * 0.14) + c.center + c.rim;
  return vec3f(heat, c.tone, c.height);
}
`,
  [geologicalField],
)

/** Lit basalt with animated emissive fissures. Supply elapsed seconds through time. */
export class LavaMaterial extends MeshStandardNodeMaterial {
  static readonly id = lavaDescriptor.id
  static readonly parameters = lavaDescriptor.parameters

  readonly #heat = uniform(0)
  readonly #width = uniform(0)
  readonly #scale = uniform(0)
  readonly #speed = uniform(0)
  readonly #seed = uniform(0)
  readonly #time = uniform(0)
  readonly #nodes

  constructor(options?: LavaOptions, context?: MaterialContext) {
    super()
    const values = resolveOptions(LavaMaterial.parameters, options)
    this.#heat.value = values.temperature
    this.#width.value = values.crackWidth
    this.#scale.value = values.rockScale
    this.#speed.value = values.flowSpeed
    this.#seed.value = values.seed

    const width = parameter(LavaMaterial.parameters, 'crackWidth', this.#width, context)
    const temperature = parameter(LavaMaterial.parameters, 'temperature', this.#heat, context)
    const flow = (context?.time ?? this.#time).mul(this.#speed)
    const surface = (lavaSurface(positionLocal, this.#scale, width, this.#seed, flow) as Node<'vec3'>).toVar()
    const x = surface.x.mul(temperature)
    const heat = x.mul(x).mul(6.8)
    this.#nodes = {
      colorNode: vec3(0.063, 0.074, 0.091)
        .mul(surface.y.pow(1.26))
        .add(vec3(0.005, 0.006, 0.007)),
      emissiveNode: vec3(heat.mul(1.68), heat.mul(x.pow(1.7)).mul(0.46), heat.mul(x.pow(3.8)).mul(0.115)),
      roughnessNode: surface.y.mul(-0.31).add(0.87),
      metalnessNode: uniform(0.22),
      normalNode: normalFromHeight(surface.z.mul(0.041)),
    }
    Object.assign(this, this.#nodes)
  }

  get temperature() {
    return this.#heat.value
  }
  set temperature(value: number) {
    this.#heat.value = checked(LavaMaterial.parameters, 'temperature', value)
  }
  get crackWidth() {
    return this.#width.value
  }
  set crackWidth(value: number) {
    this.#width.value = checked(LavaMaterial.parameters, 'crackWidth', value)
  }
  get rockScale() {
    return this.#scale.value
  }
  get flowSpeed() {
    return this.#speed.value
  }
  get seed() {
    return this.#seed.value
  }
  get time() {
    return this.#time.value
  }
  set time(value: number) {
    this.#time.value = timeSeconds(value)
  }

  // Material.clone() calls copy(). r187 copies setters and node references.
  // Restore this instance's graph, then transfer the constructor-only inputs.
  override copy(source: this): this {
    if (source === this) return this
    if (!(source instanceof LavaMaterial)) throw new TypeError('LavaMaterial.copy expects a LavaMaterial')
    super.copy(source)
    Object.assign(this, this.#nodes)
    this.#scale.value = source.rockScale
    this.#speed.value = source.flowSpeed
    this.#seed.value = source.seed
    return this
  }
}

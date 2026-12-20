import type { NodeMaterial } from 'three/webgpu'
import type { MaterialContext, MaterialProgram } from './program-types.ts'
import type { MaterialTextures } from './material-textures.ts'
import { MaterialError } from './parameters.ts'
import { validateFragmentStreams } from './program-inputs.ts'

interface Registration {
  readonly instance: string
  readonly textures?: MaterialTextures
  validate(context: MaterialContext): void
}
const registrations = new WeakMap<MaterialProgram, Registration>()

/** Internal factories emit frozen specs in descriptor order. Their shader
 * variant can be shared even when the material's uniform defaults cannot. */
export function registerProgram(
  program: MaterialProgram,
  validate: Registration['validate'],
  textures?: MaterialTextures,
) {
  const { id, family, variant, parameters, render, textures: slots } = program.spec
  const defaults = Object.entries(parameters).map(([name, parameter]) => [name, parameter.default])
  registrations.set(program, {
    instance: JSON.stringify([id, family, variant, defaults, render, slots]),
    textures: slots && textures,
    validate,
  })
}

type Requirements = MaterialProgram['spec']['requirements']

// Host accessors may return a fresh node on each read. Resolve each slot
// once so the cache key, validation and the created graph bind the same node.
function captureContext(context: MaterialContext, requirements?: Requirements): MaterialContext {
  const {
    time,
    tint,
    position,
    normal,
    view,
    depth,
    uv,
    screenUV,
    inputs,
    streams,
    varyings,
    meshPoint,
    meshDirection,
    sceneColor,
    sampleSceneDepth,
  } = context
  return {
    time,
    tint,
    position,
    normal,
    view,
    depth,
    uv,
    screenUV,
    sceneColor,
    sampleSceneDepth,
    // Built-in validators check the original input property descriptors.
    // Foreign factories can also receive accessors for individual ports.
    inputs: requirements ? inputs : { ...inputs },
    streams: streams && { ...streams },
    varyings: varyings && { ...varyings },
    meshPoint,
    meshDirection,
    sceneDepth: !requirements || requirements.sceneDepth ? context.sceneDepth : undefined,
  }
}

export interface MaterialLease {
  /** Borrowed, shared material. Assign host-specific nodes before sharing a context. */
  readonly material: NodeMaterial
  readonly released: boolean
  /** Idempotent. The last borrower disposes the material and returns its resources. */
  release(): void
}

interface Entry {
  material: NodeMaterial
  users: number
  detach(): void
}

/** Explicit owner. Keys use node identity, never a mutable uniform's current value.
 * No timers, hidden global material pool, or ownership of host buffers and textures. */
export class MaterialProgramCache {
  readonly #entries = new Map<string, Entry>()
  readonly #identities = new WeakMap<object, number>()
  #serial = 0
  #leases = 0
  #hits = 0
  #misses = 0
  #disposed = false

  get stats() {
    return Object.freeze({
      entries: this.#entries.size,
      references: this.#leases,
      hits: this.#hits,
      misses: this.#misses,
      disposed: this.#disposed,
    })
  }

  #identity(value: object | undefined) {
    if (value === undefined) return 0
    let id = this.#identities.get(value)
    if (!id) this.#identities.set(value, (id = ++this.#serial))
    return id
  }

  #key(
    instance: string | unknown[],
    context: MaterialContext,
    source: MaterialContext,
    requirements?: Requirements,
  ) {
    // Transmissive stacks may borrow a pipeline's opaque backdrop in place
    // of the renderer's built-in sampler. Never reuse it across scenes.
    const color =
      !requirements || requirements.sceneColor || requirements.lighting === 'transmission'
        ? context.sceneColor
        : undefined
    const depth = !requirements || requirements.sceneDepth ? context.sampleSceneDepth : undefined
    // Samplers can be methods sharing a prototype across different scene copies.
    // Key the original functions and receiver before binding on a cache miss.
    const nodes = [
      context.time,
      context.tint,
      context.position,
      context.normal,
      context.view,
      context.depth,
      context.uv,
      context.screenUV,
      context.sceneDepth,
      context.meshPoint,
      context.meshDirection,
      depth,
      color,
      color || depth ? source : undefined,
    ]
    const slots = (record: MaterialContext['inputs'] | undefined) =>
      record &&
      Object.keys(record)
        .sort()
        .map(name => [name, this.#identity(record[name])])
    return JSON.stringify([
      instance,
      nodes.map(n => this.#identity(n)),
      slots(context.inputs),
      slots(context.streams),
      slots(context.varyings),
    ])
  }

  acquire(program: MaterialProgram, source: MaterialContext): MaterialLease {
    if (this.#disposed)
      throw new MaterialError(
        'CACHE_DISPOSED',
        '/cache',
        true,
        false,
        'This cache has been disposed. Create a new cache.',
      )
    const registration = registrations.get(program)
    const { spec, create } = program
    const requirements = registration && spec.requirements
    const context = source && captureContext(source, requirements)
    if (!registration && spec.requirements.streams) validateFragmentStreams(spec, context)
    registration?.validate(context)
    // A foreign implementation may close over state absent from the spec.
    const instance = registration
      ? [registration.instance, this.#identity(registration.textures)]
      : [this.#identity(program), this.#identity(create), spec]
    const key = this.#key(instance, context, source, requirements)
    let entry = this.#entries.get(key)
    if (entry) {
      this.#hits++
    } else {
      const material = create.call(program, {
        ...context,
        sceneColor: context.sceneColor?.bind(source),
        sampleSceneDepth: context.sampleSceneDepth?.bind(source),
      })
      const created: Entry = {
        material,
        users: 0,
        detach: () => {
          material.removeEventListener('dispose', created.detach)
          if (this.#entries.get(key) === created) this.#entries.delete(key)
        },
      }
      // An externally disposed material must never be handed out again.
      material.addEventListener('dispose', created.detach)
      this.#entries.set(key, (entry = created))
      this.#misses++
    }
    entry.users++
    this.#leases++
    let released = false
    return Object.freeze({
      material: entry.material,
      get released() {
        return released
      },
      release: () => {
        if (released) return
        released = true
        this.#leases--
        if (--entry.users === 0 && this.#entries.get(key) === entry) {
          // Detach before invoking user-controlled dispose listeners.
          entry.detach()
          entry.material.dispose()
        }
      },
    })
  }

  /** Stop new acquisitions immediately. Existing leases remain valid until returned. */
  dispose() {
    this.#disposed = true
  }
}

export function createMaterialProgramCache() {
  return new MaterialProgramCache()
}

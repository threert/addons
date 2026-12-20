import type { ParameterSource } from './collection.generated.ts'
import { ticks } from './compiler.ts'
import { check } from './error.ts'
import type { HostExecution } from './execution/host.ts'
import { ParameterFrame, validateGlobals } from './parameters.ts'
import { Instance } from './player/instance.ts'
import { record } from './source.ts'
import { withSurfaceSnapshots } from './surfaces/index.ts'
import type { EffectDefinition, EffectInstance, EffectProgram, PlayArgs, PlayOptions } from './types.ts'

interface Play {
  advance(dt: number): void
  dispose(): void
}

/** Host occurrence limits span live listeners, including nested effects.
 * Device queues are private per producer. Their overflow is controlled at
 * preparation, so a host-only override would otherwise be silently ignored. */
function deviceEventSource(root: EffectProgram, execution: HostExecution) {
  const seen = new Set<EffectProgram>()
  function find(program: EffectProgram): string | undefined {
    if (seen.has(program)) return
    seen.add(program)
    const owner = execution.plans.get(program)
    if (owner)
      for (const name of owner.emitters) {
        const layer = program.simulation?.layers[name]
        for (const signal of [layer?.onBirth, layer?.onDeath, layer?.contact?.signal]) {
          if (signal && program.listeners[signal]?.length) return program.definition.id + '/' + name
        }
      }
    for (const { program: child } of Object.values(program.parts)) {
      const source = find(child)
      if (source) return source
    }
  }
  return find(root)
}

export interface PlayerOptions {
  readonly globals?: ParameterSource
  /** Prepared by the device renderer. Omit for ordinary host playback. */
  readonly execution?: HostExecution
}

/** Advance all active instances once per simulation tick. */
export class VfxPlayer {
  readonly #active = new Set<Play>()
  readonly #execution?: HostExecution
  readonly #globals?: ParameterFrame
  readonly #checked = new WeakSet<EffectProgram>()
  constructor(options: PlayerOptions = {}) {
    record(options as unknown, '/player', ['execution', 'globals'])
    this.#execution = options.execution
    if (options.globals !== undefined) this.#globals = new ParameterFrame(options.globals)
  }
  #disposed = false
  #advancing = false
  get activeCount() {
    return this.#active.size
  }

  play<D extends EffectDefinition>(
    program: EffectProgram<D>,
    ...args: PlayArgs<NoInfer<D>>
  ): EffectInstance<D> {
    check(!this.#disposed, '/player', 'player is disposed')
    if (!this.#checked.has(program)) {
      validateGlobals(program, this.#globals?.source)
      this.#checked.add(program)
    }
    const options = (args[0] === undefined ? {} : args[0]) as PlayOptions
    if (options?.maxSubEmissions !== undefined && this.#execution) {
      const producer = deviceEventSource(program, this.#execution)
      check(
        !producer,
        '/maxSubEmissions',
        'host occurrence limits cannot govern device events from ' +
          producer +
          '. Set pool.eventCapacity for each producer or use host simulation.',
      )
    }
    const instance: Instance<D> = new Instance(
      program,
      options,
      () => this.#active.delete(instance),
      undefined,
      undefined,
      undefined,
      this.#execution,
      this.#globals,
    )
    if (this.#disposed) {
      instance.dispose()
      throw Error('Player disposed during output creation')
    }
    this.#active.add(instance)
    return instance
  }
  #visit(fn: (h: Play) => void) {
    const errors: unknown[] = []
    for (const h of [...this.#active]) {
      try {
        fn(h)
      } catch (e) {
        errors.push(e)
        try {
          h.dispose()
        } catch (cleanup) {
          errors.push(cleanup)
        }
      }
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, 'VFX player failures')
  }
  update(deltaSeconds: number) {
    check(
      !this.#disposed && !this.#advancing,
      '/player',
      'cannot advance a disposed or already advancing player',
    )
    check(
      Number.isFinite(deltaSeconds) && deltaSeconds >= 0 && Number.isSafeInteger(ticks(deltaSeconds)),
      '/deltaSeconds',
      'invalid delta time',
    )
    this.#advancing = true
    try {
      this.#globals?.begin()
      withSurfaceSnapshots(() => this.#visit(h => h.advance(deltaSeconds)))
    } finally {
      this.#globals?.end()
      this.#advancing = false
    }
  }
  dispose() {
    if (this.#disposed) return
    this.#disposed = true
    this.#visit(h => h.dispose())
  }
}

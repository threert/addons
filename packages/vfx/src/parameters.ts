import { check, child } from './error.ts'
import {
  checkedParameterSource,
  parameterMismatch,
  type ParameterSource,
  type ParameterSnapshot,
} from './collection.generated.ts'
import { parameterValue } from './validate.ts'
import type { EffectProgram, Parameter, Value } from './types.ts'

/** Validate every reachable definition before admitting a play, even if an
 * instance intends to override the source or a part starts much later. */
export function validateGlobals(
  root: EffectProgram,
  source?: ParameterSource,
  base = '',
  seen = new Set<EffectProgram>(),
) {
  if (seen.has(root)) return
  seen.add(root)
  for (const [name, p] of Object.entries(root.definition.params ?? {})) {
    if (p.global === undefined) continue
    const path = child(base + '/params', name) + '/global'
    const entry =
      source && Object.hasOwn(source.definitions, p.global) ? source.definitions[p.global] : undefined
    const issue = parameterMismatch(entry, p)
    check(!issue, path, (issue ?? '') + ' (' + p.global + ')')
  }
  for (const part of Object.values(root.parts))
    validateGlobals(part.program, source, child('/effects', part.program.definition.id), seen)
}

/** A player pins a single collection version for every play and part of one
 * update. Binding callbacks may atomically publish the following frame. */
export class ParameterFrame {
  readonly source: ParameterSource
  #pinned?: ParameterSnapshot
  constructor(source: ParameterSource) {
    this.source = checkedParameterSource(source)
  }
  current() {
    return this.#pinned ?? this.source.snapshot()
  }
  begin() {
    this.#pinned = this.source.snapshot()
  }
  end() {
    this.#pinned = undefined
  }
}
/** Explicit play values shadow a declaration until reset. The underlying
 * collection is borrowed, so disposing a play needs no subscription cleanup. */
export class InstanceParameters {
  readonly values = new Map<string, Value>()
  readonly #follow = new Map<string, Parameter>()
  readonly #frame?: ParameterFrame
  readonly #specs: Readonly<Record<string, Parameter>>
  #last?: ParameterSnapshot
  constructor(
    specs: Readonly<Record<string, Parameter>>,
    initial: Readonly<Record<string, Value | undefined>>,
    frame?: ParameterFrame,
  ) {
    this.#frame = frame
    this.#specs = specs
    for (const name of Object.keys(initial))
      check(Object.hasOwn(specs, name), child('/parameters', name), 'unknown parameter')
    for (const [name, spec] of Object.entries(specs)) {
      const override = Object.hasOwn(initial, name)
      if (!override && spec.global !== undefined) {
        this.#last ??= frame!.current()
        if (spec.read === 'live') this.#follow.set(name, spec)
      }
      const value = override
        ? initial[name]
        : spec.global === undefined
          ? spec.default
          : this.#last!.values[spec.global]
      this.values.set(name, parameterValue(spec, value, child('/parameters', name)))
    }
  }
  #live(name: string, path: string) {
    check(this.values.has(name), path, 'unknown parameter')
    const spec = this.#specs[name]
    check(spec.read === 'live', path, 'parameter is fixed at play')
    return spec
  }
  set(name: string, value: Value) {
    const path = child('/parameters', name)
    this.values.set(name, parameterValue(this.#live(name, path), value, path))
    this.#follow.delete(name)
  }
  reset(name: string) {
    const path = child('/parameters', name),
      spec = this.#live(name, path)
    const value = spec.global === undefined ? spec.default : this.#frame!.current().values[spec.global]
    this.values.set(name, parameterValue(spec, value, path))
    if (spec.global !== undefined) {
      this.#follow.set(name, spec)
      this.#last = undefined
    }
  }
  refresh() {
    if (!this.#follow.size) return
    const snapshot = this.#frame!.current()
    if (snapshot === this.#last) return
    for (const [name, spec] of this.#follow) {
      const key = spec.global!,
        value = snapshot.values[key]
      if (value !== this.#last?.values[key])
        this.values.set(name, parameterValue(spec, value, child('/globals', key)))
    }
    this.#last = snapshot
  }
}

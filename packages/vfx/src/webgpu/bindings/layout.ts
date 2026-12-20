import type { Curve, Output } from '../../model.ts'
import { materialStreamUsage } from '../../compatibility.ts'
import type { MaterialProgram } from '../program.ts'

type StaticValue = number | Curve | 'phase'

export interface BoundInput {
  readonly key: string
  readonly stage: 'vertex' | 'fragment' | 'both'
  readonly width: 1 | 3 | 4
  readonly min?: number
  readonly max?: number
  /** Vertex constants, normalized phase or authored Hermite keys. */
  readonly values?: readonly StaticValue[]
  readonly stepStart?: boolean
  /** A live play parameter. Other host sources come from the material data row. */
  readonly param?: string
}
export interface MaterialLayout {
  readonly program: MaterialProgram
  readonly signature: string
  readonly inputs: readonly BoundInput[]
  readonly dynamic: readonly BoundInput[]
  readonly components: number
}
export interface MaterialRows {
  readonly first: number
  readonly layouts: readonly MaterialLayout[]
}

function signature(program: MaterialProgram, inputs: readonly BoundInput[]) {
  return JSON.stringify([program.spec.variant, inputs.map(p => [p.key, p.width, !!p.values])])
}
const unbound = new WeakMap<MaterialProgram, MaterialLayout>()

/** Batch by shader interface. Different source values and curves in the same
 * interface are selected by the instance row, never by a shared mutable setter. */
export function describe(program: MaterialProgram, o: Pick<Output, 'material' | 'bindings'>): MaterialLayout {
  const keys = o.bindings ? Object.keys(o.bindings) : []
  if (!keys.length) {
    let descriptor = unbound.get(program)
    if (!descriptor) {
      const empty = Object.freeze([])
      descriptor = Object.freeze({
        program,
        signature: signature(program, empty),
        inputs: empty,
        dynamic: empty,
        components: 0,
      })
      unbound.set(program, descriptor)
    }
    return descriptor
  }
  const inputs: BoundInput[] = [],
    dynamic: BoundInput[] = []
  let components = 0
  for (const key of keys.sort()) {
    const port = program.spec.parameters[key],
      source = o.bindings![key]
    if (!port?.animatable) throw Error('Unbindable material input ' + o.material + '.' + key)
    const width = port.type === 'vec4' ? 4 : port.type === 'color' || port.type === 'vec3' ? 3 : 1
    // Color defaults to [0, 1]. Explicit bounds can encode signed and HDR values.
    const min = port.min ?? (port.type === 'color' ? 0 : undefined)
    const max = port.max ?? (port.type === 'color' ? 1 : undefined)
    const slot = { key, width, min, max, stage: port.stage } as const
    let input: BoundInput
    if (typeof source === 'number') input = { ...slot, values: [source] }
    else if (Array.isArray(source)) input = { ...slot, values: source }
    else if ('curve' in source)
      input = { ...slot, values: [source.curve], stepStart: source.sample === 'stepStart' }
    else if ('particle' in source && source.particle === 'phase') input = { ...slot, values: ['phase'] }
    else {
      input = { ...slot, param: 'param' in source ? source.param : undefined }
      dynamic.push(input)
      components += width
    }
    inputs.push(input)
  }
  if (components > 20) throw RangeError('Particle material exceeds 20 dynamic float components')
  return { program, signature: signature(program, inputs), inputs, dynamic, components }
}

/** A change of host attributes starts a new transparent draw run. Static
 * ports can share a run with their defaults. Leave six inter-stage locations
 * for world and view positions, normal, texture coordinates, tint and clock. */
export function particleRuns(maxVariables = 16) {
  type Run = { id: number; host: string; ports: Set<string>; width: number }
  const current = new Map<MaterialProgram, Run>()
  let next = 0
  return (layout: MaterialLayout) => {
    const { program, dynamic, inputs } = layout
    const limit = 4 * Math.max(0, maxVariables - 6 - materialStreamUsage(program.spec).varyings)
    const host = dynamic.length ? JSON.stringify(dynamic.map(p => p.key)) : ''
    let run = current.get(program)
    let extra = 0
    for (const p of inputs) if (p.stage !== 'vertex' && !run?.ports.has(p.key)) extra += p.width
    if (!run || run.host !== host || (extra > 0 && run.width + extra > limit)) {
      run = { id: next++, host, ports: new Set(), width: 0 }
      current.set(program, run)
    }
    for (const p of inputs)
      if (!run.ports.has(p.key)) {
        run.ports.add(p.key)
        if (p.stage !== 'vertex') run.width += p.width
      }
    return run.id
  }
}

/** Supply a default only for a port bound on a sibling in this draw. A
 * completely unbound material therefore needs no key texture or attributes. */
export function resolveDefaults(layouts: readonly MaterialLayout[]): readonly MaterialLayout[] {
  const first = layouts[0]
  if (layouts.every(l => l.signature === first.signature)) return layouts
  const union = new Map<string, BoundInput>()
  for (const layout of layouts) for (const p of layout.inputs) union.set(p.key, p)
  const keys = Array.from(union.keys()).sort()
  const id = signature(
    first.program,
    keys.map(key => union.get(key)!),
  )
  return layouts.map(layout => {
    const existing = new Map(layout.inputs.map(p => [p.key, p]))
    const inputs = keys.map(key => {
      const value = existing.get(key)
      if (value) return value
      const p = union.get(key)!,
        v = layout.program.spec.parameters[key].default
      if (!p.values || typeof v === 'string') throw Error('Missing material binding ' + key)
      return { ...p, values: typeof v === 'number' ? [v] : v, stepStart: false }
    })
    return { ...layout, signature: id, inputs }
  })
}

export function clip(value: number, input: BoundInput) {
  if (!Number.isFinite(value)) throw RangeError('Non-finite material input ' + input.key)
  if (input.min !== undefined) value = Math.max(input.min, value)
  if (input.max !== undefined) value = Math.min(input.max, value)
  value = Math.fround(value)
  if (!Number.isFinite(value)) throw RangeError('Material input exceeds float range ' + input.key)
  return value
}

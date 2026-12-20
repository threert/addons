import type { FunctionDescriptor } from '../functions/catalog.ts'
import { compositionFunctions } from './expressions.ts'
import { isDerivative } from './operators.ts'
import type { compositionInputs, Instruction, Operand } from './types.ts'

export function needsDerivatives(instruction: Instruction) {
  if ('sample' in instruction) return !instruction.level
  if ('scene' in instruction) return true
  if ('op' in instruction) return isDerivative(instruction.op)
  const fn: FunctionDescriptor = compositionFunctions[instruction.fn]
  return !!fn.automaticFootprint && !instruction.parameters.footprint
}

// A function may simply return its argument, a literal, or a swizzle. Keep
// provenance on those edges, never on the shared instruction or in its variant.
export type ExpressionOrigins = WeakMap<Operand, readonly string[]>

function rewrite(instruction: Instruction, read: (value: Operand) => Operand): Instruction {
  if ('sample' in instruction) {
    const uv = read(instruction.uv)
    return { sample: instruction.sample, uv, ...(instruction.level && { level: read(instruction.level) }) }
  }
  if ('scene' in instruction) return { scene: instruction.scene, uv: read(instruction.uv) }
  if ('fn' in instruction)
    return {
      fn: instruction.fn,
      inputs: instruction.inputs.map(read),
      parameters: Object.fromEntries(
        Object.entries(instruction.parameters).map(([key, v]) => [key, read(v)]),
      ),
    }
  if ('components' in instruction) return { op: instruction.op, components: instruction.components.map(read) }
  const a = read(instruction.a)
  if (!('b' in instruction)) return { op: instruction.op, a }
  const b = read(instruction.b)
  return 'c' in instruction
    ? { op: instruction.op, a, b, c: read(instruction.c) }
    : { op: instruction.op, a, b }
}

/** A host can remove covered outputs after validating the full document.
 * Traverse surviving roots in their requested order. Emit each producer once,
 * before its consumers, without mutating the original instruction stream. */
export function pruneExpressions(
  source: readonly Instruction[],
  origins: ExpressionOrigins,
  roots: readonly Operand[],
) {
  const instructions: Instruction[] = [],
    indices = new Map<number, number>()
  const samples = new Set<string>(),
    parameters = new Set<string>(),
    assets = new Set<string>()
  const inputs = new Set<keyof typeof compositionInputs>()
  function read(op: Operand): Operand {
    for (const name of origins.get(op) ?? []) assets.add(name)
    const v = op.value
    if (typeof v === 'number') return op
    if ('index' in v) {
      let index = indices.get(v.index)
      if (index === undefined) {
        const next = rewrite(source[v.index], read)
        if ('sample' in next) samples.add(next.sample)
        index = instructions.push(next) - 1
        indices.set(v.index, index)
      }
      return { ...op, value: { index } }
    }
    if ('param' in v) parameters.add(v.param)
    else if ('input' in v) inputs.add(v.input)
    return op
  }
  const kept = roots.map(read)
  return {
    roots: kept,
    instructions,
    samples,
    parameters,
    inputs,
    dependencies: [...assets].sort(),
    derivatives: instructions.some(needsDerivatives),
  }
}

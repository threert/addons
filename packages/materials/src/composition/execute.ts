import type { FunctionDescriptor, FunctionParameter } from '../functions/catalog.ts'
import {
  compositionFunctions,
  type CompositionFunctionName,
  type CompositionOperation,
} from './expressions.ts'
import type { Instruction, Operand } from './types.ts'

type Literal = Extract<Operand['value'], number | readonly number[]>
type Host = Exclude<Operand['value'], Literal | { readonly index: number }>
type Reader<T> = (operand: Operand) => T
interface Backend<T> {
  literal(value: Literal): T
  host(value: Host, operand: Operand): T
  swizzle(value: T, channels: string): T
  sample(name: string, uv: T, level?: T): T
  scene(target: 'color' | 'depth', uv: T): T
  operation(instruction: CompositionOperation<Operand>, read: Reader<T>, index: number): T
  bound(value: T, spec: FunctionParameter): T
  functions: Record<CompositionFunctionName, (args: T[], params: Record<string, T>, index: number) => T>
}

/** One traversal for TSL construction and numeric reference evaluation.
 * Function defaults come from the catalogue and a shared texel is computed once. */
export function execute<T>(instructions: readonly Instruction[], backend: Backend<T>): Reader<T> {
  const results: T[] = []
  function read(operand: Operand): T {
    const { value, channels } = operand
    if (typeof value === 'number' || 'length' in value) return backend.literal(value)
    const result = 'index' in value ? results[value.index] : backend.host(value, operand)
    return channels ? backend.swizzle(result, channels) : result
  }
  for (const instruction of instructions) {
    if ('sample' in instruction) {
      results.push(
        backend.sample(
          instruction.sample,
          read(instruction.uv),
          instruction.level && read(instruction.level),
        ),
      )
    } else if ('scene' in instruction) {
      results.push(backend.scene(instruction.scene, read(instruction.uv)))
    } else if ('op' in instruction) {
      results.push(backend.operation(instruction, read, results.length))
    } else {
      const def: FunctionDescriptor = compositionFunctions[instruction.fn]
      const params: Record<string, T> = {}
      for (const [key, field] of Object.entries(def.parameters)) {
        const operand = instruction.parameters[key]
        if (operand) params[key] = backend.bound(read(operand), field)
        else if (field.default !== undefined) params[key] = backend.literal(field.default)
      }
      results.push(backend.functions[instruction.fn](instruction.inputs.map(read), params, results.length))
    }
  }
  return read
}

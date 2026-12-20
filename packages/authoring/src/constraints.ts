import { z } from 'zod'

export const float32 = z.float32()
const { minValue, maxValue } = float32
if (minValue === null || maxValue === null) throw Error('Missing float32 bounds')
export const floatRange = [minValue, maxValue] as const

/** Literal values and live bindings use the same defaults for a port. */
export function portRange(port: { type: string; min?: number; max?: number }) {
  const [min, max] = port.type === 'color' ? [0, 1] : floatRange
  return [port.min ?? min, port.max ?? max] as const
}

export function conditional(condition: object, rule: object) {
  return {
    if: condition,
    // biome-ignore lint/suspicious/noThenProperty: JSON Schema reserves this keyword for conditional constraints.
    then: rule,
  }
}

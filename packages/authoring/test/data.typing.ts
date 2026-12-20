import type { z } from 'zod'
import type { DataCondition, DataDefinition, DataRead, dataReadSchema, dataSchema } from '../src/data.ts'

const gate = {
  and: [{ gt: [{ particle: 'age' }, 0.25] }, { not: { eq: [{ particle: 'index' }, 0] } }],
} satisfies DataCondition
const probe = { field: 'heat', at: { add: [{ particle: 'position' }, { field: 'wind' }] } } satisfies DataRead
const heat = { add: [{ attribute: 'heat' }, { mul: [probe, { particle: 'delta' }] }] } satisfies DataRead
const hold = { if: [gate, { attribute: 'heat' }, heat] } satisfies z.input<typeof dataReadSchema>
const definition = {
  fields: { heat: 'float', wind: 'vec3' },
  modules: {
    settle: {
      parameters: { initial: 'float', axis: { type: 'vec3', default: [0, 1, 0] } },
      attributes: {
        heat: { type: 'float', init: { param: 'initial' }, update: hold },
        direction: { type: 'vec3', init: { normalize: { param: 'axis' } } },
      },
    },
  },
  emitters: {
    spark: {
      use: [{ module: 'settle', prefix: 'hot_', map: { heat: 'amount' }, args: { initial: 0 } }],
      outputs: { gain: { smoothstep: [0, 1, { attribute: 'amount' }] } },
    },
  },
} satisfies z.input<typeof dataSchema>
const output: DataDefinition = definition

// @ts-expect-error An expression does not accept a condition as its numeric value.
const predicate: DataRead = { lte: [0, 1] }
// @ts-expect-error Numeric expressions cannot occupy the condition slot.
const invalidIf: DataRead = { if: [{ particle: 'index' }, 0, 1] }
// @ts-expect-error Nested arithmetic still requires the correct tuple length.
const incomplete: DataRead = { max: [0, { mul: [1] }] }
// @ts-expect-error Logical operands must be predicates even in a nested condition.
const invalidTest: DataCondition = { not: { or: [gate, { particle: 'age' }] } }
// @ts-expect-error Components use a fixed index from zero through two.
const component: DataRead = { component: [{ particle: 'position' }, 3] }
// @ts-expect-error Host data has no GPU-native phase leaf.
const phase: DataRead = { particle: 'phase' }
// @ts-expect-error A channel lookup requires a literal fallback.
const channel: DataRead = { channel: 'impacts', column: 'mask' }
// @ts-expect-error A field point cannot be a scalar literal.
const point: DataRead = { field: 'heat', at: 3 }
// @ts-expect-error Bare strings are not valid numeric length operations.
const text: DataRead = 'speed'
// @ts-expect-error Fields produce floats or vectors.
const badField: DataDefinition = { fields: { wind: 'uint' } }
// @ts-expect-error Each module instance must carry its module identifier.
const shorthand: DataDefinition = { emitters: { spark: { use: ['settle'] } } }
const wrong: DataDefinition = {
  // @ts-expect-error Vector parameters require vector defaults.
  modules: { m: { attributes: {}, parameters: { x: { type: 'vec3', default: 1 } } } },
}

void [
  output,
  predicate,
  invalidIf,
  incomplete,
  invalidTest,
  component,
  phase,
  channel,
  point,
  text,
  badField,
  shorthand,
  wrong,
]

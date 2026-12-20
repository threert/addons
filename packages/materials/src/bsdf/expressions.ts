import { expect, type CompositionPorts } from '../composition/checks.ts'
import { checkTextureInput, lowerFragmentGraph } from '../composition/graph.ts'
import type {
  CompositionAssets,
  CompositionNode,
  CompositionValue,
  Instruction,
  Operand,
  fragmentInputs,
} from '../composition/types.ts'
import { MaterialError, plain } from '../parameters.ts'
import type { TextureSlots } from '../texture-slots.ts'

export type BsdfReference =
  | Extract<CompositionValue, { node: string } | { param: string }>
  | (Extract<CompositionValue, { input: string }> & { readonly input: keyof typeof fragmentInputs })
type BsdfValue = Extract<CompositionValue, number | readonly number[]> | BsdfReference
export type BsdfNode = Exclude<CompositionNode<BsdfValue>, { scene: string }>

export interface BsdfExpressionPlan {
  /** Compact fragment instructions, in evaluation order. */
  readonly instructions: readonly Instruction[]
  /** Resolved roots shared by physical fields. Use bsdfOperand to access one. */
  readonly expressions: Readonly<Record<string, Operand>>
  /** Keep every checked source dependency for edits that change static culling. */
  readonly dependencies: readonly string[]
}

function key(ref: BsdfReference) {
  const name =
    'node' in ref ? 'node/' + ref.node : 'input' in ref ? 'input/' + ref.input : 'param/' + ref.param
  return ref.channels ? name + '/' + ref.channels : name
}

export function bsdfOperand(plan: Pick<BsdfExpressionPlan, 'expressions'>, ref: BsdfReference): Operand {
  const value = plan.expressions[key(ref)]
  if (!value)
    throw new MaterialError(
      'INVALID_BSDF',
      '/' + key(ref),
      ref,
      'live operand',
      'This expression is disconnected from all visible BSDF layers.',
    )
  return value
}

/** Share lexical scope, sample decoding, operation types, function validation
 * and instruction limits with the ordinary composition compiler. Here we
 * check the units and ranges of the destination physical fields. */
export function bsdfExpressions(
  raw: Record<string, unknown>,
  parameters: CompositionPorts,
  textures: TextureSlots,
  assets?: CompositionAssets,
) {
  const graph = lowerFragmentGraph(raw, parameters, textures, assets)
  const references = new WeakMap<object, Operand>()

  function value(
    v: unknown,
    at: string,
    min = 0,
    max = 1,
    type: 'float' | 'color' | 'vec3' = 'float',
    unit = 'ratio',
  ) {
    const op = graph.read(v, at)
    const width = type === 'float' ? 'float' : 'vec3'
    const source = op.value
    // Swizzles and passthrough functions retain the parameter unit and bounds.
    if (typeof source === 'object' && 'param' in source) {
      const port = parameters[source.param]
      if (op.type !== width || port.unit !== unit || port.min! < min || port.max! > max) {
        const where = plain(v) && 'param' in v ? at + '/param' : at
        throw new MaterialError(
          'INVALID_BSDF',
          where,
          source.param,
          { type, unit, min, max },
          'Check the parameter type, unit, and range for this physical quantity.',
        )
      }
    }
    expect(op, at, width, { min, max })
    checkTextureInput(op, at, graph.instructions, textures, type === 'color' ? 'color' : 'data')
    if (plain(v)) references.set(v, op)
  }

  /** Literal outputs of passthrough functions can be culled just like plain
   * constants. Dynamic parameters never fold to their current defaults. */
  function constant(v: unknown) {
    return plain(v) ? references.get(v)?.value : v
  }

  function finish(extraTextures: Iterable<string>, visible: readonly unknown[]) {
    const checked = graph.finish(extraTextures)
    const live = new Map<string, Operand>()
    // Validation visited every layer. Select only roots still in the visible
    // stack, including the prefix approximated by the reduced reflection model.
    function visit(v: unknown) {
      if (!v || typeof v !== 'object') return
      const op = references.get(v)
      if (op) live.set(key(v as BsdfReference), op)
      else if (Array.isArray(v)) v.forEach(visit)
      else if (plain(v)) for (const name of Object.keys(v).sort()) visit(v[name])
    }
    visit(visible)
    const { roots, instructions, samples, inputs } = checked.prune([...live.values()])
    const expressions = Object.fromEntries([...live.keys()].map((name, i) => [name, roots[i]]))
    // An imported mask returning a constant 0 can change to 1 on hot reload.
    // Its old shader has no instructions, but its library still needs relinking.
    const program: BsdfExpressionPlan = { instructions, expressions, dependencies: checked.dependencies }
    // Hash actual operations and normalized swizzles. Source node aliases and
    // imported asset names do not affect shader code. Keep parameter keys stable.
    function canonical(_: string, v: unknown): unknown {
      if (!plain(v)) return v
      if (references.has(v) && (!('param' in v) || 'channels' in v))
        return bsdfOperand(program, v as BsdfReference)
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map(name => [name, v[name]]),
      )
    }
    return { program, samples, inputs, canonical }
  }
  return { value, constant, finish }
}

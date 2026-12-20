import { Vector3, Vector4, type Node } from 'three/webgpu'
import { float, screenUV, uniform, vec2, vec3, vec4 } from 'three/tsl'
import type { FunctionParameter } from '../functions/catalog.ts'
import * as functions from '../functions/nodes.ts'
import type { MaterialSampler } from '../material-textures.ts'
import type { MaterialContext, MaterialPort, MaterialProgramSpec } from '../program-types.ts'
import { checkedSample } from '../scene/inputs.ts'
import type { CompositionFunctionName } from './expressions.ts'
import { execute } from './execute.ts'
import { builtins, expression, type Invoke } from './expressions-tsl.ts'
import type { Instruction } from './types.ts'

type Scalar = Node<'float'>
type Vector = Node<'vec3'>
type TexCoord = Node<'vec2'>

// Explicit positional bindings let TypeScript check every catalogue addition.
const invoke: Record<CompositionFunctionName, Invoke> = {
  ...builtins,
  valueNoise2D: ([uv], p) => functions.valueNoise2D(uv as TexCoord, p),
  heatRamp: ([heat], p) => functions.heatRamp(heat as Scalar, p),
  polarUV: ([uv], p) => functions.polarUV(uv as TexCoord, p),
  swirlUV: ([uv], p) => functions.swirlUV(uv as TexCoord, p),
  flowUV: ([uv], p) => functions.flowUV(uv as TexCoord, p),
  dissolveEdge: ([field], p) => functions.dissolveEdge(field as Scalar, p),
  fresnelMask: ([normal, view], p) => functions.fresnelMask(normal as Vector, view as Vector, p),
  ribbonMask: ([uv], p) => functions.ribbonMask(uv as TexCoord, p),
  stripeMask: ([phase], p) => functions.stripeMask(phase as Scalar, p),
  detailVisibility: ([coord], p) => functions.detailVisibility(coord as Scalar, p),
}

/** The validator checks literal ranges. Values driven by host signals or other
 * nodes are bounded here before entering their destination function. */
function bounded(node: Node, { min, max, integer }: Pick<FunctionParameter, 'min' | 'max' | 'integer'>) {
  // Componentwise TSL operations retain the incoming width, including vectors.
  let result = node as Scalar
  if (min !== undefined) result = result.max(min)
  if (max !== undefined) result = result.min(max)
  return integer ? result.round() : result
}
function parameter(port: MaterialPort, input?: Node) {
  if (input) return bounded(input, port)
  if (typeof port.default === 'number') return uniform(port.default)
  const [x, y, z, w] = port.default as readonly number[]
  return port.type === 'vec4' ? uniform(new Vector4(x, y, z, w)) : uniform(new Vector3(x, y, z))
}

/** Execute a checked graph once per program instance. All consumers share
 * its sampled texels and parameter nodes, independent of the lighting model. */
export function evaluateExpressions(
  instructions: readonly Instruction[],
  spec: Pick<MaterialProgramSpec, 'parameters'>,
  context: MaterialContext,
  textures?: MaterialSampler,
) {
  const slots: Record<string, Node> = {}
  for (const [name, port] of Object.entries(spec.parameters))
    slots[name] = parameter(port, context.inputs[name])
  let depth: Scalar | undefined
  return execute<Node>(instructions, {
    functions: invoke,
    bound: bounded,
    operation: expression,
    literal(value) {
      if (typeof value === 'number') return float(value)
      if (value.length === 2) return vec2(value[0], value[1])
      if (value.length === 3) return vec3(value[0], value[1], value[2])
      return vec4(value[0], value[1], value[2], value[3])
    },
    host(value) {
      if ('param' in value) return slots[value.param]
      if ('stream' in value) return context.streams![value.stream]
      if ('varying' in value) return context.varyings![value.varying]
      if (value.input === 'screenUV') return context.screenUV ?? screenUV
      if (value.input === 'sceneDepth') {
        depth ??=
          context.sceneDepth ??
          checkedSample(context.sampleSceneDepth!(context.screenUV ?? screenUV), 'float')
        return depth
      }
      return context[value.input]
    },
    swizzle(node, channels) {
      // Only statically checked channels are emitted by lowerGraph.
      return (node as Node<'vec4'>)[channels as 'x' | 'y' | 'z' | 'w' | 'xy' | 'xyz']
    },
    sample(name, uv, level) {
      return textures!.sample(name, uv as TexCoord, level as Scalar | undefined)
    },
    scene(target, uv) {
      return target === 'color'
        ? checkedSample(context.sceneColor!(uv as TexCoord), 'vec4')
        : checkedSample(context.sampleSceneDepth!(uv as TexCoord), 'float')
    },
  })
}

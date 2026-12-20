import type { Node } from 'three/webgpu'
import { float, varying } from 'three/tsl'
import { MaterialError, plain } from '../parameters.ts'
import { declaredType } from '../program-inputs.ts'
import type { MaterialContext, MaterialProgramSpec } from '../program-types.ts'
import type { Operand } from './types.ts'
import type { VertexPlan } from './vertex.ts'

type Plan = { readonly spec: MaterialProgramSpec; readonly vertex?: VertexPlan }
type Origin = { plan: Plan; name: string; draw: object }

// The cache snapshots the varying dictionary. Track the nodes themselves
// to prevent mixing data from two draws or a different graph implementation.
const origins = new WeakMap<Node, Origin>()

export function validateVertex({ vertex }: Plan, context: MaterialContext): void {
  if (!vertex) return
  if (vertex.displacement?.space === 'object' && typeof context.meshDirection !== 'function') {
    throw new MaterialError(
      'MISSING_MESH_DIRECTION',
      '/context/meshDirection',
      typeof context.meshDirection,
      'function',
      'Object-space displacement requires a transform from local vectors to world space.',
    )
  }
  const keys = Object.keys(vertex.varyings)
  if (!keys.length) return
  const table = context.varyings
  if (!plain(table) || !Object.isExtensible(table)) {
    throw new MaterialError(
      'INVALID_VARYINGS',
      '/context/varyings',
      typeof table,
      'writable dictionary',
      'Provide a separate writable map of varying outputs for each draw.',
    )
  }
  for (const key of keys)
    if (Object.hasOwn(table, key)) {
      throw new MaterialError(
        'DUPLICATE_VARYING',
        '/context/varyings/' + key,
        key,
        'unused name',
        'This varying has already been written. Provide a fresh output map for the vertex stage.',
      )
    }
}

export function validateVaryings(plan: Plan, context: MaterialContext): void {
  let draw: object | undefined
  for (const [name, { type, interpolation }] of Object.entries(plan.vertex?.varyings ?? {})) {
    const field = context.varyings && Object.getOwnPropertyDescriptor(context.varyings, name)
    const node = field?.enumerable && 'value' in field ? (field.value as Node) : undefined
    const source = node && origins.get(node)
    // Two programs can share a shader variant yet have different defaults.
    if (
      !source ||
      source.plan !== plan ||
      source.name !== name ||
      (draw && source.draw !== draw) ||
      !node ||
      !('interpolationType' in node) ||
      node.interpolationType !== interpolation ||
      !('interpolationSampling' in node) ||
      node.interpolationSampling !== null
    ) {
      throw new MaterialError(
        'INVALID_VARYING',
        '/context/varyings/' + name,
        source?.name,
        type,
        'Call vertex() on the same program first, then pass the varying outputs from that draw to create().',
      )
    }
    draw = source.draw
  }
}

/** The renderer needs a conservative world-space displacement bound for
 * culling. Normalize the largest component first so large mesh scales do
 * not overflow the squared length. The zero vector is safe as well. */
function limited(offset: Node<'vec3'>, limit: number) {
  const size = offset.abs()
  const scale = size.x.max(size.y).max(size.z).max(limit)
  const scaled = offset.div(scale)
  const factor = float(limit).div(scaled.length().max(float(limit).div(scale)))
  return scaled.mul(factor)
}

export function vertexPosition(
  plan: Plan,
  context: MaterialContext,
  read: (operand: Operand) => Node,
): Node<'vec3'> {
  const { vertex } = plan
  if (!vertex) return context.position
  const { displacement, varyings } = vertex
  let world = context.position
  if (displacement) {
    const { space, limit, value } = displacement
    const amount = read(value)
    if (space === 'normal') {
      const n = context.normal
      const unit = n.div(n.length().max(1e-10))
      world = world.add(unit.mul((amount as Node<'float'>).clamp(-limit, limit)))
    } else {
      const offset = amount as Node<'vec3'>
      const direction = space === 'world' ? offset : context.meshDirection!(offset)
      const type = declaredType(direction)
      if (!direction?.isNode || (type && type !== 'vec3')) {
        throw new MaterialError(
          'INVALID_NODE',
          '/context/meshDirection',
          type ?? typeof direction,
          'vec3',
          'The mesh vector transform must return a three-component world-space vector.',
        )
      }
      world = world.add(limited(direction, limit))
    }
  }
  // Never inject author names into WGSL. Three gives each node a private
  // varying. Commit after all expressions succeeded, so a failed read can retry.
  const draw = {}
  const outputs = Object.entries(varyings).map(([name, { value, interpolation }]) => {
    const node = varying(read(value)).setInterpolation(interpolation)
    origins.set(node, { plan, name, draw })
    return { name, node }
  })
  for (const { name, node } of outputs) context.varyings![name] = node
  return world
}

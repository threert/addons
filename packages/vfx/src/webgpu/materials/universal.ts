import type * as T from 'three/webgpu'
import { NodeUtils } from 'three/webgpu'
import { screenUV, uniform } from 'three/tsl'
import { check, child } from '../../error.ts'
import { freeze, record, snapshot } from '../../source.ts'
import type { MaterialProgramSpec } from '../../material-types.ts'
import type { MaterialContext, MaterialProgram } from '../program.ts'
import { validateLook, type Look } from './index.ts'
import { universalSpec } from './spec.ts'
import { createLook, displaceWorld, type UniversalInputs } from './three.ts'

// TSL may defer type inference until the renderer builds an expression.
function declaredType(value: T.Node) {
  return (
    value.nodeType ??
    ('isInputNode' in value && 'value' in value ? NodeUtils.getValueType(value.value) : null)
  )
}

function bind(
  spec: MaterialProgramSpec,
  context: MaterialContext,
  stage: 'vertex' | 'fragment',
): UniversalInputs {
  const root = child('/materials', spec.id) + '/inputs'
  const nodes: Record<string, T.Node> = Object.create(null)
  record(context.inputs, root)
  for (const [key, value] of Object.entries(context.inputs)) {
    const path = child(root, key)
    check(Object.hasOwn(spec.parameters, key), path, 'input is unavailable on this appearance')
    const p = spec.parameters[key]
    if (p.stage !== stage) continue
    check(value?.isNode, path, 'expected a TSL node')
    const type = declaredType(value)
    check(
      !type || type === p.type || (p.type === 'vec3' && type === 'color'),
      path,
      'expected a ' + p.type + ' TSL node',
    )
    if (key === 'vertexAmount') {
      // The imported amplitude varies by appearance. It must not become a
      // different WGSL literal each time the same vertex feature is bound.
      const limit = uniform(spec.render.displacement)
      nodes[key] = (value as T.Node<'float'>).clamp(limit.negate(), limit)
    } else {
      nodes[key] =
        p.type === 'vec3'
          ? (value as T.Node<'vec3'>).clamp(p.min!, p.max!)
          : (value as T.Node<'float'>).clamp(p.min!, p.max!)
    }
  }
  return nodes
}

/** A reusable effect material. Snapshot the appearance and borrow the
 * host texture registry. The renderer owns each returned material. */
export function universalProgram(look: Look, textures: ReadonlyMap<string, T.Texture>): MaterialProgram {
  const copy = snapshot(look)
  validateLook(copy)
  const def = freeze(copy)
  const spec = universalSpec(def)
  for (const [slot, file] of Object.entries(def.textures)) {
    const map = textures.get(file)
    check(map?.isTexture, child('/materials', def.id) + '/textures/' + slot, 'missing texture ' + file)
  }
  function create(context: MaterialContext) {
    const inputs = bind(spec, context, 'fragment')
    const { uv, tint, time, normal, view, depth } = context
    let sceneDepth: T.Node<'float'> | undefined
    if (spec.requirements.sceneDepth) {
      const path = child('/materials', def.id) + '/surface/sceneDepth'
      sceneDepth = context.sceneDepth
      if (sceneDepth === undefined) {
        check(typeof context.sampleSceneDepth === 'function', path, 'expected scene depth or a depth sampler')
        sceneDepth = context.sampleSceneDepth(context.screenUV ?? screenUV)
      }
      check(sceneDepth?.isNode, path, 'expected a scene depth node')
      const type = declaredType(sceneDepth)
      check(!type || type === 'float', path, 'expected a float scene depth node')
    }
    return createLook(def, textures, { inputs, uv, tint, time, normal, view, depth, sceneDepth })
  }
  function vertex(context: MaterialContext) {
    const { vertexAmount } = bind(spec, context, 'vertex')
    const { position, normal, uv, time } = context
    const unit = normal.div(normal.length().max(1e-8))
    return displaceWorld(def, textures, position, unit, uv, time, vertexAmount)
  }
  return Object.freeze({ spec, create, ...(def.vertex && { vertex }) })
}

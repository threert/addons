import { MeshBasicNodeMaterial, type Node } from 'three/webgpu'
import { float, vec3, vec4, varying } from 'three/tsl'
import {
  acquireTextures,
  checkTextures,
  type MaterialSampler,
  type MaterialTextures,
} from '../material-textures.ts'
import { declaredType, validateContext } from '../program-inputs.ts'
import type { MaterialContext, MaterialProgramSpec } from '../program-types.ts'
import { writeRenderState } from '../webgpu-state.generated.ts'
import { customSpec, invalid } from './spec.ts'
import { meshBinding } from './mesh.ts'
import type {
  CustomParameters,
  CustomTextures,
  CustomMaterialProgram,
  CustomMaterialDefinition,
  ShaderContext,
  ShaderVertex,
  ShaderFragment,
} from './types.ts'

export type * from './types.ts'

function checkNode(value: Node, path: string, ...allowed: string[]) {
  const type = declaredType(value)
  if (!value?.isNode || (type && !allowed.includes(type))) invalid(path, type ?? typeof value, allowed)
}
function rgba(value: ShaderFragment) {
  if (value && typeof value === 'object' && !('isNode' in value)) {
    checkNode(value.color, '/fragment/color', 'vec3', 'color')
    const opacity = value.opacity ?? 1
    if (typeof opacity === 'number') {
      if (!Number.isFinite(opacity)) invalid('/fragment/opacity', opacity, 'finite number')
    } else checkNode(opacity, '/fragment/opacity', 'float')
    return vec4(value.color, opacity)
  }
  checkNode(value, '/fragment', 'vec3', 'vec4', 'color')
  // TSL resolves deferred expression widths during shader construction.
  return vec4(value as Node<'vec4'>)
}

function shaderContext<P extends CustomParameters, T extends CustomTextures, S extends 'vertex' | 'fragment'>(
  spec: MaterialProgramSpec,
  context: MaterialContext,
  stage: S,
  space: 'local' | 'world',
  sampler?: MaterialSampler,
): ShaderContext<P, T, S> {
  validateContext(spec, context, stage)
  const inputs: Record<string, Node> = {}
  for (const [key, p] of Object.entries(spec.parameters)) {
    if (p.stage !== stage && p.stage !== 'both') continue
    const supplied = context.inputs[key]
    if (supplied) inputs[key] = (supplied as Node<'float'>).clamp(p.min!, p.max!)
    else if (typeof p.default === 'number') inputs[key] = float(p.default)
    else {
      const [x, y, z, w] = p.default as readonly number[]
      inputs[key] = p.type === 'vec4' ? vec4(x, y, z, w) : vec3(x, y, z)
    }
  }
  function sample(slot: string, uv: Node<'vec2'>, level?: Node<'float'>) {
    const declared = spec.textures?.[slot]
    if (!sampler || !declared || (declared.stage !== stage && declared.stage !== 'both'))
      invalid('/textures/' + slot, slot, stage + ' texture')
    return sampler.sample(slot, uv, level)
  }
  return { ...context, space, inputs: inputs as ShaderContext<P, T, S>['inputs'], sample } as ShaderContext<
    P,
    T,
    S
  >
}

export function defineMaterial<
  const P extends CustomParameters = Record<never, never>,
  const T extends CustomTextures = Record<never, never>,
>(definition: CustomMaterialDefinition<P, T>, resources?: MaterialTextures): CustomMaterialProgram<P> {
  const spec = customSpec(definition)
  const { vertex, fragment } = definition
  const slots = spec.textures
  if (slots) checkTextures(slots, resources)
  function deform(context: MaterialContext, space: 'world' | 'local'): Exclude<ShaderVertex, Node<'vec3'>> {
    const sampler = slots ? resources!.vertexSampler(slots) : undefined
    const result = vertex!(shaderContext(spec, context, 'vertex', space, sampler))
    const output = result && typeof result === 'object' && 'isNode' in result ? { position: result } : result
    checkNode(output?.position, '/vertex/position', 'vec3')
    if (output?.normal !== undefined) checkNode(output.normal, '/vertex/normal', 'vec3')
    return output
  }
  const program: CustomMaterialProgram<P> = {
    spec,
    ...(vertex && {
      vertex(context: MaterialContext) {
        const { position, normal } = deform(context, 'world')
        if (normal) {
          if (!context.varyings) invalid('/context/varyings', undefined, 'vertex varying dictionary')
          context.varyings.customNormal = varying(normal)
        }
        return position
      },
    }),
    create(context: MaterialContext) {
      const lease = slots && acquireTextures(slots, resources)
      let material: MeshBasicNodeMaterial | undefined
      try {
        const normal = context.varyings?.customNormal as Node<'vec3'> | undefined
        const source = normal ? { ...context, normal: normal.normalize() } : context
        if (spec.requirements.sceneColor && !context.sceneColor)
          invalid('/context/sceneColor', undefined, 'a scene color sampler')
        if (spec.requirements.sceneDepth && !context.sceneDepth && !context.sampleSceneDepth)
          invalid('/context/sceneDepth', undefined, 'scene depth')
        const color = rgba(fragment(shaderContext(spec, source, 'fragment', 'world', lease)))
        material = new MeshBasicNodeMaterial()
        material.name = spec.id
        material.colorNode = color.mul(context.tint)
        writeRenderState(material, spec.render)
        lease?.attach(material)
        return material
      } catch (error) {
        lease?.release()
        material?.dispose()
        throw error
      }
    },
    createMeshMaterial(options) {
      return meshBinding(program, options, vertex ? ctx => deform(ctx, 'local') : undefined)
    },
  }
  return Object.freeze(program)
}

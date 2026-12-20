import { MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, type Node } from 'three/webgpu'
import { float, mix, vec3, vec4 } from 'three/tsl'
import { registerProgram } from '../program-cache.ts'
import { MaterialError } from '../parameters.ts'
import { installDomain, validateDomainContext } from '../scene/domain-tsl.ts'
import { validateContext } from '../program-inputs.ts'
import type { MaterialContext, MaterialProgram } from '../program-types.ts'
import {
  acquireTextures,
  checkTextures,
  type MaterialTextures,
  type MaterialTextureLease,
} from '../material-textures.ts'
import { writeRenderState } from '../webgpu-state.generated.ts'
import { installOptics, surfaceOptics, type Surface } from '../layering.ts'
import { inspectCompositionProgram, type CompositionOptions, type CompositionPlan } from './plan.ts'
import { validateVaryings, validateVertex, vertexPosition } from './vertex-tsl.ts'
import type { VertexPlan } from './vertex.ts'
import { buildLayers, viewNormal } from './tsl.ts'
import { evaluateExpressions } from './expression-runtime.ts'
import { PhysicalSurfaceMaterial } from './physical-tsl.ts'
import { ThinSurfaceMaterial } from './thin-tsl.ts'
import { physicalFeature } from './physical.ts'

export interface CompositionProgram extends Omit<CompositionPlan, 'vertex'>, MaterialProgram {
  readonly vertexPlan?: VertexPlan
  create(context: MaterialContext): MeshBasicNodeMaterial | MeshPhysicalNodeMaterial
}

/** Run the same attribute blending as a host layer stack. Only the final
 * surface enters lighting. Host modulation and straight alpha are applied once. */
function install(
  material: MeshBasicNodeMaterial | MeshPhysicalNodeMaterial,
  context: MaterialContext,
  layers: ReturnType<typeof buildLayers>,
) {
  const normal = viewNormal(context.normal, vec3(0, 0, 1))
  const base: Surface = {
    color: vec3(0),
    emissive: vec3(0),
    roughness: float(1),
    metalness: float(0),
    normal,
    clearcoatNormal: normal,
    clearcoat: float(0),
    clearcoatRoughness: float(0),
    dielectricF0: float(0.04),
    ...surfaceOptics(),
  }
  let surface = base
  let alpha: Node<'float'> = float(1)
  for (const { apply, opacity, weight } of layers) {
    surface = apply(surface)
    if (opacity) alpha = mix(alpha, opacity, weight)
  }
  let color = surface.color
  if (material instanceof MeshPhysicalNodeMaterial) {
    material.normalNode = surface.normal
    material.roughnessNode = surface.roughness
    material.metalnessNode = surface.metalness
    material.emissiveNode = surface.emissive.mul(context.tint.rgb)
    installOptics(material, base, surface)
    if (surface.clearcoat !== base.clearcoat) {
      material.clearcoatNode = surface.clearcoat
      material.clearcoatNormalNode = surface.clearcoatNormal
      material.clearcoatRoughnessNode = surface.clearcoatRoughness
    }
  } else color = color.add(surface.emissive)
  material.colorNode = vec4(color.mul(context.tint.rgb), alpha.mul(context.tint.a.saturate()))
}

export function validateFragment(plan: CompositionPlan, context: MaterialContext) {
  validateContext(plan.spec, context)
  validateVaryings(plan, context)
  validateDomainContext(plan.spec, context)
  if (!context.sampleSceneDepth && plan.instructions.some(i => 'scene' in i && i.scene === 'depth')) {
    throw new MaterialError(
      'MISSING_SAMPLER',
      '/context/sampleSceneDepth',
      undefined,
      'function',
      'Sampling depth at offset coordinates requires a scene depth sampler from the host.',
    )
  }
}

export function createCompositionProgram(
  source: unknown,
  options: CompositionOptions = {},
  table?: MaterialTextures,
): CompositionProgram {
  return instantiateComposition(inspectCompositionProgram(source, options), table)
}

/** Internal entry for validated plans. Preview values use the same stage
 * checks, live texture bindings, cache validation and disposal as full draws. */
export function instantiateComposition(
  plan: CompositionPlan,
  table?: MaterialTextures,
  display?: (read: ReturnType<typeof evaluateExpressions>) => Node<'vec3'>,
): CompositionProgram {
  const { spec } = plan
  if (spec.textures) checkTextures(spec.textures, table)
  const { vertex, ...metadata } = plan
  const sampler =
    spec.textures && plan.vertexInstructions?.some(i => 'sample' in i)
      ? table!.vertexSampler(spec.textures)
      : undefined
  const program = Object.freeze({
    ...metadata,
    ...(vertex && {
      vertexPlan: vertex,
      vertex(context: MaterialContext) {
        validateContext(spec, context, 'vertex')
        validateVertex(plan, context)
        return vertexPosition(
          plan,
          context,
          evaluateExpressions(plan.vertexInstructions!, spec, context, sampler),
        )
      },
    }),
    create(context: MaterialContext) {
      validateFragment(plan, context)
      const material =
        display || plan.source.model === 'unlit'
          ? new MeshBasicNodeMaterial()
          : physicalFeature(plan.layers, 'anisotropy')
            ? new PhysicalSurfaceMaterial()
            : physicalFeature(plan.layers, 'thinTransmission') && physicalFeature(plan.layers, 'thinMask')
              ? new ThinSurfaceMaterial()
              : new MeshPhysicalNodeMaterial()
      let lease: MaterialTextureLease | undefined
      try {
        lease = spec.textures && acquireTextures(spec.textures, table)
        material.name = spec.id
        const read = evaluateExpressions(plan.instructions, spec, context, lease)
        if (display) {
          material.fog = material.lights = material.toneMapped = false
          material.colorNode = vec4(display(read), 1)
        } else {
          install(material, context, buildLayers(plan, read))
          installDomain(material, context, plan.domain, read)
        }
        writeRenderState(material, spec.render)
        lease?.attach(material)
        return material
      } catch (error) {
        lease?.release()
        material.dispose()
        throw error
      }
    },
  }) satisfies CompositionProgram
  registerProgram(
    program,
    context => {
      validateFragment(plan, context)
      if (spec.textures) checkTextures(spec.textures, table)
    },
    table,
  )
  return program
}

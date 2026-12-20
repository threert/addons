import { registerProgram } from './program-cache.ts'
import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, type Node } from 'three/webgpu'
import { cameraViewMatrix, negateOnBackSide, normalViewGeometry, normalWorldGeometry, vec4 } from 'three/tsl'
import { inspectMaterialProgram, type MaterialProgramPlan } from './program-data.ts'
import { instantiate, type LibraryMaterial } from './factory.ts'
import { validateContext } from './program-inputs.ts'
import {
  acquireTextures,
  checkTextures,
  type MaterialTextures,
  type MaterialTextureLease,
} from './material-textures.ts'
import { textureMaskMode } from './texture-slots.ts'
import { writeRenderState } from './webgpu-state.generated.ts'
import type { MaterialContext, MaterialProgram, MaterialProgramOptions } from './program-types.ts'

export interface CatalogMaterialProgram extends MaterialProgramPlan {
  /** Fresh material owned by the caller. The host supplies positionNode on its mesh. */
  create(context: MaterialContext): LibraryMaterial
}

/** Rotate relief into the host's world-normal frame via the shortest arc.
 * This keeps material-specific pores, textile detail and geology gradients. */
function reorient(normal: Node<'vec3'> | null, target: Node<'vec3'>): Node<'vec3'> {
  if (!normal) return target
  const source = negateOnBackSide(normalViewGeometry)
  const axis = source.cross(target)
  const alignment = source.dot(target)
  const first = axis.cross(normal)
  const rotated = normal.add(first).add(axis.cross(first).div(alignment.add(1).max(1e-5)))
  return alignment.lessThan(-0.99999).select(normal.negate(), rotated).normalize()
}

// Tint modulates linear base color, incandescence and straight alpha. The
// transmitted volume retains its independently calibrated absorption color.
function applyContext(
  material: LibraryMaterial,
  context: MaterialContext,
  plan: MaterialProgramPlan,
  textures?: MaterialTextureLease,
) {
  const { tint } = context
  material.name = plan.spec.id
  // Native NodeMaterial slots erase dimensions. Only the two field surfaces emit RGBA.
  const rgba =
    plan.spec.family === 'EnergyMaterial@1' || plan.spec.family === 'DissolveMaterial@1'
      ? (material.colorNode as Node<'vec4'>)
      : vec4(material.colorNode as Node<'vec3'>, 1)
  const slots = plan.spec.textures
  const color =
    textures && slots?.albedoMap ? tint.rgb.mul(textures.sample('albedoMap', context.uv).rgb) : tint.rgb
  let alpha = tint.a.saturate()
  if (textures && slots?.maskMap) {
    const opacity = textures.sample('maskMap', context.uv).r.saturate()
    const mode = textureMaskMode(plan.spec.render)
    if (mode !== 'cutout') alpha = alpha.mul(opacity)
    if (mode !== 'alpha') {
      // Fully transparent texels must not write depth on a single-sample
      // target when the fabric also supports alpha-to-coverage on MSAA.
      const visible = mode === 'coverage' ? opacity.greaterThan(0) : opacity.greaterThanEqual(0.5)
      const intersect = (mask: Node | null) => (mask ? visible.and(mask as Node<'bool'>) : visible)
      const shadow = material.maskShadowNode ?? material.maskNode
      const same = shadow === material.maskNode
      material.maskNode = intersect(material.maskNode)
      material.maskShadowNode = same ? material.maskNode : intersect(shadow)
    }
  }
  material.colorNode = rgba.mul(vec4(color, alpha))
  if (material instanceof MeshStandardNodeMaterial) {
    if (material.emissiveNode) material.emissiveNode = (material.emissiveNode as Node<'vec3'>).mul(tint.rgb)
    // A host using the native attribute already supplies the exact detail frame.
    if (context.normal !== normalWorldGeometry) {
      const target = negateOnBackSide(cameraViewMatrix.mul(vec4(context.normal, 0)).xyz.normalize())
      material.normalNode = reorient(material.normalNode as Node<'vec3'> | null, target)
      if (material instanceof MeshPhysicalNodeMaterial && material.clearcoatNormalNode) {
        material.clearcoatNormalNode = reorient(material.clearcoatNormalNode as Node<'vec3'>, target)
      }
    }
  }
  writeRenderState(material, plan.spec.render)
}

/** Resolve defaults and inheritance once. Images are borrowed from the host
 * table. A fresh draw subscribes until the material's dispose event. */
export function createMaterialProgram(
  source: unknown,
  options?: MaterialProgramOptions,
  resources?: MaterialTextures,
): CatalogMaterialProgram {
  const plan = inspectMaterialProgram(source, options)
  const slots = plan.spec.textures
  const table = slots && resources
  if (slots) checkTextures(slots, table)
  const program = Object.freeze({
    ...plan,
    create(context: MaterialContext) {
      validateContext(plan.spec, context)
      const textures = slots && acquireTextures(slots, table)
      let material: LibraryMaterial | undefined
      try {
        material = instantiate[plan.preset.type](plan.preset.inputs, context)
        applyContext(material, context, plan, textures)
        textures?.attach(material)
        return material
      } catch (error) {
        textures?.release()
        material?.dispose()
        throw error
      }
    },
  }) satisfies MaterialProgram
  registerProgram(
    program,
    context => {
      validateContext(plan.spec, context)
      if (slots) checkTextures(slots, table)
    },
    table,
  )
  return program
}

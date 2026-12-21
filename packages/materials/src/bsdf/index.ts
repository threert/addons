import type { Node } from 'three/webgpu'
import {
  cameraWorldMatrix,
  float,
  normalWorldGeometry,
  positionView,
  positionViewDirection,
  positionWorld,
  uv,
  varying,
  vec3,
  vec4,
} from 'three/tsl'
import { evaluateExpressions } from '../composition/expression-runtime.ts'
import { viewNormal } from '../composition/tsl.ts'
import { copyJSON } from '../instance-source.ts'
import {
  acquireTextures,
  checkTextures,
  type MaterialSampler,
  type MaterialTextures,
} from '../material-textures.ts'
import { registerProgram } from '../program-cache.ts'
import { declaredType, validateContext } from '../program-inputs.ts'
import { MaterialError } from '../parameters.ts'
import { applyBsdfBasis, bsdfInputs } from './frame-tsl.ts'
import { bsdfControls } from './controls.ts'
import type { MaterialContext, MaterialProgram } from '../program-types.ts'
import { writeRenderState } from '../webgpu-state.generated.ts'
import { LayeredBsdfMaterial, type Reflector, type ScatteringStack } from './lighting.ts'
import type { BsdfBackdropSampler } from './transmission-tsl.ts'
import { simplifyBsdfNodes } from './simplify-tsl.ts'
import {
  bsdfBudget,
  hasForwardScatter,
  inspectBsdfProgram,
  type BsdfOptions,
  type BsdfPlan,
  type BsdfSurface,
  type BsdfVector,
} from './plan.ts'

export {
  BSDF_FORMAT,
  bsdfLimits,
  bsdfOperand,
  inspectBsdfProgram,
  type BsdfExpressionPlan,
  type BsdfNode,
  type BsdfFrame,
  type BsdfLayer,
  type BsdfLocalFrame,
  type BsdfMask,
  type BsdfMedium,
  type BsdfOptions,
  type BsdfParameter,
  type BsdfPlan,
  type BsdfReference,
  type BsdfRGB,
  type BsdfScalar,
  type BsdfSurface,
  type BsdfSubstrate,
  type BsdfUV,
  type BsdfUVTransform,
  type BsdfVector,
  type MaterialBsdf,
} from './plan.ts'
export * from './reference.ts'
export { LayeredBsdfMaterial }
export type { BsdfBackdropSampler, BsdfTransmissionNodes } from './transmission-tsl.ts'
export type { Reflector as BsdfReflectorNodes, ScatteringStack as BsdfStackNodes } from './lighting.ts'

export interface BsdfProgram extends MaterialProgram, BsdfPlan {
  readonly lobeCount: number
  /** Specialize to a tighter budget, preserving all source, bindings and render state. */
  withMaxLobes(limit: number): BsdfProgram
  /** Optional world tangent XYZ with signed handedness in W. */
  create(context: MaterialContext, tangent?: Node<'vec4'>): LayeredBsdfMaterial
}
// A packed map can supply a mask, tangent frame, and several graph
// channels. Share a sample only for the same slot, coordinates and mip.
function sharedSampler(lease: MaterialSampler): MaterialSampler {
  const cache = new Map<string, Node<'vec4'>>()
  return {
    sample(slot, uv, level) {
      const key = slot + ':' + uv.id + ':' + (level?.id ?? '')
      let value = cache.get(key)
      if (!value) {
        value = lease.sample(slot, uv, level)
        cache.set(key, value)
      }
      return value
    },
  }
}
function build(plan: BsdfPlan, context: MaterialContext, lease?: MaterialSampler): ScatteringStack {
  const sampler = lease && sharedSampler(lease)
  const evaluate = evaluateExpressions(plan.instructions, plan.spec, context, sampler)
  const {
    scalar,
    vector: rgb,
    medium,
  } = bsdfControls<Node<'float'>, Node<'vec3'>>(plan, {
    constant: v => float(v),
    constantRGB: v => vec3(...v),
    scalar: (v, lo, hi) => (evaluate(v) as Node<'float'>).clamp(lo, hi),
    vector: (v, lo, hi) => (evaluate(v) as Node<'vec3'>).clamp(lo, hi),
  })
  const { read, resolve } = bsdfInputs(context.uv, sampler, scalar)
  const emission = (value?: BsdfVector) => value && { emissive: rgb(value, 'emissive').mul(context.tint.rgb) }
  const surface = (v: BsdfSurface, volume = false): Reflector => ({
    ...resolve(v),
    ...emission(v.emissive),
    color: rgb(v.color).mul(context.tint.rgb).saturate(),
    roughness: scalar(v.roughness),
    metalness: scalar(v.metalness),
    eta: scalar(v.ior ?? 1.5, volume ? 'volumeIor' : 'ior'),
  })
  const stack: ScatteringStack = {
    base: surface(plan.base, plan.spec.requirements.lighting === 'transmission'),
    layers: [...plan.merged, ...plan.layers].map(l => {
      let coverage = scalar(l.coverage)
      if (l.mask) {
        const { texture, channel } = l.mask
        const texel = read(texture)
        coverage = coverage.mul(texel[channel].saturate())
      }
      return l.kind === 'mix'
        ? { kind: l.kind, coverage, optical: surface(l.surface) }
        : {
            kind: l.kind,
            coverage,
            optical: {
              eta: scalar(l.ior, 'ior'),
              roughness: scalar(l.roughness),
              thickness: scalar(l.thicknessMm, 'thicknessMm'),
              absorption: rgb(l.absorptionPerMm, 'absorptionPerMm'),
              ...resolve(l),
              ...emission(l.emissive),
            },
          }
    }),
  }
  const count = plan.merged.length
  const { base, layers } = stack
  const merged = layers.slice(0, count)
  const emit =
    count && (base.emissive || merged.some(l => l.optical.emissive))
      ? { emission: { base: base.emissive, merged } }
      : undefined
  if (plan.spec.requirements.lighting !== 'transmission')
    return { ...simplifyBsdfNodes(stack, count), ...emit }
  const { transmission, dispersion, attenuationColor, attenuationDistance, thickness } = plan.base
  const amount = scalar(transmission ?? 0)
  // Split only dielectric *diffuse* energy. The conductor still needs its
  // original RGB F0, including during a budget merge with an upper pigment.
  const reflector = { ...base, color: base.color.mul(amount.oneMinus()), metalColor: base.color }
  const compact = simplifyBsdfNodes({ base: reflector, layers }, count)
  return {
    ...compact,
    ...emit,
    transmission: {
      base,
      merged,
      position: context.position,
      amount,
      media: plan.base.media?.map(medium),
      scatter: hasForwardScatter(plan.base.media),
      thickness: scalar(thickness ?? 0, 'thickness'),
      attenuationColor: rgb(attenuationColor ?? [1, 1, 1]),
      attenuationDistance: scalar(attenuationDistance ?? 0, 'attenuationDistance'),
      ...(dispersion && { dispersion: scalar(dispersion) }),
      ...(context.varyings?.volumeScale && { scale: context.varyings.volumeScale as Node<'vec3'> }),
      ...(context.sceneColor && { sample: context.sceneColor.bind(context) }),
    },
  }
}

/** Use with a standard MaterialContext or pass directly to the VFX runtime. */
export function createBsdfProgram(
  source: unknown,
  options: BsdfOptions = {},
  table?: MaterialTextures,
): BsdfProgram {
  const settings = Object.freeze(copyJSON(options, '/options') as BsdfOptions)
  const plan = inspectBsdfProgram(source, settings)
  const { spec } = plan
  if (spec.textures) checkTextures(spec.textures, table)
  const program: BsdfProgram = Object.freeze({
    ...plan,
    // Instanced meshes put size, growth and parent scale in their vertex
    // transform. The shared object matrix cannot describe individual particles.
    ...(spec.requirements.customVaryings && {
      vertex({ meshDirection, varyings, position }: MaterialContext) {
        if (meshDirection && varyings) {
          const axis = (x: number, y: number, z: number) => meshDirection(vec3(x, y, z)).length()
          varyings.volumeScale = varying(vec3(axis(1, 0, 0), axis(0, 1, 0), axis(0, 0, 1)))
        }
        return position
      },
    }),
    withMaxLobes(limit: number): BsdfProgram {
      if (bsdfBudget(limit) >= plan.lobeCount) return program
      return createBsdfProgram(plan.source, { ...settings, maxLobes: limit }, table)
    },
    create(context: MaterialContext, tangent?: Node<'vec4'>) {
      validateContext(spec, context)
      if (tangent !== undefined) {
        const type = declaredType(tangent)
        if (!tangent?.isNode || (type && type !== 'vec4')) {
          throw new MaterialError(
            'INVALID_NODE',
            '/tangent',
            type ?? typeof tangent,
            'vec4',
            'Provide a vec4 with the world-space tangent in xyz and handedness in w.',
          )
        }
      }
      const lease = spec.textures && acquireTextures(spec.textures, table)
      let material: LayeredBsdfMaterial | undefined
      try {
        const stack = applyBsdfBasis(build(plan, context, lease), context, tangent)
        material = new LayeredBsdfMaterial(stack, lease)
        material.name = spec.id
        material.colorNode = vec4(stack.base.color, context.tint.a.saturate())
        material.normalNode = viewNormal(context.normal, vec3(0, 0, 1))
        writeRenderState(material, spec.render)
        return material
      } catch (error) {
        lease?.release()
        material?.dispose()
        throw error
      }
    },
  }) satisfies BsdfProgram
  registerProgram(
    program,
    context => {
      validateContext(spec, context)
      if (spec.textures) checkTextures(spec.textures, table)
    },
    table,
  )
  return program
}

/** Convenience adapter for ordinary meshes. Supply a world-space normal to
 * override the geometry normal, e.g. a separately prepared detail normal. */
export function createBsdfMeshMaterial(
  program: BsdfProgram,
  options: Partial<Pick<MaterialContext, 'inputs' | 'normal' | 'tint' | 'uv' | 'time' | 'screenUV'>> & {
    /** World tangent XYZ, handedness W. Defaults to UV derivatives. */
    tangent?: Node<'vec4'>
    /** Optional linear scene sampler. Defaults to Three's opaque viewport copy. */
    sceneColor?: BsdfBackdropSampler
  } = {},
) {
  return program.create(
    {
      inputs: options.inputs ?? {},
      normal: options.normal ?? normalWorldGeometry,
      ...(options.sceneColor !== undefined && { sceneColor: options.sceneColor }),
      ...(options.screenUV !== undefined && { screenUV: options.screenUV }),
      tint: options.tint ?? vec4(1),
      uv: options.uv ?? uv(),
      time: options.time === undefined ? float(0) : options.time,
      position: positionWorld,
      view: positionViewDirection.transformDirection(cameraWorldMatrix),
      depth: positionView.z.negate(),
    },
    options.tangent,
  )
}

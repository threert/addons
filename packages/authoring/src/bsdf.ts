import { z } from 'zod'
import { id, names, nonemptyNames } from './core.ts'
import { materialTextureSlotSchema } from './ports.ts'
import {
  bsdfReference,
  expressionParameter,
  localFunctions,
  materialGraph,
  materialImports,
  parseMaterial,
} from './material-expressions.ts'
import {
  bsdfGlassControl,
  BSDF_FORMAT,
  bsdfLimits as limits,
  inspectBsdfProgram,
  type MaterialBsdf,
} from '@threert/materials/authoring'

export type { MaterialBsdf }
const unit = z.float32().min(0).max(1)
const color = z.tuple([unit, unit, unit])
const coefficient = z.float32().min(0).max(limits.absorptionPerMm)
const { nodes } = materialGraph('bsdf')
const ref = bsdfReference(1),
  vector = bsdfReference(3)
const hdr = z.float32().min(0).max(limits.emissive)
const emissive = z
  .union([z.tuple([hdr, hdr, hdr]), vector])
  .describe(
    'Linear HDR emission from this layer, weighted by coverage and transmission through outer layers.',
  )
  .exactOptional()
const fraction = z.union([unit, ref])
const ior = z
  .union([z.float32().min(1).max(limits.ior), ref])
  .describe('Relative index of refraction with the incident medium normalized to 1.')
const signed = z.float32().min(-1).max(1)
const angle = z.float32().min(-limits.radians).max(limits.radians)
const coordinate = z.float32().min(-limits.uv).max(limits.uv)
const stretch = z.union([
  z.float32().min(-limits.uv).max(-limits.minScale),
  z.float32().min(limits.minScale).max(limits.uv),
])
const uv = z
  .strictObject({
    scale: z.tuple([stretch, stretch]).exactOptional(),
    rotation: angle.exactOptional(),
    offset: z.tuple([coordinate, coordinate]).exactOptional(),
  })
  .describe('Scale, rotate and translate UVs in that order. Rotation is in radians about the origin.')
const frame = {
  normal: z.tuple([signed, signed, unit]).describe('A nonzero normal in UV tangent space.').exactOptional(),
  tangent: z
    .tuple([signed, signed, signed])
    .describe('Principal axis of anisotropy in UV tangent space. It must not be parallel to the normal.')
    .exactOptional(),
  normalMap: z
    .strictObject({
      texture: id,
      encoding: z.enum(['rgb', 'rg']).exactOptional(),
      scale: z.union([z.float32().min(0).max(limits.normalScale), ref]).exactOptional(),
      uv: uv.exactOptional(),
    })
    .describe(
      'Linear tangent-space normal. RGB is the default. RG encoding reconstructs positive Z from X and Y.',
    )
    .exactOptional(),
  tangentMap: z
    .strictObject({
      texture: id,
      strengthChannel: z.enum(['b', 'a']).exactOptional(),
      uv: uv.exactOptional(),
    })
    .describe('Decode the RG direction from [0, 1] to [-1, 1]. Optionally use B or A to modulate anisotropy.')
    .exactOptional(),
  anisotropy: fraction.describe('Anisotropy strength. Zero gives an isotropic response.').exactOptional(),
  rotation: z
    .union([angle, ref])
    .describe('Tangent rotation about the layer normal, in radians.')
    .exactOptional(),
}
const surface = z.strictObject({
  ...frame,
  emissive,
  color: z
    .union([color, vector])
    .describe('Linear albedo for dielectrics or normal-incidence reflectance for metals.'),
  roughness: fraction,
  metalness: fraction,
  ior: ior.exactOptional(),
})
function glassScalar(field: 'ior' | 'thickness' | 'attenuationDistance' | 'dispersion') {
  const { min, max, description } = bsdfGlassControl(field)
  return z
    .union([z.float32().min(min).max(max), ref])
    .describe(description)
    .exactOptional()
}
const substrate = surface.extend({
  thickness: glassScalar('thickness'),
  attenuationColor: z
    .union([color, vector])
    .describe(bsdfGlassControl('attenuationColor').description)
    .exactOptional(),
  attenuationDistance: glassScalar('attenuationDistance'),
  dispersion: glassScalar('dispersion'),
})
const scatter = z.float32().min(0).max(limits.scatteringPerMm)
const medium = z.strictObject({
  id,
  ior: z
    .union([z.float32().min(limits.minMediumIor).max(limits.ior), ref])
    .describe('Refractive index relative to the incident medium outside the stack.'),
  thicknessMm: z
    .union([z.float32().min(0).max(limits.thicknessMm), ref])
    .describe('Physical thickness along the normal in millimeters. Zero skips the region and its interface.'),
  absorptionPerMm: z
    .union([z.tuple([coefficient, coefficient, coefficient]), vector])
    .describe('RGB absorption coefficients in inverse millimeters.'),
})
const media = z
  .array(
    z.union([
      medium,
      medium.extend({
        scatteringPerMm: z
          .union([z.tuple([scatter, scatter, scatter]), vector])
          .describe('RGB scattering coefficients in inverse millimeters.'),
        forwardFraction: fraction
          .describe('Fraction of scattered light reaching the forward hemisphere. Defaults to 0.5.')
          .exactOptional(),
      }),
    ]),
  )
  .min(1)
  .max(limits.media)
  .describe(
    'Plane-parallel media in viewing-ray order, from the substrate to the backdrop. One world unit is one meter.',
  )
// Encode the two IOR ranges in exported JSON Schema as well as in the planner.
const base = z
  .union([
    substrate.extend({ transmission: z.literal(0).exactOptional() }),
    substrate.extend({
      transmission: z
        .union([z.float32().gt(0).max(1), ref])
        .describe(bsdfGlassControl('transmission').description),
      ior: glassScalar('ior'),
      media: media.exactOptional(),
    }),
  ])
  .describe(
    'Transmission applies to the nonmetallic fraction and defaults to zero. Measure substrate thickness in local model units, attenuation distance in world units and additional media in millimeters.',
  )
const texture = materialTextureSlotSchema
  .extend({ stage: z.enum(['fragment', 'both']) })
  .describe(
    'Use srgb or linear-srgb for color textures. Use none for normal maps, tangent maps and coverage masks.',
  )
const common = {
  id,
  coverage: fraction,
  mask: z.strictObject({ texture: id, channel: z.enum(['r', 'g', 'b', 'a']) }).exactOptional(),
}
const layer = z.discriminatedUnion('kind', [
  z.strictObject({ ...common, kind: z.literal('mix'), surface }),
  z.strictObject({
    ...common,
    ...frame,
    emissive,
    kind: z.literal('coat'),
    roughness: fraction,
    ior,
    thicknessMm: z
      .union([z.float32().min(0).max(limits.thicknessMm), ref])
      .describe('Coating thickness along the normal, in millimeters.'),
    absorptionPerMm: z
      .union([z.tuple([coefficient, coefficient, coefficient]), vector])
      .describe('Absorption coefficient per millimeter for each linear RGB channel.'),
  }),
])
const shape = z.strictObject({
  format: z.literal(BSDF_FORMAT),
  base,
  imports: materialImports(['function', 'mask']),
  functions: localFunctions,
  nodes: nodes.exactOptional(),
  parameters: names(expressionParameter).exactOptional(),
  textures: nonemptyNames(texture).exactOptional(),
  layers: z.array(layer).max(limits.lobes - 1),
  maxLobes: z
    .int()
    .min(1)
    .max(limits.lobes)
    .exactOptional()
    .describe(
      'Lobe budget including the base. Excess inner layers are approximated by merging them into the base in their original order.',
    ),
})

export const materialBsdfSchema = parseMaterial(shape, inspectBsdfProgram).meta({
  title: 'ThreeRT layered BSDF',
  description:
    'Blend layer lighting by coverage or stack it using two-way transmittance. Fragment expressions share parameters, functions and textures with composition materials.',
}) as unknown as z.ZodType<MaterialBsdf, MaterialBsdf>

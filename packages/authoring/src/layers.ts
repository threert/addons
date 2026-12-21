import { z } from 'zod'
import { id, names, nonemptyNames } from './core.ts'
import { materialTextureSlotSchema, materialStreamSchema } from './ports.ts'
import { vertexSchema } from './layer-vertex.ts'
import { domainFields } from './layer-domain.ts'
import {
  deferred,
  expressionFloat as f,
  expressionParameter,
  expressionRatio as color,
  materialGraph,
  vertexValue,
  functionBody,
  lexical,
  localFunctions,
  materialImports,
  parseDocument,
  parseMaterial,
} from './material-expressions.ts'
import {
  physicalControl,
  copyJSON,
  plain,
  COMPOSITION_FORMAT,
  COMPOSITION_ASSET_FORMAT,
  compositionAssetKinds,
  validateCompositionAssets,
  compositionLimits as limit,
  inspectCompositionProgram,
  surfaceAttributes,
  unlitAttributes,
  iridescenceThicknessBounds,
  type CompositionAsset,
  type CompositionAssets,
  type MaterialComposition,
} from '@threert/materials/authoring'

export type { CompositionAsset, CompositionAssets, MaterialComposition }
const graph = materialGraph('composition')
const { nodes, uv, weight } = graph

function surface(syntax: typeof graph, fields: readonly string[]) {
  const { ref, weight, vector, callRef } = syntax
  const attributes = Object.entries(surfaceAttributes).filter(([name]) => fields.includes(name))
  const { min, max } = iridescenceThicknessBounds
  const thickness = z
    .union([f.min(min).max(max), ref])
    .exactOptional()
    .describe('Iridescent film thickness in nanometers.')
  const sheen = z
    .union([z.tuple([color, color, color]), ref])
    .exactOptional()
    .describe('Fabric sheen color in linear RGB, including intensity.')
  const properties = Object.fromEntries(
    attributes.map(([field, type]) => {
      const control = physicalControl(field)
      if (control) {
        let n = f
        if (control.min !== undefined) n = n.min(control.min)
        if (control.max !== undefined) n = n.max(control.max)
        const literal = type === 'float' ? n : z.tuple([n, n, n])
        return [field, z.union([literal, ref]).exactOptional().describe(control.description)]
      }
      return [
        field,
        field === 'iridescenceThickness'
          ? thickness
          : field === 'sheenColor'
            ? sheen
            : type === 'float'
              ? weight
              : vector.exactOptional(),
      ]
    }),
  )
  return z.union([callRef, z.strictObject(properties).meta({ minProperties: 1 })])
}

const layer = z.strictObject({ id, surface: id, mask: weight, strength: weight })
const imports = materialImports(compositionAssetKinds)
const all = Object.keys(surfaceAttributes)
const asset = { format: z.literal(COMPOSITION_ASSET_FORMAT), ...functionBody, imports }
const assetShape = z.discriminatedUnion('kind', [
  z.strictObject({ ...asset, kind: z.literal('function'), output: lexical.value }),
  z.strictObject({ ...asset, kind: z.literal('mask'), output: lexical.ratio }),
  z.strictObject({ ...asset, kind: z.literal('layer'), output: surface(lexical, all), mask: lexical.weight }),
])
const common = {
  format: z.literal(COMPOSITION_FORMAT),
  imports,
  parameters: names(expressionParameter).exactOptional(),
  textures: nonemptyNames(materialTextureSlotSchema).exactOptional(),
  functions: localFunctions,
  nodes: nodes.exactOptional(),
  layers: z.array(layer).min(1).max(limit.layers),
  vertex: vertexSchema(vertexValue).exactOptional(),
  streams: z.array(materialStreamSchema).min(1).exactOptional(),
  ...domainFields(uv),
}
const shape = z.discriminatedUnion('model', [
  z.strictObject({
    ...common,
    model: z.literal('unlit'),
    surfaces: nonemptyNames(surface(graph, unlitAttributes)),
  }),
  z.strictObject({ ...common, model: z.literal('physical'), surfaces: nonemptyNames(surface(graph, all)) }),
])

export const materialAssetSchema = parseDocument(assetShape, 2, input => {
  const source = copyJSON(input, '/assets/File')
  return plain(source) && source.imports !== undefined
    ? deferred(source, '/assets/File')
    : validateCompositionAssets({ File: source }).File
}).meta({
  title: 'ThreeRT material asset',
  description: 'A named parameterized function, mask or surface. The asset table resolves references.',
}) as unknown as z.ZodType<CompositionAsset, CompositionAsset>

export const materialAssetsSchema = parseDocument(
  nonemptyNames(assetShape),
  1,
  validateCompositionAssets,
).meta({ title: 'ThreeRT material assets' }) as unknown as z.ZodType<CompositionAssets, CompositionAssets>

export const materialCompositionSchema = parseMaterial(shape, inspectCompositionProgram).meta({
  title: 'ThreeRT material composition',
  description: 'Blend surface layers in order. Refer to functions, resources and parameters by name.',
}) as unknown as z.ZodType<MaterialComposition, MaterialComposition>

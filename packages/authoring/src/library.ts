import { z } from 'zod'
import { id, names } from './core.ts'
import { parameterCollectionSchema } from './globals.ts'
import {
  COMPOSITION_FORMAT,
  inspectCompositionProgram,
  validateCompositionAssets,
  BSDF_FORMAT,
  inspectBsdfProgram,
} from '@threert/materials/authoring'
import { MaterialError, catalogTextureInputs } from '@threert/materials/catalog'
import { parameterMismatch } from './collection.ts'
import { materialInstanceSchema, materialPresetSchema } from './material.ts'
import { materialCompositionSchema, materialAssetsSchema } from './layers.ts'
import { materialRenderOptionsSchema } from './ports.ts'
import { materialBsdfSchema } from './bsdf.ts'
import { effectSchema } from './effect.ts'

/** One host texture has a single color space even across programs. */
function textureTable(ctx: z.RefinementCtx) {
  const known = new Map<string, string>()
  return (resource: string, space: string, path: string[]) => {
    const first = known.get(resource)
    if (first === undefined) known.set(resource, space)
    else if (first !== space)
      ctx.addIssue({
        code: 'custom',
        path,
        message:
          'Texture ' + resource + ' is already used as ' + first + ' and cannot also be used as ' + space,
      })
  }
}
function catalogSlot(description: string) {
  return id.describe(description).exactOptional()
}
type CatalogShape = { [K in keyof typeof catalogTextureInputs]: ReturnType<typeof catalogSlot> }
const catalogKeys = Object.keys(catalogTextureInputs) as (keyof CatalogShape)[]
const slots = Object.fromEntries(
  catalogKeys.map(k => [k, catalogSlot(catalogTextureInputs[k].description)]),
) as CatalogShape
export const catalogTextureBindingsSchema = z
  .strictObject(slots)
  .refine(v => Object.keys(v).length > 0, 'Expected at least one texture slot')
  .superRefine((v, ctx) => {
    const claim = textureTable(ctx)
    for (const k of catalogKeys) if (v[k] !== undefined) claim(v[k], catalogTextureInputs[k].colorSpace, [k])
  })
  .meta({ minProperties: 1 })
const render = materialRenderOptionsSchema.exactOptional()
const materials = names(
  z.union([
    z.strictObject({
      source: z.union([materialPresetSchema, materialInstanceSchema]),
      render,
      textures: catalogTextureBindingsSchema.exactOptional(),
    }),
    z.strictObject({ source: materialCompositionSchema, render }),
    z.strictObject({ source: materialBsdfSchema, render }),
  ]),
)
const globals = parameterCollectionSchema.exactOptional()
const materialAssets = materialAssetsSchema.exactOptional()
type LibraryFields = {
  globals: typeof globals
  materialAssets: typeof materialAssets
  materials: typeof materials
  effects: z.ZodArray<typeof effectSchema>
}
export const librarySchema: z.ZodObject<LibraryFields, z.core.$strict> = z
  .strictObject({
    globals,
    materialAssets,
    materials,
    effects: z.array(effectSchema).min(1),
  })
  .superRefine((doc, c) => {
    const claim = textureTable(c)
    const assets = doc.materialAssets && validateCompositionAssets(doc.materialAssets)
    for (const [name, row] of Object.entries(doc.materials)) {
      if ('textures' in row && row.textures)
        for (const k of catalogKeys) {
          const resource = row.textures[k]
          if (resource !== undefined)
            claim(resource, catalogTextureInputs[k].colorSpace, ['materials', name, 'textures', k])
        }
      const source = row.source
      if ('format' in source && (source.format === COMPOSITION_FORMAT || source.format === BSDF_FORMAT))
        try {
          const options = { id: name, ...(row.render && { render: row.render }), ...(assets && { assets }) }
          const { spec } =
            source.format === BSDF_FORMAT
              ? inspectBsdfProgram(source, options)
              : inspectCompositionProgram(source, options)
          for (const [k, slot] of Object.entries(spec.textures ?? {}))
            claim(slot.resource, slot.colorSpace, ['materials', name, 'source', 'textures', k, 'resource'])
        } catch (error) {
          if (!(error instanceof MaterialError)) throw error
          const parts = error.path
            .split('/')
            .slice(1)
            .map(key => key.replaceAll('~1', '/').replaceAll('~0', '~'))
          const path =
            parts[0] === 'assets'
              ? ['materialAssets', ...parts.slice(1)]
              : ['materials', name, ...(parts[0] === 'options' ? parts.slice(1) : ['source', ...parts])]
          c.addIssue({ code: 'custom', path, message: error.hint })
        }
    }
    const ids = new Set<string>()
    doc.effects.forEach(({ id, params }, i) => {
      if (ids.has(id))
        c.addIssue({ code: 'custom', path: ['effects', i, 'id'], message: 'Duplicate effect id' })
      ids.add(id)
      for (const [name, spec] of Object.entries(params ?? {}))
        if (spec.global !== undefined) {
          const message = parameterMismatch(doc.globals?.[spec.global], spec)
          if (message) c.addIssue({ code: 'custom', path: ['effects', i, 'params', name, 'global'], message })
        }
    })
  })
export type Library = z.infer<typeof librarySchema>

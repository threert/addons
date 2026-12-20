import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { z } from 'zod'
import Ajv2020 from 'ajv/dist/2020.js'
import {
  materialBsdfSchema,
  volumeSchema,
  fluidSchema,
  behaviorLibrarySchema,
  burstServiceSchema,
  diffusionSchema,
  effectSchema,
  variantProfileSchema,
  materialProgramSchema,
  materialPresetSchema,
  materialInstanceSchema,
  materialAssetSchema,
  materialAssetsSchema,
  materialCompositionSchema,
  parameterCollectionSchema,
  materialBindingSchema,
  bindingsFor,
  dataReadSchema,
  librarySchema,
} from '../src/index.ts'
import { catalog, inspectMaterialProgram } from '@threert/materials/catalog'

const check = process.argv.includes('--check')
let bytes = 0,
  count = 0
function emit(name, schema) {
  const out = z.toJSONSchema(schema, { io: 'input', target: 'draft-2020-12', reused: 'ref' })
  new Ajv2020({ strict: true }).compile(out)
  const text = JSON.stringify(out, null, 2) + '\n'
  const path = new URL('../schemas/' + name + '.schema.json', import.meta.url)
  count++
  bytes += Buffer.byteLength(text)
  if (existsSync(path) && readFileSync(path, 'utf8').replaceAll('\r\n', '\n') === text) return
  if (check) throw Error('Missing or stale schema ' + path.pathname)
  mkdirSync(new URL('.', path), { recursive: true })
  writeFileSync(path, text)
}
emit('effect', effectSchema)
emit('material-preset', materialPresetSchema)
emit('material-instance', materialInstanceSchema)
emit('material-program', materialProgramSchema)
emit('variant-profile', variantProfileSchema)
emit('binding', materialBindingSchema)
emit('expression', dataReadSchema)
emit('library', librarySchema)
emit('material-composition', materialCompositionSchema)
emit('material-bsdf', materialBsdfSchema)
emit('volume', volumeSchema)
emit('fluid', fluidSchema)
emit('behavior-library', behaviorLibrarySchema)
emit('burst-service', burstServiceSchema)
emit('diffusion', diffusionSchema)
emit('material-asset', materialAssetSchema)
emit('material-assets', materialAssetsSchema)
emit('parameter-collection', parameterCollectionSchema)
for (const { id } of catalog) {
  const { spec } = inspectMaterialProgram({ type: id, inputs: {} })
  emit('bindings/' + id, bindingsFor(spec))
}
console.log(JSON.stringify({ schemas: count, bytes, verified: true }))

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DataTexture, MeshStandardMaterial, SRGBColorSpace } from 'three/webgpu'
import { float, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { COMPOSITION_FORMAT } from '@threert/materials/authoring'
import {
  createCompositionProgram,
  createCompositionStack,
  MaterialProgramCache,
} from '@threert/materials/programs'
import { MaterialTextures } from '@threert/materials'

const doc = JSON.parse(readFileSync(new URL('Coatings.library.json', import.meta.url), 'utf8'))
const asset = (id = 'Inlay') => structuredClone(doc.materials[id].source)
const context = () => ({
  inputs: {},
  time: float(0.5),
  uv: vec2(0.2, 0.8),
  position: vec3(0),
  normal: vec3(0, 0, 1),
  view: vec3(0, 0, 1),
  depth: float(3),
  tint: vec4(1),
})
function resources() {
  const Weave = new DataTexture(),
    Motif = new DataTexture()
  Weave.colorSpace = SRGBColorSpace
  const table = new MaterialTextures({ Weave, Motif, Weave2: Weave })
  return { Weave, Motif, table }
}

test('Resource validation precedes material creation, including failed stack construction', () => {
  const { Weave, Motif, table } = resources()
  const src = asset()
  assert.throws(() => createCompositionProgram(src), { path: '/textures/fabric/resource' })
  const incomplete = new MaterialTextures({ Weave })
  assert.throws(() => createCompositionProgram(src, {}, incomplete), { path: '/textures/stencil/resource' })
  assert.equal(incomplete.stats.references, 0)
  incomplete.dispose()
  const wrong = new MaterialTextures({ Weave: Motif, Motif })
  assert.throws(() => createCompositionProgram(src, {}, wrong), { path: '/textures/fabric/colorSpace' })
  assert.equal(wrong.stats.references, 0)
  wrong.dispose()
  const program = createCompositionProgram(src, {}, table)
  const bad = context()
  bad.inputs.paint = vec2(0)
  assert.throws(() => program.create(bad), { path: '/inputs/paint' })
  assert.throws(() => createCompositionStack({}, asset('Aurora'), context(), table), /MeshStandardMaterial/)
  const host = new MeshStandardMaterial()
  assert.throws(() => createCompositionStack(host, src, context(), table), { path: '/model' })
  const physical = asset('Aurora')
  physical.surfaces.primer.opacity = 0.75
  assert.throws(() => createCompositionStack(host, physical, context(), table), {
    path: '/surfaces/primer/opacity',
  })
  assert.equal(table.stats.references, 0)
  table.dispose()
  assert.throws(() => program.create(context()), { code: 'TEXTURES_DISPOSED' })
  host.dispose()
  Weave.dispose()
  Motif.dispose()
})

test('Program cache keys include scopes, resource references and defaults while live bindings keep identity', () => {
  const { Weave, Motif, table } = resources()
  const other = new MaterialTextures({ Weave, Motif })
  const ctx = context(),
    cache = new MaterialProgramCache()
  const src = asset()
  const tint = uniform(0.5)
  ctx.inputs.coverage = tint
  const first = createCompositionProgram(src, { id: 'Shared' }, table)
  const a = cache.acquire(first, ctx)
  tint.value = 0.25
  const b = cache.acquire(createCompositionProgram(asset(), { id: 'Shared' }, table), ctx)
  assert.equal(a.material, b.material)
  const c = cache.acquire(createCompositionProgram(src, { id: 'Shared' }, other), ctx)
  assert.notEqual(a.material, c.material)
  src.textures.fabric.resource = 'Weave2'
  const changed = createCompositionProgram(src, { id: 'Shared' }, table)
  const d = cache.acquire(changed, ctx)
  assert.equal(first.spec.variant, changed.spec.variant)
  assert.notEqual(a.material, d.material)
  src.parameters.paint.default = [0.1, 0.2, 0.3]
  const e = cache.acquire(createCompositionProgram(src, { id: 'Shared' }, table), ctx)
  assert.notEqual(e.material, d.material)
  assert.deepEqual(cache.stats, { entries: 4, references: 5, hits: 1, misses: 4, disposed: false })
  assert.equal(table.stats.references, 3)
  assert.equal(other.stats.references, 1)
  let disposed = 0
  for (const texture of [Weave, Motif]) texture.addEventListener('dispose', () => disposed++)
  other.dispose()
  assert.throws(() => cache.acquire(createCompositionProgram(asset(), { id: 'Shared' }, other), ctx), {
    code: 'TEXTURES_DISPOSED',
  })
  table.dispose()
  assert.throws(() => cache.acquire(first, ctx), { code: 'TEXTURES_DISPOSED' })
  a.release()
  a.release()
  assert.equal(table.stats.references, 3)
  b.release()
  assert.equal(table.stats.references, 2)
  for (const lease of [c, d, e]) lease.release()
  assert.equal(table.stats.references, 0)
  assert.equal(other.stats.references, 0)
  assert.equal(cache.stats.entries, 0)
  assert.equal(cache.stats.references, 0)
  assert.equal(disposed, 0)
  cache.dispose()
  Weave.dispose()
  Motif.dispose()
  assert.equal(disposed, 2)
})

test('Native stack borrows one live texture scope and leaves source ownership with the host', () => {
  const { Weave, Motif, table } = resources()
  const host = new MeshStandardMaterial()
  let sourceDisposed = 0,
    variantsDisposed = 0
  host.addEventListener('dispose', () => sourceDisposed++)
  const stack = createCompositionStack(host, asset('Aurora'), context(), table)
  const first = stack.select(...stack.order),
    second = stack.select('base', 'copper')
  assert(first.isMeshPhysicalNodeMaterial)
  assert.notEqual(first, second)
  for (const m of [first, second]) m.addEventListener('dispose', () => variantsDisposed++)
  assert.equal(table.stats.references, 1)
  assert.equal(stack.select('base', false, 'copper'), second)
  assert.throws(() => stack.select('ghost'), /Unknown layer/)
  assert.throws(() => stack.select('base', 'base'), /Duplicate layer/)
  assert(stack.release('base', 'copper'))
  assert.equal(table.stats.references, 1)
  assert.equal(stack.size, 1)
  stack.dispose()
  stack.dispose()
  assert.equal(variantsDisposed, 2)
  assert.equal(table.stats.references, 0)
  assert.equal(sourceDisposed, 0)
  assert.throws(() => stack.select('base'), /disposed/)
  table.dispose()
  host.dispose()
  Weave.dispose()
  Motif.dispose()
})

test('A texture-free program can be instantiated directly from data without a resource scope', () => {
  const source = {
    format: COMPOSITION_FORMAT,
    model: 'unlit',
    surfaces: { line: { color: [0.4, 0.1, 0.2] } },
    layers: [{ id: 'line', surface: 'line' }],
  }
  const program = createCompositionProgram(source)
  const material = program.create(context())
  assert(material.isMeshBasicNodeMaterial && material.colorNode.isNode)
  assert.equal(program.spec.textures, undefined)
  assert.deepEqual(program.spec.render.resources, [])
  material.dispose()
})

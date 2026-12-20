import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  librarySchema,
  materialCompositionSchema,
  materialProgramSchema,
  materialAssetSchema,
  materialAssetsSchema,
} from '@threert/authoring'
import { bindingSchemaFor, link, report } from '@threert/authoring/link'
import {
  createCompositionLibrary,
  createCompositionStack,
  createMaterialProgramCache,
} from '@threert/materials'
import {
  COMPOSITION_ASSET_FORMAT,
  COMPOSITION_FORMAT,
  inspectCompositionProgram,
  validateCompositionAssets,
} from '@threert/materials/authoring'
import { affectedMaterialVariants, snapshotSpec } from '../../src/index.ts'
import { MeshStandardMaterial } from 'three/webgpu'
import { float, vec2, vec3, vec4 } from 'three/tsl'
import { files } from './files.mjs'

const address = relative => fileURLToPath(new URL(relative, import.meta.url))
const source = () => files().document.materials.Blade.source
const all = ['Beacon', 'Blade', 'Flame', 'Independent']
const chain = ['Inlay', 'Orbit', 'Phase', 'Seal']
const context = () => ({
  inputs: {},
  time: float(0.3),
  uv: vec2(0.3, 0.7),
  tint: vec4(1),
  normal: vec3(0, 0, 1),
  position: vec3(0),
  view: vec3(0, 0, 1),
  depth: float(3),
})
const alias = (asset, kind) => ({ asset, kind })
const call = (name, inputs = {}) => ({ call: name, inputs })

test('Separate assets resolve by stable IDs and reach the library, stage plans and dependency reports', () => {
  const { document, beacon } = files(),
    { materialAssets } = document
  assert.deepEqual(materialAssetsSchema.parse(materialAssets), materialAssets)
  for (const asset of Object.values(materialAssets)) assert.deepEqual(materialAssetSchema.parse(asset), asset)
  assert.deepEqual(materialCompositionSchema.parse(beacon), beacon)
  assert.deepEqual(librarySchema.parse(document), document)
  const linked = link(document)
  assert.equal(linked.effects.size, 2)
  assert.equal(linked.plans.size, 3)
  assert.deepEqual(linked.plans.get('Blade').dependencies, chain)
  assert.deepEqual(linked.plans.get('Flame').dependencies, ['Inlay', 'Orbit', 'Phase'])
  assert.deepEqual(linked.plans.get('Independent').dependencies, ['Dot'])
  const assets = validateCompositionAssets(materialAssets)
  assert.equal(validateCompositionAssets(assets), assets)
  assert(Object.isFrozen(assets.Orbit.nodes.outer.parameters))
  assert(!Object.isFrozen(materialAssets.Orbit))
  const plan = inspectCompositionProgram(beacon, { assets, id: 'Beacon' })
  assert.deepEqual(plan.dependencies, chain)
  assert.deepEqual(plan.spec.dependencies, chain)
  assert.deepEqual(plan.spec.requirements.outputs, ['mesh'])
  assert.equal(plan.spec.parameters.rate.stage, 'both')
  assert.equal(plan.spec.parameters.ink.stage, 'fragment')
  assert.equal(plan.spec.requirements.customVaryings, 1)
  assert.equal(plan.spec.render.displacement, 0.2)
  assert(plan.vertexInstructions.some(x => x.fn === 'rotateUV'))
  assert(plan.instructions.some(x => x.fn === 'rotateUV'))
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan)
  assert.deepEqual(materialProgramSchema.parse(plan.spec), plan.spec)
  assert.deepEqual(snapshotSpec(plan.spec), plan.spec)
  const bindings = bindingSchemaFor(document, { bindings: 'Blade', effect: 'BladeTest', output: 'stretched' })
  assert(bindings.safeParse({ rate: { param: 'speed' }, ink: { param: 'color' } }).success)
  assert(!bindings.safeParse({ rate: { param: 'color' } }).success)
  const { variants, materials } = report(linked)
  assert.deepEqual(materials.Blade.dependencies, chain)
  const changed = id => affectedMaterialVariants([{ id: 'Effects', variants }], [{ kind: 'asset', id }])
  assert.deepEqual(changed('Phase')[0].effects, ['BladeTest', 'FlameTest'])
  assert.deepEqual(changed('Seal')[0].materials, ['Blade'])
  assert.deepEqual(changed('Dot'), [])
})

test('The authoring CLI bundles files explicitly and reports duplicate or missing asset IDs', () => {
  const tool = fileURLToPath(import.meta.resolve('@threert/authoring/link'))
  const entry = address('Shared.library.json')
  const args = Object.keys(files().document.materialAssets).flatMap(id => [
    '--material-asset',
    id + '=' + address('assets/' + id + '.material-asset.json'),
  ])
  const run = (...flags) =>
    spawnSync(process.execPath, [tool, entry, ...flags], { encoding: 'utf8', windowsHide: true })
  const bundle = run(...args, '--bundle')
  assert.equal(bundle.status, 0, bundle.stderr)
  assert.deepEqual(JSON.parse(bundle.stdout), files().document)
  const dup = run(...args, ...args.slice(0, 2))
  assert.notEqual(dup.status, 0)
  assert.equal(JSON.parse(dup.stderr).errors[0].pointer, '/material-asset/5')
  const missing = run()
  assert.notEqual(missing.status, 0)
  assert.equal(JSON.parse(missing.stderr).errors[0].pointer, '/materials/Blade/source/imports/shared/asset')
})

test('Immutable snapshots invalidate only transitive dependents and preserve unaffected cache leases', () => {
  const { document, beacon } = files(),
    assets = document.materialAssets
  const initial = createCompositionLibrary({ ...document.materials, Beacon: { source: beacon } }, assets)
  assert.deepEqual(initial.changed, all)
  const reordered = structuredClone(assets)
  reordered.Phase.nodes = Object.fromEntries(Object.entries(reordered.Phase.nodes).reverse())
  const same = initial.replaceAssets(reordered)
  assert.deepEqual(same.changed, [])
  for (const id of all) assert.equal(same.programs[id], initial.programs[id])
  const cache = createMaterialProgramCache()
  const host = context()
  const old = cache.acquire(initial.programs.Blade, host)
  const stable = cache.acquire(initial.programs.Independent, host)
  assets.Orbit.nodes.outer.parameters.radius = 0.38
  const next = initial.replaceAssets(assets)
  assert.deepEqual(next.changed, ['Beacon', 'Blade', 'Flame'])
  for (const id of next.changed) {
    assert.notEqual(next.programs[id], initial.programs[id])
    assert.notEqual(next.programs[id].spec.variant, initial.programs[id].spec.variant)
  }
  assert.equal(next.programs.Independent, initial.programs.Independent)
  assert.equal(initial.assets.Orbit.nodes.outer.parameters.radius, 0.245)
  assert.equal(next.assets.Orbit.nodes.outer.parameters.radius, 0.38)
  const fresh = cache.acquire(next.programs.Blade, host)
  const retained = cache.acquire(next.programs.Independent, host)
  assert.notEqual(fresh.material, old.material)
  assert.equal(stable.material, retained.material)
  assert.equal(cache.stats.references, 4)
  assert.equal(cache.stats.entries, 3)
  assets.Seal.nodes.window.parameters.feather = 0.1
  const modified = next.replaceAssets(assets)
  assert.deepEqual(modified.changed, ['Beacon', 'Blade'])
  assets.Dot.nodes.disc.parameters = { radius: 0.3 }
  const dot = modified.replaceAssets(assets)
  assert.deepEqual(dot.changed, ['Independent'])
  assets.Orbit.nodes.outer.parameters.radius = -0.3
  assert.throws(() => next.replaceAssets(assets), { path: '/assets/Orbit/nodes/outer/parameters/radius' })
  assert.equal(next.assets.Orbit.nodes.outer.parameters.radius, 0.38)
  assert.equal(cache.stats.entries, 3)
  const missing = structuredClone(next.assets)
  delete missing.Seal
  assert.throws(() => next.replaceAssets(missing), { path: '/materials/Beacon/source/imports/shared/asset' })
  for (const lease of [old, stable, fresh, retained]) lease.release()
  assert.equal(cache.stats.entries, 0)
  cache.dispose()
})

test('Host physical stack can reference an external layer and two independent aliases without implicit capture', () => {
  const { document } = files(),
    assets = document.materialAssets
  const base = source()
  base.model = 'physical'
  base.imports.marker = alias('Dot', 'mask')
  base.nodes = { explicit: call('marker', { point: { input: 'uv' } }) }
  base.layers[1].mask = { node: 'explicit' }
  delete base.surfaces.clear.opacity
  delete assets.Inlay.output.opacity
  const plan = inspectCompositionProgram(base, { assets })
  assert.deepEqual(plan.dependencies, ['Dot', ...chain])
  assert(plan.instructions.filter(op => op.op === 'multiply').length >= 3)
  const m = new MeshStandardMaterial()
  const stack = createCompositionStack(m, base, context(), undefined, assets)
  assert.equal(stack.select(), m)
  assert(stack.select(...stack.order).colorNode.isNode)
  stack.dispose()
  m.dispose()
})

test('Reference failures are precise in sources and independently authored assets', () => {
  const { document } = files()
  const invalid = [
    ['/imports/shared/asset', s => (s.imports.shared.asset = 'Missing')],
    ['/imports/shared/asset', s => (s.imports.shared.asset = '../Seal.json')],
    ['/imports/shared/kind', s => (s.imports.shared.kind = 'mask')],
    ['/imports/shared/url', s => (s.imports.shared.url = 'file.json')],
    ['/imports/unused', s => (s.imports.unused = alias('Dot', 'mask'))],
    ['/functions/shared', s => (s.functions = { shared: { inputs: {}, nodes: {}, output: 0 } })],
    ['/surfaces/face/call', s => (s.surfaces.face.call = 'Unknown')],
    ['/surfaces/face/call', s => (s.imports.shared = alias('Orbit', 'mask'))],
    ['/surfaces/face/inputs/uv', s => (s.surfaces.face.inputs.uv = 1)],
    ['/surfaces/face/inputs/ink', s => delete s.surfaces.face.inputs.ink],
    ['/surfaces/face/inputs/wrong', s => (s.surfaces.face.inputs.wrong = 1)],
    [
      '/nodes/illegal/call',
      s => {
        s.nodes = { illegal: call('shared') }
        s.layers[0].mask = { node: 'illegal' }
      },
    ],
  ]
  for (const [path, edit] of invalid) {
    const data = structuredClone(document),
      src = data.materials.Blade.source
    edit(src)
    assert.throws(() => inspectCompositionProgram(src, { assets: data.materialAssets }), { path }, path)
    const parsed = librarySchema.safeParse(data)
    assert(!parsed.success, path)
    const paths = parsed.error.issues.flatMap(i =>
      i.code === 'unrecognized_keys' ? i.keys.map(key => [...i.path, key]) : [i.path],
    )
    assert(
      paths.some(parts => '/' + parts.join('/') === '/materials/Blade/source' + path),
      path,
    )
  }
  const broken = [
    ['/Orbit/imports/move/asset', a => delete a.Phase],
    ['/Orbit/imports/move/kind', a => (a.Orbit.imports.move.kind = 'layer')],
    ['/Phase/nodes/turns/a/input', a => (a.Phase.nodes.turns.a = { input: 'time' })],
    ['/Phase/nodes/turns/a/param', a => (a.Phase.nodes.turns.a = { param: 'rate' })],
    ['/Phase/nodes/turns/a/stream', a => (a.Phase.nodes.turns.a = { stream: 'position' })],
    ['/Dot/nodes/disc/sample', a => (a.Dot.nodes.disc = { sample: 'hidden', uv: { arg: 'point' } })],
    ['/Dot/output', a => (a.Dot.output = [1, 0, 0])],
    ['/Orbit/nodes/outer/parameters/radius', a => (a.Orbit.nodes.outer.parameters.radius = -0.5)],
    ['/Inlay/output/opacity', a => (a.Inlay.output.opacity = 1.2)],
    ['/Inlay/mask', a => (a.Inlay.mask = { arg: 'ink' })],
    ['/Seal/output/call', a => (a.Seal.imports.motif.asset = 'Seal')],
    ['/Phase/js', a => (a.Phase.js = 'no unrestricted script')],
  ]
  for (const [path, edit] of broken) {
    const data = structuredClone(document.materialAssets)
    edit(data)
    assert.throws(() => validateCompositionAssets(data), { path: '/assets' + path }, path)
    const parsed = materialAssetsSchema.safeParse(data)
    assert(!parsed.success, path)
    assert.equal('/' + parsed.error.issues[0].path.join('/'), path)
    const linked = librarySchema.safeParse({ ...document, materialAssets: data })
    assert(!linked.success, path)
    assert.equal('/' + linked.error.issues[0].path.join('/'), '/materialAssets' + path)
  }
  let touched = 0
  const settings = {}
  Object.defineProperty(settings, 'assets', {
    enumerable: true,
    get() {
      touched++
      return {}
    },
  })
  assert.throws(() => inspectCompositionProgram(source(), settings), { path: '/options/assets' })
  assert.equal(touched, 0)
  const input = files().document
  const refs = input.materials.Blade.source.imports
  Object.defineProperty(refs, '__proto__', { value: alias('Inlay', 'layer'), enumerable: true })
  assert.equal(materialCompositionSchema.safeParse(input.materials.Blade.source).success, false)
  assert.equal(librarySchema.safeParse(input).success, false)
  const imported = input.materialAssets.Orbit
  imported.nodes.coord = { sample: 'hidden', uv: { arg: 'uv' } }
  assert.equal(materialAssetSchema.safeParse(imported).success, false)
  imported.nodes.coord = { fn: 'rotateUV', inputs: { uv: { input: 'uv' } } }
  assert.equal(materialAssetSchema.safeParse(imported).success, false)
})

test('Imported function cycles, oversize expansion and library ambiguity fail before creating a program', () => {
  const fn = other => ({
    format: COMPOSITION_ASSET_FORMAT,
    kind: 'function',
    inputs: {},
    imports: { nested: alias(other, 'function') },
    nodes: { child: call('nested') },
    output: { node: 'child' },
  })
  assert.throws(() => validateCompositionAssets({ A: fn('B'), B: fn('C'), C: fn('A') }), {
    path: '/assets/C/nodes/child/call',
  })
  const assets = {
    Leaf: { format: COMPOSITION_ASSET_FORMAT, kind: 'function', inputs: {}, nodes: {}, output: 0.5 },
  }
  let last = 'Leaf'
  for (let i = 0; i < 10; i++) {
    const name = 'Branch' + i
    const child = fn(last)
    child.nodes.alt = call('nested')
    child.nodes.blend = { op: 'multiply', a: { node: 'child' }, b: { node: 'alt' } }
    child.output = { node: 'blend' }
    assets[name] = child
    last = name
  }
  assert.throws(() => validateCompositionAssets(assets), { expected: 256 })
  const data = {
    format: COMPOSITION_FORMAT,
    model: 'unlit',
    surfaces: { light: { color: [1, 1, 1] } },
    layers: [{ id: 'base', surface: 'light' }],
  }
  assert.throws(() => createCompositionLibrary({ Entry: { source: data, assets: {} } }, {}), {
    path: '/materials/Entry/assets',
  })
  assert.throws(() => createCompositionLibrary({ Entry: { source: data, render: { queue: 9000 } } }, {}), {
    path: '/materials/Entry/render/queue',
  })
})

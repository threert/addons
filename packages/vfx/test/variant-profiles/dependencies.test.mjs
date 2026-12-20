import assert from 'node:assert/strict'
import test from 'node:test'
import {
  affectedMaterialVariants,
  compareMaterialVariants,
  compileLibrary,
  inspectMaterialVariants,
  inspectVariantProjects,
  planMaterialVariants,
} from '../../src/index.ts'
import { definition, program } from '../bindings/fixture.ts'

const sprite = material => ({ material, shape: { kind: 'sprite' } })
function paint(id, assets, resource) {
  const spec = program(id).spec
  const slot = { type: 'texture2d', stage: 'fragment', colorSpace: 'srgb', resource }
  return {
    ...spec,
    dependencies: assets,
    textures: { albedo: slot, alias: slot },
    render: {
      ...spec.render,
      resources: [{ id: 'Gloss.png', kind: 'texture', owner: 'library', description: 'Gloss LUT' }],
    },
  }
}
function library(id, resource = 'Gold') {
  const metal = paint('Metal', ['Layer', 'Shared', 'Tint'], resource)
  const stone = paint('Stone', ['Shared', 'Smooth'], 'Slate')
  const root = {
    id: 'Root',
    finish: 'idle',
    parts: { top: { effect: 'Assembly' }, other: { effect: 'Sibling' } },
  }
  const group = {
    id: 'Assembly',
    finish: 'idle',
    parts: { left: { effect: 'Child' }, right: { effect: 'Child' } },
  }
  const child = {
    ...definition(2, sprite('Metal'), { near: { material: 'Metal', shape: { kind: 'mesh', mesh: 'Box' } } }),
    id: 'Child',
  }
  const sibling = { ...definition(2, sprite('Stone')), id: 'Sibling' }
  const resources = {
    materials: new Map([
      ['Metal', metal],
      ['Stone', stone],
    ]),
    meshes: new Set(['Box']),
  }
  const compiled = compileLibrary([root, group, child, sibling], resources)
  return { id, variants: planMaterialVariants([compiled.get('Root')]) }
}
const a = library('Arena'),
  b = library('Field', 'Silver')

test('asset, texture and mesh references are per linked output, shared applications remain independent', () => {
  assert.deepEqual(a.variants.dependencies, [
    {
      material: 'Metal',
      uses: 2,
      groups: [0, 1],
      assets: ['Layer', 'Shared', 'Tint'],
      textures: ['Gloss.png', 'Gold'],
    },
    {
      material: 'Stone',
      uses: 1,
      groups: [1],
      assets: ['Shared', 'Smooth'],
      textures: ['Gloss.png', 'Slate'],
    },
  ])
  assert.equal(a.variants.parts.length, 4)
  const summary = inspectVariantProjects([a, b])
  assert.deepEqual(summary, inspectVariantProjects([b, a]))
  assert.deepEqual([summary.projects, summary.uses, summary.shaders, summary.pipelines], [2, 6, 2, 2])
  const ref = id => summary.references.find(row => row.id === id)
  assert.deepEqual(ref('Gold'), { kind: 'texture', id: 'Gold', projects: ['Arena'], uses: 2 })
  assert.deepEqual(ref('Shared'), { kind: 'asset', id: 'Shared', projects: ['Arena', 'Field'], uses: 6 })
  assert.deepEqual(ref('Box'), { kind: 'mesh', id: 'Box', projects: ['Arena', 'Field'], uses: 2 })
  assert.deepEqual(ref('Metal'), { kind: 'material', id: 'Metal', projects: ['Arena', 'Field'], uses: 4 })
  assert(Object.isFrozen(summary.references[0].projects))
  assert(!Object.isFrozen(a))
  assert.equal(
    compareMaterialVariants(a.variants, b.variants, { addedShaders: 0, addedPipelines: 0 }).addedShaders,
    0,
  )
})

test('matching one material excludes other consumers of the same shader and includes its ancestor closure', () => {
  const get = (...changes) => affectedMaterialVariants([b, a], changes)
  const metal = get({ kind: 'texture', id: 'Gold' })
  assert.equal(metal.length, 1)
  assert.deepEqual(metal[0].materials, ['Metal'])
  assert.deepEqual(metal[0].effects, ['Assembly', 'Child', 'Root'])
  assert.deepEqual(metal[0].sites.map(s => s.pointer).sort(), [
    '/layers/unit/settings/output',
    '/layers/unit/settings/outputs/near',
  ])
  assert.deepEqual([metal[0].shaders, metal[0].pipelines], [2, 2])
  assert.deepEqual(metal[0].groups, [0, 1])
  for (const change of [
    { kind: 'effect', id: 'Child' },
    { kind: 'asset', id: 'Tint' },
    { kind: 'material', id: 'Metal' },
  ])
    assert.deepEqual(get({ ...change, project: 'Arena' }), metal)
  assert.deepEqual(get({ kind: 'texture', id: 'Gold', project: 'Field' }), [])
  const changed = get(
    { kind: 'asset', id: 'Tint' },
    { kind: 'texture', id: 'Gold' },
    { kind: 'mesh', id: 'Box' },
  )
  assert.deepEqual(
    changed.map(r => r.project),
    ['Arena', 'Field'],
  )
  assert.deepEqual(
    changed.map(r => r.sites.length),
    [2, 2],
  )
  const mesh = get({ kind: 'mesh', id: 'Box', project: 'Field' })[0]
  assert.equal(mesh.sites.length, 1)
  assert.equal(mesh.sites[0].mesh, 'Box')
  assert(Object.isFrozen(mesh.sites[0]))
  assert.deepEqual(get({ kind: 'effect', id: 'Assembly' })[0].effects, ['Assembly', 'Root'])
  assert.deepEqual(get({ kind: 'texture', id: 'Gloss.png' })[0].materials, ['Metal', 'Stone'])
  assert.deepEqual(get({ kind: 'asset', id: 'Unused' }), [])
  assert.throws(() => get({ kind: 'material', id: 'Unknown', project: 'Elsewhere' }), {
    pointer: '/changes/0/project',
  })
  assert.throws(() => get({ kind: 'shader', id: 'Bad' }), { pointer: '/changes/0/kind' })
  assert.throws(() => get({ kind: 'asset', id: '' }), { pointer: '/changes/0/id' })
  assert.throws(() => inspectVariantProjects([a, a]), { pointer: '/projects/1/id' })
  assert.throws(() => inspectVariantProjects([{ id: 'Oops', variants: {} }]), {
    pointer: '/projects/0/variants/groups',
  })
})

test('two offline samples with the same material id retain distinct assets and group pointers', () => {
  const first = { output: 'sprite', spec: paint('Same', ['Diffuse'], 'Ocean') }
  const second = { output: 'mesh', spec: paint('Same', ['Gloss'], 'Glass') }
  const variants = inspectMaterialVariants([first, first, second])
  const projects = [{ id: 'Game', variants }]
  const { references } = inspectVariantProjects(projects)
  assert.equal(references.find(r => r.id === 'Ocean').uses, 2)
  assert.equal(references.find(r => r.id === 'Glass').uses, 1)
  assert.equal(references.find(r => r.id === 'Same').uses, 3)
  const [changed] = affectedMaterialVariants(projects, [{ kind: 'asset', id: 'Diffuse' }])
  assert.equal(changed.groups.length, 1)
  assert.equal(variants.groups[changed.groups[0]].output, 'sprite')
  assert.equal(changed.pipelines, 1)
})

test('stale or damaged offline reports identify invalid groups before returning costs or impact', () => {
  const damaged = structuredClone(a)
  damaged.variants.dependencies[0].groups[0] = 99
  assert.throws(() => inspectVariantProjects([damaged]), {
    pointer: '/projects/0/variants/dependencies/0/groups/0',
  })
  assert.throws(() => affectedMaterialVariants([damaged], []), {
    pointer: '/projects/0/variants/dependencies/0/groups/0',
  })
  const before = structuredClone(a.variants)
  before.groups.push(before.groups[0])
  assert.throws(() => compareMaterialVariants(before, b.variants), { pointer: '/before/groups/2' })
  const after = structuredClone(a.variants)
  after.uses++
  assert.throws(() => compareMaterialVariants(b.variants, after), { pointer: '/after/uses' })
  assert.throws(() => inspectVariantProjects(null), { pointer: '/projects' })
  assert.throws(() => affectedMaterialVariants([a], null), { pointer: '/changes' })
})

test('growth caps count additions even when old shader/state pairs disappear in the same build', () => {
  const spec = program('Copper').spec
  const report = (...specs) => inspectMaterialVariants(specs.map(spec => ({ spec, output: 'sprite' })))
  const old = report(spec)
  const state = { ...spec, render: { ...spec.render, depthTest: !spec.render.depthTest } }
  const replacement = { ...spec, variant: 'NewCode' }
  const after = report(state, replacement)
  const change = compareMaterialVariants(old, after, { addedShaders: 1, addedPipelines: 2 })
  assert.deepEqual(
    [change.addedShaders, change.addedPipelines, change.removedShaders, change.removedPipelines],
    [1, 2, 0, 1],
  )
  assert.deepEqual([change.shaderGrowth, change.pipelineGrowth], [1, 1])
  assert.equal(change.added.length, 2)
  assert.equal(change.removed.length, 1)
  assert.deepEqual(change.added[0].materials, ['Copper'])
  const swap = compareMaterialVariants(old, report(replacement))
  assert.deepEqual([swap.shaderGrowth, swap.addedShaders, swap.removedShaders], [0, 1, 1])
  assert.throws(
    () => compareMaterialVariants(old, after, { addedShaders: 0 }),
    e => e.pointer === '/variantGrowthBudget/addedShaders' && e.message.includes('Copper'),
  )
  assert.throws(() => compareMaterialVariants(old, after, { addedPipelines: 1 }), {
    pointer: '/variantGrowthBudget/addedPipelines',
  })
  assert.throws(() => compareMaterialVariants(old, after, { addedPipelines: 0.1 }), {
    pointer: '/variantGrowthBudget/addedPipelines',
  })
  assert.throws(() => compareMaterialVariants(old, after, { unknown: 0 }), {
    pointer: '/variantGrowthBudget/unknown',
  })
  const empty = report()
  assert.throws(
    () => compareMaterialVariants(empty, a.variants, { addedShaders: 0 }),
    e => e.pointer === '/variantGrowthBudget/addedShaders' && e.message.includes(' /layers/unit/settings/'),
  )
  assert.equal(compareMaterialVariants(after, empty, { addedPipelines: 0 }).pipelineGrowth, -2)
})

test('mesh selection remap and declared custom varyings specialize shaders while changing texture identity does not', () => {
  const spec = program().spec
  const resident = { spec, output: 'pool', poolGeometry: 'mesh' }
  const compare = (...others) => inspectMaterialVariants([resident, ...others])
  const report = compare(
    { ...resident, meshSelection: true },
    { ...resident, sorted: true },
    { ...resident, meshSelection: true, sorted: true },
  )
  assert.equal(report.shaders, 2)
  assert.equal(report.costs.sortedUses, 2)
  assert.throws(() => compare({ ...resident, poolGeometry: 'sprite', meshSelection: true }), {
    pointer: '/uses/1/meshSelection',
  })
  assert.throws(() => compare({ ...resident, meshSelection: 'by' }), { pointer: '/uses/1/meshSelection' })
  assert.equal(
    compare({ ...resident, spec: { ...spec, requirements: { ...spec.requirements, customVaryings: 2 } } })
      .shaders,
    2,
  )
  assert.equal(compare({ ...resident, spec: { ...spec, domain: 'surface' } }).shaders, 1)
  assert.equal(compare({ ...resident, spec: { ...spec, domain: 'distortion' } }).shaders, 2)
  const material = paint('A', ['Map'], 'Ocean')
  const uses = Array.from({ length: 5000 }, () => ({ output: 'sprite', spec: material }))
  const linked = inspectMaterialVariants(uses)
  const ref = inspectVariantProjects([{ id: 'Large', variants: linked }]).references
  assert.equal(ref.find(r => r.id === 'Ocean').uses, 5000)
  assert.equal(linked.dependencies.length, 1)
  assert.equal(linked.shaders, 1)
})

test('resident trail vertex curves specialize the linked shader, standard strips share one material', () => {
  const source = program('Paint').spec
  const spec = { ...source, requirements: { ...source.requirements, outputs: ['trail'] } }
  const trail = width => ({
    material: 'Paint',
    shape: {
      kind: 'trail',
      lifetime: 1,
      minVertexDistance: 0.05,
      space: 'local',
      dieWithParticles: true,
      sizeAffectsWidth: true,
      inheritParticleColor: true,
      width: [
        [0, width],
        [1, 0],
      ],
    },
  })
  const doc = definition(2, trail(1), { narrow: trail(0.5), same: trail(1) })
  const effects = compileLibrary([doc], { materials: new Map([['Paint', spec]]), meshes: new Set() })
  const p = effects.get(doc.id)
  assert.equal(planMaterialVariants([p]).shaders, 1)
  const resident = planMaterialVariants([p], undefined, new Map([[p, { unit: { pool: { path: 'pool' } } }]]))
  assert.equal(resident.shaders, 2)
  assert(resident.groups.every(g => g.geometry === 'trail' && g.output === 'pool'))
})

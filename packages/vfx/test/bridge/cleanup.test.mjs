import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three/webgpu'
import { compileEffect } from '../../src/index.ts'
import { createProgramResources, createRenderer } from '../../src/webgpu/index.ts'
import { decalLayer } from '../../src/webgpu/passes/decals.ts'
import { passInputs, passTarget } from '../../src/webgpu/passes/surfaces.ts'
import { definition, probe, program } from '../bindings/fixture.ts'
import { stamp } from '../passes/programs.ts'

function causes(error) {
  return error instanceof AggregateError ? error.errors.flatMap(causes) : [error]
}

function build(t, material = program()) {
  const assets = createProgramResources([material])
  t.after(() => assets.dispose())
  const sorted = by => ({ ...probe(), sort: { by } })
  const source = definition(1, sorted('depth'), { other: sorted('distance') })
  const renderer = createRenderer(assets, [compileEffect(source, assets.resources)], { mode: 'cpu' })
  t.after(() => renderer.dispose())
  return renderer
}

function watchTables(t) {
  const tables = [],
    dispose = T.DataTexture.prototype.dispose
  t.mock.method(T.DataTexture.prototype, 'dispose', function () {
    if (this.name.endsWith(' binding keys') || this.name === 'VFX | lifetime keys') tables.push(this)
    dispose.call(this)
  })
  return tables
}

test('particle teardown visits all groups, sorters and key textures after reentrant listener failures', t => {
  const renderer = build(t),
    tables = watchTables(t)
  const { groups, root } = renderer.particles
  const [a, b] = [...groups.values()]
  const sorted = [a, b].map(g => t.mock.method(g.sorting, 'dispose'))
  const removed = Error('removed'),
    geometry = Error('geometry'),
    material = Error('material')
  const mesh = a.batch.mesh
  mesh.addEventListener('removed', () => {
    a.batch.dispose()
    renderer.dispose()
    throw removed
  })
  mesh.geometry.addEventListener('dispose', () => {
    throw geometry
  })
  mesh.material.addEventListener('dispose', () => {
    throw material
  })
  let released = 0
  b.batch.mesh.material.addEventListener('dispose', () => released++)
  assert.throws(
    () => renderer.dispose(),
    error => {
      assert.deepEqual(causes(error), [removed, geometry, material])
      return true
    },
  )
  renderer.dispose()
  a.batch.dispose()
  assert.equal(groups.size, 0)
  assert.equal(root.children.length, 0)
  assert.equal(released, 1)
  assert.deepEqual(
    sorted.map(s => s.mock.callCount()),
    [1, 1],
  )
  assert.equal(tables.length, 3)
  assert.equal(new Set(tables).size, 3)
})

test('a rejected material factory preserves its error alongside failed rollback and releases both atlases', t => {
  const tables = watchTables(t),
    source = program()
  const failed = Error('factory'),
    cleanup = Error('cleanup')
  let calls = 0
  assert.throws(
    () =>
      build(t, {
        ...source,
        create(ctx) {
          if (++calls === 2) throw failed
          const mat = source.create(ctx)
          mat.addEventListener('dispose', () => {
            throw cleanup
          })
          return mat
        },
      }),
    error => {
      assert.deepEqual(causes(error), [failed, cleanup])
      return true
    },
  )
  assert.equal(tables.length, 3)
  assert.equal(new Set(tables).size, 3)
})

test('a factory retiring its renderer during growth cannot resurrect a particle batch', t => {
  const source = program(),
    released = []
  let calls = 0
  const renderer = build(t, {
    ...source,
    create(ctx) {
      const id = ++calls,
        mat = source.create(ctx)
      mat.addEventListener('dispose', () => released.push(id))
      if (id === 3) renderer.dispose()
      return mat
    },
  })
  const { batch } = renderer.particles.groups.values().next().value
  assert.throws(() => batch.resize(batch.capacity + 1), /disposed during allocation/)
  assert.throws(() => batch.resize(batch.capacity + 1), /disposed/)
  assert.deepEqual(released, [1, 2, 3])
})

test('decal disposal releases sibling materials and shared geometry when removal and material callbacks throw', t => {
  const target = passTarget('test')
  t.after(() => target.dispose())
  const layer = decalLayer(target, passInputs(target), () => {})
  const a = layer.create(stamp),
    b = layer.create(stamp)
  const [first, second] = layer.scene.children
  const removed = Error('removed'),
    material = Error('material')
  let released = 0,
    geometry = 0
  first.addEventListener('removed', () => {
    layer.dispose()
    a.dispose()
    b.dispose()
    throw removed
  })
  first.material.addEventListener('dispose', () => {
    throw material
  })
  first.geometry.addEventListener('dispose', () => geometry++)
  second.material.addEventListener('dispose', () => released++)
  assert.throws(
    () => layer.dispose(),
    error => {
      assert.deepEqual(causes(error), [removed, material])
      return true
    },
  )
  layer.dispose()
  b.dispose()
  assert(a.disposed && b.disposed)
  assert.equal(layer.scene.children.length, 0)
  assert.equal(released, 1)
  assert.equal(geometry, 1)
})

test('retirement during decal creation leaves no material or scene child behind', t => {
  const target = passTarget('test')
  t.after(() => target.dispose())
  for (const when of ['factory', 'childadded']) {
    const layer = decalLayer(target, passInputs(target), () => {})
    if (when === 'childadded') layer.scene.addEventListener('childadded', () => layer.dispose())
    let released = 0
    assert.throws(
      () =>
        layer.create({
          ...stamp,
          create(ctx) {
            const mat = stamp.create(ctx)
            mat.addEventListener('dispose', () => released++)
            if (when === 'factory') layer.dispose()
            return mat
          },
        }),
      { pointer: '/passes' },
    )
    assert.throws(() => layer.create(stamp), { pointer: '/passes' })
    assert.equal(layer.scene.children.length, 0)
    assert.equal(released, 1)
  }
})
test('window, light and ribbon retirement visits every owned resource after detach failures', t => {
  const layers = {
    orb: { type: 'mesh' },
    point: { type: 'light', settings: { color: [1, 1, 1], intensity: 2, radius: 1 } },
    blade: { type: 'ribbon', inputs: { from: [0, 0, 0], to: [1, 0, 0], width: 0.1 } },
  }
  const timeline = Object.fromEntries(
    Object.keys(layers).map(layer => [layer, { layer, kind: 'window', duration: 1 }]),
  )
  const assets = createProgramResources([])
  const fx = createRenderer(assets, [compileEffect({ id: 'Retire', layers, timeline }, assets.resources)], {
    maxLights: 2,
  })
  t.after(() => {
    fx.dispose()
    assets.dispose()
  })
  const [mesh, first, second] = fx.windows.root.children
  const [ribbon] = fx.ribbons.root.children
  const watches = [mesh.geometry, mesh.material, first, second, ribbon.geometry, ribbon.material].map(x =>
    t.mock.method(x, 'dispose'),
  )
  const errors = [mesh, first, ribbon].map(node => {
    const error = new Error(node.name)
    node.addEventListener('removed', () => {
      fx.dispose()
      throw error
    })
    return error
  })
  assert.throws(
    () => fx.dispose(),
    e => {
      assert.deepEqual(causes(e), errors)
      return true
    },
  )
  fx.dispose()
  assert.equal(fx.windows.root.children.length, 0)
  assert.equal(fx.ribbons.root.children.length, 0)
  assert.deepEqual(
    watches.map(w => w.mock.callCount()),
    [1, 1, 1, 1, 1, 1],
  )
})

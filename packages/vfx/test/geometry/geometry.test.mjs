import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three/webgpu'
import { createGeometryCache, defineGeometry, resolveGeometry } from '../../src/webgpu/geometry/index.ts'

function track(geometry) {
  let count = 0
  geometry.addEventListener('dispose', () => {
    count++
  })
  return () => count
}

test('native meshes are borrowed and retain conservative caller bounds', () => {
  const native = new T.BoxGeometry(1, 2, 3)
  const released = track(native)
  native.boundingSphere = new T.Sphere(new T.Vector3(), 10)
  const first = resolveGeometry(defineGeometry(native))
  const second = resolveGeometry(native)
  assert.equal(first.geometry, second.geometry)
  assert.equal(first.ownership, 'shared')
  assert.equal(first.dynamic, false)
  assert.equal(first.update({ time: 1 }), native)
  assert.equal(native.boundingSphere.radius, 10)
  assert.equal(native.boundingBox.max.z, 1.5)
  first.dispose()
  second.dispose()
  assert.equal(released(), 0)
  native.dispose()
  assert.equal(released(), 1)
})

test('static definitions share only within a cache and release on their last live handle', () => {
  const cache = createGeometryCache(),
    other = createGeometryCache()
  let calls = 0
  const source = defineGeometry({
    kind: 'factory',
    shared: true,
    create: frame => {
      calls++
      assert.deepEqual(frame, { time: 0, seed: 0, delta: 0 })
      return new T.PlaneGeometry()
    },
  })
  const a = cache.resolve(source, { time: 5, seed: 4 }),
    b = resolveGeometry(source, { time: 9, seed: 7 }, cache)
  const c = other.resolve(source)
  assert.equal(calls, 2)
  assert.equal(a.geometry, b.geometry)
  assert.notEqual(c.geometry, a.geometry)
  assert.equal(a.ownership, 'shared')
  assert.equal(cache.size, 1)
  const released = track(a.geometry)
  a.dispose()
  a.dispose()
  assert.equal(released(), 0)
  assert.throws(() => a.update({ time: 1 }), { pointer: '/geometry' })
  cache.dispose()
  assert(cache.disposed)
  assert.throws(() => cache.resolve(source), { pointer: '/geometry/cache' })
  assert.equal(b.update({ time: 3 }), b.geometry)
  b.dispose()
  assert.equal(released(), 1)
  assert.equal(cache.size, 0)
  c.dispose()
  other.dispose()
})

test('factory updates publish custom attributes, indices, bounds and topology changes', () => {
  const source = defineGeometry({
    kind: 'factory',
    create: () => {
      const g = new T.PlaneGeometry()
      g.setAttribute('heat', new T.Float32BufferAttribute([0, 0, 0, 0], 1))
      return g
    },
    update: (g, { time }) => {
      if (time > 1) return new T.BoxGeometry()
      g.attributes.position.setZ(0, time)
      g.attributes.heat.setX(0, time)
      g.index.setX(0, 1)
    },
  })
  const handle = resolveGeometry(source)
  const original = handle.geometry,
    released = track(original)
  const updated = handle.update({ time: 1 })
  assert.equal(original, updated)
  assert.equal(updated.boundingBox.max.z, 1)
  assert.equal(updated.attributes.position.version, 1)
  assert.equal(updated.attributes.heat.version, 1)
  assert.equal(updated.index.version, 1)
  const box = handle.update({ time: 2 })
  assert(box instanceof T.BoxGeometry)
  assert.equal(released(), 1)
  assert.equal(box.boundingBox.max.z, 0.5)
  handle.dispose()
})

test('failed factory results release fresh storage without retiring the valid mesh', () => {
  const invalid = new T.BufferGeometry()
  const discarded = track(invalid)
  const handle = resolveGeometry({
    kind: 'factory',
    create: () => new T.PlaneGeometry(),
    update: () => invalid,
  })
  const valid = handle.geometry,
    released = track(valid)
  assert.throws(() => handle.update({ time: 1 }), { pointer: '/geometry/attributes/position' })
  assert.equal(discarded(), 1)
  assert.equal(handle.geometry, valid)
  assert.equal(released(), 0)
  handle.dispose()
  assert.equal(released(), 1)
  const cache = createGeometryCache()
  const wrong = new T.PlaneGeometry()
  wrong.index.setX(0, 300)
  const freed = track(wrong)
  assert.throws(() => cache.resolve({ kind: 'factory', create: () => wrong, shared: true }), {
    pointer: '/geometry/index',
  })
  assert.equal(cache.size, 0)
  assert.equal(freed(), 1)
})

test('invalid factories, callbacks and frame metadata fail before dispatch', () => {
  for (const [value, pointer] of [
    [{ kind: 'grid' }, '/geometry/kind'],
    [{ kind: 'factory', create: () => new T.PlaneGeometry(), update: 3 }, '/geometry/update'],
    [{ kind: 'factory' }, '/geometry/create'],
    [
      { kind: 'factory', create: () => new T.BoxGeometry(), shared: true, update: () => {} },
      '/geometry/shared',
    ],
  ])
    assert.throws(() => defineGeometry(value), { pointer })
  let calls = 0
  const source = {
    kind: 'factory',
    create: () => {
      calls++
      return new T.PlaneGeometry()
    },
  }
  assert.throws(() => resolveGeometry(source, { time: NaN }), { pointer: '/geometry/time' })
  assert.throws(() => resolveGeometry(source, { time: 0, delta: -1 }), { pointer: '/geometry/delta' })
  assert.throws(() => resolveGeometry(source, { time: 0, seed: -1 }), { pointer: '/geometry/seed' })
  assert.equal(calls, 0)
})

test('recursive and interrupted creation cannot leave an inaccessible cache entry', () => {
  const cache = createGeometryCache()
  const recursive = defineGeometry({
    kind: 'factory',
    shared: true,
    create: () => cache.resolve(recursive).geometry,
  })
  assert.throws(() => cache.resolve(recursive), { pointer: '/geometry/cache' })
  const mesh = new T.PlaneGeometry()
  const released = track(mesh)
  assert.throws(
    () =>
      cache.resolve({
        kind: 'factory',
        shared: true,
        create: () => {
          cache.dispose()
          return mesh
        },
      }),
    { pointer: '/geometry/cache' },
  )
  assert.equal(released(), 1)
  assert.equal(cache.size, 0)
})

test('manual dynamic uploads leave constant buffers unchanged and validate replacements', () => {
  const handle = resolveGeometry({
    kind: 'factory',
    updateMode: 'manual',
    create: () => new T.PlaneGeometry(),
    update(g, { time }) {
      if (time === 3) return new T.BufferGeometry()
      if (time === 2) return new T.SphereGeometry()
      const pos = g.getAttribute('position')
      pos.setZ(0, time)
      pos.addUpdateRange(2, 1)
      pos.needsUpdate = true
      g.computeBoundingBox()
      g.computeBoundingSphere()
    },
  })
  const a = handle.update({ time: 1 })
  assert.equal(a.index.version, 0)
  assert.equal(a.attributes.position.version, 1)
  assert.equal(a.attributes.uv.version, 0)
  assert.equal(a.boundingBox.max.z, 1)
  const b = handle.update({ time: 2 })
  assert.notEqual(a, b)
  assert.throws(() => handle.update({ time: 3 }), { pointer: '/geometry/attributes/position' })
  assert.equal(handle.geometry, b)
  handle.dispose()
  assert.throws(() =>
    defineGeometry({ kind: 'factory', updateMode: 'manual', create: () => new T.BoxGeometry() }),
  )
})

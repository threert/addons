import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { loadResourceSubset, loadResources } from '../../src/webgpu/assets.ts'

const library = JSON.parse(
  readFileSync(new URL('../fixtures/samples/charge/assets/library.json', import.meta.url), 'utf8'),
)
const look = { ...library.materials.M_FX_Qigong_Shell, textures: { main: 'T_FX_FlowLines.png' } }
delete look.distort
delete look.vertex
const main = look.textures.main
const unused = Object.keys(library.textures).find(name => name !== main)
const one = 'https://example.test/one/index.json',
  two = 'https://example.test/two/index.json'
const png = 'https://example.test/two/' + main,
  bin = 'https://example.test/one/box.bin'
const mesh = { file: 'box.bin', indexCount: 3, vertexCount: 3 }
const first = {
  materials: { [look.id]: look, Unused: { ...look, id: 'Unused', textures: { main: unused } } },
  textures: {},
  meshes: { Box: mesh, Other: { ...mesh, file: 'other.bin' } },
}
const second = {
  materials: {},
  textures: { [main]: library.textures[main], [unused]: library.textures[unused] },
  meshes: {},
}
function selection() {
  return { materials: new Set([look.id]), meshes: new Set(['Box']), textures: new Set(), catalog: new Set() }
}
function routes(t) {
  const requests = []
  const bodies = new Map([
    [one, first],
    [two, second],
  ])
  const data = new ArrayBuffer(3 * 32 + 3 * 2)
  new Uint16Array(data, 96).set([0, 1, 2])
  new Float32Array(data, 0, 24).set([0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 0, 1])
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url)
    if (bodies.has(url)) return Response.json(bodies.get(url))
    if (url === bin) return new Response(data)
    if (url === png) return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))
    throw Error('Unexpected request ' + url)
  })
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap')
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'createImageBitmap', previous)
    else delete globalThis.createImageBitmap
  })
  return { requests, bodies }
}

test('split resource catalogs are projected before PNG and vertex fetches and owned exactly once', async t => {
  const { requests } = routes(t)
  let closed = 0,
    released = 0
  globalThis.createImageBitmap = async () => ({
    close() {
      closed++
    },
  })
  const pick = selection()
  const loaded = await loadResourceSubset([one, two], undefined, pick)
  try {
    assert.deepEqual([...pick.catalog], [look.id, 'Unused'])
    assert.deepEqual(requests.sort(), [one, two, bin, png].sort())
    assert.deepEqual([...loaded.programs.keys()], [look.id])
    assert.deepEqual([...loaded.textures.keys()], [main])
    assert.deepEqual([...loaded.meshes.keys()], ['Box'])
    assert.equal(loaded.meshes.get('Box').index.count, 3)
    for (const resource of [loaded.quad, ...loaded.meshes.values(), ...loaded.textures.values()])
      resource.addEventListener('dispose', () => {
        released++
      })
  } finally {
    loaded.dispose()
  }
  loaded.dispose()
  assert.equal(closed, 1)
  assert.equal(released, 3)
})

test('cancelled projection still closes a delayed host image decode and preserves the abort reason', async t => {
  routes(t)
  const controller = new AbortController(),
    reason = Error('replaced')
  const decoding = Promise.withResolvers(),
    finish = Promise.withResolvers(),
    closed = Promise.withResolvers()
  globalThis.createImageBitmap = async () => {
    decoding.resolve()
    await finish.promise
    return {
      close() {
        closed.resolve()
      },
    }
  }
  const pending = loadResourceSubset([one, two], controller.signal, selection())
  await decoding.promise
  controller.abort(reason)
  await assert.rejects(pending, e => e === reason)
  finish.resolve()
  await closed.promise
})

test('duplicate resource names fail before fetch even when the duplicate would be pruned', async t => {
  const { requests, bodies } = routes(t)
  bodies.set(two, { ...second, meshes: { Other: mesh } })
  for (const pending of [
    () => loadResourceSubset([one, two], undefined, selection()),
    () => loadResources([one, two]),
  ])
    await assert.rejects(pending(), { pointer: '/sources/1/meshes/Other' })
  assert.deepEqual(requests, [one, two, one, two])
})

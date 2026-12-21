import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import * as T from 'three/webgpu'
import { float, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { librarySchema } from '@threert/authoring'
import { link } from '@threert/authoring/link'
import {
  createCompositionProgram,
  MaterialProgramCache,
  createScreenLayer,
  createScreenMaterial,
} from '@threert/materials/programs'
import { MaterialTextures } from '@threert/materials'

const input = JSON.parse(readFileSync(new URL('Receiver.library.json', import.meta.url), 'utf8'))
const source = id => structuredClone(input.materials[id].source)
const program = id => createCompositionProgram(source(id), { id })
const fail = path => e => e.path === path
const context = () => ({
  uv: vec2(0.5),
  normal: vec3(0, 0, 1),
  position: vec3(0),
  view: vec3(0, 0, 1),
  depth: float(2),
  time: float(0),
  tint: vec4(1),
  inputs: {},
  screenUV: vec2(0.25),
  sceneDepth: float(4),
  sceneColor: () => vec4(0.5),
  sampleSceneDepth: () => float(4),
})

test('authored domains survive full document parsing, wrong offsets retain source paths', () => {
  assert.deepEqual(librarySchema.parse(input), input)
  const broken = structuredClone(input)
  broken.materials.Ripple.source.offset = [0, 0, 1]
  const result = librarySchema.safeParse(broken)
  assert(!result.success)
  const paths = result.error.issues.flatMap(issue =>
    issue.code === 'invalid_union'
      ? issue.errors.flat().map(error => [...issue.path, ...error.path].join('/'))
      : [issue.path.join('/')],
  )
  assert(paths.includes('materials/Ripple/source/offset'))
  assert.throws(
    () => link(broken),
    error => error.pointer === '/materials/Ripple/source/offset',
  )
})

test('projected materials validate scene inputs and release only their own draw and geometry', () => {
  const grade = program('Grade')
  const ctx = context()
  assert.throws(() => createScreenMaterial(grade), fail('/context/sceneColor'))
  assert.throws(
    () => createScreenLayer(grade, { scene: { ...ctx, sampleSceneDepth: undefined } }),
    fail('/context/sampleSceneDepth'),
  )
  assert.throws(
    () => createScreenLayer(grade, { scene: { ...ctx, sampleSceneDepth: () => vec4(1) } }),
    fail('/context/sampleSceneDepth'),
  )
  assert.throws(
    () => createScreenLayer(grade, { scene: { ...ctx, sceneColor: () => vec3(1) } }),
    fail('/context/sceneColor'),
  )
  assert.throws(
    () => createScreenLayer(grade, { scene: { ...ctx, screenUV: vec3(0) } }),
    fail('/options/scene/screenUV'),
  )
  assert.throws(
    () => createScreenMaterial({ spec: { domain: 'screen' }, create() {} }),
    fail('/program/spec/requirements'),
  )
  assert.throws(() => createScreenLayer(grade, { scene: ctx, invalid: 1 }), fail('/options/invalid'))
  assert.throws(() => createScreenLayer(program('Ripple'), { scene: ctx }), fail('/program/spec/domain'))
  assert.throws(() => createScreenLayer({ ...grade, vertex() {} }), fail('/program/vertex'))
  assert.throws(
    () => createScreenMaterial(grade, { scene: ctx, inputs: { gain: vec3(0) } }),
    fail('/inputs/gain'),
  )
  const invalid = new T.MeshBasicNodeMaterial()
  invalid.positionNode = vec3(0)
  let released = 0
  invalid.addEventListener('dispose', () => released++)
  assert.throws(
    () => createScreenLayer({ ...grade, create: () => invalid }, { scene: ctx }),
    fail('/program/create'),
  )
  assert.equal(released, 1)
  let invoked = false
  assert.throws(
    () =>
      createScreenLayer(grade, {
        get scene() {
          invoked = true
          return ctx
        },
      }),
    fail('/options/scene'),
  )
  assert.equal(invoked, false)
  let colors = 0,
    depths = 0
  const scene = {
    tag: 'camera-A',
    sceneColor() {
      assert.equal(this.tag, 'camera-A')
      colors++
      return vec4(1)
    },
    sampleSceneDepth() {
      assert.equal(this.tag, 'camera-A')
      depths++
      return float(4)
    },
  }
  const layer = createScreenLayer(grade, { scene, inputs: { gain: uniform(0.5) } })
  assert.equal(colors, 1)
  assert.equal(depths, 2)
  assert.equal(layer.scene.children.length, 1)
  assert.equal(layer.material.depthWrite, false)
  assert.equal(layer.material.depthFunc, T.AlwaysDepth)
  assert(layer.material.vertexNode)
  let mesh = 0,
    material = 0
  layer.scene.children[0].geometry.addEventListener('dispose', () => mesh++)
  layer.material.addEventListener('dispose', () => material++)
  assert.throws(
    () => createScreenMaterial({ ...grade, create: () => layer.material }, { scene }),
    fail('/program/create'),
  )
  const other = new T.Object3D()
  layer.scene.add(other)
  layer.dispose()
  layer.dispose()
  assert(layer.disposed)
  assert.deepEqual(layer.scene.children, [other])
  assert.deepEqual([mesh, material], [1, 1])
  const next = createScreenLayer(grade, { scene })
  next.material.dispose()
  assert(next.disposed)
  assert.equal(next.scene.children.length, 0)
})

test('a screen graph without scene reads does not touch unrequested external resources', () => {
  const data = source('Grade')
  delete data.nodes
  delete data.parameters
  data.surfaces.image = { color: [0.25, 0.5, 1], opacity: { input: 'time' } }
  const grade = createCompositionProgram(data)
  assert.throws(() => createScreenLayer(grade), fail('/options/time'))
  const scene = {
    get sceneColor() {
      throw Error('Unused color')
    },
    get sceneDepth() {
      throw Error('Unused eye depth')
    },
    get sampleSceneDepth() {
      throw Error('Unused sampler')
    },
  }
  const layer = createScreenLayer(grade, { time: uniform(0.2), scene })
  const mesh = layer.scene.children[0]
  let releases = 0
  mesh.addEventListener('removed', () => {
    throw Error('host listener')
  })
  mesh.geometry.addEventListener('dispose', () => releases++)
  layer.material.addEventListener('dispose', () => releases++)
  assert.throws(() => layer.dispose(), /host listener/)
  assert.equal(releases, 2)
  assert(layer.disposed)
  layer.dispose()
})

test('a failed scene sample releases its texture subscription before a valid draw retries', () => {
  const ripple = source('Ripple')
  ripple.textures = source('Seal').textures
  ripple.nodes.sampler = { sample: 'stamp', uv: { input: 'uv' } }
  ripple.surfaces.filter.color = { node: 'sampler', channels: 'rgb' }
  const image = new T.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1)
  const table = new MaterialTextures({ SealMask: image })
  const p = createCompositionProgram(ripple, { id: 'Ripple' }, table)
  const ctx = context()
  let disposals = 0
  image.addEventListener('dispose', () => disposals++)
  assert.throws(() => p.create({ ...ctx, sceneColor: () => vec3(0) }), fail('/context/sceneColor'))
  assert.equal(table.stats.references, 0)
  assert.throws(() => p.create({ ...ctx, sampleSceneDepth: undefined }), fail('/context/sampleSceneDepth'))
  assert.equal(table.stats.references, 0)
  const m = p.create(ctx)
  assert.equal(table.stats.references, 1)
  m.dispose()
  table.dispose()
  assert.equal(disposals, 0)
  image.dispose()
  assert.equal(disposals, 1)
})

test('center-only depth is valid for direct sceneDepth, and cache keys isolate receiver methods', () => {
  const p = program('DepthGlass')
  const cache = new MaterialProgramCache()
  const ctx = { ...context(), sampleSceneDepth: undefined }
  const x = vec4(0.75),
    y = vec4(0.45)
  let reads = 0
  function sceneColor() {
    reads++
    return this.value
  }
  const a = { ...ctx, sceneColor, value: x },
    b = { ...ctx, sceneColor, value: y }
  const first = cache.acquire(p, a),
    second = cache.acquire(p, a),
    third = cache.acquire(p, b)
  assert.equal(first.material, second.material)
  assert.notEqual(first.material, third.material)
  assert.equal(reads, 2)
  assert.throws(() => cache.acquire(p, { ...ctx, sceneDepth: undefined }), fail('/context/sampleSceneDepth'))
  for (const lease of [first, second, third]) lease.release()
  assert.equal(cache.stats.references, 0)
  cache.dispose()
})

import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three/webgpu'
import { float, normalWorldGeometry, positionWorld, uniform, uv, vec3, vec4 } from 'three/tsl'
import { MaterialTextures, type MaterialContext, type MaterialTextureSlot } from '@threert/materials'
import { MaterialProgramCache, acquireTextures, createMaterialProgram } from '@threert/materials/programs'
import {
  blendStates,
  catalog,
  catalogTextureInputs,
  inspectMaterialProgram,
  resolveInstance,
  INSTANCE_FORMAT,
} from '@threert/materials/catalog'
import { readTextureSlots } from '../src/texture-slots.ts'

const rock = { type: 'RockMaterial@1', inputs: {} }
const options = { textures: { albedoMap: 'surface', maskMap: 'cut' } }
function context(inputs: Record<string, T.Node> = {}): MaterialContext {
  return {
    inputs,
    uv: uv(),
    normal: normalWorldGeometry,
    position: positionWorld,
    view: vec3(0, 0, 1),
    tint: vec4(1),
    depth: float(2),
    time: float(0),
  }
}
function map(space: T.ColorSpace = T.NoColorSpace) {
  const image = new T.DataTexture(new Uint8Array([128, 192, 255, 255]), 1, 1)
  image.colorSpace = space
  image.needsUpdate = true
  return image
}
const images = () => ({ surface: map(T.SRGBColorSpace), cut: map() })
const first: MaterialTextureSlot = {
  resource: 'cut',
  colorSpace: 'none',
  stage: 'fragment',
  type: 'texture2d',
}

test('all catalog colors and the signed field drift are separate from the host tint', () => {
  const animated: Record<string, number> = {}
  for (const { id: type } of catalog) {
    const program = createMaterialProgram({ type, inputs: {} })
    for (const name of program.spec.ports) {
      const port = program.spec.parameters[name]
      animated[port.type] = (animated[port.type] ?? 0) + 1
      if (port.type === 'float') continue
      assert.equal(port.mode, 'absolute')
      for (const node of [float(0), vec4(1)]) {
        assert.throws(() => program.create(context({ [name]: node })), {
          code: 'INVALID_NODE',
          path: '/inputs/' + name,
        })
      }
      const rgb = uniform(new T.Vector3(...(port.default as number[])))
      const m = program.create(context({ [name]: rgb }))
      if (type === 'CrystalMaterial@1') assert((m as T.MeshPhysicalNodeMaterial).attenuationColorNode?.isNode)
      const { colorNode, version } = m
      rgb.value.set(0.17, 0.82, 0.45)
      assert.equal(m.colorNode, colorNode)
      assert.equal(m.version, version)
      m.dispose()
    }
  }
  assert.deepEqual(animated, { float: 26, color: 7, vec3: 1 })
  const instance = {
    format: INSTANCE_FORMAT,
    base: rock,
    layers: [{ id: 'cool', inputs: { tint: [0.1, 0.4, 0.9] } }],
    source: { asset: 'original', parameters: {}, textures: { maskMap: 'inert' } },
  }
  const { spec, origins } = inspectMaterialProgram(instance)
  assert.equal(origins.tint, 'cool')
  assert.deepEqual(spec.parameters.tint.default, resolveInstance(instance).preset.inputs.tint)
  assert.equal(spec.textures, undefined)
})

test('resource IDs are frozen data, separate from variants, input lanes and inert imports', () => {
  const authored = structuredClone(options)
  const { spec } = inspectMaterialProgram(rock, authored)
  authored.textures.albedoMap = 'later'
  const renamed = inspectMaterialProgram(rock, { textures: { maskMap: 'hole', albedoMap: 'other' } }).spec
  assert.equal(spec.textures!.albedoMap.resource, 'surface')
  assert.equal(spec.variant, renamed.variant)
  assert.deepEqual(spec.textures!.maskMap, first)
  for (const [key, declaration] of Object.entries(catalogTextureInputs)) {
    const { type, stage, colorSpace } = declaration
    assert.deepEqual(spec.textures![key], { type, stage, colorSpace, resource: spec.textures![key].resource })
  }
  assert(Object.isFrozen(spec.textures) && Object.isFrozen(spec.textures!.maskMap))
  assert.deepEqual(spec.ports, inspectMaterialProgram(rock).spec.ports)
  assert.deepEqual(spec.requirements.attributes, ['position', 'normal', 'uv'])
  assert.equal(spec.render.coverage, 'cutout')
  const blended = inspectMaterialProgram(rock, { ...options, render: { blend: blendStates.straight } }).spec
  assert.equal(blended.render.coverage, 'alpha')
  assert.notEqual(spec.variant, blended.variant)
  const plain = { textures: { albedoMap: 'stone' } }
  assert.equal(
    inspectMaterialProgram(rock, plain).spec.variant,
    inspectMaterialProgram(rock, { ...plain, render: { blend: blendStates.straight } }).spec.variant,
  )
  assert.throws(() => inspectMaterialProgram(rock, { ...options, attributes: ['position', 'normal'] }), {
    code: 'MISSING_ATTRIBUTE',
    path: '/geometry/attributes',
  })
  for (const [textures, path] of [
    [{}, ''],
    [{ 'bad~/key': 'map' }, '/bad~0~1key'],
    [{ maskMap: 'bad/id' }, '/maskMap'],
    [{ maskMap: 'constructor' }, '/maskMap'],
    [{ albedoMap: { param: 'paint' } }, '/albedoMap'],
    [{ maskMap: 'same', albedoMap: 'same' }, '/albedoMap'],
  ] as const) {
    assert.throws(() => inspectMaterialProgram(rock, { textures } as never), {
      path: '/options/textures' + path,
    })
  }
  const resources = new MaterialTextures(images())
  const program = createMaterialProgram(rock, options, resources)
  assert.throws(() => program.create(context({ maskMap: float(0) })), {
    code: 'UNKNOWN_PARAMETER',
    path: '/inputs/maskMap',
  })
  assert.equal(resources.stats.references, 0)
  resources.dispose()
})

test('invalid declarations, missing images, and failed graph construction leave no partial lease', () => {
  const data = images()
  const resources = new MaterialTextures({ surface: data.surface })
  assert.throws(() => createMaterialProgram(rock, options), {
    code: 'MISSING_TEXTURES',
    path: '/textures/albedoMap/resource',
  })
  assert.throws(() => createMaterialProgram(rock, options, resources), {
    code: 'MISSING_TEXTURE',
    path: '/textures/maskMap/resource',
  })
  assert.throws(() => acquireTextures({ a: { ...first, resource: 'surface' } }, resources), {
    code: 'INVALID_TEXTURE_SPACE',
    path: '/textures/a/colorSpace',
  })
  assert.throws(() => readTextureSlots({ a: first, b: { ...first, colorSpace: 'srgb' } }), {
    path: '/textures/b/colorSpace',
  })
  assert.throws(() => readTextureSlots({ a: { ...first, ['bad/~']: 1 } }), { path: '/textures/a/bad~1~0' })
  resources.set('cut', data.cut)
  const program = createMaterialProgram(rock, options, resources)
  const ctx = context()
  let reads = 0
  assert.throws(
    () =>
      program.create({
        ...ctx,
        get uv() {
          if (++reads > 1) throw Error('Host lost UV source')
          return ctx.uv
        },
      }),
    /Host lost UV source/,
  )
  assert.equal(resources.stats.references, 0)
  const m = program.create(ctx)
  assert.equal(resources.stats.references, 1)
  assert(m.maskNode && m.maskNode === m.maskShadowNode)
  m.dispose()
  m.dispose()
  assert.equal(resources.stats.references, 0)
  resources.dispose()
})

test('invalid resources fail before any draw or image mutation, without invoking getters', () => {
  const resources = new MaterialTextures()
  let reads = 0
  const getter = {
    get cut() {
      reads++
      return map()
    },
  }
  assert.throws(() => resources.setMany(getter), { path: '/resources/cut' })
  assert.equal(reads, 0)
  const bad = [
    new T.CubeTexture(),
    new T.Data3DTexture(),
    new T.DataArrayTexture(),
    new T.DepthTexture(1, 1),
    new T.DataTexture(null, 1, 1, T.RGBAIntegerFormat, T.UnsignedIntType),
  ]
  for (const invalid of bad) {
    assert.throws(() => resources.set('cut', invalid), { code: 'INVALID_TEXTURE', path: '/resources/cut' })
    invalid.dispose()
  }
  const impostor = {
    isTexture: true,
    format: T.RGBAFormat,
    type: T.UnsignedByteType,
    colorSpace: T.NoColorSpace,
  }
  assert.throws(() => resources.set('cut', impostor as T.Texture), {
    code: 'INVALID_TEXTURE',
    path: '/resources/cut',
  })
  const invalidFormat = map()
  invalidFormat.internalFormat = 'RGBA8UI'
  assert.throws(() => resources.set('cut', invalidFormat), { path: '/resources/cut/internalFormat' })
  invalidFormat.dispose()
  assert.throws(() => resources.set('bad/~', map()), { path: '/resources/bad~1~0' })
  assert.equal(resources.stats.resources, 0)
  const initial = map()
  const other = map()
  resources.set('cut', initial)
  const lease = resources.acquire({ a: first, b: first })
  const a = lease.sample('a', uv()) as T.TextureNode
  const b = lease.sample('b', uv()) as T.TextureNode
  assert.equal(a.value, initial)
  assert.notEqual(a.referenceNode, b.referenceNode)
  assert(!a.mergeable && !b.mergeable)
  assert.throws(() => lease.sample('x', uv()), { path: '/textures/x' })
  assert.throws(() => lease.sample('a', float(0) as never), { path: '/textures/a/uv' })
  assert.throws(() => resources.setMany({ cut: other, extra: new T.CubeTexture() }), {
    path: '/resources/extra',
  })
  assert.equal(a.value, initial)
  resources.set('cut', other)
  assert.equal(a.value, other)
  assert.equal(b.value, other)
  const m = new T.MeshBasicNodeMaterial()
  lease.attach(m)
  assert.throws(() => lease.attach(m), { code: 'INVALID_TEXTURE_OWNER' })
  m.dispose()
  assert.equal(lease.released, true)
  resources.set('cut', initial)
  assert.equal(a.value, other)
  assert.throws(() => lease.sample('a', uv()), { code: 'TEXTURES_RELEASED' })
  lease.release()
  resources.dispose()
})

test('cache shares equivalent scopes, isolates resource IDs, handles stale and closed draws', () => {
  const data = images()
  const extra = map(T.SRGBColorSpace)
  let disposals = 0
  for (const image of [...Object.values(data), extra])
    image.addEventListener('dispose', () => {
      disposals++
    })
  const a = new MaterialTextures({ ...data, extra })
  const b = new MaterialTextures(data)
  const cache = new MaterialProgramCache()
  const ctx = context()
  const program = createMaterialProgram(rock, options, a)
  const main = cache.acquire(program, ctx)
  const alias = cache.acquire(
    createMaterialProgram(rock, { textures: { maskMap: 'cut', albedoMap: 'surface' } }, a),
    ctx,
  )
  const different = cache.acquire(
    createMaterialProgram(rock, { textures: { maskMap: 'cut', albedoMap: 'extra' } }, a),
    ctx,
  )
  const independent = cache.acquire(createMaterialProgram(rock, options, b), ctx)
  assert.equal(main.material, alias.material)
  assert.notEqual(main.material, different.material)
  assert.notEqual(main.material, independent.material)
  assert.equal(a.stats.references, 2)
  assert.equal(b.stats.references, 1)
  main.material.dispose()
  assert.equal(a.stats.references, 1)
  const fresh = cache.acquire(program, ctx)
  assert.notEqual(main.material, fresh.material)
  main.release()
  alias.release()
  different.release()
  a.dispose()
  a.dispose()
  assert.throws(() => cache.acquire(program, ctx), { code: 'TEXTURES_DISPOSED' })
  assert.throws(() => a.set('extra', extra), { code: 'TEXTURES_DISPOSED' })
  assert.equal(a.stats.references, 1)
  fresh.release()
  independent.release()
  assert(!cache.stats.entries && !cache.stats.references && !a.stats.references && !b.stats.references)
  cache.dispose()
  b.dispose()
  assert.equal(disposals, 0)
  for (const image of [...Object.values(data), extra]) image.dispose()
  assert.equal(disposals, 3)
})

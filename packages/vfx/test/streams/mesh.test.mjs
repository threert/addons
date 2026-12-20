import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three/webgpu'
import { varying, vec3 } from 'three/tsl'
import { compileEffect, planEmitter } from '../../src/index.ts'
import { createProgramResources, createRenderer } from '../../src/webgpu/index.ts'
import { effect, geometry, meshOutput, program } from './fixture.ts'

function setup(t) {
  const panel = geometry(),
    calls = []
  const source = program((stage, ctx) => calls.push({ stage, ctx }))
  const assets = createProgramResources([source], new Map([['Panel', panel]]))
  const compiled = compileEffect(effect(), assets.resources)
  t.after(() => {
    assets.dispose()
    panel.dispose()
  })
  return { panel, calls, source, assets, compiled }
}

test('stages receive only requested raw channels and the original mesh stays borrowed', t => {
  const { panel, calls, assets, compiled } = setup(t)
  let disposed = 0
  panel.addEventListener('dispose', () => disposed++)
  const fx = createRenderer(assets, [compiled], { mode: 'cpu' })
  const [{ batch }] = fx.particles.groups.values()
  const mesh = batch.mesh
  const dictionaries = new Set()
  const check = () => {
    const [v, f] = calls.splice(0)
    assert.equal(v.stage, 'vertex')
    assert.equal(f.stage, 'fragment')
    assert.equal(typeof v.ctx.meshPoint, 'function')
    assert.equal(typeof v.ctx.meshDirection, 'function')
    assert.equal(f.ctx.meshPoint, undefined)
    assert.equal(f.ctx.meshDirection, undefined)
    assert.equal(v.ctx.varyings, f.ctx.varyings)
    assert.equal(Object.getPrototypeOf(v.ctx.varyings), null)
    assert(!dictionaries.has(v.ctx.varyings))
    dictionaries.add(v.ctx.varyings)
    assert.deepEqual(Object.keys(v.ctx.streams), ['position', 'color', 'uv', 'uv2', 'tangent'])
    assert.deepEqual(Object.keys(f.ctx.streams), ['color', 'uv', 'uv1', 'tangent', 'weight-mask'])
    for (const { ctx } of [v, f]) {
      assert.notEqual(ctx.streams.color, ctx.tint)
      assert.notEqual(ctx.streams.uv, ctx.uv)
      assert(ctx.inputs.inst.isNode)
    }
    const geom = mesh.geometry
    const uv = geom.getAttribute('uv'),
      color = geom.getAttribute('color')
    assert.equal(uv.itemSize, 4)
    assert.equal(uv.getZ(1), 0.25)
    assert.equal(uv.getW(2), 0.625)
    assert.equal(geom.getAttribute('uv1').getZ(0), 0.125)
    assert.equal(geom.getAttribute('uv2').getW(0), 0.25)
    assert.equal(geom.getAttribute('weight-mask').getX(0), 0.875)
    assert.equal(geom.getAttribute('tangent').getW(3), -1)
    assert.equal(color.getX(0), Math.fround(0.2))
    assert.equal(color.getX(1), Math.fround(0.6))
    assert.equal(color.getW(3), 1)
    assert.equal(color.data.stride, 16)
    for (const k of ['uv1', 'uv2', 'weight-mask', 'tangent'])
      assert.equal(geom.getAttribute(k).data, color.data)
    assert.notEqual(geom.getIndex(), panel.getIndex())
    assert.equal(geom.getIndex().getX(1), 2)
  }
  try {
    check()
    const old = mesh.geometry,
      oldMaterial = mesh.material
    let freed = 0
    for (const obj of [old, oldMaterial]) obj.addEventListener('dispose', () => freed++)
    panel.deleteAttribute('color')
    panel.getIndex().array.fill(0)
    for (const a of Object.values(panel.attributes)) a.array.fill(0)
    batch.resize(batch.capacity + 1)
    check()
    assert.equal(batch.mesh, mesh)
    assert.notEqual(old, mesh.geometry)
    assert.equal(freed, 2)
  } finally {
    fx.dispose()
  }
  assert.equal(disposed, 0)
})

test('custom varyings are per draw and their locations are checked before acquiring a material', t => {
  const panel = geometry(),
    contexts = []
  const source = program()
  const original = source.vertex,
    create = source.create
  let count = 1,
    created = 0
  source.vertex = ctx => {
    assert.deepEqual(Object.keys(ctx.varyings), [])
    contexts.push(ctx.varyings)
    for (let i = 0; i < count; i++) ctx.varyings['basis' + i] = varying(vec3(i + 1))
    if (!count) ctx.varyings['invalid/name'] = vec3(0)
    return original(ctx)
  }
  source.create = ctx => {
    assert.equal(ctx.varyings, contexts.at(-1))
    assert(ctx.varyings.basis0.isVaryingNode)
    created++
    return create(ctx)
  }
  const assets = createProgramResources([source], new Map([['Panel', panel]]))
  const compiled = compileEffect(effect(), assets.resources)
  const setup = () => createRenderer(assets, [compiled], { mode: 'cpu' })
  t.after(() => {
    assets.dispose()
    panel.dispose()
  })
  const a = setup(),
    b = setup()
  t.after(() => {
    a.dispose()
    b.dispose()
  })
  assert.notEqual(contexts[0], contexts[1])
  assert.notEqual(contexts[0].basis0, contexts[1].basis0)
  count = 5
  assert.throws(setup, { pointer: '/materials/DataMesh/varyings', expected: /maxInterStageShaderVariables/ })
  count = 0
  assert.throws(setup, { pointer: '/materials/DataMesh/varyings/invalid~1name', expected: /TSL varying/ })
  assert.equal(created, 2)
})

test('invalid extra data, fourth lanes, strides, and instanced sources fail before any factory runs', t => {
  const { panel, calls, assets, compiled } = setup(t)
  const setupRenderer = () => createRenderer(assets, [compiled])
  const reject = (name, value) => {
    const previous = panel.getAttribute(name)
    if (value) panel.setAttribute(name, value)
    else panel.deleteAttribute(name)
    assert.throws(setupRenderer, {
      pointer: '/layers/unit/settings/output/material',
      expected: new RegExp(name),
    })
    panel.setAttribute(name, previous)
    assert.equal(calls.length, 0)
  }
  for (const key of ['color', 'uv', 'uv1', 'uv2', 'tangent', 'weight-mask']) reject(key)
  reject('color', new T.Float32BufferAttribute(new Float32Array(12), 3))
  reject('tangent', new T.Float32BufferAttribute(new Float32Array(12), 4))
  reject('uv2', new T.InstancedBufferAttribute(new Float32Array(16), 4))
  reject(
    'uv1',
    new T.InterleavedBufferAttribute(new T.InstancedInterleavedBuffer(new Float32Array(16), 4), 3, 0),
  )
  reject('uv1', new T.InterleavedBufferAttribute(new T.InterleavedBuffer(new Float32Array(16), 4), 3, 2))
  const invalid = new T.Float32BufferAttribute(new Float32Array(16), 4)
  invalid.setW(3, NaN)
  for (const key of ['color', 'tangent', 'uv', 'uv2']) reject(key, invalid)
  reject('weight-mask', new T.BufferAttribute(new Float64Array([0, 1, 1e100, 2]), 1))
  reject('weight-mask', new T.BufferAttribute(new Float64Array([0, 1, 1, 2]), 1, true))
  const fx = setupRenderer()
  assert.equal(calls.length, 2)
  fx.dispose()
})

test('the limiting vertex path never silently drops a stream or an instance lane', t => {
  const { assets, source, calls, compiled } = setup(t)
  const opts = { capacity: 1, vertices: 4, material: source.spec }
  const profile = compiled.layers.unit.settings
  const caps = { maxVertexAttributes: 15, maxVertexBuffers: 6 }
  assert.equal(planEmitter(profile, { ...opts, capabilities: caps }).path, 'vertex')
  assert.throws(
    () => planEmitter(profile, { ...opts, capabilities: { maxVertexAttributes: 14 } }),
    /vertex or buffer limits/,
  )
  const renderer = { backend: { device: { limits: caps } } }
  assert.throws(() => createRenderer(assets, [compiled], { mode: 'cpu', renderer }), {
    pointer: '/layers/unit/settings/output/material',
    expected: /maxVertexAttributes.*maxVertexBuffers/,
  })
  assert.equal(calls.length, 0)
  const renderer2 = { backend: { device: { limits: { maxInterStageShaderVariables: 11 } } } }
  assert.throws(() => createRenderer(assets, [compiled], { mode: 'vertex', renderer: renderer2 }), {
    pointer: '/layers/unit/settings/output/material',
    expected: /maxInterStageShaderVariables/,
  })
  assert.equal(calls.length, 0)
  const changed = effect(1, meshOutput())
  changed.layers.unit.settings.outputs = { detail: meshOutput() }
  const bad = compileEffect(changed, assets.resources)
  const other = geometry()
  other.deleteAttribute('tangent')
  const meshes = new Map([['Panel', other]])
  try {
    assert.throws(() => createRenderer({ ...assets, meshes }, [bad]), /tangent/)
    assert.equal(calls.length, 0)
  } finally {
    other.dispose()
  }
})

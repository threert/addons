import { Group } from 'three/webgpu'
import assert from 'node:assert/strict'
import test from 'node:test'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { VfxRuntime } from '@threert/vfx/webgpu'
import { VfxDiagnostics } from '@threert/vfx/webgpu/runtime'
import { hostPlan } from '../../src/execution/host.ts'
import { spec } from '../spec.ts'
import { chain, radial } from '../lifecycle/effect.ts'
import { camera, layered, resources } from '../sorting/fixture.ts'
import { caps } from '../audit-render/probe.mjs'

test('device-triggered listeners reject an unfulfillable host limit before any play is acquired', t => {
  const child = chain()
  const base = {
    materials: new Map([['frost', spec('frost', ['power', 'bias', 'gain'])]]),
    meshes: new Set(),
    effects: new Map([[child.id, child]]),
  }
  const parent = compileEffect({ id: 'Pair', parts: { sub: { effect: child.id } } }, base)
  const program = parent.parts.sub.program
  const flat = compileEffect(radial(), base)
  const plans = new Map([program, flat].map(p => [p, hostPlan(p, new Set(Object.keys(p.layers)), new Set())]))
  const gpu = new VfxPlayer({ execution: { plans, frames: new WeakMap() } }),
    cpu = new VfxPlayer()
  t.after(() => {
    gpu.dispose()
    cpu.dispose()
  })
  for (const root of [program, parent]) {
    assert.throws(
      () => gpu.play(root, { maxSubEmissions: 0 }),
      e => e.pointer === '/maxSubEmissions' && e.message.includes('Chain/rocket'),
    )
    assert.equal(gpu.activeCount, 0)
  }
  const reference = cpu.play(program, { maxSubEmissions: 0 })
  cpu.update(0.2)
  assert.equal(reference.subEmissions.dropped, 4)
  assert.equal(gpu.play(flat, { maxSubEmissions: 0 }).subEmissions.capacity, 0)
  assert.doesNotThrow(() => gpu.play(parent))
  assert.throws(() => cpu.play(program, { maxSubEmissions: null }), { pointer: '/maxSubEmissions' })
})
async function ready(t) {
  const assets = resources(),
    eye = camera()
  const device = {
    limits: caps,
    pushErrorScope() {},
    async popErrorScope() {
      return null
    },
    queue: { async onSubmittedWorkDone() {} },
  }
  const renderer = {
    initialized: true,
    backend: { device, isWebGPUBackend: true },
    getRenderTarget: () => null,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    setRenderTarget() {},
    async compileAsync() {},
  }
  const diagnostics = new VfxDiagnostics()
  const fx = new VfxRuntime(renderer, { mode: 'cpu', diagnostics })
  t.after(async () => {
    await fx.dispose()
    assets.dispose()
  })
  await fx.replace([layered({ by: 'depth' })], { camera: eye, assets })
  return { fx, diagnostics, assets, eye }
}

test('a runtime borrows its preparation camera and rejects an invalid override before advancing', async t => {
  const { fx, diagnostics, eye } = await ready(t)
  const bad = camera()
  bad.scale.set(0, 1, 1)
  const handle = fx.play('SortTest')
  const stats = fx.update(0.25)
  assert.equal(stats.sorting.cpu, 3)
  assert.equal(handle.frame.time, 0.25)
  assert.throws(() => fx.update(0.1, { sortCamera: bad }), { pointer: '/frame/sortCamera' })
  assert.throws(() => fx.update(-0.1), { pointer: '/deltaSeconds' })
  assert.equal(fx.time, 0.25)
  assert.equal(handle.frame.time, 0.25)
  assert.deepEqual(
    diagnostics.report().failures.map(f => f.phase),
    ['draw', 'update'],
  )
  eye.scale.set(0, 0, 0)
  assert.throws(() => fx.update(0.125), { pointer: '/frame/sortCamera' })
  assert.equal(fx.time, 0.25)
  fx.update(0.125, { views: [camera()] })
  assert.equal(fx.time, 0.375)
  assert.equal(handle.frame.time, 0.375)
})
test('teardown detaches groups and releases siblings even if host callbacks throw', async t => {
  const { fx, assets, diagnostics } = await ready(t)
  const scene = new Group()
  scene.add(fx.root)
  const handle = fx.play('SortTest'),
    graphics = fx.graphics
  const { mesh } = graphics.particles.groups.values().next().value.batch
  const rootError = Error('runtime detached'),
    passError = Error('pass detached')
  let disposed = 0
  fx.root.addEventListener('removed', () => {
    throw rootError
  })
  graphics.particles.root.addEventListener('removed', () => {
    throw passError
  })
  mesh.material.addEventListener('dispose', () => disposed++)
  await assert.rejects(fx.dispose(), error => {
    assert(error instanceof AggregateError)
    assert.deepEqual(error.errors, [rootError, passError])
    return true
  })
  await fx.dispose()
  assert.equal(disposed, 1)
  assert.equal(handle.state, 'disposed')
  assert.equal(graphics.root.children.length, 0)
  assert.equal(scene.children.length, 0)
  assert.equal(fx.root.children.length, 0)
  assert(graphics.disposed && fx.disposed && !assets.disposed)
  assert.equal(diagnostics.report().failures[0].phase, 'dispose')
})

test('attachment rollback does not revive a runtime disposed in a childadded callback', async t => {
  const { fx, assets, eye } = await ready(t)
  const before = fx.graphics
  let retirement, staged
  fx.root.addEventListener('childadded', event => {
    staged = event.child
    retirement = fx.dispose()
  })
  await assert.rejects(fx.replace([layered({ by: 'distance' })], { assets, camera: eye }), {
    name: 'AbortError',
  })
  await retirement
  assert(before.disposed && fx.disposed)
  assert.equal(fx.generation, 1)
  assert.equal(fx.graphics, undefined)
  assert.equal(fx.root.children.length, 0)
  assert.equal(staged.children.length, 0)
  assert.equal(staged.parent, null)
})

test('attachment veto preserves the running generation and both setup and cleanup errors', async t => {
  const { fx, assets, eye } = await ready(t)
  const handle = fx.play('SortTest'),
    before = fx.graphics
  const veto = Error('veto'),
    release = Error('release')
  fx.root.addEventListener('childadded', event => {
    event.child.addEventListener('removed', () => {
      throw release
    })
    throw veto
  })
  await assert.rejects(fx.replace([layered({ by: 'distance' })], { assets, camera: eye }), error => {
    assert.deepEqual(error.errors, [veto, release])
    return true
  })
  assert.equal(fx.graphics, before)
  assert.deepEqual(fx.root.children, [before.root])
  assert.equal(fx.generation, 1)
  fx.update(0.25)
  assert.equal(handle.frame.time, 0.25)
})

test('a completed swap reports a retirement error against the previous generation', async t => {
  const { fx, assets, eye, diagnostics } = await ready(t)
  const before = fx.graphics
  fx.play('SortTest')
  before.root.addEventListener('removed', () => {
    throw Error('retirement callback')
  })
  const result = await fx.replace([layered({ by: 'distance' })], { assets, camera: eye })
  assert.equal(result.generation, 2)
  assert.equal(result.stopped, 1)
  assert.equal(result.retirementFailure.message, 'retirement callback')
  assert(before.disposed)
  assert.notEqual(fx.graphics, before)
  assert.equal(fx.root.children.length, 1)
  const [failure] = diagnostics.report().failures
  assert.equal(failure.generation, 1)
  assert.equal(failure.phase, 'dispose')
  fx.play('SortTest')
  assert.equal(fx.update(0.25).sorting.cpu, 3)
})

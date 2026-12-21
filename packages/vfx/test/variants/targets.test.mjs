import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three/webgpu'
import { createProgramResources, VfxRuntime } from '@threert/vfx/webgpu'
import { prewarmRenderer } from '@threert/vfx/webgpu/runtime'
import { definition, program } from '../bindings/fixture.ts'
import { caps } from '../audit-render/probe.mjs'

function harness() {
  const root = new T.Group(),
    hidden = new T.Group()
  hidden.visible = false
  root.add(hidden)
  const fx = {
    root,
    particles: { prewarm: () => ({ groups: 1 }) },
    ribbons: { reserve() {} },
    trails: { reserve() {} },
    quality: { reserve() {} },
  }
  const a = new T.RenderTarget(),
    b = new T.RenderTarget(),
    host = new T.RenderTarget()
  const camera = new T.PerspectiveCamera()
  const assets = { textures: new Map() }
  const entry = [host, 2, 1]
  let binding = entry,
    scopes = 0
  const device = {
    limits: caps,
    pushErrorScope() {
      scopes++
    },
    async popErrorScope() {
      scopes--
      return null
    },
    queue: { async onSubmittedWorkDone() {} },
  }
  const renderer = {
    initialized: true,
    backend: { device, isWebGPUBackend: true },
    initRenderTarget() {},
    getRenderTarget: () => binding[0],
    getActiveCubeFace: () => binding[1],
    getActiveMipmapLevel: () => binding[2],
    setRenderTarget(target, face = 0, level = 0) {
      binding = [target, face, level]
    },
  }
  const calls = []
  const warm = (action, options) => {
    renderer.compileAsync = async () => {
      assert.equal(hidden.visible, true)
      calls.push(binding[0])
      await action?.()
    }
    return prewarmRenderer(fx, assets, renderer, { camera, ...options })
  }
  function restored() {
    assert.equal(hidden.visible, false)
    assert.deepEqual(binding, entry)
    assert.equal(scopes, 0)
  }
  return { warm, restored, calls, a, b, host, renderer, camera, fx, assets }
}

test('prewarm snapshots the actual destinations and preserves render target, face and mip', async () => {
  const { warm, a, b, host, calls, restored } = harness()
  const targets = [a, null, a, b]
  const result = await warm(
    () => {
      targets.length = 0
    },
    { targets },
  )
  assert.deepEqual(calls, [a, null, b])
  assert.equal(result.targets, 3)
  restored()
  await warm()
  assert.equal(calls.at(-1), host)
  restored()
})

test('an invalid destination is rejected before the first resource preparation', async () => {
  const { warm, calls, restored, a } = harness()
  await assert.rejects(warm(null, { targets: [] }), { pointer: '/prewarm/targets' })
  await assert.rejects(warm(null, { targets: [a, false] }), { pointer: '/prewarm/targets/1' })
  assert.equal(calls.length, 0)
  restored()
})

test('abort and compilation failure restore visibility and stop remaining targets', async () => {
  for (const cancel of [true, false]) {
    const { warm, a, b, calls, restored } = harness()
    const controller = new AbortController()
    const cause = Error(cancel ? 'cancel' : 'compile')
    await assert.rejects(
      warm(
        () => {
          if (cancel) controller.abort(cause)
          else throw cause
        },
        { signal: controller.signal, targets: [a, b] },
      ),
      e => e === cause,
    )
    assert.deepEqual(calls, [a])
    restored()
  }
})
test('concurrent libraries serialize prewarm on their shared device and recover from a failed compile', async t => {
  const { renderer, camera, a, b, host, restored } = harness()
  const worlds = [new VfxRuntime(renderer, { mode: 'cpu' }), new VfxRuntime(renderer, { mode: 'cpu' })]
  t.after(async () => {
    await Promise.all(worlds.map(world => world.dispose()))
  })
  const inFlight = Promise.withResolvers(),
    gate = Promise.withResolvers()
  const states = []
  renderer.compileAsync = async () => {
    states.push(renderer.getRenderTarget())
    if (states.length === 1) {
      inFlight.resolve()
      await gate.promise
      throw Error('first load failed')
    }
    assert.equal(renderer.getRenderTarget(), b)
  }
  const replace = (i, target) =>
    worlds[i].replace([definition()], { camera, programs: [program()], targets: [target] })
  const first = assert.rejects(replace(0, a), /first load failed/)
  await inFlight.promise
  const next = replace(1, b)
  await new Promise(resolve => setImmediate(resolve))
  const overlapped = states.length
  gate.resolve()
  await Promise.all([first, next])
  assert.equal(overlapped, 1)
  assert.deepEqual(states, [a, b])
  assert.equal(renderer.getRenderTarget(), host)
  assert.deepEqual(
    worlds.map(w => w.generation),
    [0, 1],
  )
  restored()
})

test('revoked borrowed assets cannot retire a working library during prewarm', async t => {
  const { renderer, camera, a, restored } = harness()
  const world = new VfxRuntime(renderer, { mode: 'cpu' })
  const revoked = createProgramResources([program()])
  t.after(async () => {
    await world.dispose()
    revoked.dispose()
  })
  renderer.compileAsync = async () => {}
  await world.replace([definition()], { camera, programs: [program()] })
  const active = world.play('ProbeLaunch')
  world.update(0.1)
  const root = world.graphics.root
  renderer.compileAsync = async () => {
    revoked.dispose()
  }
  await assert.rejects(world.replace([definition()], { camera, assets: revoked, targets: [a] }), {
    pointer: '/assets',
  })
  assert.equal(world.graphics.root, root)
  assert.equal(world.generation, 1)
  assert.equal(world.activeCount, 1)
  world.update(0.1)
  assert.equal(active.time, 0.2)
  restored()
})

test('changing a caller-owned budget cannot allow a scheduled replacement to compile', async t => {
  const { renderer, camera, restored } = harness()
  const budget = { shaders: 0 }
  const world = new VfxRuntime(renderer, { mode: 'cpu', variantBudget: budget })
  t.after(() => world.dispose())
  let calls = 0
  renderer.compileAsync = async () => {
    calls++
  }
  const pending = world.replace([definition()], { camera, programs: [program()] })
  budget.shaders = 10
  await assert.rejects(pending, { pointer: '/variantBudget/shaders' })
  assert.equal(world.generation, 0)
  assert.equal(calls, 0)
  restored()
})

test('pipeline validation ignores failures in unrelated host objects', async () => {
  const { warm, renderer, a, b, fx, restored } = harness()
  const material = new T.MeshBasicMaterial(),
    host = new T.Mesh(),
    own = new T.Mesh(),
    pipeline = {}
  fx.root.add(own)
  renderer._objects = {
    _renderObjects: new Set([
      { object: host, pipeline: {}, material },
      { object: own, pipeline, material },
    ]),
  }
  renderer.backend.get = key => (key === pipeline ? { pipeline: {} } : { error: true })
  await warm(null, { targets: [a] })
  let count = 0
  await assert.rejects(
    warm(
      async () => {
        if (++count === 2) renderer.backend.get = () => ({ error: true })
      },
      { targets: [a, b] },
    ),
    { pointer: '/prewarm/targets/1' },
  )
  restored()
})

test('prewarm snapshots shader budgets and scopes measured draws to the active attachment set', async t => {
  const { warm, renderer, a, b, host, calls, fx, restored } = harness()
  const own = new T.Mesh()
  fx.root.add(own)
  t.after(() => {
    own.geometry.dispose()
    own.material.dispose()
  })
  const vertexProgram = { stage: 'vertex', code: '@vertex fn main(){}' }
  const fragmentProgram = { stage: 'fragment', code: '@fragment fn main(){}' }
  const draw = target => ({
    object: own,
    material: own.material,
    context: { textures: target.textures },
    pipeline: { vertexProgram, fragmentProgram },
  })
  Object.assign(renderer, {
    isWebGPURenderer: true,
    getOutputRenderTarget: () => null,
    _objects: { _renderObjects: new Set([draw(a), draw(b)]) },
  })
  renderer.backend.get = pipeline => ({ pipeline })
  const targets = [a, b],
    shaderBudget = { pipelines: 1 }
  const pending = warm(null, { targets: [...targets, host], shaderBudget })
  shaderBudget.pipelines = 2
  await assert.rejects(pending, { pointer: '/shaderBudget/pipelines' })
  assert.deepEqual(calls, targets)
  restored()
  const { shaders } = await warm(null, { targets, shaderBudget })
  assert.equal(shaders.modules, 2)
  assert.equal(shaders.pipelines, 2)
  assert.deepEqual(
    shaders.targets.map(v => v.draws.map(d => d.pipeline)),
    [[0], [1]],
  )
  assert.ok(!Object.isFrozen(a.textures) && !Object.isFrozen(vertexProgram))
  restored()
})

test('a shader budget cannot pass by skipping uncompiled meshes or missing stage metadata', async t => {
  const { warm, renderer, a, fx, restored, calls } = harness()
  const own = new T.Mesh()
  fx.root.add(own)
  t.after(() => {
    own.geometry.dispose()
    own.material.dispose()
  })
  const options = { targets: [a], shaderBudget: { modules: 1 } }
  await assert.rejects(warm(null, { shaderBudget: { modules: -1 } }), { pointer: '/shaderBudget/modules' })
  assert.equal(calls.length, 0)
  await assert.rejects(warm(null, options), { pointer: '/shaderBudget' })
  restored()
  const cache = new Set()
  Object.assign(renderer, {
    isWebGPURenderer: true,
    getOutputRenderTarget: () => null,
    _objects: { _renderObjects: cache },
  })
  renderer.backend.get = pipeline => ({ pipeline })
  await assert.rejects(warm(null, options), { pointer: '/prewarm/targets/0' })
  const report = await warm(null, { targets: [a] })
  assert.equal(report.shaders.targets[0].uncompiled, 1)
  cache.add({ object: own, material: own.material, context: { textures: a.textures }, pipeline: {} })
  await assert.rejects(warm(null, options), { pointer: '/prewarm/targets/0' })
  restored()
})
test('prewarm follows each target depth and stencil flags without leaking them into the next render', async () => {
  const { warm, restored, a, b, renderer } = harness()
  renderer.depth = true
  renderer.stencil = false
  a.depthBuffer = false
  b.stencilBuffer = true
  const flags = () => [renderer.depth, renderer.stencil]
  const seen = []
  await warm(() => seen.push(flags()), { targets: [a, null, b] })
  assert.deepEqual(seen, [
    [false, false],
    [true, false],
    [true, true],
  ])
  assert.deepEqual(flags(), [true, false])
  restored()
  await assert.rejects(
    warm(
      async () => {
        await Promise.resolve()
        assert.deepEqual(flags(), [false, false])
        throw new Error('failed after selecting the attachment layout')
      },
      { targets: [a] },
    ),
    /failed after selecting/,
  )
  assert.deepEqual(flags(), [true, false])
  restored()
})

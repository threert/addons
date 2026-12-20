import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three/webgpu'
import { float, screenUV, texture, vec4 } from 'three/tsl'
import { claimMaterial } from '../../src/webgpu/material-view.ts'
import { materialRenderState } from '../../src/material-contract.generated.ts'
import { sceneRoutes, registerTargets, registerSurface } from '../../src/webgpu/passes/scene-routing.ts'
import { passTarget, passInputs } from '../../src/webgpu/passes/surfaces.ts'
import { surfaceMaterial } from '../../src/webgpu/passes/scene-surface.ts'

function setup(t) {
  const owner = {},
    scene = new T.Scene(),
    root = new T.Group()
  const capture = passTarget('opaque'),
    composite = passTarget('effects')
  registerTargets(owner, capture, composite)
  scene.add(root)
  const routes = sceneRoutes(owner, () => {})
  const geo = new T.PlaneGeometry(1, 1)
  const materials = new Set()
  function add(...rows) {
    for (const mat of rows) materials.add(mat)
    const mesh = new T.Mesh(geo, rows.length === 1 ? rows[0] : rows)
    root.add(mesh)
    return mesh
  }
  const stage = (mesh, mat = mesh.material) => routes.prepare(scene).stages.get(mesh)?.get(mat)
  t.after(() => {
    for (const mat of materials) mat.dispose()
    geo.dispose()
    capture.dispose()
    composite.dispose()
  })
  return { owner, scene, root, add, routes, stage, capture, composite }
}

test('opaque, transmitted, transparent and effect materials are routed per draw even on one mesh', t => {
  const { add, stage, routes, root } = setup(t)
  const clay = new T.MeshBasicMaterial(),
    glass = new T.MeshPhysicalMaterial({ transmission: 0.8 })
  const flow = new T.MeshPhysicalNodeMaterial()
  flow.transmissionNode = float(0.25)
  const mist = new T.MeshBasicNodeMaterial({ transparent: true })
  const fx = claimMaterial(new T.NodeMaterial(), { id: 'Effect', render: materialRenderState() })
  const part = add(clay, glass, flow, mist, fx)
  for (const [model, expected] of [
    [clay, 'opaque'],
    [glass, 'effects'],
    [flow, 'effects'],
    [mist, 'effects'],
    [fx, 'effects'],
  ]) {
    assert.equal(stage(part, model), expected)
  }
  const restore = routes.route(root, 'distortion')
  assert.equal(stage(part, clay), 'distortion')
  const nested = routes.route(part, 'effects')
  assert.equal(stage(part, clay), 'effects')
  nested()
  assert.equal(stage(part, clay), 'distortion')
  restore()
  assert.equal(stage(part, clay), 'opaque')
  assert.equal(part.parent, root)
  assert.throws(() => routes.route(part, 'future'), { pointer: '/route/stage' })
  root.visible = false
  assert.equal(stage(part, clay), undefined)
})

test('material switches, TSL texture nodes, background and explicit routes cannot feed capture into itself', t => {
  const { scene, add, stage, routes, capture, composite } = setup(t)
  const classic = new T.MeshBasicMaterial({ map: capture.texture })
  const mesh = add(classic)
  assert.equal(stage(mesh), 'effects')
  const unroute = routes.route(mesh, 'opaque')
  assert.throws(() => stage(mesh), /opaque snapshot/)
  unroute()
  classic.map = composite.texture
  assert.throws(() => stage(mesh), /writable composite/)
  classic.map = null
  assert.equal(stage(mesh), 'opaque')
  const graph = new T.MeshBasicNodeMaterial()
  graph.fragmentNode = texture(capture.depthTexture, screenUV).r.mul(vec4(1))
  const reader = add(graph)
  assert.equal(stage(reader), 'effects')
  graph.fragmentNode = texture(composite.depthTexture, screenUV)
  assert.throws(() => stage(reader), /writable composite/)
  graph.fragmentNode = null
  scene.background = capture.texture
  assert.throws(() => stage(mesh), /background/)
  scene.background = null
  const foreign = sceneRoutes({}, () => {})
  classic.map = capture.texture
  assert.throws(() => foreign.prepare(scene), /different pipeline/)
})

test('live surface binding owns its material, rejects incompatible domains and stale readers', t => {
  const { owner, add, stage, capture } = setup(t)
  const base = {
    id: 'Receiver',
    family: 'Scene',
    variant: 'base',
    ports: [],
    parameters: {},
    requirements: {
      outputs: ['mesh'],
      attributes: ['position'],
      semantics: ['screenUV'],
      sceneColor: true,
      lighting: 'unlit',
    },
    render: materialRenderState({ depthTest: 'always', depthWrite: false }),
  }
  const factory = {
    spec: base,
    create(c) {
      const mat = new T.MeshBasicNodeMaterial()
      mat.fragmentNode = c.sceneColor(c.screenUV)
      return mat
    },
  }
  const inputs = passInputs(capture)
  const { mat, spec } = surfaceMaterial(factory, {}, inputs)
  let retired = 0
  registerSurface(owner, mat, spec, () => retired++)
  const mesh = add(mat)
  assert.equal(stage(mesh), 'effects')
  mat.dispose()
  assert.equal(retired, 1)
  assert.throws(() => stage(mesh), /disposed scene material/)
  assert.throws(
    () => surfaceMaterial({ ...factory, spec: { ...base, domain: 'screen' } }, {}, inputs),
    /screen/,
  )
  assert.throws(() => surfaceMaterial(factory, { inputs: { unknown: float(1) } }, inputs), /unknown/)
})

test('camera layer gates and LOD changes select the visible child before routing', t => {
  const { scene, routes, root, add } = setup(t)
  const lod = new T.LOD()
  const near = add(new T.MeshBasicMaterial())
  const distant = add(new T.MeshBasicMaterial({ transparent: true }))
  lod.addLevel(near, 0).addLevel(distant, 4)
  root.add(lod)
  const view = new T.PerspectiveCamera()
  view.position.z = 2
  const a = routes.prepare(scene, view)
  assert(a.stages.has(near) && !a.stages.has(distant))
  view.position.z = 6
  const b = routes.prepare(scene, view)
  assert(!b.stages.has(near) && b.stages.has(distant))
  distant.layers.set(2)
  assert.equal(routes.prepare(scene, view).stages.size, 0)
  const cached = new T.BundleGroup()
  root.add(cached)
  assert.throws(() => routes.prepare(scene, view), /render bundle/)
  cached.removeFromParent()
  const undo = routes.route(root, 'distortion')
  routes.dispose()
  undo()
})

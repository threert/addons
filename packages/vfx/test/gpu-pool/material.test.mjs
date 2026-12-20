import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { Group, Mesh, MeshBasicNodeMaterial, PlaneGeometry, Vector4 } from 'three/webgpu'
import { float, modelWorldMatrixInverse, vec3 } from 'three/tsl'
import { materialRenderState } from '../../src/index.ts'

// Stop at the device boundary. Invoke the actual pool material factory on CPU
// nodes so these tests exercise the same graph used by an indirect draw.
const entry = new URL('../../src/webgpu/pool-material.ts?cpu', import.meta.url).href
const hook = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL === entry && name === './pool/index.ts')
      return {
        shortCircuit: true,
        url: 'data:text/javascript,export const createParticlePool=(build,config)=>build(config)',
      }
    return next(name, context)
  },
})
const { createMaterialPool } = await import(entry).finally(() => hook.deregister())

function program() {
  return {
    spec: {
      id: 'Pool',
      family: 'Probe',
      variant: 'world',
      parameters: {},
      ports: [],
      render: materialRenderState(),
      requirements: { outputs: ['sprite'], attributes: ['position'], semantics: ['worldPosition'] },
    },
    create() {
      return new MeshBasicNodeMaterial()
    },
  }
}
async function setup(t, options) {
  const nodes = {
    position: vec3(2, 3, -4),
    tint: vec3(1),
    size: float(1),
    gain: float(1),
    age: float(0),
    lifetime: float(1),
    time: float(0),
    inputs: {},
  }
  function build({ material }) {
    const mesh = new Mesh(new PlaneGeometry(), material(nodes))
    return {
      mesh,
      nodes,
      dispose() {
        mesh.removeFromParent()
        mesh.geometry.dispose()
        mesh.material.dispose()
      },
    }
  }
  const pool = await createMaterialPool(build, { capacity: 1, ...options })
  t.after(() => pool.dispose())
  return pool
}

test('pool billboards and custom world positions survive a moving, nonuniformly scaled parent', async t => {
  const previous = modelWorldMatrixInverse.value.clone()
  t.after(() => modelWorldMatrixInverse.value.copy(previous))
  for (const displaced of [false, true]) {
    const source = program(),
      override = vec3(-3, 2, -1)
    if (displaced) source.vertex = () => override
    const { mesh, nodes } = await setup(t, { program: source })
    const position = mesh.material.positionNode
    assert.equal(position.components, 'xyz')
    const { aNode: inverse, bNode: point, op } = position.node
    assert.equal(op, '*')
    assert.equal(inverse, modelWorldMatrixInverse)
    const [world, w] = point.nodes
    assert.equal(w.value, 1)
    if (displaced) assert.equal(world, override)
    else assert.equal(world.aNode, nodes.position)
    const target = (displaced ? override : nodes.position).value
    const parent = new Group()
    parent.add(mesh)
    parent.scale.set(1.25, 2, 0.75)
    mesh.rotation.set(0.5, 0.2, 0.3)
    for (const angle of [0.1, 1.4]) {
      parent.position.set(1, 2, 3 + angle)
      parent.rotation.set(0.2, angle, -0.5)
      parent.updateMatrixWorld(true)
      inverse.update({ object: mesh })
      // At the quad center the camera-dependent corner offset is zero.
      const local = new Vector4(...target.toArray(), w.value).applyMatrix4(inverse.value)
      const result = local.applyMatrix4(mesh.matrixWorld)
      assert(Math.hypot(result.x - target.x, result.y - target.y, result.z - target.z) < 1e-10)
    }
  }
})

test('pool uniforms keep HDR values up to the declared color limit on live updates', async t => {
  const source = program()
  source.spec.parameters.glow = {
    type: 'color',
    unit: 'linear-srgb',
    default: [2, 2, 2],
    max: 4,
    animatable: true,
    stage: 'vertex',
    mode: 'absolute',
  }
  source.spec.ports = ['glow']
  let glow
  source.vertex = ctx => {
    glow = ctx.inputs.glow
    return ctx.position
  }
  const pool = await setup(t, {
    program: source,
    bindings: { glow: { param: 'power' } },
    params: { power: { type: 'color', space: 'linear-srgb', read: 'live', default: [1.5, 2, 5] } },
  })
  function value(node) {
    if (node.isInputNode) return node.value
    const op = { min: Math.min, max: Math.max }[node.method]
    assert(op)
    return op(value(node.aNode), value(node.bNode))
  }
  assert.deepEqual(glow.nodes.map(value), [1.5, 2, 4])
  pool.setParameter('power', [3.75, 0, 1])
  assert.deepEqual(glow.nodes.map(value), [3.75, 0, 1])
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { DataTexture, MeshBasicNodeMaterial, type Node } from 'three/webgpu'
import { float, vec2, vec3, vec4 } from 'three/tsl'
import {
  defineMaterial,
  MaterialTextures,
  type MaterialContext,
  type MaterialProgram,
  type CustomValues,
} from '@threert/materials'
import { MaterialProgramCache } from '@threert/materials/programs'
import { blendStates } from '@threert/materials/catalog'

function host(inputs: Record<string, Node> = {}): MaterialContext {
  return {
    inputs,
    time: float(1),
    uv: vec2(0),
    normal: vec3(0, 0, 1),
    depth: float(1),
    view: vec3(0, 0, 1),
    position: vec3(0),
    tint: vec4(1),
    varyings: {},
  }
}

test('Shader inputs are inferred per stage, defaults are stable and updates preserve the graph', () => {
  const parameters = {
    lift: { default: 0.5, min: 0, max: 1, stage: 'vertex' },
    tint: { type: 'color', default: [1, 0, 0], stage: 'fragment' },
    rgba: { type: 'vec4', default: [0, 0, 1, 1] },
  } as const
  const initial: CustomValues<typeof parameters> = { lift: 0.2, tint: [0, 0.4, 1] }
  let vertexCalls = 0,
    fragmentCalls = 0
  let time: Node<'float'> | undefined
  const program = defineMaterial({
    id: 'Trail',
    parameters,
    displacement: 1,
    render: { blend: blendStates.straight, side: 'double' },
    vertex(ctx) {
      vertexCalls++
      assert.equal(ctx.space, 'local')
      time = ctx.time
      assert.deepEqual(Object.keys(ctx.inputs), ['lift', 'rgba'])
      const height: Node<'float'> = ctx.inputs.lift
      return ctx.position.add(ctx.normal.mul(height))
    },
    fragment(ctx) {
      fragmentCalls++
      assert.equal(ctx.time, time)
      assert.equal(ctx.space, 'world')
      assert.deepEqual(Object.keys(ctx.inputs), ['rgba', 'tint'])
      const color: Node<'vec3'> = ctx.inputs.tint
      return { color, opacity: ctx.inputs.rgba.a }
    },
  })
  const binding = program.createMeshMaterial({ time: 0.25, inputs: initial })
  const shader = binding.material.colorNode
  assert(binding.material instanceof MeshBasicNodeMaterial)
  assert.equal(binding.material.transparent, true)
  assert.equal(binding.material.depthWrite, false)
  assert.equal(program.spec.parameters.lift.stage, 'vertex')
  assert.equal(program.spec.parameters.rgba.stage, 'both')
  assert.deepEqual(program.spec.requirements.outputs, ['mesh', 'sprite', 'stretched'])
  assert(Object.isFrozen(program.spec.parameters.tint.default))
  assert.deepEqual(JSON.parse(JSON.stringify(program.spec)), program.spec)
  binding.update(1.5, { tint: [0.4, 1, 0], lift: 0.8, rgba: [1, 0, 0, 1] })
  assert.throws(() => binding.update(2, { lift: 0.3, tint: [2, 0, 0] }), { path: '/inputs/tint/0' })
  assert.throws(() => binding.update(NaN), { path: '/time' })
  // @ts-expect-error A shader binding only accepts declared keys.
  assert.throws(() => binding.update(2, { missing: 1 }), { path: '/inputs/missing' })
  // @ts-expect-error Colors require exactly three channels.
  assert.throws(() => binding.update(2, { tint: [1, 0] }), { path: '/inputs/tint' })
  assert.equal((time as unknown as { value: number }).value, 1.5)
  assert.equal(binding.material.colorNode, shader)
  assert.deepEqual([vertexCalls, fragmentCalls], [1, 1])
  binding.dispose()
  binding.dispose()
  assert.throws(() => binding.update(2), /disposed/)
})

test('Effect stages share a normal varying and consume world-space position exactly once', () => {
  const program: MaterialProgram = defineMaterial({
    id: 'Orbit',
    parameters: { height: { type: 'float', default: 0.2 }, axis: { type: 'vec3', default: [0, 0, 1] } },
    vertex: ({ position, normal, space, inputs }) => {
      assert.equal(space, 'world')
      return { position: position.add(normal.mul(inputs.height)), normal: inputs.axis }
    },
    fragment: ({ normal, inputs }) => vec4(normal.mul(inputs.height), 1),
  })
  const ctx = host()
  assert(program.vertex!(ctx).isNode)
  assert(ctx.varyings?.customNormal?.isNode)
  const material = program.create(ctx)
  assert(material.colorNode?.isNode)
  material.dispose()
  assert.throws(() => program.create(host({ height: vec3(0) })), { path: '/inputs/height' })
  assert.throws(() => program.create(host({ ghost: float(0) })), { path: '/inputs/ghost' })
})

test('Texture slots are typed by stage and borrowed for the lifetime of each draw', () => {
  const texture = new DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1)
  const table = new MaterialTextures({ atlas: texture })
  const program = defineMaterial(
    {
      id: 'Field',
      textures: { map: { type: 'texture2d', resource: 'atlas', stage: 'both', colorSpace: 'none' } },
      requirements: { sampling: { vertex: 1, fragment: 1, sceneColor: 0, sceneDepth: 0 } },
      vertex: ({ sample, uv, position }) => position.add(sample('map', uv, float(0)).rgb),
      fragment: ({ sample, uv }) => sample('map', uv),
    },
    table,
  )
  const binding = program.createMeshMaterial()
  assert.equal(table.stats.references, 1)
  binding.dispose()
  assert.equal(table.stats.references, 0)
  const failing = defineMaterial(
    {
      id: 'Failed',
      textures: { map: { type: 'texture2d', resource: 'atlas', stage: 'fragment', colorSpace: 'none' } },
      fragment: () => {
        throw Error('Shader rejected')
      },
    },
    table,
  )
  assert.throws(() => failing.create(host()), /Shader rejected/)
  assert.equal(table.stats.references, 0)
  table.dispose()
  texture.dispose()
})

test('Distinct executable builders keep independent cache entries, even when metadata matches', () => {
  const build = (gain: number) => defineMaterial({ id: 'Glow', fragment: () => vec3(gain) })
  const a = build(1),
    b = build(2)
  const cache = new MaterialProgramCache()
  const ctx = host()
  const first = cache.acquire(a, ctx),
    same = cache.acquire(a, ctx),
    other = cache.acquire(b, ctx)
  assert.equal(first.material, same.material)
  assert.notEqual(first.material, other.material)
  for (const lease of [first, same, other]) lease.release()
  cache.dispose()
})

test('Reject invalid ranges, incompatible host requirements and malformed shader results', () => {
  const base = { id: 'Surface', fragment: () => vec4(1) }
  assert.throws(() => defineMaterial({ ...base, parameters: { value: { default: 5, min: 0, max: 3 } } }), {
    path: '/parameters/value/default',
  })
  assert.throws(() => defineMaterial({ ...base, parameters: { value: { default: 1, stage: 'vertex' } } }), {
    path: '/parameters/value/stage',
  })
  assert.throws(() => defineMaterial({ ...base, displacement: 1 }), { path: '/displacement' })
  assert.throws(() => defineMaterial({ ...base, requirements: { outputs: [] } }), {
    path: '/requirements/outputs',
  })
  assert.throws(() => defineMaterial({ ...base, requirements: { sceneColor: true } }).createMeshMaterial(), {
    path: '/context/sceneColor',
  })
  assert.throws(
    () =>
      defineMaterial({ ...base, fragment: () => float(1) as unknown as Node<'vec4'> }).createMeshMaterial(),
    { path: '/fragment' },
  )
})

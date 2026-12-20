import { indirectBackend } from '../backend.ts'
import * as T from 'three/webgpu'
import {
  cameraWorldMatrix,
  float,
  instanceIndex,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  positionGeometry,
  storage,
  uint,
  uniform,
  uv,
  varying,
  vec4,
  wgslFn,
} from 'three/tsl'
import type { PoolPlan } from './plan.ts'
import type {
  GpuParticleAttribute,
  GpuParticleNodes,
  GpuParticlePool,
  GpuParticlePoolOptions,
} from './types.ts'
import { authored } from '../lifecycle/launch.ts'
import { releaseDrawResources } from '../release.ts'
import { registerPoolMotion, type PoolMotion } from '../passes/particles.ts'

/** Keep the renderer bridge isolated. The backend creates ordinary Three
 * attributes once. Its native buffers are shared with the simulation. */
export function backendOf(renderer: T.WebGPURenderer) {
  const backend = indirectBackend(renderer)
  if (!backend) throw TypeError('The particle pool requires a WebGPU backend with native storage attributes')
  return backend
}

const asUint = wgslFn<T.Node[]>('fn poolUint(v:f32)->u32 {return bitcast<u32>(v);}')
export interface DrawNodes extends GpuParticleNodes {
  readonly flags?: T.Node<'uint'>
  readonly motion?: { position: T.Node<'vec4'>; velocity: T.Node<'vec4'>; raw: T.Node<'vec4'> }
  readonly sweep?: {
    tick: T.Node<'uint'>
    position: T.Node<'vec3'>
    velocity: T.Node<'vec3'>
    start: T.Node<'vec3'>
    speed: T.Node<'vec3'>
    seeds: T.Node<'vec4'>
  }
  readonly axes?: readonly T.Node<'vec4'>[]
  readonly cycle?: T.Node<'vec4'>
}
export interface PoolDraw {
  readonly trail?: PoolMotion['trail']
  readonly mesh: T.Mesh<T.BufferGeometry, T.NodeMaterial>
  readonly nodes: DrawNodes
  readonly index: T.Node<'uint'>
  readonly position: T.Node<'vec3'>
  dispose(): void
}
type ViewNodes = (index: T.Node<'uint'>) => DrawNodes
export const orderedDraws = Symbol('ordered particle draws')
type Factory = NonNullable<GpuParticlePoolOptions['material']> & {
  [orderedDraws]?: (read: ViewNodes) => readonly PoolDraw[]
}
function nodesFor(
  plan: PoolPlan,
  buffer: T.StorageBufferAttribute,
  time: T.Node<'float'>,
  index: T.Node<'uint'>,
): DrawNodes {
  const rows = storage(buffer, 'vec4', buffer.count).toReadOnly()
  const stride = plan.layout.stride / 16
  const first = index.mul(uint(stride))
  const row = (i: number) => rows.element(first.add(uint(i)))
  const [pa, vl, ns, identity, os, tg] = [0, 1, 3, 4, 5, 6].map(row)
  function ports(layout: PoolPlan['layout']['inputs']) {
    const nodes: Record<string, GpuParticleAttribute> = Object.create(null)
    for (const [key, slot] of Object.entries(layout)) {
      const value = row(slot.offset / 16)
      nodes[key] =
        slot.type === 'vec4'
          ? value
          : slot.type === 'vec3'
            ? value.xyz
            : slot.type === 'uint'
              ? (asUint(value.x) as T.Node<'uint'>)
              : value.x
    }
    return Object.freeze(nodes)
  }
  return Object.freeze({
    ...(plan.profile && { flags: asUint(identity.w) as T.Node<'uint'> }),
    ...(plan.profile && {
      [authored]: { sprite: row(stride - 3), style: row(stride - 2), launch: row(stride - 1) },
    }),
    ...(plan.poseColumns && { axes: [stride - 7, stride - 6, stride - 5, stride - 4].map(row) }),
    ...(plan.motionColumns === 3 && {
      motion: { position: row(stride - 10), velocity: row(stride - 9), raw: row(stride - 8) },
    }),
    ...(plan.profile?.motion.sweep && { cycle: row(stride - 8) }),
    ...(plan.motionColumns === 6 && {
      sweep: {
        tick: asUint(identity.z) as T.Node<'uint'>,
        position: row(stride - 13).xyz,
        velocity: row(stride - 12).xyz,
        start: row(stride - 11).xyz,
        speed: row(stride - 10).xyz,
        seeds: row(stride - 9),
      },
    }),
    position: pa.xyz.add(os.xyz),
    velocity: vl.xyz,
    normal: ns.xyz,
    age: pa.w,
    lifetime: vl.w,
    time,
    size: os.w,
    tint: tg.xyz,
    gain: tg.w,
    batch: asUint(identity.x) as T.Node<'uint'>,
    index: asUint(identity.y) as T.Node<'uint'>,
    attributes: ports(plan.layout.attributes),
    inputs: ports(plan.layout.inputs),
  })
}
function defaultMaterial(nodes: GpuParticleNodes) {
  const material = new T.MeshBasicNodeMaterial()
  material.transparent = true
  material.depthWrite = false
  material.blending = T.AdditiveBlending
  material.colorNode = varying(nodes.tint.mul(nodes.gain))
  const fade = varying(float(1).sub(nodes.age.div(nodes.lifetime)).saturate())
  const q = uv().mul(2).sub(1)
  material.opacityNode = float(1).sub(q.dot(q)).saturate().pow(2).mul(fade)
  return material
}
// Simulation positions and diameters are in world units, including when
// the caller inserts the mesh below a transformed scene group.
const billboard = wgslFn<T.Node[]>(`
fn poolBillboard(p:vec3f,d:f32,corner:vec3f,c:mat4x4f,local:mat4x4f)->vec3f {
  let world=p+d*(c[0].xyz*corner.x+c[1].xyz*corner.y);
  return (local*vec4f(world,1.)).xyz;
}`)

export function poolQuad() {
  const source = new T.PlaneGeometry(1, 1)
  try {
    return source.toNonIndexed()
  } finally {
    source.dispose()
  }
}
function defaultDraw(
  nodes: DrawNodes,
  args: T.IndirectStorageBufferAttribute,
  factory: Factory = defaultMaterial,
): PoolDraw {
  const material = factory(nodes)
  if (!material?.isNodeMaterial) throw TypeError('Expected a node material from the pool material factory')
  let geometry: T.BufferGeometry | undefined, mesh: PoolDraw['mesh'] | undefined
  function dispose() {
    releaseDrawResources([() => mesh?.removeFromParent(), material, geometry])
  }
  try {
    geometry = poolQuad()
    geometry.setIndirect(args)
    mesh = new T.Mesh(geometry, material)
    mesh.name = 'VFX particle pool'
    mesh.frustumCulled = false
    material.positionNode ??= billboard(
      nodes.position,
      nodes.size,
      positionGeometry,
      cameraWorldMatrix,
      modelWorldMatrixInverse,
    )
    const position = modelWorldMatrix.mul(vec4(material.positionNode as T.Node<'vec3'>, 1)).xyz
    return { mesh, nodes, position, index: instanceIndex, dispose }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}

export function createOutput(renderer: T.WebGPURenderer, plan: PoolPlan, factory?: Factory) {
  const backend = backendOf(renderer)
  const data = new T.StorageBufferAttribute(plan.sizes.particles / 16, 4)
  const args = new T.IndirectStorageBufferAttribute(new Uint32Array(plan.sizes.indirect / 4), 1)
  data.name = 'VFX pool | particles'
  args.name = 'VFX pool | indirect'
  const time = uniform(0)
  const read: ViewNodes = index => nodesFor(plan, data, time, index)
  let draws: readonly PoolDraw[] = []
  const motion: (() => void)[] = []
  function attach(pool: GpuParticlePool) {
    for (const { mesh, nodes, index, position, trail } of draws) {
      motion.push(registerPoolMotion({ mesh, nodes, pool, index, position, trail }))
    }
  }
  function dispose() {
    // A never-rendered attribute has no renderer disposal listener yet.
    const attributes = [data, args].flatMap(a => [
      () => a.dispose(),
      () => {
        if (backend.has(a) && backend.get(a).buffer) backend.destroyAttribute(a)
      },
    ])
    releaseDrawResources([...motion, ...draws, ...attributes])
  }
  try {
    draws = factory?.[orderedDraws]?.(read) ?? [defaultDraw(read(instanceIndex), args, factory)]
    const { mesh, nodes } = draws[0]
    backend.createStorageAttribute(data)
    backend.createIndirectStorageAttribute(args)
    const particles = backend.get(data).buffer,
      indirect = backend.get(args).buffer
    if (!particles || !indirect) throw Error('The backend failed to allocate particle storage')
    return { mesh, nodes, particles, indirect, dispose, time, attach }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}

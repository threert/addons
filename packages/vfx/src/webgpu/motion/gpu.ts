import type { Mesh, Node, NodeMaterial } from 'three/webgpu'
import { Fn, instanceIndex, normalLocal, positionLocal, uint, uniform, vec3, wgsl, wgslFn } from 'three/tsl'
import { check } from '../../error.ts'
import type { GpuMotion, MotionOptions, MotionDriver } from './types.ts'

const bits = wgsl(`
fn motionBits(seed:u32,i:u32)->u32 {
  var s=seed^((i+1u)*0x9e3779b1u);
  s=(s^(s>>16u))*0x7feb352du;
  s=(s^(s>>15u))*0x846ca68bu;
  return s^(s>>16u);
}`)
const random = wgslFn<Node[]>(
  `
fn motionRandom(seed:u32,i:u32,s:u32)->f32 {
  return f32(motionBits(motionBits(seed,i),s)>>8u)/16777216.0;
}`,
  [bits],
)

// XYZ intrinsic Euler rotation, applied as R_x R_y R_z to column vectors.
const turn = wgslFn<Node[]>(`
fn motionRotate(p:vec3f,r:vec3f)->vec3f {
  let c=cos(r);
  let s=sin(r);
  let z=vec3f(c.z*p.x-s.z*p.y,s.z*p.x+c.z*p.y,p.z);
  let y=vec3f(c.y*z.x+s.y*z.z,z.y,c.y*z.z-s.y*z.x);
  return vec3f(y.x,c.x*y.y-s.x*y.z,s.x*y.y+c.x*y.z);
}`)
type V = Node<'vec3'>

export function gpuDriver(
  target: Mesh,
  count: number,
  instanced: boolean,
  source: GpuMotion,
  { seed, params }: Required<MotionOptions>,
): MotionDriver {
  const original = target.material as NodeMaterial
  check(
    original?.isNodeMaterial && !original.vertexNode,
    '/motion/material',
    'expected one node material with its standard vertex pipeline',
  )
  const time = uniform(0),
    dt = uniform(0)
  const names = Object.keys(params)
  const inputs = Object.fromEntries(names.map(name => [name, uniform(params[name])]))
  const index = instanced ? instanceIndex : uint(0),
    seedNode = uniform(seed, 'uint')
  const hasNormals = !!target.geometry.getAttribute('normal')
  const pose = source.gpu({
    time,
    dt,
    index,
    count: uint(count),
    seed: seedNode,
    params: inputs,
    vertex: positionLocal,
    normal: hasNormals ? normalLocal : vec3(0, 1, 0),
    random(stream = 0) {
      check(
        Number.isInteger(stream) && stream >= 0 && stream <= 0xffffffff,
        '/motion/random',
        'expected uint stream',
      )
      return random(seedNode, index, uint(stream)) as Node<'float'>
    },
  })
  check(
    pose && typeof pose === 'object' && !Array.isArray(pose) && !('then' in pose),
    '/motion/gpu',
    'expected vertex motion nodes',
  )
  for (const node of [pose.vertex, pose.normal, pose.position, pose.rotation])
    check(
      node === undefined || (node?.isNode && (!node.nodeType || node.nodeType === 'vec3')),
      '/motion/gpu',
      'expected vec3 nodes',
    )
  const size = pose.scale
  check(
    size === undefined ||
      (typeof size === 'number'
        ? Number.isFinite(Math.fround(size))
        : size?.isNode && (!size.nodeType || size.nodeType === 'float' || size.nodeType === 'vec3')),
    '/motion/scale',
    'expected float or vec3 node',
  )
  // vec3 splats a scalar node or preserves a vector when TSL resolves its type.
  const scale = size === undefined ? vec3(1) : typeof size === 'number' ? vec3(size) : vec3(size as V)
  const rotate = (v: V) => (pose.rotation ? (turn(v, pose.rotation) as V) : v)
  const previous = original.positionNode
  const position = Fn(() => {
    if (previous) positionLocal.assign(previous)
    const point = rotate((pose.vertex ?? positionLocal).mul(scale)).toVar()
    if (hasNormals) {
      // Inverse transpose of a diagonal scale followed by the same rotation.
      const n = rotate((pose.normal ?? normalLocal).div(scale.abs().max(1e-8)).mul(scale.sign())).toVar()
      normalLocal.assign(
        n
          .dot(n)
          .greaterThan(1e-20)
          .select(n.normalize(), vec3(0, 1, 0)),
      )
    }
    return pose.position ? point.add(pose.position) : point
  })()
  const material = original.clone()
  check(
    material !== original && material.isNodeMaterial,
    '/motion/material',
    'expected a cloneable node material',
  )
  material.positionNode = position
  const cull = target.frustumCulled
  target.material = material
  // CPU bounds cannot describe arbitrary vertex deformation.
  target.frustumCulled = false
  return {
    write(t, delta) {
      for (const name of names)
        check(Object.hasOwn(params, name), '/motion/params', `missing bound parameter ${name}`)
      for (const name of names) inputs[name].value = params[name]
      time.value = t
      dt.value = delta
    },
    dispose() {
      if (target.material === material) target.material = original
      target.frustumCulled = cull
      material.dispose()
    },
  }
}

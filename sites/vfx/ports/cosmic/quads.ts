import * as T from 'three/webgpu'
import { attribute, cameraPosition, cameraWorldMatrix, positionGeometry } from 'three/tsl'
import { type Cast, code, type RGB } from './common.ts'

const pose = code(`
fn luminousQuad(vertex:vec3f,center:vec3f,axis:vec3f,size:vec4f,cam:vec3f,frame:mat4x4f)->vec3f{
  let v=normalize(cam-center+1e-7);
  var u=frame[0].xyz;
  var w=frame[1].xyz;
  if(dot(axis,axis)>1e-7){
    u=normalize(cross(axis,v)+1e-6);
    w=cross(v,u);
  }
  return center+(u*size.z+w*size.w)*vertex.x*size.x+(w*size.z-u*size.w)*vertex.y*size.y;
}
`)
export const info = attribute('particleState', 'vec4')
export const tint = attribute('particleLight', 'vec4')
const p = attribute('particlePosition', 'vec3'),
  axis = attribute('particleAxis', 'vec3'),
  size = attribute('particleSize', 'vec4')

// One streaming buffer per transparency order. The GPU turns each particle
// about its world velocity for each camera, including the water reflection.
export class Quads {
  readonly geometry = new T.InstancedBufferGeometry()
  readonly mesh: T.Mesh
  private readonly buf: T.InstancedInterleavedBuffer
  private used = 0
  constructor(cast: Cast, n: number, m: T.MeshBasicNodeMaterial, order: number) {
    const g = this.geometry
    g.setAttribute('position', new T.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3))
    g.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2))
    g.setIndex([0, 1, 2, 1, 3, 2])
    this.buf = new T.InstancedInterleavedBuffer(new Float32Array(n * 18), 18)
    this.buf.setUsage(T.DynamicDrawUsage)
    for (const [key, count, start] of [
      ['Position', 3, 0],
      ['Axis', 3, 3],
      ['Size', 4, 6],
      ['State', 4, 10],
      ['Light', 4, 14],
    ] as const)
      g.setAttribute('particle' + key, new T.InterleavedBufferAttribute(this.buf, count, start))
    m.positionNode = pose(positionGeometry, p, axis, size, cameraPosition, cameraWorldMatrix) as RGB
    this.mesh = cast.mesh(g, m, order)
    g.instanceCount = 0
  }
  put(
    origin: T.Vector3,
    direction: T.Vector3 | null,
    width: number,
    length: number,
    rotation: number,
    a: number,
    b: number,
    c: number,
    d: number,
    r: number,
    g: number,
    blue: number,
    alpha: number,
  ) {
    const i = this.used++ * 18,
      data = this.buf.array
    origin.toArray(data, i)
    data[i + 3] = direction?.x ?? 0
    data[i + 4] = direction?.y ?? 0
    data[i + 5] = direction?.z ?? 0
    data[i + 6] = width
    data[i + 7] = length
    data[i + 8] = Math.cos(rotation)
    data[i + 9] = Math.sin(rotation)
    data[i + 10] = a
    data[i + 11] = b
    data[i + 12] = c
    data[i + 13] = d
    data[i + 14] = r
    data[i + 15] = g
    data[i + 16] = blue
    data[i + 17] = alpha
  }
  flush() {
    if (this.used > this.buf.count) throw Error(this.mesh.name + ' particle capacity exceeded')
    this.mesh.visible = this.used > 0
    this.geometry.instanceCount = this.used
    if (this.used) {
      this.buf.clearUpdateRanges()
      this.buf.addUpdateRange(0, this.used * 18)
      this.buf.needsUpdate = true
    }
    this.used = 0
  }
}

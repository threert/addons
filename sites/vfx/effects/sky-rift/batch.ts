import * as T from 'three/webgpu'
import * as N from 'three/tsl'
import { Layer, quads, shade } from './shared.ts'

// Three card modes share the same four vertices. Camera-facing and stretched
// particles use the active camera's basis, including mirror and orbit passes.
const cardVertex = `
fn skyCard(v:vec3f,p:vec4f,x:vec3f,y:vec3f,cam:mat4x4f)->vec3f {
  if(p.w<.5){
    let c=cos(x.z); let s=sin(x.z);
    let q=v.xy*x.xy;
    return p.xyz+cam[0].xyz*(q.x*c-q.y*s)+cam[1].xyz*(q.y*c+q.x*s);
  }
  if(p.w<1.5){
    let across=normalize(cross(cam[3].xyz-p.xyz,x));
    return p.xyz+x*v.x+across*(v.y*y.x);
  }
  return p.xyz+x*v.x+y*v.y;
}`

export class Cards {
  readonly mesh: T.Mesh<T.InstancedBufferGeometry, T.NodeMaterial>
  private readonly center: T.InstancedBufferAttribute
  private readonly x: T.InstancedBufferAttribute
  private readonly y: T.InstancedBufferAttribute
  private readonly profile: T.InstancedBufferAttribute
  private count = 0

  constructor(
    layer: Layer,
    capacity: number,
    name: string,
    order: number,
    shader: string,
    blend: T.Blending,
    ...uniforms: T.Node[]
  ) {
    const geo = new T.InstancedBufferGeometry()
    geo.setAttribute('position', new T.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3))
    geo.setIndex(quads(1))
    const channel = (key: string, n: number) => {
      const attrib = new T.InstancedBufferAttribute(new Float32Array(capacity * n), n)
      attrib.setUsage(T.DynamicDrawUsage)
      geo.setAttribute(key, attrib)
      return attrib
    }
    this.center = channel('sourcePoint', 4)
    this.x = channel('widthAxis', 3)
    this.y = channel('heightAxis', 3)
    this.profile = channel('spriteStyle', 4)
    const frag = shade(shader, N.positionGeometry.xy, N.attribute('spriteStyle', 'vec4'), ...uniforms)
    const obj = layer.mesh(name, geo, order, frag, blend)
    obj.material.positionNode = shade(
      cardVertex,
      N.positionGeometry,
      N.attribute('sourcePoint', 'vec4'),
      N.attribute('widthAxis', 'vec3'),
      N.attribute('heightAxis', 'vec3'),
      N.cameraWorldMatrix,
    )
    geo.instanceCount = 0
    obj.visible = false
    this.mesh = obj as T.Mesh<T.InstancedBufferGeometry, T.NodeMaterial>
  }

  billboard(p: T.Vector3, w: number, h: number, angle: number, style: number, gain: number, s = 0, k = 0) {
    if (gain <= 0.0005 || w <= 0 || h <= 0) return
    const i = this.count++
    this.center.setXYZW(i, p.x, p.y, p.z, 0)
    this.x.setXYZ(i, w * 0.5, h * 0.5, angle)
    this.profile.setXYZW(i, style, gain, s, k)
  }

  line(
    p: T.Vector3,
    axis: T.Vector3,
    length: number,
    width: number,
    style: number,
    gain: number,
    offset = 0,
  ) {
    if (gain <= 0.0005 || length <= 0 || width <= 0) return
    const i = this.count++,
      d = offset * length
    this.center.setXYZW(i, p.x + axis.x * d, p.y + axis.y * d, p.z + axis.z * d, 1)
    this.x.setXYZ(i, axis.x * length * 0.5, axis.y * length * 0.5, axis.z * length * 0.5)
    this.y.setXYZ(i, width * 0.5, 0, 0)
    this.profile.setXYZW(i, style, gain, 0, 0)
  }

  plane(
    p: T.Vector3,
    a: T.Vector3,
    b: T.Vector3,
    w: number,
    h: number,
    angle: number,
    style: number,
    gain: number,
    s = 0,
    k = 0,
  ) {
    if (gain <= 0.0005 || w <= 0 || h <= 0) return
    const i = this.count++,
      c = Math.cos(angle),
      d = Math.sin(angle)
    this.center.setXYZW(i, p.x, p.y, p.z, 2)
    this.x.setXYZ(
      i,
      (a.x * c + b.x * d) * w * 0.5,
      (a.y * c + b.y * d) * w * 0.5,
      (a.z * c + b.z * d) * w * 0.5,
    )
    this.y.setXYZ(
      i,
      (b.x * c - a.x * d) * h * 0.5,
      (b.y * c - a.y * d) * h * 0.5,
      (b.z * c - a.z * d) * h * 0.5,
    )
    this.profile.setXYZW(i, style, gain, s, k)
  }

  commit() {
    if (this.count > this.center.count) throw new Error(this.mesh.name + ' exceeded capacity')
    this.mesh.geometry.instanceCount = this.count
    this.mesh.visible = this.count > 0
    if (this.count)
      for (const a of [this.center, this.x, this.y, this.profile]) {
        a.clearUpdateRanges()
        a.addUpdateRange(0, this.count * a.itemSize)
        a.needsUpdate = true
      }
    this.count = 0
  }
}

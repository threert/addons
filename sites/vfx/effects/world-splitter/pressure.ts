import * as T from 'three/webgpu'
import { attribute, float, screenUV, uniform, uv, wgslFn } from 'three/tsl'
import type { Frame } from '../../stage/cast.ts'
import { smooth, type Cast } from './cast.ts'
import { burstTime, stations, hit, eruption } from './geometry.ts'

const current = wgslFn<
  T.Node[]
>(`fn exAir(uv:vec2f,depth:f32,actor:vec4f,aspect:f32,ripple:vec4f,width:f32,time:f32,
        p0:mat4x4f,p1:mat4x4f,p2:mat4x4f,d0:mat4x4f,d1:mat4x4f,d2:mat4x4f)->vec2f {
    let ratio=vec2f(aspect,1.);
    var warped=uv;
    if(ripple.w>0.){
        let d=(uv-ripple.xy)*ratio;
        let r=length(d)+1.e-5;
        let x=(r-ripple.z)/max(width,1.e-4);
        warped-=d/r/ratio*(x*exp(-x*x)*2.33*ripple.w);
    }
    if(actor.w<0.&&ripple.w<=.004){return warped;}
    let centers=array(p0,p1,p2);
    let waves=array(d0,d1,d2);
    let scale=ratio;
    let p=uv*scale;
    var offset=vec2f(0.);
    for(var i=0;i<9;i++){
        let s=centers[i/4][i%4];
        if(s.w<=0.){continue;}
        let v=(p-s.xy)/max(.002,s.z);
        let rr=dot(v,v);
        if(rr>=1.){continue;}
        let d=waves[i/4][i%4];
        let exposed=smoothstep(d.x-.54,d.x+.23,depth);
        let radial=sqrt(max(.0000001,rr));
        let n=v/radial;
        let clock=d.y;
        let swirl=sin(6.4*v.x+3.6*v.y+clock*1.3)*cos(5.8*v.y-2.2*v.x+clock*.87);
        let wave=radial-d.z+.082*swirl;
        let compression=exp2(-wave*wave*36.)-.72*exp2(-52.*(wave-.225)*(wave-.225));
        let heat=sin(17.*v.y+clock*1.84+swirl*2.)*.38+.62*swirl;
        let gate=smoothstep(.083,d.z*.71,radial)*(1.-smoothstep(.78,1.,radial));
        offset+=(n*(compression+.47*heat)+vec2f(n.y,-n.x)*(.57*heat))*gate*exposed*s.w;
    }
    if(ripple.w>.004&&ripple.z>.02){
        let delta=p-ripple.xy*scale;
        let distance=length(delta);
        let radius=distance/ripple.z;
        if(radius<1.1&&radius>.21){
            let n=delta/max(.0001,distance);
            let phase=17.*time;
            let curl=sin(n.x*12.+phase)*sin(n.y*16.-.72*phase);
            let rim=(radius-.78+.057*curl)*6.;
            let fade=smoothstep(.004,.039,ripple.w)*smoothstep(.026,.135,ripple.z);
            offset+=(n*rim+vec2f(n.y,-n.x)*curl*.33)*exp2(-rim*rim)*fade*.0165;
        }
    }
    let edge=min(uv,1.-uv)*scale;
    var gain=smoothstep(.001,.036,min(edge.x,edge.y));
    if(actor.w>0.){
        let radius=vec2f(1.,.49)/max(.005,actor.z);
        let nearActor=(p-actor.xy)*radius;
        gain*=smoothstep(.61,1.26,min(length(nearActor),length(nearActor+offset*radius)));
    }
    return warped+offset/scale*(gain*inverseSqrt(1.+dot(offset,offset)*2150.));
}`)
const streak = wgslFn<T.Node[]>(`fn exStrike(tc:vec2f,power:f32)->vec4f{
    let v=exp2(-tc.y*tc.y*9.)*saturate(1.-tc.x*tc.x);
    return vec4f(vec3f(1.,.6,.16)*(power*v),0.);
}`)
function hash(k: number) {
  let n = Math.imul(k, 747796405) + 2891336453
  n = Math.imul(n ^ (n >>> 16), 2246822519)
  return (n & 65535) / 65536
}
const vectors = Array.from({ length: 9 * 14 }, (_, k) => {
  const j = k % 14,
    id = (1 + Math.floor(k / 14)) * 17 + j * 37
  const h = hash(id),
    g = hash(id + 1),
    b = hash(id + 2)
  const a = j * 2.4 + g * 0.71
  const axis = new T.Vector3(Math.cos(a), 1.25 + 2 * g, -Math.sin(a)).normalize()
  return { axis, h, g, b }
})
const matrices = () => Array.from({ length: 3 }, () => uniform(new T.Matrix4()))

export class Air {
  readonly mesh: T.Mesh<T.BufferGeometry, T.NodeMaterial>
  readonly centers = matrices()
  readonly waves = matrices()
  readonly cover = uniform(new T.Vector4())
  readonly aspect = uniform(1)
  readonly ripple = uniform(new T.Vector4())
  readonly width = uniform(1)
  readonly time = uniform(0)
  readonly pos = new T.BufferAttribute(new Float32Array(9 * 14 * 4 * 3), 3).setUsage(T.DynamicDrawUsage)
  readonly fire = new T.BufferAttribute(new Float32Array(9 * 14 * 4), 1).setUsage(T.DynamicDrawUsage)
  constructor(material: T.NodeMaterial) {
    const geo = new T.BufferGeometry()
    const coord: number[] = [],
      idx: number[] = []
    for (let i = 0; i < vectors.length; i++) {
      const k = i * 4
      coord.push(-1, -1, 1, -1, 1, 1, -1, 1)
      idx.push(k, k + 1, k + 2, k, k + 2, k + 3)
    }
    geo.setIndex(idx)
    geo.setAttribute('position', this.pos)
    geo.setAttribute('uv', new T.Float32BufferAttribute(coord, 2))
    geo.setAttribute('power', this.fire)
    material.fragmentNode = streak(uv(), attribute('power', 'float'))
    material.name = 'EX pressure front'
    this.mesh = new T.Mesh(geo, material)
    this.mesh.layers.set(2)
    this.mesh.renderOrder = 7
    this.mesh.frustumCulled = false
    this.mesh.visible = false
  }

  warp(depth: T.Node<'float'> | null) {
    return current(
      screenUV,
      depth ?? float(1e5),
      this.cover,
      this.aspect,
      this.ripple,
      this.width,
      this.time,
      ...this.centers,
      ...this.waves,
    )
  }

  update(t: number, f: Frame, c: Cast) {
    const cam = f.camera
    const focal = 0.5 / Math.tan((cam.fov * Math.PI) / 360)
    this.aspect.value = cam.aspect
    this.cover.value.set(0, 0, 0, -1)
    for (const u of this.centers) u.value.elements.fill(0)
    this.mesh.visible = false
    // Two impacts drive the ring independently of the nine advancing pulses.
    const ring = this.ripple.value
    ring.w = 0
    const first = t < eruption
    this.time.value = f.marks.game?.x ?? t
    // The unscaled impulse runs at roughly twice the cast speed. The second
    // front gains another 40 ms as the first row of stone bursts goes off.
    const age = 2 * (t - (first ? hit : eruption) + 1 / 60)
    const elapsed = first ? age : age + 0.04 * smooth(0.1, 0.207, age)
    if (elapsed >= 1 / 30 && elapsed < 0.45) {
      const center = c.B(0, 0, first ? 2 : 14)
      const z = -center.clone().applyMatrix4(cam.matrixWorldInverse).z
      if (z > 0.3) {
        const fall = (1 - elapsed / 0.45) ** 2
        const extent = Math.min(1.6, ((first ? 16 : 36) * focal) / z)
        center.project(cam)
        ring.set(
          0.5 + 0.5 * center.x,
          0.5 - 0.5 * center.y,
          extent * (1 - fall),
          (first ? 0.087 : 0.1) * fall,
        )
        this.width.value = Math.max(extent * 0.16, 0.012)
      }
    }
    if (t < burstTime(16) || t > 7.75) return ring.w > 0
    let visible = false,
      n = 0
    const p = new T.Vector3(),
      view = new T.Vector3(),
      origin = new T.Vector3()
    const a = new T.Vector3(),
      b = new T.Vector3(),
      offset = new T.Vector3()
    for (let i = 0; i < stations.length; i++) {
      const z = stations[i]
      const age = t - Math.ceil(60 * burstTime(z)) / 60
      const u = age / 0.54
      if (u < 0 || u >= 1) continue
      const center = c.B(0, 0.55, z)
      const eye = -p.copy(center).applyMatrix4(cam.matrixWorldInverse).z
      const r = Math.min(21, 6 + 0.054 * z)
      const distance = view.subVectors(cam.position, center).length()
      if (distance < 0.68 || eye < -r) continue
      view.divideScalar(distance)
      const phase = Math.min(1, 1.16 * u)
      const rise = phase * (2 - phase),
        power = 7.4 * (1 - phase * phase)
      const span = (0.23 + rise) * r * 1.58
      if (eye >= 0.65 && power >= 0.08) {
        const radius = Math.min(0.38, (span * focal) / eye)
        p.copy(center).project(cam)
        const x = (p.x * 0.5 + 0.5) * cam.aspect,
          y = 0.5 - 0.5 * p.y
        if (radius >= 0.004 && x > -radius && x < cam.aspect + radius && y > -radius && y < 1 + radius) {
          const strength =
            Math.min(0.024, (1.96 * power) / 1080, 0.29 * radius) * Math.min(1, (eye - 0.65) / 1.65)
          const j = (i % 4) * 4
          const pos = this.centers[i >> 2].value.elements,
            params = this.waves[i >> 2].value.elements
          pos[j] = x
          pos[j + 1] = y
          pos[j + 2] = radius
          pos[j + 3] = strength
          params[j] = eye - span * 0.72
          params[j + 1] = age * 22 + (i + 1) * 17
          params[j + 2] = 0.48 + 0.18 * phase
          visible = true
        }
      }
      origin.copy(center).addScaledVector(view, Math.min(0.23, distance * 0.016))
      const fade = (1 - u) * (1 - u)
      for (let j = 0; j < 14; j++) {
        const { axis, h, g, b: seed } = vectors[i * 14 + j]
        const extent = r * (0.26 + 0.83 * seed)
        const length = 0.17 * extent * (1 - 0.72 * u)
        a.copy(origin).addScaledVector(axis, extent * u * (1.68 - 0.68 * u))
        a.y -= u * u * 0.41
        b.copy(a).addScaledVector(axis, length)
        offset
          .crossVectors(view, axis)
          .normalize()
          .multiplyScalar(0.042 + 0.055 * h)
        const energy = (1.1 + g * 5.3) * fade * 1.15
        for (let k = 0; k < 4; k++) {
          const p = k === 1 || k === 2 ? b : a
          const sign = k < 2 ? -1 : 1
          this.pos.setXYZ(n, p.x + sign * offset.x, p.y + sign * offset.y, p.z + sign * offset.z)
          this.fire.setX(n++, energy)
        }
      }
    }
    this.mesh.visible = n > 0
    this.mesh.geometry.setDrawRange(0, n * 1.5)
    this.pos.needsUpdate = this.fire.needsUpdate = true
    if (visible) {
      p.copy(f.hero)
      p.y += 0.74
      const z = -a.copy(p).applyMatrix4(cam.matrixWorldInverse).z
      p.project(cam)
      if (z > 0.25)
        this.cover.value.set(
          (p.x * 0.5 + 0.5) * cam.aspect,
          0.5 - 0.5 * p.y,
          Math.min(0.226, (0.57 * focal) / z),
          z,
        )
      else this.cover.value.set(0, 0, 0, 0)
    }
    return visible || ring.w > 0
  }

  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}

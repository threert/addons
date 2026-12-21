import * as T from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  instanceIndex,
  int,
  screenSize,
  texture,
  varying,
  wgslFn,
} from 'three/tsl'
import type { Host } from '../../stage/cast.ts'
import type { Shot } from './motion.ts'

const seeds = [
  [0.066746935, 0.070159509, 0.774765135],
  [0.797490558, 0.827308291, 0.165958795],
  [0.260216365, 0.506004851, 0.230273722],
  [0.215980615, 0.020810885, 0.134833602],
  [0.195091068, 0.887039566, 0.861100614],
  [0.10370226, 0.529583052, 0.358755017],
  [0.580474832, 0.620548323, 0.732496632],
  [0.396251061, 0.24525724, 0.686345072],
  [0.517537587, 0.485390965, 0.252805453],
  [0.002578939, 0.483912114, 0.447957903],
  [0.711577391, 0.451247726, 0.269952357],
  [0.635241387, 0.294778646, 0.369533596],
  [0.175665564, 0.852200558, 0.644354576],
  [0.441520835, 0.496696843, 0.030103535],
  [0.711404492, 0.067259654, 0.930664437],
  [0.094811659, 0.418076055, 0.339879563],
]

function particles() {
  const pos: number[] = [],
    norm: number[] = [],
    uv: number[] = [],
    attr: number[] = [],
    idx: number[] = []
  const axes = [
    [0, 0, 1],
    [0, 0, -1],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
  ]
  for (const [j, s] of seeds.entries()) {
    for (const axis of axes) {
      const n = new T.Vector3().fromArray(axis)
      const a = n.y !== 0 ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 1, 0)
      const b = new T.Vector3().crossVectors(n, a)
      const i = pos.length / 3
      for (let k = 0; k < 4; k++) {
        const x = k === 1 || k === 2 ? 0.5 : -0.5,
          y = k >= 2 ? 0.5 : -0.5
        pos.push(...n.clone().multiplyScalar(0.5).addScaledVector(a, x).addScaledVector(b, y).toArray())
        norm.push(...axis)
        uv.push(x + 0.5, y + 0.5)
        attr.push(...s, (j + 0.18 * Math.sin(j * 43)) / 16)
      }
      idx.push(i, i + 2, i + 1, i, i + 3, i + 2)
    }
  }
  for (let k = 0; k <= 24; k++) {
    const i = pos.length / 3
    for (let edge = 0; edge < 2; edge++) {
      pos.push(0, 0, 0)
      norm.push(0, 1, 0)
      uv.push(k / 24, edge)
      attr.push(0, 0, 0, -1)
    }
    if (k < 24) idx.push(i, i + 1, i + 2, i + 2, i + 1, i + 3)
  }
  for (let j = 0; j <= 7; j++) {
    const i = pos.length / 3
    for (let k = 0; k < 4; k++) {
      pos.push(0, 0, 0)
      norm.push(0, 0, 1)
      uv.push(k & 1, k >> 1)
      attr.push(j / 7, (0.31 + j * 0.618034) % 1, (0.19 + j * 0.754878) % 1, j === 7 ? -3 : -2)
    }
    idx.push(i, i + 1, i + 2, i + 2, i + 1, i + 3)
  }
  const geo = new T.InstancedBufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geo.setAttribute('normal', new T.Float32BufferAttribute(norm, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geo.setAttribute('wakeSeed', new T.Float32BufferAttribute(attr, 4))
  geo.setIndex(idx)
  return geo
}

// Each instance is one projectile. The history texture carries world-space
// samples only, including stationary positions for the first and last ticks.
const vertex = wgslFn(`
fn scWake(world: texture_2d<f32>, row: u32, vertex: vec3f, normal: vec3f, uv: vec2f, seed: vec4f,
          cam: vec3f, view: mat4x4f, proj: mat4x4f, viewport: vec2f) -> mat4x4f {
    let p0 = textureLoad(world,vec2i(12,i32(row)),0);
    let p1 = textureLoad(world,vec2i(13,i32(row)),0);
    let running=p0.x;
    let stop=p0.y;
    let scale=p0.z;
    let maxSize=.49*scale;
    var pos=vec4f(0.);
    var hue=vec4f(0.);
    var state=vec2f(0.);
    if (seed.w < -1.5) {
        let head=seed.w < -2.5;
        let phase=p1.x;
        let cycle=running/.228+seed.x+phase;
        let age=fract(cycle);
        let t=select(age*.228,0.,head);
        let centre=scHistory(world,row,t);
        let v=view*vec4f(centre,1.);
        let pixel=2.*abs(v.z)/max(1.,abs(proj[1][1])*viewport.y);
        let q=uv*2.-vec2f(1.);
        var delta=vec2f(0.);
        if (head) {
            let radius=max(.93*p0.w,12.*pixel);
            delta=q*radius;
            let gate=saturate(running*22.)*step(stop,-.0001);
            hue=vec4f(.16,.58,1.,gate);
            state=vec2f(3.,saturate(29.*pixel/max(radius,1.e-5)));
        } else {
            let vec=scHistory(world,row,t+.012)-scHistory(world,row,t-.012);
            let tangent=normalize((view*vec4f(vec,0.)).xy+vec2f(.00001,.00002));
            let side=vec2f(tangent.y,-tangent.x);
            let drift=sin((seed.y+phase+.23*floor(cycle))*6.283);
            let radius=clamp(maxSize*(.19+.14*seed.z),4.3*pixel,9.*pixel);
            delta=side*(.31+.99*age)*maxSize*drift+radius*(tangent*q.x*(1.18+.7*seed.y)+side*q.y);
            let flash=.55+.45*sin(age*10.+seed.z*21.+phase*6.28);
            let gate=step(t,running)*step(stop,t)*smoothstep(.07,.19,age)*(1.-smoothstep(.4,1.,age));
            hue=vec4f(.37,.85,1.,gate*(.46+flash*1.43));
            state=vec2f(2.,0.);
        }
        pos=proj*vec4f(v.xy+delta,v.zw);
    } else if (seed.w < 0.) {
        let t=min(.205*uv.x,max(0.,running));
        var p=scHistory(world,row,t);
        let tangent=scHistory(world,row,t+.005)-scHistory(world,row,t-.005);
        let side=cross(tangent,cam-p);
        let width=max(.156*maxSize,.0031*distance(p,cam));
        p+=side*inverseSqrt(max(dot(side,side),1.e-9))*width*(uv.y*2.-1.)*(1.-.74*uv.x);
        pos=proj*view*vec4f(p,1.);
        let gate=saturate(running*20.)*saturate(1.-stop*8.5)*(1.-uv.x);
        hue=vec4f(.38,1.64,3.5,gate);
        state=vec2f(1.,t);
    } else {
        let age=fract(running/.34-seed.w);
        let t=age*.34;
        let alive=step(t,running)*step(stop,t);
        let hand=vec3f(1.,1.,-1.);
        let axis=normalize(seed.xyz-vec3f(.499));
        var centre=scHistory(world,row,t);
        centre+=hand*(axis*(mix(.04,.21,seed.z)*(.25+.75*age)+.2*t)+sin(seed.zxy*37.+vec3f(t*5.))*.084*age)*scale;
        let angle=seed.x*6.28+t*(2.+seed.y*5.);
        let s=sin(angle);
        let c=cos(angle);
        let q=vertex*c+cross(axis,vertex)*s+axis*dot(axis,vertex)*(1.-c);
        let n=normal*c+cross(axis,normal)*s+axis*dot(axis,normal)*(1.-c);
        let size=mix(.32,.49,fract(seed.y*7.31+seed.z))*scale*saturate(age/.065)*saturate((1.-age)/.60);
        pos=proj*view*vec4f(centre+hand*q*size*alive,1.);
        let nv=abs(dot(n*hand,normalize(cam-centre)));
        let flash=pow(saturate(dot(n,vec3f(.35,.9,.25))),10.);
        let fade=alive*saturate(age*12.)*saturate((1.-age)/.86);
        hue=vec4f(mix(vec3f(.022,.123,.83),vec3f(.061,.46,1.),seed.x)*(.39+.44*nv),fade);
        state=vec2f(0.,flash);
    }
    return mat4x4f(pos,hue,vec4f(uv,state),vec4f(0.));
}

fn scHistory(world: texture_2d<f32>, row: u32, age: f32) -> vec3f {
    let t=clamp(age*30.,0.,10.999);
    let index=vec2i(i32(t),i32(row));
    let a=textureLoad(world,index,0).xyz;
    let b=textureLoad(world,index+vec2i(1,0),0).xyz;
    return mix(a,b,fract(t));
}
`)

const column = wgslFn('fn scWakeColumn(m:mat4x4f, i:i32) -> vec4f { return m[i]; }')

const pixel = wgslFn(`
fn scWakePixel(face:f32, hue:vec4f, attrs:vec4f) -> vec4f {
    let uv=attrs.xy;
    let state=attrs.zw;
    if (state.x>1.5) {
        let q=abs(uv*2.-vec2f(1.));
        let r2=dot(q,q);
        var light=vec3f(0.);
        if(state.x>2.5) {
            let corona=exp2(-r2*7.8)+.22*exp2(-r2*3.9);
            let spike=exp2(-q.x*5.-q.y*72.)+.59*exp2(-q.y*7.-q.x*66.);
            let core=exp2(-r2*93.);
            light=hue.rgb*(.52*corona+1.9*exp2(-r2*32.))+vec3f(.75,.97,1.)*(core*3.4+spike*2.85);
            light*=.76+.46*state.y;
        } else {
            let spark=exp2(-r2*22.);
            light=vec3f(2.9,3.4,3.8)*spark+hue.rgb*(.52*exp2(-r2*5.)+1.6*exp2(-q.x*4.-q.y*19.));
        }
        light=mix(light,vec3f(light.b),.18)*vec3f(1.08,.94,.88);
        return vec4f(light*(1.-smoothstep(.59,1.,r2))*hue.a,0.);
    }
    if (state.x>.5) {
        let y=abs(uv.y*2.-1.);
        let a=(.92*exp2(-y*y*19.)+.22*exp2(-y*y*4.8))*(1.-smoothstep(.85,1.,y))*hue.a;
        return vec4f(hue.rgb*vec3f(1.26,.94,.88)*a,a*.12);
    }
    let edge=min(uv,vec2f(1.)-uv);
    let border=1.-smoothstep(.012,.055,min(edge.x,edge.y));
    var rgb=hue.rgb*vec3f(.52,.54,.86)*(face*.67+.041)+vec3f(.014,.092,.28)*border;
    rgb+=vec3f(.37,.7,1.)*state.y*(.094+.39*border);
    return vec4f(mix(rgb,vec3f(rgb.b),.075)*hue.a,(.124+.19*border)*hue.a);
}
`)

export function buildWake(h: Host, shots: Shot[], face: T.Texture) {
  const trailLength = h.params.trailLength ?? 1
  const rows = Math.max(1, shots.length)
  const samples = new Float32Array(rows * 14 * 4)
  const history = new T.DataTexture(samples, 14, rows, T.RGBAFormat, T.FloatType)
  history.name = 'Scan • 30Hz projectile history'
  history.needsUpdate = true
  const geo = particles()
  const material = new T.NodeMaterial()
  material.name = 'Scan • turn history'
  material.transparent = true
  material.blending = T.CustomBlending
  material.blendSrc = T.OneFactor
  material.blendDst = T.OneMinusSrcAlphaFactor
  material.depthWrite = false
  material.side = T.DoubleSide
  material.forceSinglePass = true
  material.fog = false
  const out = (
    vertex(
      texture(history),
      instanceIndex,
      attribute('position', 'vec3'),
      attribute('normal', 'vec3'),
      attribute('uv', 'vec2'),
      attribute('wakeSeed', 'vec4'),
      cameraPosition,
      cameraViewMatrix,
      cameraProjectionMatrix,
      screenSize,
    ) as T.Node<'mat4'>
  ).toVar('scWakeVertex')
  material.vertexNode = column(out, int(0))
  material.fragmentNode = pixel(texture(face).r, varying(column(out, int(1))), varying(column(out, int(2))))
  const mesh = new T.Mesh(geo, material)
  mesh.name = 'Scan | Blue echo'
  mesh.renderOrder = 107
  mesh.frustumCulled = false
  h.root.add(mesh)
  const pos = new T.Vector3()
  return {
    draw(t: number) {
      let count = 0
      for (const shot of shots) {
        if (t < shot.wake || t > shot.hit + 0.34 * trailLength) continue
        const offset = count++ * 14 * 4
        const head = shot.pose(t, pos)
        pos.toArray(samples, offset)
        // GPU history slot 0 is overwritten every tick, slot 1 holds
        // the last position immediately before the last 1/30 shift.
        const last = shot.birth + Math.floor((t - shot.birth + 1 / 60 + 1e-6) * 30) / 30 - 1 / 30
        for (let j = 1; j < 12; j++) {
          // Stretch history about the live projectile without
          // offsetting the head or moving the recorded hit.
          const tick = last - (j - 1) / 30
          const sample = trailLength === 1 ? tick : t - (t - tick) * trailLength
          shot.pose(Math.max(shot.wake, sample), pos)
          pos.toArray(samples, offset + j * 4)
        }
        samples[offset + 48] = (t - shot.wake) / trailLength
        samples[offset + 49] = (t - shot.hit) / trailLength
        samples[offset + 50] = Math.sqrt(0.3 * shot.endScale)
        samples[offset + 51] = head
        samples[offset + 52] = ((shot.wake + (h.samples[0].marks.game?.x ?? 1.25)) * 17.37) % 1
      }
      mesh.visible = count > 0
      geo.instanceCount = count
      if (count) history.needsUpdate = true
    },
    dispose() {
      mesh.removeFromParent()
      geo.dispose()
      material.dispose()
      history.dispose()
    },
  }
}

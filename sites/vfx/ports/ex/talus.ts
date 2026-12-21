import * as T from 'three/webgpu'
import {
  attribute,
  cameraWorldMatrix,
  float,
  normalWorld,
  positionGeometry,
  positionView,
  texture,
  uniform,
  uv,
  wgslFn,
} from 'three/tsl'
import { instancedQuad, seeded, type Atlas } from './geometry.ts'
import { rawMaterial, up } from './sheets.ts'
import { clamp, type Cast } from './cast.ts'

const noise = `
fn exTalusHash(v:vec2f)->f32 {
    let p=fract(vec3f(v,7.3)*.3183099+.1)*17.;
    return fract(p.x*p.y*p.z*(p.x+p.y+p.z));
}
fn exTalusNoise(p:vec2f)->f32 {
    let i=floor(p);
    let v=fract(p);
    let f=v*v*(3.-2.*v);
    let a=mix(exTalusHash(i),exTalusHash(i+vec2f(1,0)),f.x);
    let b=mix(exTalusHash(i+vec2f(0,1)),exTalusHash(i+vec2f(1,1)),f.x);
    return mix(a,b,f.y);
}`

const shard =
  `fn exTalusChip(v:vec3f,n:vec3f,fade:f32,stone:texture_2d<f32>,tex:sampler)->vec4f {
    let tc=v.xy+v.z*vec2f(.527,.33);
    let r=textureSample(stone,tex,tc);
    let a=.64*r.a+.36*exTalusNoise(tc*8.);
    if(a+.15<fade*1.31){discard;}
    let l=.23+.81*saturate(dot(n,vec3f(.58,.69,-.43)))+.11*n.y;
    return vec4f(vec3f(.12,.14,.17)*l*(.39+.94*r.b+.17*a),1.);
}` + noise

const drift = `fn exTalusDrift(tc:vec2f,birth:vec4f,velocity:vec4f,shape:vec4f,t:f32,view:mat4x4f)->vec3f{
    let age=t-birth.w;
    if(age<=0. || age>=velocity.w){return birth.xyz;}
    let u=age/velocity.w;
    let right=view[0].xyz;
    let up=view[1].xyz;
    let size=shape.x;
    let q=2.*tc-1.;
    if(shape.z==0.){
        let center=birth.xyz+velocity.xyz*(1.-exp(-3.*u))+vec3f(1.1,.59,-.23)*age;
        let r=size*(.27+.86*sqrt(u));
        return center+(q.x*right+q.y*up*.86)*r;
    }
    if(shape.z==1.){
        let radius=size*(.4+.6*smoothstep(0.,.30,u)-.3*smoothstep(.30,1.,u));
        return birth.xyz+(q.x*right+q.y*up)*(.5*radius);
    }
    if(shape.z==2.){
        let k=(1.-exp(-2.*age))*.5;
        let center=birth.xyz+velocity.xyz*k-vec3f(0.,2.943*age*age,0.);
        let pv=vec2f(dot(right,velocity.xyz),dot(up,velocity.xyz));
        let n=pv/max(.0001,length(pv));
        let x=n.x*right+n.y*up;
        let y=n.x*up-n.y*right;
        return center+x*((tc.x-.52)*(size*2.6+.12*length(velocity.xyz)))+y*(q.y*size*.7);
    }
    let k=(1.-exp(-age*shape.w))/shape.w;
    let center=birth.xyz+velocity.xyz*k;
    let angle=shape.y+.32*age;
    let v=vec2f(q.x*cos(angle)-q.y*sin(angle),q.x*sin(angle)+q.y*cos(angle));
    let grow=.45+.55*smoothstep(0.,.3,u)+.6*smoothstep(.3,1.,u);
    return center+(right*v.x+up*v.y)*(.5*size*grow);
}`

const cloud =
  `fn exTalusCloud(tc:vec2f,birth:vec4f,velocity:vec4f,shape:vec4f,t:f32,depth:f32,eye:f32,
    pale:texture_2d<f32>,spark:texture_2d<f32>,smoke:texture_2d<f32>,field:texture_2d<f32>,tex:sampler)->vec4f{
    let u=saturate((t-birth.w)/velocity.w);
    let q=tc*2.-1.;
    let edge=saturate((depth-eye)*1.45)*smoothstep(.65,3.1,eye);
    let tile=vec2f(floor(fract(shape.y)*2.),floor(fract(shape.y*3.)*2.));
    let st=(tc+tile)*.5;
    let dust=textureSample(smoke,tex,st).r;
    let mask=textureSample(field,tex,st*1.2+(t+1.253)*vec2f(.04,.08)).r;
    let glow=textureSample(pale,tex,tc).r;
    let line=textureSample(spark,tex,tc).r;
    if(shape.z==0.){
        let p=q*2.79+shape.y+vec2f(.21,-.39)*u;
        let n=exTalusNoise(p);
        let k=vec2f(p.x*.81-p.y*.59,p.x*.59+p.y*.81);
        let m=exTalusNoise(k*2.18+n+u*.73);
        let h=exTalusNoise(p*5.1+m-.37*u);
        let f=.53*n+.32*m+.15*h;
        let w=saturate(1.-dot(q,q));
        var a=smoothstep(.01,.29,w)*smoothstep(.01,.11,u)*(1.-smoothstep(.21,.98,u));
        a*=smoothstep(.16,.76,f+w*.41-.22*u)*w*edge*.57;
        let c=vec3f(.139,.151,.17)*(.52+.67*f+.31*q.y);
        return vec4f(c*a,a);
    }
    if(shape.z==1.){
        let c=mix(vec3f(.48,.74,.97),vec3f(.91,.98,1.),smoothstep(0.,1.,glow));
        return vec4f(c*(1.1*glow*.8*(1.-u)),0.);
    }
    if(shape.z==2.){
        let c=mix(vec3f(.30,.72,1.),vec3f(.86,.96,1.),smoothstep(.2,.8,line));
        return vec4f(c*(3.8*line*saturate(2.-2.*u)),0.);
    }
    let alpha=.55*saturate(u/.08)-.25*saturate((u-.08)/.42)-.3*saturate((u-.5)/.5);
    let threshold=1.30-1.6*alpha;
    let opacity=saturate(dust*1.2)*smoothstep(threshold-.3,threshold+.3,mask)*saturate((depth-eye)/1.2);
    let c=mix(vec3f(.05,.055,.065),vec3f(.22,.24,.27),smoothstep(0.,1.,dust));
    return vec4f(c*opacity,opacity);
}` + noise

function stoneShape() {
  const points: number[] = []
  const ring = [
    [-0.61, 0.04, -0.17],
    [-0.21, -0.035, -0.51],
    [0.46, -0.08, -0.32],
    [0.53, 0.01, 0.24],
    [-0.15, 0.12, 0.47],
  ]
  for (let i = 0; i < ring.length; i++)
    for (const top of [
      [-0.18, 0.38, 0.02],
      [0.18, -0.27, 0.05],
    ]) {
      const a = ring[i],
        b = ring[(i + 1) % 5]
      const test = new T.Vector3().fromArray(a)
      const n = new T.Vector3().fromArray(b).sub(test).cross(new T.Vector3().fromArray(top).sub(test))
      if (n.dot(test) < 0) points.push(...a, ...top, ...b)
      else points.push(...a, ...b, ...top)
    }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  geo.computeVertexNormals()
  return geo
}

interface Chip {
  p: T.Vector3
  v: T.Vector3
  scale: T.Vector3
  spin: T.Vector3
  q: T.Quaternion
  t: number
  land: number
}

// Contact points in the local frame of the cast. The four pale flashes come from
// separate impacts of GiantPart on the newly cut face, not the travelling wave.
export function talus(root: T.Group, c: Cast, art: Atlas, depth: T.Node<'float'> | null) {
  const contacts = [
    [205, -4.1, 1.35, 18.1, 1.05, 0],
    [206, 4.4, 2.05, 26.4, 1.34, 0],
    [206.66, -14.1, 7.66, 39.18, 5, 1],
    [207, 0, 2.4, 56.3, 1.35, 0],
    [225.3, -11.82, 11.56, 44.21, 4.9, 1],
    [247.1, -1.84, 6.91, 40.03, 4.4, 1],
    [252.4, -11.55, 9.5, 44.22, 4.6, 1],
  ]
  const r = seeded(12277)
  function sphere() {
    const axis = new T.Vector3()
    do {
      axis.set(2 * r() - 1, 2 * r() - 1, 2 * r() - 1)
    } while (axis.lengthSq() > 1)
    return axis
  }
  const pos: number[] = [],
    vel: number[] = [],
    attr: number[] = []
  const chips: Chip[] = []
  function emit(p: T.Vector3, v: T.Vector3, t: number, life: number, size: number, kind: number, drag = 0) {
    pos.push(p.x, p.y, p.z, t)
    vel.push(v.x, v.y, v.z, life)
    attr.push(size, r() * 27, kind, drag)
  }
  for (const [frame, x, y, z, size, heavy] of contacts) {
    const time = frame / 30,
      p = c.B(x, y, z),
      radius = Math.sqrt(size)
    const n = heavy ? up : c.V(0.1, 0.72, 0.6).normalize()
    for (let i = 0; i < (heavy ? 16 : 10) && chips.length < 80; i++) {
      const s = sphere()
      const dir = s
        .clone()
        .multiplyScalar(1.15)
        .addScaledVector(n, 0.88)
        .addScaledVector(up, 0.45)
        .normalize()
      const scale = radius * (0.075 + 0.215 * r()) * (i < 2 ? 1.42 : 1)
      const start = p
        .clone()
        .addScaledVector(n, 0.32 + scale)
        .addScaledVector(s, radius * 0.45)
      const v = dir.multiplyScalar(2.2 + 4.6 * r()).addScaledVector(up, 1.1 + 2.3 * r())
      const q = new T.Quaternion().setFromAxisAngle(sphere().normalize(), r() * Math.PI * 2)
      const stretch = new T.Vector3(1, 0.42 + 0.68 * r(), 0.48 + 0.6 * r()).multiplyScalar(scale)
      const land = (v.y + Math.sqrt(v.y * v.y + 19.62 * Math.max(0, start.y - scale * 0.31))) / 9.81
      chips.push({ p: start, v, scale: stretch, spin: sphere().multiplyScalar(8), q, t: time, land })
    }
    for (let i = 0; i < (heavy ? 11 : 7); i++) {
      const s = sphere()
      s.y *= 0.56
      const start = p
        .clone()
        .addScaledVector(n, 0.42)
        .addScaledVector(s, radius * 0.52)
      const v = s
        .multiplyScalar(1.6)
        .addScaledVector(n, 0.61)
        .addScaledVector(up, 0.49)
        .multiplyScalar(radius)
      const life = (1.07 + 1.23 * r()) * (heavy ? 1.32 : 1)
      emit(start, v, time + 0.019 * i, life, radius * (0.85 + 0.97 * r()) * (heavy ? 1.43 : 1), 0)
    }
    if (!heavy) continue
    const glint = p.clone().addScaledVector(up, 0.31)
    const from = c.sample(time).marks.view
    if (from) glint.addScaledVector(from.clone().sub(glint).normalize(), 0.52 * size)
    emit(glint, new T.Vector3(), time, 0.18, 2.65 * size, 1)
    for (let i = 0; i < 9; i++) {
      const dir = sphere().multiplyScalar(0.62).addScaledVector(n, 1).normalize()
      const start = p
        .clone()
        .addScaledVector(sphere(), 0.5 * size)
        .addScaledVector(up, 0.65)
      emit(
        start,
        dir.multiplyScalar(1.5 + 4.5 * r()),
        time,
        1.1 + 0.9 * r(),
        size * (1.6 + 1.6 * r()),
        3,
        2.2,
      )
    }
    for (let i = 0; i < 5; i++) {
      const dir = sphere()
      const start = p.clone().addScaledVector(dir, size * 0.6)
      emit(
        start,
        dir.normalize().multiplyScalar(0.5 + 2 * r()),
        time,
        0.8 + 0.6 * r(),
        size * (1.2 + r()),
        3,
        1.5,
      )
    }
    for (let i = 0; i < 12; i++) {
      const dir = sphere().multiplyScalar(0.78).addScaledVector(n, 1).normalize()
      emit(
        glint.clone().addScaledVector(dir, size * 0.3),
        dir.multiplyScalar(6 + 10 * r()),
        time,
        0.2 + 0.3 * r(),
        size * (0.054 + 0.066 * r()),
        2,
      )
    }
  }
  const clock = uniform(0)
  const cloudMesh = instancedQuad(pos.length / 4)
  const stream = (name: string, values: number[]) => {
    cloudMesh.setAttribute(name, new T.InstancedBufferAttribute(new Float32Array(values), 4))
    return attribute(name, 'vec4')
  }
  const birth = stream('birth', pos),
    velocity = stream('speed', vel),
    size = stream('shape', attr)
  const material = rawMaterial()
  material.name = 'EX pulverized stone'
  const pale = texture(art.Pale)
  material.positionNode = wgslFn<T.Node[]>(drift)(uv(), birth, velocity, size, clock, cameraWorldMatrix)
  material.fragmentNode = wgslFn<T.Node[]>(cloud)(
    uv(),
    birth,
    velocity,
    size,
    clock,
    depth ?? float(1e5),
    positionView.z.negate(),
    pale,
    texture(art.Spark),
    texture(art.Smoke),
    texture(art.Cloud),
    pale,
  )
  const clouds = new T.Mesh(cloudMesh, material)
  clouds.renderOrder = -6
  clouds.frustumCulled = false
  clouds.layers.set(2)

  const shape = stoneShape()
  const grit = texture(art.Grit)
  const states = new T.InstancedBufferAttribute(new Float32Array(chips.length), 1)
  shape.setAttribute('spent', states)
  const crust = rawMaterial(true)
  crust.name = 'EX quarry fragments'
  crust.side = T.FrontSide
  crust.fragmentNode = wgslFn<T.Node[]>(shard)(
    positionGeometry,
    normalWorld,
    attribute('spent', 'float'),
    grit,
    grit,
  )
  const pieces = new T.InstancedMesh(shape, crust, chips.length)
  pieces.frustumCulled = false
  root.add(clouds, pieces)
  const m = new T.Matrix4(),
    p = new T.Vector3(),
    axis = new T.Vector3(),
    q = new T.Quaternion()
  function update(t: number) {
    clouds.visible = pieces.visible = t > contacts[0][0] / 30
    if (!clouds.visible) return
    clock.value = t
    let n = 0
    for (const b of chips) {
      const age = t - b.t,
        contact = Math.min(b.land, age)
      const spend = clamp(Math.max((age - 3.65) / 0.65, (age - Math.max(0.75, b.land + 0.48)) / 0.82), 0, 1)
      if (age < 0 || spend >= 1) continue
      p.copy(b.p).addScaledVector(b.v, contact)
      p.y -= 4.905 * contact * contact
      if (age > contact) {
        const dt = age - contact
        const drag = 0.11 * (1 - Math.exp(-dt * 5))
        p.x += drag * b.v.x
        p.z += drag * b.v.z
        p.y += Math.max(0, 1.7 * dt - 4.905 * dt * dt)
      }
      q.setFromAxisAngle(axis.copy(b.spin).normalize(), b.spin.length() * contact).multiply(b.q)
      pieces.setMatrixAt(n, m.compose(p, q, b.scale))
      states.setX(n++, spend)
    }
    pieces.count = n
    pieces.instanceMatrix.needsUpdate = states.needsUpdate = true
  }
  return {
    update,
    dispose() {
      clouds.removeFromParent()
      pieces.removeFromParent()
      pieces.dispose()
      crust.dispose()
      material.dispose()
      shape.dispose()
      cloudMesh.dispose()
    },
  }
}

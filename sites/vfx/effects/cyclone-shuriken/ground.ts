import * as T from 'three/webgpu'
import { attribute, cameraPosition, positionWorld, uniform, wgslFn } from 'three/tsl'
import type { Motion } from './motion.ts'
import { bindings, smooth, TAU, transparent } from './data.ts'
import type { Bank } from './data.ts'

// SC/FX/GroundScar, ImpactCrust and the scorched stone in Env_ArenaFloor.
// The host uses a continuous reflective plane. Trace the recessed cut in a
// small local height field so the well occludes its far side at grazing angles.
const grade = wgslFn<T.Node[]>(`
fn bladeScar(uv:vec2f,world:vec3f,eye:vec3f,phase:vec4f,event:vec4f,axis:vec4f,bed:vec4f,
  field:texture_2d<f32>,fs:sampler,map:texture_2d<f32>,ms:sampler)->vec4f{
  let ageUnscaled=phase.x-event.x+1./60.;
  let life=event.y;
  let kind=event.z;
  let seed=event.w;
  let fade=saturate((1.-distance(eye,world)/320.)*4.);
  let outer=vec3f(.62*.083,.95*.18,.29);
  let tint=select(vec3f(.62,.95,1.),outer,kind>.5);
  if(phase.x<event.x){discard;}
  let retired=kind<.5 && phase.x>=phase.w;
  let age=select(ageUnscaled,life*.62+phase.x-phase.w+1./60.,retired);
  if(kind>1.5){
    if(age>life){discard;}
    let d0=textureSampleBias(map,ms,uv,-2.25).r;
    let uvNoise=uv*1.7+seed*vec2f(3.71,1.93);
    let n=textureSample(map,ms,uvNoise).a;
    let n2=textureSample(map,ms,uvNoise*2.3+.37).a;
    let d=d0*smoothstep(0.,.2,age/.09*1.2-uv.x);
    let a=saturate(age/life);
    let flash=exp(-age*9.);
    let shrink=smoothstep(.3,.95,a);
    let th=mix(.2,.3,saturate(age/.25))+shrink*.56;
    let energy=smoothstep(th,th+.1,d+(n-.5)*(.1+.5*shrink))*(1.-smoothstep(.86,.97,a));
    let core=smoothstep(th+.16,th+.34,d)*.85*mix(1.,.35,shrink);
    let breathe=1.-.3*(.5+.5*sin(phase.y*(7.+seed*5.)+seed*40.+n2*9.))*saturate(age*3.);
    let color=mix(tint,vec3f(.29*1.15),core);
    var light=color*energy*(5.44*mix(1.,.6,shrink)+5.*flash)*breathe;
    let warm=d*(1.-smoothstep(.35,.92,a))*(.5+.5*n)*3.;
    light+=tint*warm*.5*(1.+3.*flash);
    let bloom=saturate(1.-abs(uv.y-.5)*2.6)*sin(saturate(uv.x)*3.14159);
    light+=tint*bloom*bloom*flash*.9;
    let gone=smoothstep(.8,1.,a)*1.05;
    let eat=n*.72+d*.28;
    let keep=smoothstep(gone-.06,gone+.02,eat)*step(1e-4,1.05-gone);
    let dark=smoothstep(.03,.22,d+(n2-.5)*.10)*.86*keep;
    let ember=saturate(1.-abs(eat-gone-.03)/.05)*step(.02,gone)*smoothstep(.08,.3,d);
    light+=tint*ember*.7*(1.-smoothstep(.9,1.,a));
    return vec4f((vec3f(.012,.012,.016)*dark+light*keep)*fade,dark*fade);
  }
  let f=vec2f(1.,-1.);
  let start=world.xz*f;
  let address=(start-bed.xy)*bed.z;
  let top=textureSampleLevel(field,fs,address,0.).r;
  var hit=start;
  if(top>.012 && eye.y>0.){
    let dir=(start-eye.xz*f)/max(.05,eye.y);
    let shift=dir*1.48*bed.z;
    let inc=min(.0625,.72/max(.01,1.48*length(dir)));
    var delta=top;
    var ray=0.;
    for(var i=0;i<16;i++){
      ray+=inc;
      let h=textureSampleLevel(field,fs,address+shift*ray,0.).r-ray;
      if(h<0.){ray-=inc*(-h)/max(.0001,delta-h);break;}
      delta=h;
    }
    hit+=dir*1.48*ray;
  }
  let coord=(hit-bed.xy)*bed.z;
  let depth=textureSampleLevel(field,fs,coord,0.).r;
  let scorch=smoothstep(.012,.091,depth);
  let off=vec2f(.72*bed.z,0.);
  let dx=textureSampleLevel(field,fs,coord+off,0.).r-textureSampleLevel(field,fs,coord-off,0.).r;
  let dz=textureSampleLevel(field,fs,coord+off.yx,0.).r-textureSampleLevel(field,fs,coord-off.yx,0.).r;
  let normal=normalize(vec3f(dx*1.48,1.44,dz*1.48));
  let c=vec2f(dot(hit,vec2f(.813,.582)),dot(hit,vec2f(-.582,.813)));
  let strata=scarNoise(c*.83+vec2f(.43,2.13));
  let grit=scarNoise(c*4.23+strata*2.4);
  let dust=scarNoise(hit*13.47+grit*.53);
  let crack=1.56*(strata-.5)+1.17*(grit-.5)+.67*(dust-.5);
  let d=depth*1.35;
  let lip=(1.-smoothstep(.013,.108,abs(d-.144+.082*crack)))*smoothstep(-.43,.57,crack);
  let darkStone=vec3f(.009,.012,.022)*(.73+.28*crack)*(.66+.34*saturate(1.-d));
  let blend=smoothstep(.012,.32,d)*.89;
  let shade=.74+.61*saturate(dot(normal,vec3f(-.49,.72,.48)));
  let raw=.10+.31*grit+.16*dust;
  var stone=(darkStone*blend+vec3f(.165,.039,.014)*lip)*shade;
  stone*=.51+raw*vec3f(1.95,2.75,4.61);
  stone+=raw*vec3f(.21,.07,.026)*smoothstep(.018,.19,depth)*(.53+.52*strata);
  let groove=vec4f(stone*select(.63,.31,kind>.5),1.)*scorch*(1.-smoothstep(14.,16.,ageUnscaled));
  if(age>life){return groove;}
  let grow=select(1.8,0.,kind>.5 || retired);
  let t=saturate((age-grow)/(life-grow));
  let v=hit-axis.xy;
  let angle=atan2(dot(v,vec2f(-axis.w,axis.z)),dot(v,axis.zw));
  let radius=select(phase.z,phase.z*4.,kind>.5);
  let halfBand=select(.264,.36,kind>.5)*phase.z;
  let q=(length(v)-radius)/halfBand;
  let u=fract(angle/6.283185);
  let domain=vec2f(cos(angle),sin(angle))*3.*(1.+.18*q)+seed*vec2f(4.7,9.2);
  let n=textureSampleLevel(map,ms,fract(domain),0.).a;
  let grain=textureSampleLevel(map,ms,fract(domain*3.71+.37),0.).a;
  let rough=(n-.5)*.14+(grain-.5)*.061;
  let s=abs(q+rough);
  let cover=1.-smoothstep(.48,.94,s+rough);
  let core=(1.-smoothstep(.026,.128,s))*(.34+.66*n);
  let edge=(1.-smoothstep(.022,.145,abs(s-.51+rough)))*smoothstep(.21,.74,grain);
  let gate=select(smoothstep(0.,.12,age/.21-u),smoothstep(0.,.15,age),kind>.5);
  let motion=pow(saturate(.5+.5*cos(6.283185*(3.*u+min(age,grow)*4.3))),7.);
  let remain=(1.-smoothstep(.68,1.,t+.27*(.5-n)+.13*(.5-grain)))*(1.-smoothstep(.92,1.,t));
  let cool=1.-smoothstep(.14,.86,t+.23*(.5-grain));
  let visible=gate*remain*fade;
  let alpha=saturate(cover*.86*(.82+.21*grain)+edge*.26);
  let pulse=exp2(-age*6.7);
  let glint=mix(tint,vec3f(1.,.95,.87),.26*pulse);
  var emission=glint*core*(.36+.58*motion+.43*pulse)*3.2+tint*edge*(.39+.61*motion);
  emission+=tint*cover*.5*(.16+.36*pulse)*n;
  let soil=vec3f(.003,.002,.003)*alpha+vec3f(.061,.044,.036)*edge*(1.-cool);
  let overlay=vec4f(soil+emission*cool,alpha)*visible;
  return overlay+groove*(1.-overlay.w);
}
fn scarHash(at:vec2f)->f32{
  let p=fract(vec3f(at,7.3)*.3183099+.1)*17.;
  return fract(p.x*p.y*p.z*(p.x+p.y+p.z));
}
fn scarNoise(at:vec2f)->f32{
  let i=floor(at);
  let q=fract(at);
  let f=q*q*(3.-2.*q);
  return mix(mix(scarHash(i),scarHash(i+vec2f(1.,0.)),f.x),
    mix(scarHash(i+vec2f(0.,1.)),scarHash(i+1.),f.x),f.y);
}`)

export function ground(root: T.Group, bank: Bank, m: Motion) {
  const { target: p, radius: r } = m
  const x = p.x,
    z = -p.z
  const dir = m.direction.clone().setY(0).normalize()
  const axis = uniform(new T.Vector4(x, z, dir.x, -dir.z))
  const size = Math.ceil(9 * r + 12)
  const x0 = Math.floor(x - size / 2),
    z0 = Math.floor(z - size / 2)
  const bed = uniform(new T.Vector4(x0 - 0.5, z0 - 0.5, 1 / size, 0))
  const pixels = new Uint8Array(size * size)
  const floor = new T.DataTexture(pixels, size, size, T.RedFormat)
  floor.magFilter = floor.minFilter = T.LinearFilter
  floor.needsUpdate = true
  const cycle = (v: number) => v - Math.floor(v)
  const hash = (x: number, z: number) => cycle(Math.sin(56.953 * x + 79.281 * z) * 12345.678)
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const u = x0 + i,
        v = z0 + j
      const k = Math.hypot(u - x, v - z) / r
      const d = Math.min(Math.abs(k - 1) / 0.264, Math.abs(k - 4) / 0.36)
      const chip = hash(u, v) - 0.5
      const depth = 0.45 * smooth(0, 1, 1 - d + chip * 0.16) * (1 + chip * 0.29)
      pixels[j * size + i] = Math.round(depth * 255)
    }

  const position: number[] = [],
    uv: number[] = [],
    data: number[] = [],
    indices: number[] = []
  function point(
    x: number,
    z: number,
    u: number,
    v: number,
    start: number,
    life: number,
    kind: number,
    seed: number,
  ) {
    position.push(x, 0.03, -z)
    uv.push(u, v)
    data.push(start, life, kind, seed)
  }
  function link() {
    const i = position.length / 3 - 1
    indices.push(i - 3, i, i - 1, i - 3, i - 2, i)
  }
  for (let kind = 0; kind < 2; kind++) {
    const radius = kind ? r * 4 : r
    const band = (kind ? 0.36 : 0.264) * r + 1.35
    const count = Math.min(288, Math.max(48, Math.ceil((TAU * radius) / 0.79)))
    for (let j = 0; j <= count; j++) {
      const a = (TAU * j) / count
      const dx = dir.x * Math.cos(a) + dir.z * Math.sin(a)
      const dz = -dir.z * Math.cos(a) + dir.x * Math.sin(a)
      for (let side = 0; side < 2; side++) {
        const d = radius + band * (2 * side - 1)
        point(
          x + d * dx,
          z + d * dz,
          j / count,
          side,
          kind ? m.burst : m.cut,
          kind ? 4.5 : 5.8,
          kind,
          cycle(x * 0.149 + z * 0.733),
        )
      }
      if (j > 0) link()
    }
  }
  for (const { dx, dz, length: len, life, seed } of m.gashes) {
    for (let j = 0; j < 2; j++)
      for (let k = 0; k < 2; k++) {
        const depth = 4 * r - (k - 0.5) * 0.23 * r
        const offset = (j - 0.5) * len
        point(x + depth * dx + offset * dz, z + depth * dz - offset * dx, j, k, m.burst, life, 2, seed)
      }
    link()
  }

  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(position, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geo.setAttribute('impact', new T.Float32BufferAttribute(data, 4))
  geo.setIndex(indices)
  const mat = transparent('GroundScar')
  const retireAt = m.hits.filter(hit => hit.t > m.cut + 0.005)[6]?.t ?? m.cut + 0.91667
  const phase = uniform(new T.Vector4(0, 0, r, retireAt))
  mat.fragmentNode = grade(
    attribute('uv', 'vec2'),
    positionWorld,
    cameraPosition,
    phase,
    attribute('impact', 'vec4'),
    axis,
    bed,
    ...bindings(floor),
    ...bindings(bank.maps.GroundScar),
  )
  const mesh = new T.Mesh(geo, mat)
  mesh.name = mat.name
  mesh.layers.set(2)
  mesh.renderOrder = 2910
  root.add(mesh)
  return {
    draw(t: number, clock: number) {
      mesh.visible = t >= m.cut && t <= m.burst + 16
      phase.value.x = t
      phase.value.y = clock
    },
    dispose() {
      geo.dispose()
      mat.dispose()
      floor.dispose()
    },
  }
}

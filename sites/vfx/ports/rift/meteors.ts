import * as T from 'three/webgpu'
import * as N from 'three/tsl'
import { Layer, shade } from './shared.ts'
import type { Meteor, Moment, Trace } from './timeline.ts'

// Rest geometry contains the parameters of the tail ribbon and a separate
// four-pointed head. Each instance carries the original recorded flight.
const flight = `
fn flight(v:vec3f,a:vec3f,via:vec3f,b:vec3f,path:vec4f,light:vec4f,arrival:f32,clock:f32,cam:mat4x4f)->vec4f {
  let age=clock-path.x;
  let fly=path.y;
  let angular=light.z>.5;
  let bent=light.w>.5;
  let fadeTime=select(.8,.5,angular);
  if(age<=0.||age>=fly+fadeTime||(clock>=arrival&&v.z>.5)){return vec4f(0.);}
  let eye=cam[3].xyz;
  let k=saturate(age/fly);
  let s=k*(.62+.38*k);
  let after=saturate((age-fly)/fadeTime);
  let tail=mix(max(0.,s-select(.8,.55,angular)),1.,after*after);
  let fade=(1.-after)*saturate(age/.08)*light.x;
  if(v.z<.5){
    let u=v.x; let sj=mix(tail,s,u);
    let p=pathPoint(a,via,b,sj,bent);
    let dir=normalize(pathPoint(a,via,b,sj+.01,bent)-pathPoint(a,via,b,sj-.01,bent));
    let d=distance(eye,p);
    let kd=select(clamp(d/90.,.3,2.4),d,angular);
    // Reversing the cross-product accounts for the source Z reflection.
    let side=normalize(cross(eye-p,dir))*(path.z*kd*mix(.35,1.,u));
    return vec4f(p+side*v.y,fade);
  }
  let p=pathPoint(a,via,b,s,bent);
  let d=distance(eye,p);
  let kh=select(clamp(d/90.,.3,2.4),d,angular);
  let size=path.w*kh*(1.+.25*sin(clock*31.+light.y))*mix(.5,1.,saturate(age/.15));
  let q=v.xy*2.-vec2f(1.);
  return vec4f(p+(cam[0].xyz*q.x+cam[1].xyz*q.y)*size,fade);
}
fn pathPoint(a:vec3f,via:vec3f,b:vec3f,s:f32,bent:bool)->vec3f {
  let u=1.-s;
  return select(mix(a,b,s),a*(u*u)+via*(2.*u*s)+b*(s*s),bent);
}`

const light = `
fn meteorLight(v:vec3f,fade:f32)->vec4f {
  let coreColor=vec3f(3.,3.3,3.8);
  let bodyColor=vec3f(.16,.55,2.4);
  let fringeA=vec3f(.05,.9,1.4);
  let fringeB=vec3f(.7,.2,1.6);
  var col:vec3f;
  if(v.z<.5){
    let y=v.y; let ay=abs(y);
    let along=pow(saturate(v.x),1.6);
    let core=exp(-ay*ay*60.)*along*along;
    let body=exp(-ay*ay*7.)*along;
    let side=smoothstep(.25,.8,ay)*(1.-ay)*along;
    col=coreColor*core+bodyColor*body+mix(fringeB,fringeA,step(0.,y))*side*.8;
    col*=smoothstep(0.,.04,v.x)*(1.-smoothstep(.985,1.,v.x));
  }else{
    let d=v.xy*2.-vec2f(1.);
    let r=length(d); let a=abs(d);
    let spikes=exp(-a.y*46.)*exp(-a.x*3.2)+exp(-a.x*46.)*exp(-a.y*3.2);
    let q=abs(vec2f(d.x+d.y,d.x-d.y))*.7071;
    let diag=(exp(-q.y*60.)*exp(-q.x*7.)+exp(-q.x*60.)*exp(-q.y*7.))*.35;
    let heart=exp(-r*r*90.);
    let halo=exp(-r*5.)*.30;
    let edge=saturate(1.-r);
    col=(coreColor*(heart*1.6+spikes+diag)+bodyColor*(halo+spikes*.6))*edge;
    col+=mix(fringeB,fringeA,step(0.,d.x))*spikes*smoothstep(.25,.7,r)*.5*edge;
  }
  return vec4f(col*fade*vec3f(1.10,1.02,.88),1.);
}`

function swarm(meteors: Meteor[], steps: number) {
  const geo = new T.InstancedBufferGeometry()
  const v: number[] = [],
    indices: number[] = []
  for (let i = 0; i <= steps; i++) {
    const u = i / steps
    v.push(u, -1, 0, u, 1, 0)
    const q = i * 2
    if (i) indices.push(q - 2, q - 1, q + 1, q - 2, q + 1, q)
  }
  const j = v.length / 3
  v.push(0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1)
  indices.push(j, j + 1, j + 2, j, j + 2, j + 3)
  geo.setAttribute('position', new T.Float32BufferAttribute(v, 3))
  geo.setIndex(indices)
  const add = (name: string, n: number, data: (m: Meteor) => number[]) => {
    geo.setAttribute(name, new T.InstancedBufferAttribute(new Float32Array(meteors.flatMap(data)), n))
  }
  add('launchPoint', 3, m => m.from.toArray())
  add('bendPoint', 3, m => (m.via ?? m.from).toArray())
  add('impactPoint', 3, m => m.to.toArray())
  add('params', 4, m => [m.start, m.fly, m.width, m.head])
  add('power', 4, m => [m.bright, m.seed, Number(m.kind === 3), Number(!!m.via)])
  add('arrival', 1, m => [m.landClock ?? m.start + m.fly])
  geo.instanceCount = meteors.length
  return geo
}

export function meteors(layer: Layer, trace: Trace) {
  const clock = N.uniform(0)
  const motion = (
    shade(
      flight,
      N.positionGeometry,
      N.attribute('launchPoint', 'vec3'),
      N.attribute('bendPoint', 'vec3'),
      N.attribute('impactPoint', 'vec3'),
      N.attribute('params', 'vec4'),
      N.attribute('power', 'vec4'),
      N.attribute('arrival', 'float'),
      clock,
      N.cameraWorldMatrix,
    ) as T.Node<'vec4'>
  ).toVar()
  const groups = [{ name: 'Skyward', list: [trace.launch], steps: 10, fade: 0.5 }]
  if (trace.meteors.length)
    groups.push({
      name: 'Meteor rain',
      list: trace.meteors,
      steps: trace.meteors.some(m => m.via) ? 10 : 1,
      fade: 0.8,
    })
  const batches = groups.map(({ name, list, steps, fade }) => {
    const mesh = layer.mesh(
      name,
      swarm(list, steps),
      120,
      shade(light, N.positionGeometry, N.varying(motion.w)),
    )
    mesh.material.positionNode = motion.xyz
    return {
      mesh,
      start: Math.min(...list.map(m => m.start)),
      end: Math.max(...list.map(m => m.start + m.fly + fade)),
    }
  })
  return (m: Moment) => {
    clock.value = m.clock
    for (const b of batches) b.mesh.visible = m.clock >= b.start && m.clock < b.end
  }
}

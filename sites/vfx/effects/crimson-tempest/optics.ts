import * as T from 'three/webgpu'
import {
  cameraFar,
  cameraPosition,
  cameraProjectionMatrix,
  cameraProjectionMatrixInverse,
  cameraViewMatrix,
  cameraWorldMatrix,
  positionGeometry,
  screenSize,
  screenUV,
  uniform,
  vec4,
  viewportTexture,
  wgslFn,
} from 'three/tsl'
import { common } from './constants.ts'
import type { Timeline } from './constants.ts'
import type { Frame } from '../../stage/cast.ts'

const arena = /* wgsl */ `
fn vesperFog(uv:vec2f,scene:vec3f,z:f32,far:f32,ro:vec3f,invProj:mat4x4f,invView:mat4x4f,t:f32) -> vec4f {
  let ray=invProj*vec4f(2.*uv.x-1.,1.-2.*uv.y,0.,1.);
  let q=(ro+(invView*vec4f(ray.xyz*(z/max(.00001,-ray.z)),0.)).xyz)*vec3f(1.,1.,-1.);
  let gate=smoothstep(0.,1.03,t)*(1.-smoothstep(6.88,8.96,t));
  let sky=z>=far*.999;
  let zone=select(mix(.44,1.,exp2(-dot(q,q)*.00046)),1.,sky);
  var c=scene*(1.-vec3f(.29,.345,.28)*gate*zone);
  if(!sky){
    let a=t-1.68;
    let r=length(q.xz);
    let d2=dot(q,q);
    let x=smoothstep(-.032,.006,a)*exp(-max(0.,a)*5.6);
    let core=exp2(-d2*.014)*smoothstep(-.28,.03,a)*gate;
    let h=exp2(-abs(q.y)*.68);
    let wave=exp2(-abs(r-max(a,0.)*31.)*1.92)*h*smoothstep(-.01,.01,a)*(1.-smoothstep(.19,.68,a));
    let theta=atan2(q.z,q.x)-t*7.45;
    let swirl=pow(saturate(.47+.53*sin(theta*3.+r*1.21+sin(r*4.+t*3.3))),3.);
    let glow=core*(.18+.34*swirl)+wave*1.26+x*exp2(-.005*d2)*1.47;
    // The shared wet floor already receives the reflected volume and the
    // point light. Restrict the additional glow to the affected surface.
    let contact=exp2(-abs(q.y)*1.52)*(1.-smoothstep(6.,12.,r));
    c+=(.39+min(vec3f(2.),c*4.))*vec3f(1.5,.122,.027)*glow*contact*.22;
  }
  return vec4f(c,1.);
}
`

const wake = /* wgsl */ `
fn vesperWake(uv:vec2f,depth:f32,res:vec2f,origin:vec3f,hero:vec3f,proj:mat4x4f,view:mat4x4f,
  t:f32,game:f32,impact:f32,distortion:f32,first:vec4f,second:vec4f,scene:texture_2d<f32>,sceneS:sampler) -> vec4f {
  let aspect=vec2f(res.x/res.y,1.);
  let p=uv*aspect;
  let matrix=proj*view;
  let focal=proj[1][1]*.5;
  let centre=projectEye(origin,matrix,aspect);
  var offset=vec2f(0.);
  if(t>1.1 && t<1.765){
    let h=1.98+25.*(1.-max(0.,(t-1.14)/.54));
    let path=dropPath(h);
    let head=origin+vec3f(path.x,h,-path.y);
    let power=6.4*saturate((t-1.1)/.12)*saturate((1.765-t)/.085);
    let a=projectEye(head,matrix,aspect);
    let b=projectEye(head+vec3f(0.,2.56,0.),matrix,aspect);
    offset+=current(p,depth,a,b,vec4f(3.63,power,t*20.,.71),focal);
  }
  if(first.y>.08) {offset+=current(p,depth,centre,centre,first,focal);}
  if(second.y>.08) {offset+=current(p,depth,centre,centre,second,focal);}
  var result=uv;
  if(impact>=0. && impact<.45 && centre.z>.3) {
    let u=saturate(impact/.45);
    let rr=min(1.6,13.5*focal/centre.z);
    let r=rr*(1.-sq(1.-u));
    let strength=.039*sq(1.-u);
    let delta=p-centre.xy;
    let dist=length(delta)+1e-5;
    let n=delta/dist;
    let x=(dist-r)/max(rr*.16,.012);
    result-=n/aspect*(x*exp(-x*x)*2.33*strength);
    if(strength>.004 && r>.02) {
      let ratio=dist/r;
      if(ratio<1.1 && ratio>.21) {
        let phase=17.*game;
        let curl=sin(n.x*12.+phase)*sin(n.y*16.-.72*phase);
        let edge=(ratio-.78+.057*curl)*6.;
        let fade=smoothstep(.004,.039,strength)*smoothstep(.026,.135,r);
        offset+=(n*edge+vec2f(n.y,-n.x)*curl*.33)*exp2(-edge*edge)*fade*.0165;
      }
    }
  }
  let edgeDist=min(uv,1.-uv)*aspect;
  var gain=smoothstep(.001,.036,min(edgeDist.x,edgeDist.y));
  let actor=projectEye(hero+vec3f(0.,.74,0.),matrix,aspect);
  if(actor.z>.25){
    let scale=vec2f(1.,.49)/max(.005,min(.226,.57*focal/actor.z));
    let nearActor=(p-actor.xy)*scale;
    gain*=smoothstep(.61,1.26,min(length(nearActor),length(nearActor+offset*scale)));
  }
  result+=(offset/aspect)*(gain*inverseSqrt(1.+dot(offset,offset)*2150.));
  return textureSampleLevel(scene,sceneS,clamp(mix(uv,result,distortion),vec2f(0.),vec2f(1.)),0.);
}
${common}

fn projectEye(pos:vec3f,m:mat4x4f,aspect:vec2f) -> vec3f {
  let clip=m*vec4f(pos,1.);
  let xy=.5+vec2f(.5,-.5)*clip.xy/max(.00001,clip.w);
  return vec3f(xy*aspect,clip.w);
}
fn current(p:vec2f,depth:f32,a:vec3f,b:vec3f,shape:vec4f,focal:f32) -> vec2f {
  if(a.z<.65 || b.z<.45 || shape.y<.08){return vec2f(0.);}
  let ra=min(.38,shape.x*focal/a.z);
  let rb=min(.38,shape.x*focal/b.z);
  let bound=max(ra,rb);
  if(bound<.004 || any(abs(p-.5*(a.xy+b.xy))>.5*abs(a.xy-b.xy)+bound)){return vec2f(0.);}
  let strength=min(.024,min(1.96*shape.y/1080.,.29*bound))*saturate((a.z-.65)/1.65);
  let ab=b.xy-a.xy;
  let u=saturate(dot(p-a.xy,ab)/max(1e-7,dot(ab,ab)));
  let v=(p-a.xy-ab*u)/max(.002,mix(ra,rb,u));
  let rr=dot(v,v);
  if(rr>=1.){return vec2f(0.);}
  let front=1./mix(1./a.z,1./b.z,u)-shape.x*.72;
  let exposed=smoothstep(front-.54,front+.23,depth);
  let radial=sqrt(max(1e-7,rr));
  let n=v/radial;
  let clock=shape.z;
  let swirl=sin(6.4*v.x+3.6*v.y+u*11.+clock*1.3)*cos(5.8*v.y-2.2*v.x+clock*.87);
  let wave=radial-shape.w+.082*swirl;
  let compression=exp2(-wave*wave*36.)-.72*exp2(-52.*sq(wave-.225));
  let heat=sin(17.*v.y+u*31.+clock*1.84+swirl*2.)*.38+.62*swirl;
  let gate=smoothstep(.083,shape.w*.71,radial)*(1.-smoothstep(.78,1.,radial));
  return (n*(compression+.47*heat)+vec2f(n.y,-n.x)*(.57*heat))*gate*exposed*strength*(1.-.28*u);
}
`

function screenPass(name: string, order: number, fragment: T.Node) {
  const material = new T.MeshBasicNodeMaterial()
  material.vertexNode = vec4(positionGeometry.xy, 0, 1)
  material.fragmentNode = fragment
  material.fog = false
  material.transparent = true
  material.depthWrite = material.depthTest = false
  material.blending = T.NoBlending
  const mesh = new T.Mesh(new T.PlaneGeometry(2, 2), material)
  mesh.frustumCulled = false
  mesh.renderOrder = order
  mesh.layers.set(2)
  mesh.name = 'Vesper | ' + name
  return mesh
}

export function createOptics(
  centre: T.Node<'vec3'>,
  time: T.Node<'float'>,
  distanceZ: T.Node<'float'>,
  timing: Timeline,
) {
  const before = viewportTexture()
  const after = viewportTexture()
  const hero = uniform(new T.Vector3())
  const game = uniform(0)
  const impact = uniform(-1)
  const first = uniform(new T.Vector4())
  const second = uniform(new T.Vector4())
  const environment = screenPass(
    'storm shadow',
    1,
    wgslFn(arena)({
      uv: screenUV,
      scene: before.rgb,
      z: distanceZ,
      far: cameraFar,
      ro: cameraPosition.sub(centre),
      invProj: cameraProjectionMatrixInverse,
      invView: cameraWorldMatrix,
      t: time,
    }),
  )
  const air = screenPass(
    'refraction',
    90,
    wgslFn(wake)({
      uv: screenUV,
      depth: distanceZ,
      res: screenSize,
      origin: centre,
      hero,
      proj: cameraProjectionMatrix,
      view: cameraViewMatrix,
      t: time,
      game,
      impact,
      distortion: uniform(timing.art.airDistortion),
      first,
      second,
      scene: after,
      sceneS: after,
    }),
  )
  return {
    environment,
    air,
    before,
    after,
    draw(f: Frame, t: number) {
      hero.value.copy(f.hero)
      game.value = f.marks.game?.x ?? t
      // RadialBlurDriver uses unscaled time. Match the observed compression
      // ring during the impact stop, leaving the field's 45 Hz clock alone.
      const sinceImpact = t - timing.land.t
      impact.value = sinceImpact < 0 ? -1 : 0.009 + sinceImpact + 0.32 * (1 - Math.exp(-48 * sinceImpact))
      first.value.set(0, 0, 0, 0)
      second.value.set(0, 0, 0, 0)
      for (const h of timing.hits) {
        const age = t - h.t
        if (age < 0 || age > 0.54) continue
        const phase = Math.min(1, (age / 0.54) * 1.16)
        const span = (0.23 + phase * (2 - phase)) * 8 * 1.58
        const shock = 7.4 * (1 - phase * phase)
        const slot = h.i % 2 === 0 ? first : second
        slot.value.set(span, shock, (((h.i + 1) * 17) % 971) + age * 22, 0.48 + 0.18 * phase)
      }
      air.visible =
        timing.art.airDistortion > 0 &&
        t > 1.1 &&
        (impact.value < 0.45 || first.value.y > 0.08 || second.value.y > 0.08)
    },
  }
}

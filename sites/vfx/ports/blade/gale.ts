import * as T from 'three/webgpu'
import {
  attribute,
  cameraProjectionMatrix,
  Fn,
  modelViewMatrix,
  screenSize,
  uniform,
  varyingProperty,
  vec4,
  wgslFn,
} from 'three/tsl'
import { bladeLight, bindings, smooth, transparent } from './data.ts'
import type { Bank } from './data.ts'

// The five original grids. Displacements are evaluated in object space on the GPU.
// Thin filaments need only the two lateral edges, the others are folded full sheets.
function grid(kind: number, count: number, nx: number, ny: number) {
  const uv: number[] = [],
    ix: number[] = []
  for (let j = 0; j < count; j++) {
    const rows = (kind === 1 && j >= 5) || (kind === 2 && j === 3) ? 1 : ny
    for (let x = 0; x <= nx; x++)
      for (let y = 0; y <= rows; y++) {
        const k = uv.length / 4
        uv.push(x / nx, y / rows, j, kind)
        if (x === nx || y === rows) continue
        ix.push(k, k + rows + 1, k + 1, k + 1, k + rows + 1, k + rows + 2)
      }
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.BufferAttribute(new Float32Array((uv.length / 4) * 3), 3))
  geo.setAttribute('strand', new T.Float32BufferAttribute(uv, 4))
  geo.setIndex(ix)
  return geo
}

// WGSL implementation of the GaleFlow displacement, including finite widths at grazing angles.
// Two matrix columns carry clip coordinates and the interpolated phase/depth to TSL.
const vertex = wgslFn<T.Node[]>(`
fn bladeFlowVertex(uv0:vec4f,clock:vec4f,mv:mat4x4f,projection:mat4x4f,pixels:vec2f,profile:vec2f)->mat4x4f {
  let u=uv0.x; let v=uv0.y; let j=uv0.z; let kind=uv0.w;
  let t=clock.x; let fly=clock.z; let cut=clock.w;
  let y=v*2.-1.;
  let lens=length(mv[0].xyz);
  var p=vec3f(0.);
  var extra=vec2f(0.);
  if(kind>2.5){
    let eye=select(-1.,1.,dot(-mv[3].xyz,mv[1].xyz)>=0.);
    var view=vec3f(0.);
    if(kind<3.5){
      let core=j<.5;
      let theta=(j-1.)*1.5707963+.03;
      let src=select(polarG(.325,theta,.059*eye),vec3f(0.,.098*eye,0.),core);
      view=(mv*vec4f(src,1.)).xyz;
      let q=(uv0.xy*2.-1.)*vec2f(select(1.,1.45,core),1.);
      let r=select(.084,mix(.164,.121,fly),core);
      view+=vec3f(lens*r*q,0.);
      extra.x=select(.235,1.,core);
    }else{
      let age=saturate((t-.012*fract(j*.39)*7.)/(.26+.20*fract(j*.13)));
      let a=j*2.39996;
      let spread=sin(a*4.3+.2);
      let arc=mix(.53,1.21,fract(j*.42));
      let travel=(1.-age)*age;
      let anchor=polarG(.042+.69*age,a,spread*.008);
      let path=polarG(1.,a-.36,spread*.15);
      let hull=anchor+path*(age*.72+u*(.45+2.*travel))*.39*arc;
      view=(mv*vec4f(hull,1.)).xyz;
      let dir=normalize((mv*vec4f(path,0.)).xyz).xy;
      let tangent=dir*inverseSqrt(max(dot(dir,dir),1e-6));
      let px=2.*abs(view.z)/max(1.,abs(projection[1].y)*pixels.y);
      let radius=clamp(lens*.006*(.78+.31*fract(j*.381)),3.3*px,9.5*px);
      view+=vec3f(vec2f(-tangent.y,tangent.x)*y*radius,0.);
      extra=vec2f(smoothstep(0.,.135,age)*(1.-smoothstep(.5,1.,age)),age);
    }
    return clipG(projection*vec4f(view,1.),extra);
  }
  if(kind<.5){
    let r=.26+.71*u;
    let hw=.17*pow(saturate(1.-u),.6)*(.6+.4*smoothstep(0.,.25,u))+.004;
    let a=j*1.57079633+1.25*pow(abs(u),1.25)+profile.x*u*u;
    let tail=mix(1.03,1.29,fly)*(.72+.28*u)*profile.y;
    let behind=hw/r*.84+v*tail;
    p=polarG(r*(1.+.035*u*u)+v*.018,a+behind,.012*sin(v*4.2+j+u*3.6)*v);
  }else if(kind<1.5){
    if(j>12.5){
      if(cut<=0.){return clipG(vec4f(0.,0.,-1.,1.),extra);}
      let id=j-13.;
      let phase=cut*(2.08+.84*fract(.42*id))+id*.618034;
      let age=fract(phase);
      let seed=fract(.381966*id+floor(phase)*.473+.067);
      let speed=2.01+.93*fract(seed*3.71);
      let pt=curlPath(u,seed,age,speed);
      let next=curlPath(u+.003,seed,age,speed);
      let span=clamp(pixels.y*.0062,4.,10.)*(.76+.36*fract(id*.53));
      return clipG(ribbonClip(pt,next,y,span,pixels,projection*mv),vec2f(age,seed));
    }
    if(j>4.5){
      var p0=(mv*vec4f(crestPath(u,j,t),1.)).xyz;
      let p1=(mv*vec4f(crestPath(u+.002,j,t),1.)).xyz;
      let d=p1.xy-p0.xy;
      let px=2.*abs(p0.z)/max(1.,abs(projection[1].y)*pixels.y);
      let width=clamp(.021*lens,2.75*px,13.*px);
      p0+=vec3f(vec2f(-d.y,d.x)*inverseSqrt(max(1e-9,dot(d,d)))*y*width,0.);
      return clipG(projection*vec4f(p0,1.),extra);
    }
    let arc=2.9+.83*cos(j*3.16)+fly*.46;
    let a=j*2.513-t*(7.6+.48*j+sin(j*4.1))+u*arc;
    let rise=sin(a+j*2.72+t*2.26);
    let fold=sin(u*5.2+j*2.68-t*3.4);
    let span=(.15+.088*sin(j*2.1))*(.37+.63*sin(3.141593*u));
    let roll=1.25*fold+.9*rise+.45*y;
    let r=.946+j*.069+.139*u+.039*fold+y*span*cos(roll);
    let height=(.044+.039*j)*rise+.066*fold+.018*(j-2.)+y*span*sin(roll);
    p=polarG(r,a,height);
    extra=vec2f(fold,rise);
  }else{
    if(j>2.5){
      let age=saturate(t/.765);
      let radius=.04+1.025*(1.-(1.-age)*(1.-age));
      let theta=6.2831853*u-t*3.8;
      let pt=lipPath(theta,radius,t);
      let next=lipPath(theta+.001,radius,t);
      let width=clamp(pixels.y*.029,17.,45.)*smoothstep(.015,.23,age);
      return clipG(ribbonClip(pt,next,y,width,pixels,projection*mv),vec2f(age,theta));
    }
    let k=saturate((t-j*.034)/.765);
    let front=.04+1.025*(1.-(1.-k)*(1.-k));
    let a=6.2831853*u-t*3.8+1.53*j;
    let f=sin(a*3.+4.63*j-t*4.6);
    let lip=.085+.026*f+.032*j;
    let r=front*(1.-lip*v)*(1.-j*.104);
    let h=.013*sin(a*2.+3.*j)*v+.018*j*sin(a+1.8*j)+.018*(.54-v);
    p=polarG(r,a,h*front);
    if(j<.5){p.y+=(.235*p.z+.155*front)*(1.-.24*v);}
    if(j>1.5){
      if(t>=.322){return clipG(vec4f(0.,0.,-1.,1.),extra);}
      let windFront=.04+1.025*(1.-(1.-t/.765)*(1.-t/.765));
      let slip=a+.21*v+.055*f;
      let span=windFront*(.18+1.36*t+.033*f)*(.52+.54*v);
      p=polarG(span,slip,(.024*sin(slip*2.+v*2.)+.018*f)*windFront);
      p.y+=.235*p.z+.063*windFront;
    }
    extra=vec2f(k,f);
  }
  return clipG(projection*mv*vec4f(p,1.),extra);
}
fn clipG(clip:vec4f,extra:vec2f)->mat4x4f{
  return mat4x4f(clip,vec4f(extra,clip.w,0.),vec4f(0.),vec4f(0.));
}
fn ribbonClip(a:vec3f,b:vec3f,y:f32,width:f32,pixels:vec2f,mvp:mat4x4f)->vec4f{
  let p=mvp*vec4f(a,1.);
  let q=mvp*vec4f(b,1.);
  let d=(q.xy*p.w-p.xy*q.w)*pixels;
  let side=vec2f(-d.y,d.x)*inverseSqrt(max(1e-10,dot(d,d)));
  return p+vec4f(side*(2.*y*width*p.w)/pixels,0.,0.);
}
fn polarG(r:f32,a:f32,h:f32)->vec3f{return vec3f(cos(a)*r,h,-sin(a)*r);}
fn crestPath(u:f32,j:f32,t:f32)->vec3f{
  let a=j*2.4-t*(5.9+1.38*sin(j*2.41))+u*(1.67+.43*cos(j));
  let r=1.04+.224*fract(j*.57)+u*.145+.045*sin(3.*u+j+t*3.);
  let h=.194*sin(a+.76*j+t*1.7)+.073*cos(u*5.+j*3.47-t*3.66);
  return polarG(r,a,h);
}
fn curlPath(u:f32,seed:f32,age:f32,speed:f32)->vec3f{
  let h=age-u*(.38+.18*fract(seed*2.95));
  let a=seed*6.2831853-speed*(h-.26*h*h);
  let r=.993+fract(seed*5.34)*.135+.43*h+.105*h*h;
  let z=(.071+.17*fract(seed*2.3))*sin(1.21*a+seed*3.3)+.095*h*sin(9.6*seed);
  return polarG(r,a,z);
}
fn lipPath(a:f32,front:f32,t:f32)->vec3f{
  let f=sin(a*3.-t*4.6);
  let v=.079+.012*f;
  var p=polarG(front*(1.-(.085+.026*f)*v),a,front*(.013*sin(a*2.)*v+.018*(.54-v)));
  p.y+=(.235*p.z+.155*front)*(1.-.24*v);
  return p;
}`)

const fragment = wgslFn<T.Node[]>(`
fn bladeFlowFragment(uv0:vec4f,extra:vec4f,clock:vec4f,silk:texture_2d<f32>,s:sampler)->vec4f {
  let u=uv0.x; let v=uv0.y; let j=uv0.z; let kind=uv0.w;
  let t=clock.x; let strength=clock.y; let fly=clock.z; let cut=clock.w;
  let depth=extra.z; let y=v*2.-1.;
  let ice=vec3f(.26,.94,1.62);
  let blue=vec3f(.027,.22,.81);
  let white=vec3f(1.09,1.49,1.63);
  var c=vec3f(0.);
  var a=0.;
  if(kind>2.5){
    if(kind<3.5){
      let q=uv0.xy*2.-1.;
      if(j<.5){
        let z=q*vec2f(1.45,1.);
        let rr=dot(z,z);
        let breath=.91+.09*sin(t*8.8);
        let flare=exp2(-abs(q.x)*5.-abs(q.y)*62.)+.52*exp2(-abs(q.x)*76.-abs(q.y)*7.);
        let lens=exp2(-rr*42.)+.42*bellG((sqrt(rr)-.202)*36.);
        c=(vec3f(5.8,8.2,10.)*lens+ice*(1.46*exp2(-rr*10.)+.38*exp2(-rr*4.5))+white*(3.1*flare))*breath*(1.-.43*fly);
      }else{c=ice*exp2(-dot(q,q)*6.2)*.94;}
      c*=1.-smoothstep(.57,1.,dot(q,q));
    }else{
      let spark=bellG((u-.82)*13.);
      let taper=smoothstep(0.,.69,u)*(1.-smoothstep(.82,1.,u));
      let core=bellG(y*(7.2-2.8*spark));
      c=(white*(1.85+3.8*spark)*core+ice*.89*bellG(y*2.43)+blue*.39*bellG(y*1.67))*taper;
      c*=1.-smoothstep(.73,1.,abs(y));
    }
    return vec4f(c*(extra.x*strength*smoothstep(.28,1.55,depth)),0.);
  }
  if(kind<.5){
    let m=textureSampleBias(silk,s,vec2f(v*.37+.57*t+j*.3,.12+u*.71),.55);
    let edge=smoothstep(.07,.42,u)*(1.-smoothstep(.976,1.,u));
    let fade=(1.-v)*(1.-v)*edge;
    let track=bellG((v-.16)*19.)*.78+bellG((v-.39)*23.)*.44+bellG((v-.69)*18.)*.23;
    let rim=bellG((u-.954)*54.)+.48*bellG((u-.892)*86.);
    let ghost=track*(.54+.68*m.r)*edge;
    let air=fade*(.22+.64*m.b+.4*m.a);
    c=blue*(air*.71+ghost*.67)+ice*(.46*ghost+.17*air)+white*(.72*rim*fade+.31*ghost);
    c*=vec3f(.64,.83,1.03)*(.7+.46*m.a)*(1.-.26*fly);
    a=fade*.38+ghost*.26;
  }else if(kind<1.5){
    if(j>12.5){
      let age=extra.x;let seed=extra.y;
      let alive=smoothstep(.015,.27,age)*(1.-smoothstep(.44,.99,age))*smoothstep(0.,.12,cut);
      let head=bellG((u-.12)*8.2);
      let tail=smoothstep(.001,.107,u)*(1.-smoothstep(.12,.96,u));
      let frost=bellG(y*(4.9+u*5.));
      let veil=bellG(y*2.76);
      let flicker=.66+.34*sin(5.1*age+seed*21.);
      let arc=ice*(.29*veil+.92*frost)+white*frost*(.25+1.74*head);
      return vec4f(arc*alive*tail*flicker*strength*smoothstep(1.,4.,depth),0.);
    }
    if(j>4.5){
      let tip=.16+.064*sin(6.*t+j*3.1);
      let beam=bellG((u-tip)*17.);
      let fade=smoothstep(.006,tip,u)*(1.-smoothstep(tip,1.,u));
      let power=(.64+.36*sin(7.6*t+j*4.11))*(1.-.49*fly);
      let edge=white*bellG(y*(9.-3.5*beam))*(1.23+5.2*beam);
      let spill=ice*(bellG(y*2.63)*(.32+.87*beam)+.8*bellG(y*1.8)*bellG((u-tip)*58.));
      return vec4f((edge+spill)*fade*power*strength*smoothstep(.45,2.,depth),0.);
    }
    let fold=extra.x; let rise=extra.y;
    let q=vec2f(.49*u+t*1.16+j*.231,.52+y*.41-.049*fold+.061*rise);
    let m=textureSampleBias(silk,s,q,.48);
    let g=textureSampleBias(silk,s,q*vec2f(.72,1.2)+vec2f(t*.41,.37*j),.56);
    let head=bellG((u-.155)*6.2);
    let fade=smoothstep(0.,.15,u)*(1.-smoothstep(.29,1.,u));
    let mask=fade*(1.-smoothstep(.45,1.,abs(y)));
    let k=y-.12*fold-.06*rise;
    let crest=bellG(k*18.)+.4*bellG((k-.22)*36.);
    let body=bellG(k*3.1)*(.23+.78*m.b);
    let hairs=m.r*m.r*(.38+.73*g.g)+.46*m.a*m.a+.36*g.r*g.r;
    let bright=.48+.27*rise+.46*head;
    var ink=blue*(.58*body+.34*m.b)+ice*(.42*body+.91*hairs);
    ink+=white*((.38+.75*head)*crest+1.3*hairs*hairs);
    let lace=pow(saturate(m.r*.86+g.g*.4),3.);
    c=(ink*vec3f(.58,.78,.93)+ice*lace*1.4)*mask*bright*(1.-.27*fly);
    let lane=k+.37-.16*sin(u*6.3+j*3.+t*2.9);
    let laneB=k-.32+.22*cos(u*4.7+rise-.8*t);
    let key=.29+.14*sin(j*5.4+t*4.13);
    let headA=bellG((u-key)*22.);
    let headB=bellG((u-.52-.15*fold)*31.);
    let w=clamp(fwidth(lane)*.72,.008,.078);
    let sharp=bellG(lane/w)*(.48+3.9*headA)+bellG(laneB/(w*.68))*(.32+2.7*headB);
    let fringe=bellG(lane*11.)*(.22+1.33*headA)+bellG(laneB*14.)*(.17+.68*headB);
    c+=mask*(sharp*vec3f(1.18,1.53,1.9)+ice*fringe)*(.72+.43*rise);
    a=mask*(.11+.13*body+.08*hairs);
  }else{
    let k=extra.x;
    if(j>2.5){
      let theta=extra.y;
      let wave=.5+.5*cos(5.*theta+41.*t+.7*sin(2.*theta));
      let race=wave*wave*wave*wave;
      let run=.88+.19*sin(3.*theta-16.*t)+.78*race;
      let ignite=smoothstep(.06,.23,k)*(1.-smoothstep(.48,.94,k));
      let closeUp=smoothstep(1.8,9.,depth);
      let thin=bellG(y*19.);
      let skirt=bellG(y*5.1);
      let haze=bellG(y*2.36);
      var plasma=white*thin*(2.68+race*2.5)+vec3f(.20,.74,1.62)*skirt*.94;
      plasma+=vec3f(.048,.26,.95)*haze*(.63+.71*race);
      return vec4f(plasma*run*ignite*closeUp*strength*(1.-smoothstep(.72,1.,abs(y))),0.);
    }
    let m=textureSampleBias(silk,s,vec2f(u*2.+t*1.34+j*.27,v*.83+.09),.45);
    if(j>1.5){
      let drift=6.2831853*u+t*2.9+.34*v;
      let gaps=smoothstep(.06,.83,.69*cos(drift*3.)+.42*sin(drift*5.+.7));
      let feather=bellG((v-.54-.075*extra.y)*4.6)*smoothstep(0.,.18,v)*(1.-smoothstep(.84,1.,v));
      let mist=smoothstep(.073,.134,t)*(1.-smoothstep(.153,.322,t))*gaps*feather;
      let wisp=blue*(.15+.49*m.b)+ice*(.12*m.a+.44*m.r*m.r);
      return vec4f(wisp*mist*strength*smoothstep(.4,3.2,depth),0.);
    }
    var fade=smoothstep(0.,.036,k)*(1.-smoothstep(.42,1.,k));
    let glint=pow(saturate(.5+.5*cos(6.283185*u*5.+j*3.)),16.);
    let f=v-.079-.012*extra.y;
    let w=clamp(fwidth(f)*.43,.018,.14);
    let edge=bellG(f/w);
    let glow=bellG(f*4.9);
    let wisps=(.24*m.b+.84*m.a*m.a+.9*m.r*m.r)*(1.-smoothstep(.12,1.,v));
    let runner=select((.18+.65*glint)*(.9-.28*j),1.,j<.5);
    fade*=runner*smoothstep(0.,.064,v)*smoothstep(.35,3.2,depth);
    let cobalt=vec3f(.012,.118,.62);
    let attenuation=mix(.54,1.,smoothstep(12.,52.,depth));
    c=(white*edge*(2.28+glint*5.1)+ice*(.22*glow+.16*wisps)+cobalt*(1.45*wisps+.44*glow))*fade*attenuation;
    a=(.28*glow+.53*wisps+.23*bellG((v-.34)*3.5))*fade;
  }
  return vec4f(c*strength,saturate(a*strength));
}
fn bellG(x:f32)->f32{return exp2(-x*x);}
`)

export function gale(
  spin: T.Group,
  anchor: T.Group,
  wave: T.Group,
  bank: Bank,
  bend: number,
  sweepLength: number,
  lift: number,
) {
  const profile = uniform(new T.Vector2(bend, sweepLength))
  function layer(name: string, root: T.Group, geo: T.BufferGeometry, order: number) {
    const clock = uniform(new T.Vector4())
    const mat = transparent(name)
    const strand = attribute('strand', 'vec4')
    const info = varyingProperty('vec4')
    mat.vertexNode = Fn(() => {
      const data = (
        vertex(strand, clock, modelViewMatrix, cameraProjectionMatrix, screenSize, profile) as T.Node<'mat4'>
      ).toVar()
      info.assign(data.mul(vec4(0, 1, 0, 0)))
      return data.mul(vec4(1, 0, 0, 0))
    })()
    mat.fragmentNode = bladeLight(
      fragment(strand, info, clock, ...bindings(bank.maps.Silk)),
      order === 3061 ? 0.14 : 0.28,
      order === 3061 ? 0.86 : 1,
    )
    const mesh = new T.Mesh(geo, mat)
    mesh.name = mat.name
    mesh.frustumCulled = false
    mesh.renderOrder = order
    root.add(mesh)
    return { mesh, clock: clock.value }
  }
  const sweep = layer('sweep', spin, grid(0, 4, 70, 14), 3058)
  const air = layer('slipstream', anchor, grid(1, 19, 176, 16), 3059)
  air.mesh.scale.y = lift
  const lamps = layer('radiance', spin, grid(3, 5, 18, 2), 3060)
  const horizon = layer('horizon', wave, grid(2, 4, 240, 12), 3061)
  const rays = layer('linear flares', wave, grid(4, 13, 24, 2), 3062)
  const moving = [sweep, air, lamps]
  const all = [...moving, horizon, rays]
  return {
    draw(age: number, weight: number, throwAge: number, cutAge: number, endAge: number) {
      const fly = smooth(0, 0.125, throwAge)
      for (const l of moving) {
        l.mesh.visible = weight > 0.003 && (l !== sweep || sweepLength > 0)
        l.clock.set(age, weight, fly, cutAge)
      }
      horizon.mesh.visible = endAge >= 0 && endAge < 0.86
      rays.mesh.visible = endAge >= 0 && endAge < 0.52
      horizon.clock.set(endAge, 1, 0, 0)
      rays.clock.copy(horizon.clock)
    },
    dispose() {
      for (const l of all) {
        l.mesh.geometry.dispose()
        l.mesh.material.dispose()
      }
    },
  }
}

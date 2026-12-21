import * as T from 'three/webgpu'
import {
  Fn,
  attribute,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  modelWorldMatrix,
  positionGeometry,
  sampler,
  screenSize,
  screenUV,
  uniform,
  varyingProperty,
  vec4,
  viewportTexture,
  wgslFn,
} from 'three/tsl'
import { surface } from './stream.ts'

const sweep = wgslFn(/* wgsl */ `
fn irisSweep(grid:vec3f,span:vec2f,silk:vec4f,state:vec4f,shape:vec4f,
  mat:mat4x4f,cam:vec3f,viewMat:mat4x4f,proj:mat4x4f,res:vec2f) -> mat4x4f {
  let a=state.x;
  let kind=state.y;
  let seedAngle=state.z*6.283185;
  let signedAngle=state.w;
  let s=grid.x;
  let v=grid.y;
  let id=grid.z;
  let across=v*2.-1.;
  let width=shape.x;
  let radius=shape.y;
  let flight=shape.z;
  let moon=step(2.5,kind);
  let ult=step(1.5,kind);
  let sail=step(1.5,id)*(1.-step(11.5,id));
  let t=max(0.,a-sail*(.046+.008*id));
  let front=mix(.605+.395*smoothstep(0.,.25,t),1.,moon);
  let back=(1.-moon)*.81*smoothstep(.34,1.04,t);
  let k0=mix(span.x,span.y,s);
  let k=k0+sail*(.045*sin(id*2.31+seedAngle)+.15*(a-.24))*saturate(4.*k0*(1.-k0));
  let u=mix(back,front,k);
  let theta=(u-.5)*signedAngle;
  let sn=sin(theta);
  let cs=cos(theta);
  let radial=vec3f(sn,0.,cs);
  let tangent=vec3f(cs,0.,-sn);
  let axis=vec3f(0.,1.,0.);
  let tip=1.-smoothstep(.858,1.,k);
  let shoulder=.095+.97*pow(saturate(k),1.18)+.49*smoothstep(.63,.85,k);
  let bell=saturate(4.*k*(1.-k));
  let taper=mix(shoulder*tip*smoothstep(0.,.104,k),sqrt(bell),moon);
  let fan=width*taper*mix(1.,sqrt(bell),moon)*(1.-.66*smoothstep(mix(.38,.83,moon),1.,a));
  let ripple=sin(u*5.1+seedAngle-2.2*a);
  let drift=(.045+.092*a)*(1.-moon)+.022*moon*flight;
  let r=1.+drift+(1.-moon)*.032*(k-.5);
  var h=width*(.046*ripple+(.13+.056*ult)*(k-.5))*(1.-.62*moon);
  h+=moon*(.54*cs-.305+.085*flight)+(1.-moon)*(.175*cs-.054)*saturate(2.8-abs(signedAngle)*.52);
  let land=moon*smoothstep(.05,.99,flight);
  h=mix(h,.19*(cs-1.),land);
  var edge=radial*r+axis*h;
  edge.z=mix(edge.z,1.+(cs-1.)*.09,land);
  edge+=radial*(1.-moon)*(.076*smoothstep(.76,1.,k)-.04*(1.-k));
  let eye=irisUnit(cam-(mat*vec4f(edge,1.)).xyz);
  let wAxis=mat[1].xyz/radius;
  let wTan=(mat*vec4f(tangent,0.)).xyz/radius;
  let grazing=1.-smoothstep(.05,.48,abs(dot(eye,wAxis)));
  var gain=silk.w;
  var p=edge;
  var extrude=vec3f(0.);
  var bend=vec2f(0.);
  if(id<.5){
    let heel=max(.8-v,0.);
    p+=radial*((v-.8)*fan);
    p-=tangent*sign(signedAngle)*(1.-moon)*.164*fan*heel*smoothstep(.58,.9,k);
    p+=axis*land*(v-.8)*fan*.44;
    p+=axis*(fan*heel*(.16*ripple+.23*(k-.46)+.18*heel+.38*grazing+.12*moon));
    p.z-=moon*heel*heel*fan*.76;
  }else if(id<1.5){
    p+=axis*(across*fan*(.186+moon*.052+ult*.011));
    p-=radial*(across*across*fan*.044);
    gain*=.19+.81*grazing;
  }else if(id<11.5){
    let q=5.3*k-3.75*a+1.97*id+seedAngle;
    let curl=sin(q);
    let fold=sin(q*1.56+1.43);
    let bow=sqrt(saturate(4.*s*(1.-s)));
    let spread=width*(.34+.66*bow)*(.71+.81*a)*(1.+.22*ult);
    let lift=silk.y*(1.+.41*curl)+.072*fold;
    let off=silk.x+.113*curl+.037*fold;
    p+=spread*(radial*off+axis*lift);
    p.z-=moon*width*smoothstep(0.,.19,flight)*(.11+(.48+.13*curl)*(1.-bell)+.014*id);
    let halfSpan=width*silk.z*bow;
    if(id<3.5){
      let twist=q*.78+.61*fold;
      p+=across*halfSpan*(radial*cos(twist)+axis*sin(twist));
    }else{
      let crossView=irisUnit(cross(eye,wTan));
      let pixel=abs((proj*(viewMat*(mat*vec4f(p,1.)))).w)*2./max(1.,res.y*abs(proj[1].y));
      let halfWorld=halfSpan*radius;
      let padded=max(halfWorld,min(pixel*1.07,radius*.035));
      gain*=saturate(halfWorld/max(.00001,padded)*1.35);
      extrude=crossView*(padded*across);
    }
  }else{
    let screenNormal=irisUnit(cross(eye,wTan));
    p+=radial*((v-.52)*fan*1.78);
    extrude=wAxis*((v-.52)*radius*fan*.92*grazing);
    bend=(viewMat*vec4f(screenNormal,0.)).xy;
  }
  let world=(mat*vec4f(p,1.)).xyz+extrude;
  let clip=proj*(viewMat*vec4f(world,1.));
  return mat4x4f(clip,vec4f(s,v,u,id),
    vec4f(world.y,gain,smoothstep(-.34,.34,(u-.5)*sign(signedAngle)),grazing),vec4f(bend,0.,0.));
}
fn irisUnit(v:vec3f)->vec3f {
  return v*inverseSqrt(max(1e-7,dot(v,v)));
}
`)

const cloth = wgslFn(/* wgsl */ `
fn irisCloth(tc:vec4f,fx:vec4f,state:vec4f,shape:vec4f) -> vec4f {
  let s=tc.x;
  let v=tc.y;
  let u=tc.z;
  let id=tc.w;
  let a=state.x;
  let kind=state.y;
  let seed=state.z;
  let ult=step(1.5,kind);
  let moon=step(2.5,kind);
  let rich=step(.5,kind);
  let floorMask=smoothstep(0.,.105,fx.x-shape.w);
  let vv=abs(v*2.-1.);
  let aa=clamp(fwidth(v),.002,.16);
  let grad=fwidth(u);
  let fade=(1.-smoothstep(mix(.52,.82,moon),1.,a))*fx.y*floorMask;
  let ends=smoothstep(0.,.048,s)*smoothstep(0.,.029,1.-s);
  let lr=smoothstep(.09,.91,fx.z);
  var iris=mix(vec3f(.29,.105,.91),vec3f(.042,.39,1.09),lr);
  var ice=mix(vec3f(.87,.66,1.76),vec3f(.41,1.14,1.78),lr);
  var pearl=vec3f(2.65,3.30,3.85);
  if(kind>1.5){
    iris=mix(vec3f(.26,.042,1.26),vec3f(1.42,.028,.31),lr);
    ice=mix(vec3f(.61,.31,2.16),vec3f(2.12,.26,.67),lr);
    pearl=mix(vec3f(2.77,1.62,4.21),vec3f(4.65,1.54,2.7),lr);
  }
  let tail=smoothstep(.25,.98,a)*(1.-moon)+smoothstep(.8,1.,a)*moon;
  let pressure=.73+.27*smoothstep(.04,.68,s)+.23*exp2(-abs(s-.82)*13.);
  let ink=mix(vec3f(.012,.006,.063),vec3f(.057,.007,.087),ult);
  if(id>3.5){
    let w=1.-smoothstep(.04,1.,vv);
    let glint=.35+.65*irisSquare(saturate(4.*s*(1.-s)));
    let f=w*glint*ends*fade*(1.-.39*tail);
    let c=mix(ice,pearl,.19+.27*step(id,4.5));
    return vec4f(c*f,.71*f);
  }
  if(id>1.5){
    let fil=irisNoise(vec2f(4.*u-2.8*a+id,16.*v+sin(6.*u-3.*a)+seed*11.));
    let fold=abs(v-.70-.15*sin(5.*s-5.*a+id));
    let gleam=1.-smoothstep(.014,.038+aa,fold);
    let f=ends*fade*(1.-smoothstep(.47,1.,vv))*smoothstep(.08,.54,fil+.21-.43*tail);
    let c=mix(ink,iris,.10+.72*fil)*.86+ice*(.45*gleam+.095*fil);
    return vec4f(c*f,f*(.25+.28*fil+.12*gleam));
  }
  if(id>.5){
    let chatter=irisNoise(vec2f(181.*u-4.*a,seed*17.+1.8*v));
    let tooth=(chatter-.5)*(.066+.032*ult)*(1.-smoothstep(.003,.009,grad));
    let bevel=saturate(vv+tooth);
    let f=fade*ends*(1.-smoothstep(.75,.85+min(aa,.075),bevel))*(1.-.7*tail);
    let bevelInk=smoothstep(.43,.635,bevel);
    let core=1.-smoothstep(.02,.123+.035*ult+.015*moon+aa*.65,abs(2.*v-1.+tooth*.37));
    let satin=mix(iris*.36,iris*.78+ice*.35,1.-smoothstep(.03,.55,bevel));
    let c=mix(satin,ink,bevelInk)+pearl*core*.63;
    return vec4f(c*f*pressure,f*(.58+.31*max(core,bevelInk)));
  }
  let x=u*(3.2+abs(state.w)*.66)-a*2.85+31.*seed;
  let flow=v+(.067*sin(5.*u-4.*a+seed*9.)+.11*irisSquare(1.-s))*(1.-v);
  let cloud=irisNoise(vec2f(x,flow*6.));
  let warp=flow+.089*(cloud-.5)*(1.11-v);
  let brush=irisNoise(vec2f(x*1.13-.56*a,warp*21.+.53*cloud));
  let fibre=mix(irisNoise(vec2f(x*1.46,warp*65.+.72*brush)),.5,smoothstep(.008,.045,aa));
  let inside=.174+.35*(cloud-.5)+.18*(brush-.5)+.12*irisSquare(1.-s);
  let torn=smoothstep(inside-.031-aa,inside+.065+aa,warp);
  let dry=smoothstep(.09,.42,brush*.53+fibre*.18+.46*cloud+.33*v-.96*tail);
  let body=torn*dry*smoothstep(0.,.09,v)*(1.-smoothstep(.84,1.,v));
  let b=smoothstep(.15,.80,warp);
  let strand=smoothstep(.40,.84,brush+.24*(fibre-.5));
  let glass=(.08+.32*b+.46*b*b)*(.47+.48*strand+.33*cloud);
  var c=ink+iris*glass*(.68+.53*b)+ice*irisSquare(b)*(.08+.17*fibre);
  let groove=1.-smoothstep(.007,.021+aa,abs(warp-.697-.024*(brush-.5)));
  c*=1.-.58*groove;
  let grit=irisNoise(vec2f(u*129.-a*5.,v*4.+seed*19.));
  let split=.021*(brush-.5)+.022*(cloud-.5)+.010*(fibre-.5)+(.014+.021*ult)*(grit-.5);
  let y=v-.8+split;
  let width=.021+.004*rich+.005*ult+.007*moon;
  let hot=1.-smoothstep(width*.52,width*1.36+.62*aa,abs(y));
  let halo=exp2(-abs(y)*(31.-3.*ult));
  let edge=(1.-smoothstep(.86,1.,v))*smoothstep(.4,.68,v);
  let core=edge*(1.-smoothstep(.45,.99,tail))*(.82+.18*dry);
  let power=pressure*(1.-.17*fx.w);
  let glow=ice*halo*(.46+.1*rich)+pearl*hot*min(1.,width*2./aa);
  let aaLip=clamp(.54*aa,.003,.044);
  let lip=.838+(.012+.007*ult)*(brush-.5)-split;
  let outside=smoothstep(lip-aaLip,lip+aaLip,v);
  let rim=outside*(1.-smoothstep(.941-split-aaLip,.954-split+aaLip,v));
  let thread=1.-smoothstep(.002,.006+.42*aa,abs(v-lip-.064-.008*cloud));
  let f=fade*ends;
  let opacity=body*(.55+.31*b)+core*(.64*hot+.42*halo);
  let surface=(c*body+glow*core)*(1.-outside)+ink*rim*.68+ice*thread*.24;
  return vec4f(surface*f*power,saturate(opacity*(1.-outside)+rim*.96+thread*.32)*f);
}
fn irisSquare(x:f32)->f32{return x*x;}
fn irisHash(p:vec2f)->f32{
  let x=fract(p.xyx*vec3f(.1031,.1030,.0973));
  let y=x+vec3f(dot(x,x.yzx+vec3f(33.33)));
  return fract((y.x+y.y)*y.z);
}
fn irisNoise(p:vec2f)->f32{
  let lo=floor(p);
  let f=fract(p);
  let a=f*f*(vec2f(3.)-2.*f);
  return mix(mix(irisHash(lo),irisHash(lo+vec2f(1.,0.)),a.x),
    mix(irisHash(lo+vec2f(0.,1.)),irisHash(lo+vec2f(1.)),a.x),a.y);
}
`)

const air = wgslFn(/* wgsl */ `
fn irisLens(tc:vec4f,fx:vec4f,bend:vec4f,state:vec4f,shape:vec4f,buf:texture_2d<f32>,smp:sampler,uv:vec2f,res:vec2f)->vec4f {
  let y=(tc.y-.52)*2.;
  let a=state.x;
  let fade=(1.-smoothstep(.82,1.,a))*fx.y*smoothstep(0.,.105,fx.x-shape.w);
  let ends=smoothstep(0.,.048,tc.x)*smoothstep(0.,.029,1.-tc.x);
  let ice=mix(vec3f(.61,.31,2.16),vec3f(2.12,.26,.67),smoothstep(.09,.91,fx.z));
  let rip=sin(18.*y-11.*a+1.6*sin(tc.z*19.-8.*a));
  let lens=(1.-smoothstep(.07,.89,abs(y)))*ends*fade;
  let border=min(min(uv.x,1.-uv.x),min(uv.y,1.-uv.y));
  let delta=bend.xy*vec2f(res.y/res.x,1.)*(.012*rip+.018*y)*smoothstep(0.,.035,border)*lens;
  let glass=textureSampleLevel(buf,smp,saturate(uv+delta),0.).rgb;
  let alpha=.77*lens;
  return vec4f((glass+ice*.009)*alpha,alpha);
}
`)

export function iris(pressure: boolean) {
  const state = uniform(new T.Vector4()),
    shape = uniform(new T.Vector4())
  const tc = varyingProperty('vec4', 'silkUV'),
    fx = varyingProperty('vec4', 'silkFX')
  const bend = varyingProperty('vec4', 'silkBend')
  const material = surface(pressure ? 'Lunar refraction' : 'Iris silks')
  material.vertexNode = Fn(() => {
    const m = (
      sweep(
        positionGeometry,
        attribute('span', 'vec2'),
        attribute('silk', 'vec4'),
        state,
        shape,
        modelWorldMatrix,
        cameraPosition,
        cameraViewMatrix,
        cameraProjectionMatrix,
        screenSize,
      ) as T.Node<'mat4'>
    ).toVar()
    tc.assign(m.mul(vec4(0, 1, 0, 0)))
    fx.assign(m.mul(vec4(0, 0, 1, 0)))
    if (pressure) bend.assign(m.mul(vec4(0, 0, 0, 1)))
    return m.mul(vec4(1, 0, 0, 0))
  })()
  const image = pressure ? viewportTexture() : null
  if (image) {
    image.value.magFilter = T.LinearFilter
    image.value.minFilter = T.LinearFilter
    material.fragmentNode = air(tc, fx, bend, state, shape, image, sampler(image), screenUV, screenSize)
  } else material.fragmentNode = cloth(tc, fx, state, shape)
  function dispose() {
    image?.value.dispose()
    material.dispose()
  }
  return { material, state, shape, dispose }
}

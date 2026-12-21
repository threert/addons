import * as T from 'three/webgpu'
import {
  cameraPosition,
  frontFacing,
  modelWorldMatrixInverse,
  positionLocal,
  positionView,
  screenCoordinate,
  texture,
  texture3D,
  uniform,
  vec4,
  wgslFn,
} from 'three/tsl'
import {
  RAD,
  curve,
  mesh,
  sat,
  sceneDepth,
  smooth,
  surface,
  type Draw,
  type Maps,
  type Timeline,
} from './core.ts'

const common = `
fn furnace(h: f32) -> vec3f {
  let h2 = h*h;
  let h4 = h2*h2;
  return vec3f(.013,.004,.003) + vec3f(1.19,.051,.006)*h2
      + vec3f(1.73,.38,.038)*h4 + vec3f(1.1,1.11,.36)*h4*h4;
}
fn swivel(v: vec2f, a: f32) -> vec2f {
  let c=cos(a); let s=sin(a);
  return vec2f(v.x*c-v.y*s,v.x*s+v.y*c);
}
fn field3(field: texture_3d<f32>, sam: sampler, p: vec3f) -> f32 {
  return textureSampleLevel(field,sam,p,0.).r-.51;
}
`

const domeProgram = wgslFn(`
fn explosionDome(
  origin: vec3f, local: vec3f, pixel: vec2f, eyeDepth: f32, wallDepth: f32, front: bool, controls: vec3f,
  field: texture_3d<f32>, sam: sampler, convection: texture_2d<f32>, tile: sampler,
  pocketsMap: texture_2d<f32>, curlsMap: texture_2d<f32>
) -> vec4f {
  let eye=origin*vec3f(1.,1.,-1.);
  let delta=local*vec3f(1.,1.,-1.)-eye;
  // The captured dome occludes at its entrance. The updraft below uses
  // opaque depth throughout. For free flight, switch to the exit face
  // once the eye has crossed the shell and clip the interior ray there.
  let distanceOS=length(eye);
  var inside=distanceOS<.94 && eye.y>-.12;
  if (distanceOS>=.94 && distanceOS<1.06 && eye.y>-.13) {
    let a=atan2(eye.z,eye.x+.000001);
    let el=asin(clamp(eye.y/distanceOS,-1.,1.));
    let v=(el+.12)/1.69079633;
    let r=1.+.05*(1.-v*v)*(.5*sin(3.*a+1.)*cos(2.*el)
           +.35*sin(5.*a+2.3)*sin(3.*el+.7)+.3*sin(2.*a+4.));
    inside=distanceOS<r && eye.y>-.12*r;
  }
  if (front==inside || (front && eyeDepth>wallDepth)) {return vec4f(0.);}
  let ray=normalize(delta);
  let wall=wallDepth*length(delta)/max(eyeDepth,1e-4);
  let jitter=fract(52.9829189*fract(dot(pixel,vec2f(.06711056,.00583715))));
  let t=controls.x;
  let mid = -dot(ray,eye);
  let nearest=eye+ray*mid;
  let b2=dot(nearest,nearest);
  let span=sqrt(max(0.,.92*.92-b2));
  let lo=max(0.,mid-span);
  let hi=select(mid+span,min(wall,mid+span),inside);
  if (hi<=lo || t>=1.3) {return vec4f(0.);}
  let rise=smoothstep(.06,1.18,t);
  let tear=smoothstep(.94,1.28,t);
  let endFade=1.-smoothstep(1.135,1.292,t);
  let centre=sqrt(saturate(1.-b2/.522));
  let x=.51-b2;
  let n=normalize(nearest-ray*sqrt(.5*(x+sqrt(x*x+.0036))));
  let adv=vec2f(atan2(n.z,n.x+.000001)*.63661977,asin(clamp(n.y,-1.,1.))*.805)+vec2f(.057,-.265)*t;
  let cloud=sqrt(textureSampleLevel(convection,tile,adv,0.).r);
  let st=adv*vec2f(1.5,1.41)+vec2f(.094,.16)*(cloud-.5)+vec2f(.034,-.18)*t;
  let pockets=sqrt(textureSampleLevel(pocketsMap,tile,st,0.).rg);
  let curls=sqrt(textureSampleLevel(curlsMap,tile,st*2.+pockets*.128-vec2f(.12,.17)*t,0.).r);
  let facets=(.71*(cloud-.52)+.62*(pockets.x-.44)+.38*(curls-.26))*(1.-smoothstep(.76,.975,n.y));
  let ignition=.145*(1.-smoothstep(.025,.23,t))+.13*saturate(controls.y-1.);
  var light=vec3f(0.);
  var tr=1.;
  for(var j=0; j<28; j++) {
    let u=(f32(j)+jitter)/28.;
    let ds=(hi-lo)*(.51+.98*u)/28.;
    let p=eye+ray*(lo+(hi-lo)*u*(.51+.49*u));
    let q=p-vec3f(0.,.024*rise+.082*tear,0.);
    let rad=length(q);
    let coord=q*.65-vec3f(.023,.235,-.041)*t;
    let a=field3(field,sam,coord+vec3f(.26,.04,.41));
    let b=field3(field,sam,coord*2.09+vec3f(.208*a,.138*t,.118*a));
    let c=field3(field,sam,coord*4.69+vec3f(.123*b,-.153*t,.216*a));
    let d=field3(field,sam,coord*9.12+vec3f(.116*b,-.175*t,.263*c));
    let billow=.67*a+.37*b+.22*c+.11*d;
    let shell=.691-rad+(.125+.16*tear)*billow+.027*facets;
    let holes=tear*(.34+.42*billow+.39*max(0.,q.y))+.05*controls.z;
    let fill=smoothstep(-.048,.043,shell-holes);
    let ash=smoothstep(-.098,.027,shell-.85*holes)*saturate(.45+billow);
    let toe=1.-smoothstep(.026,.185,p.y-.147*billow);
    let skirt=toe*smoothstep(.47,.69,rad)*(1.-smoothstep(.759,.913,rad-.063*billow))
             *saturate(.42+2.42*billow+.67*c)*(1.-smoothstep(.51,1.08,t));
    let mass=fill+.24*ash+.56*skirt;
    let depth=mass*smoothstep(-.043,.009,p.y)*(1.-smoothstep(.859,.919,rad));
    let soot=saturate(.38+.83*a+.57*billow+.26*rise+.27*q.y-.56*facets-.196*centre);
    let roll=saturate(.62+1.23*facets+.73*b+.42*c-.62*soot);
    let ripple=rad-.59+.065*billow+.023*sin(p.y*18.-t*15.);
    let wave=exp2(-49.*ripple*ripple);
    let molten=saturate(.28+.72*roll+.46*shell+.21*centre-.28*soot);
    let hot=saturate(.536+.217*centre+.63*shell+.45*b+.31*c+.19*d+.76*facets
             +ignition-.322*soot-.048*rise-.31*tear-.095*controls.z-.22*skirt)*(.79+.21*smoothstep(0.,.47,centre));
    var gas=furnace(hot)*vec3f(1.41,1.15,.82)+vec3f(.061,.013,.006)*(.52+billow)*soot;
    let live=(1.-.85*tear)*(1.-.36*rise);
    gas+=vec3f(3.14,.42,.021)*molten*molten*(.52+.84*wave)*live;
    gas+=vec3f(2.37,.49,.035)*toe*live*(.19+.81*roll)+vec3f(.237,.064,.008)*skirt;
    gas+=vec3f(3.8,2.21,.51)*smoothstep(.79,1.,hot)*(.37+.63*roll)*live;
    gas*=1.-.54*smoothstep(.48,.92,soot)*smoothstep(.23,.67,q.y);
    let absorb=1.-exp2(-depth*ds*(16.+7.*soot));
    light+=tr*absorb*gas;
    tr*=1.-absorb;
    if(tr<.011){break;}
  }
  // Match the warmer highlight shoulder of the original display transform
  // before the stage grade. Preserve blackbody extinction and dark soot.
  let scatter=(1.-smoothstep(.12,.55,t))*vec3f(.14,.082,.04);
  return vec4f(light*vec3f(1.045,1.09,1.46)+(1.-tr)*scatter,1.-tr)*endFade;
}
${common}`)

const columnProgram = wgslFn(`
fn explosionColumn(
  origin: vec3f, local: vec3f, pixel: vec2f, eyeDepth: f32, wallDepth: f32, t: f32,
  field: texture_3d<f32>, sam: sampler
) -> vec4f {
  let axes=vec3f(1.,240./14.,-1.);
  let eye=origin*axes;
  let delta=local*axes-eye;
  let ray=normalize(delta);
  let wall=wallDepth*length(delta)/max(eyeDepth,1e-4);
  let jitter=fract(52.9829189*fract(dot(pixel,vec2f(.06711056,.00583715))));
  let k=max(.00001,dot(ray.xz,ray.xz));
  let mid=-dot(eye.xz,ray.xz)/k;
  let off=eye.xz+mid*ray.xz;
  let span=sqrt(max(0.,.965*.965-dot(off,off))/k);
  let lo=max(0.,mid-span);
  let hi=min(wall,mid+span);
  let head=min(axes.y,.2+max(0.,t)*127.);
  let feed=10.7*t+.108*sin(t*16.)+.06*sin(t*29.);
  let jet=1.-smoothstep(1.24,1.84,t);
  let across=ray.xz*inverseSqrt(k);
  let lift=smoothstep(1.31,2.02,t);
  let pulse=exp2(-52.*(t-.17)*(t-.17));
  if(hi<=lo || t>=2.03 || max(eye.y+lo*ray.y,eye.y+hi*ray.y)<0. || min(eye.y+lo*ray.y,eye.y+hi*ray.y)>head) {
    return vec4f(0.);
  }
  let ds=(hi-lo)/38.;
  var tr=1.;
  var light=vec3f(0.);
  for(var j=0; j<38; j++) {
    let p=eye+ray*(lo+(f32(j)+.5+(jitter-.5)*.57)*ds);
    let y=p.y;
    let heightGate=smoothstep(-.01,.074,y)*(1.-smoothstep(.68*head,head,y));
    let rim=1.-smoothstep(.78,.955,length(p.xz));
    if(heightGate*rim<.001){continue;}
    let travel=y-feed;
    let drift=vec2f(sin(y*1.48-6.8*t),sin(y*1.14-4.83*t+2.1));
    let u=p.xz-drift*(.05+.017*sin(y*2.6-7.2*t))*saturate(y);
    let r=length(u);
    let turn=.49*y-3.41*t+.18*sin(1.83*y-6.8*t);
    let vortex=swivel(u,-turn);
    let adv=vec3f(vortex.x,.233*(travel+3.25*t),vortex.y);
    let a=field3(field,sam,adv*.51+vec3f(.77,.37,.21));
    let b=field3(field,sam,adv*1.08+vec3f(.21*a,.13*t,-.22*a));
    let c=field3(field,sam,adv*2.37+vec3f(.19*b,-.32*t,.14*a));
    let d=field3(field,sam,adv*4.9+vec3f(.10*c,.16*t,.14*b));
    let cloud=.69*a+.41*b+.22*c+.105*d;
    let curl=1.-smoothstep(.006,.19,abs(vortex.y+.31*a+.18*b));
    let stream=curl*smoothstep(.13,.61,r)*(1.+.42*vortex.x);
    let gulp=sin(travel*3.14+1.7*a+.74*sin(1.43*travel));
    let width=.403+.276*exp2(-2.45*y)+.077*pulse+.041*gulp;
    let edge=width+.46*cloud+.196*stream-r;
    let breakUp=lift*(.61+.35*cloud+.09*sin(y*3.3-4.1*t))*(1.-.23*saturate(y*.23));
    let filled=smoothstep(-.115,.13,edge-breakUp);
    let vapor=smoothstep(-.24,.04,edge-.72*breakUp);
    let soot=saturate(.54+1.22*a+.48*b-.79*stream-.47*filled);
    let mass=filled*(.61+.33*soot)+vapor*.128;
    let depth=mass*rim*heightGate*(1.-smoothstep(1.68,2.025,t));
    let hot=saturate(.54+.39*(1.-smoothstep(.04,.385,r))+.24*stream+.15*pulse
       +.53*b+.32*c+.25*d-.44*soot-.22*lift-.07*saturate(y*.14));
    let thermal=smoothstep(.34,.9,hot+.17*stream-.21*soot);
    var gas=furnace(hot)*mix(vec3f(.84,.67,.67),vec3f(1.18,1.23,1.32),thermal);
    gas+=vec3f(.061,.029,.023)*soot+vec3f(.39,.093,.011)*thermal*thermal;
    let ribbon=field3(field,sam,vec3f(vortex.x*1.46+.26*a,.113*travel,vortex.y*1.46+.29*b));
    let lance=1.-smoothstep(.038,.154,r-.063*a-.047*gulp-.031*stream-.035*pulse);
    let splinter=smoothstep(.002,.31,ribbon+.18*b+.13*c+.058*gulp);
    let flame=saturate(.54+1.24*ribbon+.38*b+.18*c+.22*gulp);
    let wake=smoothstep(.14,.29,r)*(1.-smoothstep(.34,.53,r-.095*cloud))*splinter;
    let st=vortex/max(.003,r);
    let dbl=vec2f(st.x*st.x-st.y*st.y,2.*st.x*st.y);
    let az3=dot(dbl,vec2f(st.x,-st.y));
    let az4=2.*dbl.x*dbl.y;
    let folds=.53*az3+.41*az4+.39*sin(3.52*travel+.71*y+2.1*st.x)+1.06*ribbon+.54*b;
    let notch=smoothstep(-.52,-.065,-folds+.19*gulp)*smoothstep(.17,.43,r);
    let rib=smoothstep(.25,.75,folds+.4*c)*smoothstep(.10,.29,r)*(1.-smoothstep(.37,.57,r-.085*a));
    let tongue=jet*(lance*(.64+.58*flame)+wake*.26+rib*.54);
    let dark=notch*smoothstep(-.19,.15,edge+.11-breakUp);
    let absorb=1.-exp2(-ds*(depth*5.45+dark*6.25*rim*heightGate*jet));
    gas*=vec3f(1.32,.79,.49);
    gas+=vec3f(.68,.064,.002)*filled*(.21+.79*flame)*jet;
    let source=vec3f(16.8,3.02,.173)*tongue+vec3f(4.7,5.71,1.78)*lance*tongue*tongue;
    let radiance=mix(gas+source,vec3f(.036,.005,.002)+vec3f(.26,.021,.001)*flame,notch*.94);
    let halo=exp2(-9.*r*r)*(.35+.65*flame)*jet*rim*heightGate;
    light+=tr*(absorb*radiance+ds*vec3f(.77,.094,.003)*halo);
    tr*=1.-absorb;
    let curtain=smoothstep(.32,.60,r)*smoothstep(-.17,.12,.69-r+.24*cloud+.083*stream+.074*gulp-.49*lift);
    let ink=curtain*rim*heightGate*smoothstep(-.12,.38,.86*a+.74*b-.38*folds+.26*soot)*jet;
    let haze=1.-exp2(-ds*ink*5.89);
    let lip=smoothstep(-.51,.41,folds+.36*c)*(1.-smoothstep(.43,.82,r))*(.37+.63*flame);
    light+=tr*haze*(vec3f(.016,.009,.011)+vec3f(.413,.036,.001)*lip);
    tr*=1.-haze;
    if(tr<.012){break;}
  }
  if(jet>.001 && mid>0.){
    let y=eye.y+ray.y*mid;
    let core=off-vec2f(sin(y*1.48-6.8*t),sin(y*1.14-4.83*t+2.1))*.05*saturate(y);
    var x=dot(core,vec2f(-across.y,across.x));
    let front=smoothstep(-.24,.015,wall-mid);
    let burn=jet*front*smoothstep(0.,.12,y)*(1.-smoothstep(head*.64,head,y));
    let u=y-feed;
    let fray=field3(field,sam,vec3f(2.1*x,.295*u,.22*t));
    x+=.047*fray;
    let bend=.042*sin(u*2.67+.6*sin(.73*y))+.021*sin(5.73*u+1.74*t);
    let w=.044+.027*smoothstep(-.83,.78,sin(u*3.26-.23));
    let dx=(x-bend)/w;
    let fil=exp2(-dx*dx);
    let lobe=x+.146+.087*sin(u*1.6+y*.314);
    var lip=exp2(-lobe*lobe*882.)*smoothstep(-.46,.78,sin(2.88*u+.51*y)+fray*1.6);
    let crack=x-.19+.083*sin(u*.94+.55*y);
    lip+=exp2(-crack*crack*1630.)*smoothstep(-.12,.78,cos(2.22*u+y));
    let heat=field3(field,sam,vec3f(.9*x,.15*u,t*.24));
    let under=exp2(-39.*x*x)*(.46+.42*sin(3.15*u+.37*y)+.38*heat);
    let seams=vec3f(4.8,1.08,.059)*fil*(.73+.56*heat)+vec3f(3.63,.59,.03)*lip
             +vec3f(1.81,.17,.005)*max(.05,under)*exp2(-9.*x*x);
    light+=seams*burn*(1.-smoothstep(.32,.53,length(off)))*(.61+.39*saturate(light.r));
  }
  return vec4f(light*vec3f(1.,.94,1.32),1.-tr);
}
${common}`)

function pressureDome() {
  const sides = 48,
    rings = 16
  const points: number[] = [],
    triangles: number[] = []
  for (let j = 0; j <= rings; j++) {
    const v = j / rings,
      el = -0.12 + (Math.PI * 0.5 + 0.12) * v
    for (let i = 0; i <= sides; i++) {
      const a = (i / sides) * Math.PI * 2
      const r =
        1 +
        0.05 *
          (1 - v * v) *
          (0.5 * Math.sin(3 * a + 1) * Math.cos(2 * el) +
            0.35 * Math.sin(5 * a + 2.3) * Math.sin(3 * el + 0.7) +
            0.3 * Math.sin(2 * a + 4))
      points.push(r * Math.cos(el) * Math.cos(a), r * Math.sin(el), -r * Math.cos(el) * Math.sin(a))
      if (i < sides && j < rings) {
        const p = j * (sides + 1) + i,
          q = p + sides + 1
        triangles.push(p, p + 1, q, p + 1, q + 1, q)
      }
    }
  }
  const centre = points.length / 3
  points.push(0, -0.12, 0)
  for (let i = 0; i < sides; i++) triangles.push(centre, i + 1, i)
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  g.setIndex(triangles)
  return g
}

export function pressure(root: T.Object3D, tex: Maps, timeline: Timeline): Draw {
  const field = texture3D(tex.pressure)
  const conv = texture(tex.noise0045)
  const controls = uniform(new T.Vector3())
  const time = uniform(0)
  const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz
  const args = [eye, positionLocal, screenCoordinate, positionView.z.negate(), sceneDepth] as const
  const fireMat = surface(
    domeProgram(
      ...args,
      frontFacing,
      controls,
      field,
      field,
      conv,
      conv,
      texture(tex.noise0086),
      texture(tex.noise00159),
    ),
    T.DoubleSide,
  )
  const columnMat = surface(columnProgram(...args, time, field, field), T.BackSide)
  // Both shaders evaluate the opaque depth for the active camera.
  fireMat.depthTest = columnMat.depthTest = false
  const dome = mesh(root, 'Pyroclast', 3000, pressureDome(), fireMat)
  const column = mesh(
    root,
    'Updraft',
    3001,
    new T.CylinderGeometry(1, 1, 1, 48).translate(0, 0.5, 0),
    columnMat,
  )
  column.rotation.y = timeline.rotations.plume
  const width = 14 * timeline.art.plumeWidth
  column.scale.set(width, 240, width)
  const heat = curve(0, 1.7, 0.035, 1.3, 0.08, 1.06, 0.7, 1, 1, 0.9)
  const erode = curve(0, 0, 0.72, 0, 0.88, 0.5, 1, 1.7)
  return (_, clock) => {
    const { fire, jet } = clock
    dome.visible = fire >= 0 && fire < 1.3
    if (dome.visible) {
      const k = sat(fire / 1.3)
      const r = 0.13 + 0.475 * (1 - Math.exp(-22 * k)) + 0.45 * k ** 0.735
      const a = r + 0.082 * smooth(0, 1, k)
      dome.scale.set(r, a, r).multiplyScalar(24 * 1.43 * timeline.art.fireball)
      dome.rotation.y = timeline.rotations.dome - 3 * RAD * fire
      controls.value.set(fire, heat(k), erode(k))
    }
    column.visible = jet >= 0 && jet < 2.03
    time.value = jet
  }
}

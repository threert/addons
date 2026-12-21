import * as T from 'three/webgpu'
import { attribute, cameraPosition, modelWorldMatrix, uniform, wgslFn } from 'three/tsl'
import { bladeLight, bindings, clamp, TAU } from './data.ts'
import type { Bank } from './data.ts'

function bladeGeometry(source: T.BufferGeometry, bend: number) {
  const p = Array.from(source.getAttribute('position').array)
  const uv = Array.from(source.getAttribute('uv').array)
  const channel = Array.from(source.getAttribute('channel').array)
  const ix = Array.from(source.getIndex()!.array)
  function band(
    r0: number,
    y0: number,
    r1: number,
    y1: number,
    count: number,
    fill: number,
    steps: number,
    finish: number,
  ) {
    for (const face of [-1, 1])
      for (let id = 0; id < count; id++)
        for (let i = 0; i <= steps; i++) {
          const u = i / steps,
            a = ((id + 0.5 + (u - 0.5) * fill) * TAU) / count
          const x = Math.cos(a),
            z = -Math.sin(a),
            k = p.length / 3
          p.push(x * r0, y0 * face, z * r0, x * r1, y1 * face, z * r1)
          uv.push(2 + u, 0, 2 + u, 1)
          const gap = +(fill < 0.999)
          channel.push(0, 0, finish, gap, 0, 0, finish, gap)
          if (i < steps) ix.push(k, k + 1, k + 2, k + 2, k + 1, k + 3)
        }
  }
  band(0.039, 0.067, 0.055, 0.079, 1, 1, 96, 0.68)
  band(0.055, 0.079, 0.069, 0.074, 1, 1, 96, 0)
  band(0.069, 0.074, 0.081, 0.045, 1, 1, 96, 0)
  band(0.079, 0.044, 0.093, 0.038, 1, 1, 96, 0.28)
  band(0.093, 0.038, 0.103, 0.036, 1, 1, 96, 0)
  band(0.111, 0.032, 0.153, 0.043, 24, 0.57, 4, 0)
  band(0.115, 0.034, 0.142, 0.042, 24, 0.125, 2, 0.58)
  band(0.148, 0.033, 0.167, 0.054, 1, 1, 128, 0)
  band(0.167, 0.054, 0.178, 0.056, 1, 1, 128, 0.61)
  band(0.178, 0.056, 0.187, 0.051, 1, 1, 128, 0)
  band(0.187, 0.051, 0.214, 0.053, 48, 0.76, 3, 0)
  band(0.214, 0.053, 0.225, 0.041, 1, 1, 128, 0)
  band(0.225, 0.041, 0.244, 0.041, 12, 0.83, 10, 0.91)
  band(0.244, 0.041, 0.255, 0.057, 1, 1, 128, 0)
  band(0.255, 0.057, 0.279, 0.058, 16, 0.94, 8, 0)
  band(0.279, 0.058, 0.293, 0.049, 16, 0.94, 8, 0)
  band(0.293, 0.049, 0.306, 0.027, 1, 1, 128, 0)
  const g = new T.BufferGeometry()
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  g.setAttribute('channel', new T.Float32BufferAttribute(channel, 4))
  const position = new T.Float32BufferAttribute(p, 3)
  g.setAttribute('position', position)
  g.setIndex(ix)
  g.computeVertexNormals()
  // The vertex deformation is time-invariant. Evaluate it once after constructing normals.
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i),
      z = position.getZ(i)
    const u = clamp((Math.hypot(x, z) - 0.26) / 0.71)
    const s = Math.sin(bend * u * u),
      c = Math.cos(bend * u * u),
      k = 1 + 0.035 * u * u
    position.setX(i, (x * c + z * s) * k)
    position.setZ(i, (z * c - x * s) * k)
  }
  return g
}

// SC/FX/ShurikenBlade. The environment probe is approximated by the scene's
// hemispherical ambient colours. All machining and strip reflections remain analytic.
const shader = wgslFn<T.Node[]>(`
fn bladeMetal(p:vec3f,n0:vec3f,uv0:vec2f,ch:vec4f,world:mat4x4f,camera:vec3f,
              clock:vec3f,cell:texture_2d<f32>,cs:sampler,panelMap:texture_2d<f32>,ps:sampler)->vec4f {
  let t=clock.x;
  let dissolve=clock.y;
  let boost=clock.z;
  let local=p.xz;
  let radius=length(local);
  let noise=textureSample(cell,cs,local*1.6+p.y*3.1).x;
  let dv=mix(noise,saturate(radius)*.85+noise*.15,.6)-mix(-.02,1.09,dissolve);
  if(dv<0.){discard;}
  let q=vec3f(1.,1.,-1.);
  let ws=(world*vec4f(p,1.)).xyz*q;
  let v=normalize(camera*q-ws);
  let u=uv0.x;
  let y=uv0.y;
  let dial=u>1.5;
  var n=normalize(cross(dpdy(ws),dpdx(ws))+vec3f(1e-12));
  if(dial){n=normalize((world*vec4f(n0,0.)).xyz*q);}
  if(dot(n,v)<0.){n=-n;}
  let nv=saturate(dot(n,v));
  let dl=normalize(vec3f(.0891,.2356,.9678));
  let light=vec3f(1.886,2.375,2.8);
  let h=normalize(dl+v);
  let nl=saturate(dot(n,dl));
  let nh=saturate(dot(n,h));
  let refl=reflect(-v,n);
  let env=mix(vec3f(.072,.083,.10),vec3f(.36,.54,.74),smoothstep(-.4,.65,refl.y));
  let fres=pow(1.-nv,4.);
  let seam=1.-.55*(1.-smoothstep(0.,.035,abs(fract(u*6.+.5)-.5)))*step(ch.x,.01);
  let machining=1.-smoothstep(.008,.038,fwidth(y));
  let grain=.86+machining*(.11*sin(y*147.)+.07*sin(y*239.+u*5.1));
  let tangent=normalize(cross(n,vec3f(.02,.999,.027))+vec3f(1e-5));
  let brush=pow(saturate(1.-abs(dot(h,tangent))),16.)*pow(nh,5.);
  let spec=pow(nh,314.64)*12.9056*nl+brush*(.42+.56*fres);
  var rgb=vec3f(.0017,.002,.0026)*(.35+.9*nl*light)*seam;
  rgb+=(env*.55*mix(.18,1.,fres)+spec*light)*vec3f(.3424,.448,.604)*seam*grain;
  rgb+=vec3f(.03,.16,.30)*pow(1.-nv,4.5);
  let radial=normalize((world*vec4f(local.x,0.,local.y,0.)).xyz*q+vec3f(1e-6));
  let arm=smoothstep(.35,.44,radius);
  let strip=dot(radial,normalize(vec3f(.92,.27,.47)))+.26*sin(6.*y+u*3.);
  let hot=exp2(-95.*strip*strip);
  let bounce=exp2(-18.*(strip-.24)*(strip-.24));
  let key=dot(refl,vec3f(.62,.69,.37))+.24*dot(radial,v);
  let streak=exp2(-134.*(key-.31)*(key-.31));
  let skyBand=exp2(-30.*(key+.32)*(key+.32));
  var steel=(vec3f(.014,.027,.058)+vec3f(.17,.28,.47)*bounce+vec3f(1.38,1.59,1.92)*hot)*grain;
  steel+=vec3f(.52,.69,.97)*(streak+.28*skyBand);
  let foil=exp2(-110.*(strip+.43)*(strip+.43));
  rgb+=arm*(vec3f(.47,.61,.87)*foil*(.26+fres)+vec3f(.02,.042,.086)*grain)*seam;
  let band=(1.-smoothstep(0.,.07,dv))*step(.001,dissolve);
  if(dial){
    let x=u-2.;
    let seamD=min(min(x,1.-x)+(1.-ch.w),min(y,1.-y));
    let bevel=exp2(-abs(seamD-.063)*41.);
    let ringGrain=1.+.074*sin(1530.*radius)*(1.-smoothstep(.001,.004,fwidth(radius)));
    let run=.77+.23*sin(t*7.9-radius*46.);
    let lit=ch.z*(.15+.85*smoothstep(.01,.27,seamD))*run;
    let specSweep=exp2(-abs(key-.066+radial.x*.42)*21.);
    rgb=rgb*.28+steel*(.19+.18*nv)*ringGrain+vec3f(.52,.62,.78)*bevel*(.18+streak+.54*hot);
    rgb+=vec3f(.62,.77,.94)*specSweep*ringGrain;
    rgb+=vec3f(.061,.61,1.3)*lit*2.74*boost;
    rgb+=vec3f(.63,.9,1.)*lit*lit*1.35;
    let spill=exp2(-abs(radius-.234)*94.)+exp2(-abs(radius-.17)*123.)+exp2(-abs(radius-.071)*53.);
    rgb+=vec3f(.012,.134,.32)*spill;
    return vec4f(rgb+vec3f(.6,2.4,3.4)*band,1.);
  }
  let glint=exp2(-abs(y-.093)*85.)+.56*exp2(-abs(y-.607)*138.);
  rgb+=arm*(steel*(.32+.64*y)+glint*vec3f(.53,.88,1.52)*(.25+.82*hot));
  let theta=atan2(local.y,local.x+.00001);
  let track=exp2(-abs(radius-.182)*420.)+exp2(-abs(radius-.285)*370.);
  let tick=smoothstep(.8,.97,cos(theta*56.))*smoothstep(.195,.202,radius)*(1.-smoothstep(.212,.22,radius));
  rgb+=(1.-arm)*(steel*.18+vec3f(.23,.7,1.15)*(.57*track+.35*tick));
  let pulse=.45+.55*(.5+.5*sin(u*9.-t*1.4*6.2832));
  let edge=pow(saturate(ch.x),2.2);
  let lane=ch.x;
  let drift=u*.93-t*1.47;
  let silk=textureSample(cell,cs,vec2f(drift,.92*lane+.083*sin(6.*u))).r;
  let vein=exp2(-abs(lane-.53-.09*sin(drift*6.+silk*2.))*33.);
  var glow=vec3f(.1,.8,1.25)*1.8*edge*(.17+.27*pulse+.39*silk+.27*hot);
  glow+=vec3f(.036,.18,.61)*lane*(.42+silk)+vec3f(.19,.61,.78)*vein;
  glow+=vec3f(1.28,1.69,1.94)*smoothstep(.89,.997,lane)*(.68+hot);
  let litTrack=.78+.22*pulse;
  glow+=vec3f(.08,.72,1.1)*1.9*(1.07*ch.y+.82*ch.z)*litTrack;
  let led=exp2(-abs(y-.325)*19.)*arm;
  glow+=vec3f(.033,.43,.92)*led*litTrack;
  glow+=vec3f(.34,.58,.9)*ch.y*litTrack;
  let catchLight=exp2(-abs(key+.11-.28*radial.z)*16.);
  rgb+=vec3f(.56,.71,.88)*catchLight*grain*(.22+.64*arm);
  rgb*=1.-.37*arm*(1.-smoothstep(.29,.63,y));
  glow+=vec3f(2.3,2.8,3.6)*(1.-smoothstep(.032,.055,radius));
  let panel=textureSample(panelMap,ps,uv0).r*ch.w;
  glow+=vec3f(.08,.72,1.1)*1.4*panel*pulse;
  return vec4f(rgb+glow*boost+vec3f(.6,2.4,3.4)*band*band,1.);
}`)

export function metal(parent: T.Group, bank: Bank, bend: number, edgeGlow: number) {
  const clock = uniform(new T.Vector3(0, 1, 1))
  const mat = new T.NodeMaterial()
  mat.name = 'Blade | metal and dial'
  mat.side = T.DoubleSide
  mat.fog = false
  mat.fragmentNode = bladeLight(
    shader(
      attribute('position', 'vec3'),
      attribute('normal', 'vec3'),
      attribute('uv', 'vec2'),
      attribute('channel', 'vec4'),
      modelWorldMatrix,
      cameraPosition,
      clock,
      ...bindings(bank.maps.NoiseCell),
      ...bindings(bank.maps.ShurikenPanel),
    ),
    0.42,
    0.81,
  )
  const mesh = new T.Mesh(bladeGeometry(bank.meshes.Shuriken, bend), mat)
  mesh.name = mat.name
  mesh.renderOrder = 2450
  parent.add(mesh)
  return {
    draw(t: number, dissolve: number, glow: number) {
      mesh.visible = dissolve < 0.999
      clock.value.set(t, dissolve, edgeGlow * (glow + 2.5 * Math.sin(Math.PI * clamp(dissolve))))
    },
    dispose() {
      mesh.geometry.dispose()
      mat.dispose()
    },
  }
}

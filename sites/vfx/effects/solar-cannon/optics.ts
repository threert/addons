import * as T from 'three/webgpu'
import * as K from 'three/tsl'
import { vapour } from './flow.ts'
import { layer } from './mesh.ts'
import { distanceAlong, fraction, saturate, up, V } from './state.ts'
import type { Frame, Host } from '../../stage/cast.ts'
import type { SolarState } from './state.ts'

// Solar terms from Post_ArenaFog. Reconstruct each visible surface in world space
// from the live depth buffer, including the point light's grazing roll over armour.
const lighting = /* wgsl */ `
fn solarLighting(screen:vec2f,eyeDepth:f32,cam:mat4x4f,projection:mat4x4f,far:f32,
                 source:texture_2d<f32>,sourceS:sampler,origin:vec4f,axis:vec4f,surge:vec4f,
                 coord:vec2f,time:f32,flow:texture_3d<f32>,rep:sampler,lamps:mat4x4f,colors:mat4x4f) -> vec4f {
    var c=textureSampleLevel(source,sourceS,screen,0.).rgb;
    if(origin.w<.001){return vec4f(c,1.);}
    let eye=cam[3].xyz;
    let eyeRay=vec3f((2.*screen.x-1.)/projection[0].x,(1.-2.*screen.y)/projection[1].y,-1.);
    let ray=(cam*vec4f(eyeRay*eyeDepth,0.)).xyz;
    let dist=length(ray);
    let dir=ray/max(.001,dist);
    let p=eye+ray;
    let sky=eyeDepth>.992*far;
    let pulse=surge.y;
    let compress=select(.115*axis.w+.21*pulse,.21*surge.z+.19*surge.w,surge.x<0.);
    c*=vec3f(1.)-vec3f(.85,.97,1.)*compress;
    let toPalm=origin.xyz-eye;
    let alongEye=clamp(dot(toPalm,dir),0.,dist);
    let transverse=toPalm-dir*alongEye;
    let shaft=dot(transverse,transverse);
    let airspace=select(smoothstep(-.46,.51,dist-length(toPalm)),1.,sky);
    c+=vec3f(1.,.386,.079)*origin.w*(.068*exp2(-shaft*2.37)+pulse*.094*exp2(-shaft*.57))*(.19+.81*airspace);
    let dx=dpdx(p);
    let dy=dpdy(p);
    if(!sky){
        let offset=origin.xyz-p;
        let d2=dot(offset,offset);
        if(surge.x>=0. && surge.x<.63){
            let d=sqrt(d2);
            let wave=d-25.*surge.x;
            let flash=exp2(-wave*wave*.47)*(1.-smoothstep(.06,.61,surge.x))*smoothstep(1.15,2.7,d);
            c+=vec3f(1.,.43,.127)*flash*(.19+.73*min(c.r,1.));
        }
        let along=max(0.,dot(-offset,axis.xyz));
        let delta=offset+axis.xyz*along*axis.w;
        let amber=vec3f(1.,.366,.075);
        let dBeam=dot(delta,delta);
        c+=amber*origin.w*(.115*exp2(-.51*dBeam)+.028*exp2(-.068*dBeam))*smoothstep(.38,2.2,d2);
        if(d2<3.61 && dist<7.){
            var sn=cross(dx,dy);
            sn*=inverseSqrt(max(1.e-18,dot(sn,sn)));
            if(dot(sn,dir)>0.){sn=-sn;}
            let ndotl=saturate(.34+.72*dot(sn,normalize(offset+vec3f(.00001))));
            let fres=1.-saturate(dot(sn,-dir));
            let rim=fres*fres*fres*ndotl;
            let area=.21*origin.w*(1.-smoothstep(.36,3.61,d2));
            c+=area*amber*(1.96*rim+.034*ndotl);
        }
        if(abs(p.y)<.08 && dist<85.){
            let rayS=reflect(dir,vec3f(0.,1.,0.));
            let sideS=axis.xyz-rayS*dot(axis.xyz,rayS);
            let lineS=clamp(-dot(offset,sideS)/max(.001,dot(sideS,sideS)),0.,65.)*axis.w;
            let toS=offset+lineS*axis.xyz;
            let dirS=normalize(toS+vec3f(0.,.001,0.));
            let glintS=length((dirS-rayS)*vec3f(1.,.42,1.));
            let wetS=.38+.25*sin(p.x*2.3-p.z*.6)*cos(p.x*.7+p.z*1.43);
            c+=vec3f(.82,.44,.155)*origin.w*wetS*saturate(dirS.y*9.)*(2.46*exp2(-46.*glintS)+.31*exp2(-9.9*glintS))/(1.+.0018*dot(toS,toS));
        }
    }
    c+=solarVapour(eye,dir,dist,coord,time,flow,rep,lamps,colors);
    return vec4f(c,1.);
}
${vapour}
`

const count = 10
const fields = Array.from({ length: count }, (_, i) => 'pocket' + i)
const refraction = /* wgsl */ `
fn pressureLens(screen:vec2f,coord:vec2f,eyeDepth:f32,source:texture_2d<f32>,sourceS:sampler,
                shelter:vec4f,ripple:vec4f,pulse:vec4f,config:vec4f,
                ${fields.map(x => x + ':mat4x4f').join(',')}) -> vec4f {
    let aspect=vec2f(config.x,1.);
    let p=screen*aspect;
    var offset=vec2f(0.);
    ${fields.map((x, i) => 'if(config.y>' + i + '.){offset+=airPocket(p,eyeDepth,' + x + ');}').join('\n    ')}
    var uv=screen;
    if(ripple.w>0.){
        let d=p-ripple.xy*aspect;
        let r=length(d)+.00001;
        let x=(r-ripple.z)/max(pulse.w,.0001);
        uv-=d/r/aspect*(x*exp(-x*x)*2.33*ripple.w);
        if(ripple.w>.004 && ripple.z>.02){
            let ratio=r/ripple.z;
            if(ratio<1.1 && ratio>.21){
                let n=d/r;
                let phase=17.*config.z;
                let curl=sin(n.x*12.+phase)*sin(n.y*16.-.72*phase);
                let edge=(ratio-.78+.057*curl)*6.;
                let fade=smoothstep(.004,.039,ripple.w)*smoothstep(.026,.135,ripple.z);
                offset+=(n*edge+vec2f(n.y,-n.x)*curl*.33)*exp2(-edge*edge)*fade*.0165;
            }
        }
    }
    let edgeDist=min(screen,vec2f(1.)-screen)*aspect;
    var gain=smoothstep(.001,.036,min(edgeDist.x,edgeDist.y));
    if(shelter.w>0.){
        let scale=vec2f(1.,.49)/max(.005,shelter.z);
        let actor=(p-shelter.xy)*scale;
        gain*=smoothstep(.61,1.26,min(length(actor),length(actor+offset*scale)));
    }
    uv+=(offset/aspect)*(gain*inverseSqrt(1.+dot(offset,offset)*2150.));
    if(pulse.z<.00001){return vec4f(textureSampleLevel(source,sourceS,uv,0.).rgb,1.);}
    let fromCenter=uv-pulse.xy;
    let s=pulse.z*saturate(length(fromCenter)/.4);
    let noise=fract(52.9829189*fract(dot(coord,vec2f(.06711056,.00583715))));
    let dither=noise*s*.1;
    let fringe=(uv-vec2f(.5))*(s*.05);
    let nearUV=uv+fromCenter*(dither-.2*s);
    let farUV=uv+fromCenter*(dither-.08*s);
    let a=vec3f(textureSampleLevel(source,sourceS,nearUV,0.).r,
                textureSampleLevel(source,sourceS,nearUV+fringe,0.).g,
                textureSampleLevel(source,sourceS,nearUV+fringe*2.,0.).b);
    let b=vec3f(textureSampleLevel(source,sourceS,farUV,0.).r,
                textureSampleLevel(source,sourceS,farUV+fringe,0.).g,
                textureSampleLevel(source,sourceS,farUV+fringe*2.,0.).b);
    return vec4f(mix(a,b,.75),1.);
}
fn airPocket(p:vec2f,depth:f32,pocket:mat4x4f) -> vec2f {
    let ab=pocket[0];
    let s=pocket[1];
    let d=pocket[2];
    let bound=max(s.x,s.y);
    if(any(abs(p-.5*(ab.xy+ab.zw))>.5*abs(ab.zw-ab.xy)+vec2f(bound))){return vec2f(0.);}
    let axis=ab.zw-ab.xy;
    let u=saturate(dot(p-ab.xy,axis)/max(1.e-7,dot(axis,axis)));
    let r=max(.002,mix(s.x,s.y,u));
    let v=(p-ab.xy-axis*u)/r;
    let rr=dot(v,v);
    if(rr>=1.){return vec2f(0.);}
    let front=1./mix(1./d.x,1./d.y,u)-d.z*.72;
    let exposed=smoothstep(front-.54,front+.23,depth);
    let radial=sqrt(max(1.e-7,rr));
    let n=v/radial;
    let clock=s.w;
    let swirl=sin(6.4*v.x+3.6*v.y+u*11.+clock*1.3)*cos(5.8*v.y-2.2*v.x+clock*.87);
    let wave=radial-d.w+.082*swirl;
    let compression=exp2(-wave*wave*36.)-.72*exp2(-52.*(wave-.225)*(wave-.225));
    let heat=sin(17.*v.y+u*31.+clock*1.84+swirl*2.)*.38+.62*swirl;
    let gate=smoothstep(.083,d.w*.71,radial)*(1.-smoothstep(.78,1.,radial));
    return (n*(compression+.47*heat)+vec2f(n.y,-n.x)*(.57*heat))*gate*exposed*s.z*(1.-.28*u);
}
`

export type Trace = (
  head: T.Vector3,
  tail: T.Vector3,
  r: number,
  power: number,
  phase: number,
  throat: number,
) => void

export function optics(h: Host, depth: T.Node, flow: T.Data3DTexture) {
  const chargeSize = h.params.chargeSize ?? 1
  const beamWidth = h.params.beamWidth ?? 1
  const blastRadius = h.params.blastRadius ?? 1
  const impactSize = h.params.impactSize ?? 1
  const density = K.texture3D(flow),
    time = K.uniform(0)
  const geo = new T.PlaneGeometry(2, 2)
  const background = K.viewportTexture(),
    foreground = K.viewportTexture()
  background.value.magFilter = background.value.minFilter = T.LinearFilter
  foreground.value.magFilter = foreground.value.minFilter = T.LinearFilter
  const origin = K.uniform(new T.Vector4()),
    axis = K.uniform(new T.Vector4()),
    surge = K.uniform(new T.Vector4())
  const shelter = K.uniform(new T.Vector4()),
    ripple = K.uniform(new T.Vector4())
  const pulse = K.uniform(new T.Vector4()),
    config = K.uniform(new T.Vector4())
  const uniforms = fields.map(() => K.uniform(new T.Matrix4()))

  function opticalPass(name: string, order: number, frag: T.Node) {
    const m = layer(name)
    m.depthTest = false
    m.vertexNode = K.vec4(K.positionGeometry.xy, 0.5, 1)
    m.fragmentNode = frag
    const mesh = new T.Mesh(geo, m)
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.renderOrder = order
    mesh.layers.set(2)
    mesh.name = name
    h.root.add(mesh)
    return mesh
  }
  const base = opticalPass(
    'Solar | incident light',
    2899,
    K.wgslFn<T.Node[]>(lighting)(
      K.screenUV,
      depth,
      K.cameraWorldMatrix,
      K.cameraProjectionMatrix,
      K.cameraFar,
      background,
      K.sampler(background),
      origin,
      axis,
      surge,
      K.screenCoordinate,
      time,
      density,
      K.sampler(density),
      h.state.lamps,
      h.state.colors,
    ),
  )
  const lens = opticalPass(
    'Solar | air wake',
    3690,
    K.wgslFn<T.Node[]>(refraction)(
      K.screenUV,
      K.screenCoordinate,
      depth,
      foreground,
      K.sampler(foreground),
      shelter,
      ripple,
      pulse,
      config,
      ...uniforms,
    ),
  )

  const a = new V(),
    b = new V(),
    look = new V(),
    p = new V(),
    end = new V()
  let n = 0,
    focal = 1,
    eye = h.camera
  function project(point: T.Vector3, out: T.Vector3) {
    const z = distanceAlong(point, eye.position, look)
    out.copy(point).project(eye)
    out.set((out.x * 0.5 + 0.5) * eye.aspect, 0.5 - out.y * 0.5, z)
  }
  const trace: Trace = (head, tail, r, power, phase, throat) => {
    if (power < 0.08 || r <= 0) return
    project(head, a)
    project(tail, b)
    if (a.z < 0.65 || b.z < 0.45) return
    const ra = Math.min(0.38, (r * focal) / a.z),
      rb = Math.min(0.38, (r * focal) / b.z)
    const bound = Math.max(ra, rb)
    if (
      bound < 0.004 ||
      Math.max(a.x, b.x) < -bound ||
      Math.min(a.x, b.x) > eye.aspect + bound ||
      Math.max(a.y, b.y) < -bound ||
      Math.min(a.y, b.y) > 1 + bound
    )
      return
    const strength = Math.min(0.024, (1.96 * power) / 1080, 0.29 * bound) * saturate((a.z - 0.65) / 1.65)
    let i = n
    if (n >= count) {
      i = 0
      for (let j = 1; j < count; j++) if (uniforms[j].value.elements[6] < uniforms[i].value.elements[6]) i = j
      if (strength <= uniforms[i].value.elements[6]) return
    } else n++
    uniforms[i].value.set(a.x, ra, a.z, 0, a.y, rb, b.z, 0, b.x, strength, r, 0, b.y, phase, throat, 0)
  }
  const release = h.samples.find(s => s.marks.clock?.z >= 0)
  const anchor =
    release?.marks.anchor?.clone() ?? release?.marks.solar?.clone().addScaledVector(release.marks.axis, 0.385)
  const focus = anchor?.clone().addScaledVector(release!.marks.axis, 40)
  const contactOn = h.samples.find(s => s.marks.contact)?.t ?? 0

  return {
    trace,
    draw(f: Frame, q: SolarState) {
      n = 0
      time.value = f.t
      eye = f.camera
      eye.getWorldDirection(look)
      focal = 0.5 * eye.projectionMatrix.elements[5]
      base.visible = q.active && q.energy > 0.001
      const { x: age, y: charge, z: shot, w: push } = q.clock
      origin.value.set(q.emitter.x, q.emitter.y, q.emitter.z, q.energy)
      axis.value.set(q.axis.x, q.axis.y, q.axis.z, q.fire ? q.span.z : 0)
      surge.value.set(shot, q.pulse, charge, push)
      const m = f.marks
      config.value.set(eye.aspect, 0, m.game?.x ?? f.t, 0)
      pulse.value.set(0.5, 0.5, 0, 0.05)
      ripple.value.set(0, 0, 0, 0)

      if (q.active && q.fire) {
        if (m.contact && m.spot) {
          const t = m.beat?.x ?? Math.max(0, f.t - contactOn)
          const u = fraction(t * 4.7)
          trace(
            m.contact,
            m.contact,
            m.spot.x * (0.32 + 0.33 * u) * impactSize,
            (m.beat?.y ?? 1) * 4.6 * (1 - u),
            t * 18,
            0.69,
          )
        }
        p.copy(q.emitter).addScaledVector(q.axis, 0.7 + 2.1 * saturate(shot / 0.06))
        end.copy(q.emitter).addScaledVector(q.axis, Math.min(q.span.x, 24 + shot * 90))
        trace(p, end, 2.37 * beamWidth, (5.1 + 6.1 * q.pulse) * q.span.z, shot * 16, 0.61)
        trace(
          q.emitter,
          q.emitter,
          0.91 + 3.33 * (1 - Math.exp(-shot * 6.6)) * blastRadius,
          9.8 * Math.exp(-shot * 4.75) * q.span.z,
          shot * 24,
          0.68,
        )
        const elapsed = Math.max(0, f.t - (release?.t ?? q.launch) + 1 / 60)
        if (elapsed < 0.45) {
          project(anchor ?? q.anchor, a)
          if (a.z > 0.3) {
            const u = saturate(elapsed / 0.45),
              rr = Math.min(1.6, (4.5 * blastRadius * focal) / a.z)
            ripple.value.set(a.x / eye.aspect, a.y, rr * u * (2 - u), 0.014 * (1 - u) * (1 - u))
            pulse.value.w = Math.max(rr * 0.16, 0.012)
          }
          project(focus ?? end, a)
          pulse.value.x = T.MathUtils.clamp(a.x / eye.aspect, -0.5, 1.5)
          pulse.value.y = T.MathUtils.clamp(a.y, -0.5, 1.5)
          pulse.value.z = 0.55 * 0.28 * (1 - saturate(elapsed / 0.24)) ** 2
        }
      } else if (q.active) {
        const radius = (0.57 + 0.37 * charge) * T.MathUtils.lerp(chargeSize, 1, push)
        trace(
          q.emitter,
          q.emitter,
          radius,
          q.span.w * (1.15 + 2.25 * charge + 1.96 * q.intake) * (1 - push),
          -age * 14,
          0.56,
        )
      }
      project(p.copy(f.hero).addScaledVector(up, 0.74), a)
      shelter.value.set(a.x, a.y, Math.min(0.226, (0.57 * focal) / a.z), a.z > 0.25 ? a.z : 0)
    },
    finish() {
      config.value.y = n
      lens.visible = n > 0 || ripple.value.w > 0 || pulse.value.z > 0.00001
    },
    dispose() {
      for (const m of [base, lens]) {
        m.removeFromParent()
        m.material.dispose()
      }
      geo.dispose()
      background.value.dispose()
      foreground.value.dispose()
    },
  }
}

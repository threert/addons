import * as T from 'three/webgpu'
import { attribute, cameraWorldMatrix, positionGeometry, texture, uniform, varying, vec4 } from 'three/tsl'
import type { Path } from '../../stage/frontier/paths.ts'
import { type Cast, clamp, code, dotNet, type RGBA } from './common.ts'
import type { Phases } from './common.ts'
import type { Anchor } from './palm.ts'

const move = code(`
fn singularDust(seed:vec4f,corner:vec3f,clock:vec4f,flight:vec3f,goal:vec3f,rot:mat3x3f,
    drive:vec4f,frame:mat4x4f)->vec4f{
  let kind=drive.x;
  let gather=kind<-.5;
  let burst=kind>1.5 && kind<2.5;
  let trail=kind>2.5;
  let t=clock.x;
  let life=mix(select(select(select(1.,.35,gather),.9,burst),.5,trail),
               select(select(select(2.2,.7,gather),2.6,burst),1.1,trail),seed.w);
  let age=select(fract(clock.y/life+seed.z*7.+seed.x),(t-clock.z-seed.z*.04)/life,burst);
  let born=t-age*life;
  if(age<0. || age>=1. || born<clock.z-.00001 || born>clock.w){return vec4f(goal,-1.);}
  let attract=select(mix(3.5,16.,seed.z),mix(.25,.8,seed.z),gather);
  let rad=select(select(attract,mix(.5,2.5,seed.z),burst),.3*seed.z,trail);
  let h=2.*seed.x-1.;
  let a=6.28318530718*seed.y;
  let m=sqrt(saturate(1.-h*h));
  let dir=vec3f(m*cos(a),h,-m*sin(a));
  var head:vec3f;
  var prev:vec3f;
  for(var i=0;i<2;i++){
    let u=max(0.,age-f32(i)*.03);
    let dt=u*life;
    var p:vec3f;
    if(trail){
      let hist=min(30.999,dt*30.);
      let time=t-floor(hist)/30.;
      let a0=pow(1.-saturate(time/drive.w),2.4);
      let a1=pow(1.-saturate((time-1./30.)/drive.w),2.4);
      p=mix(goal,flight,mix(a0,a1,fract(hist)))+dir*(rad*(.25+.75*u)+.5*dt);
    }else if(burst){
      p=dir*(rad+24.*(.35+.65*seed.w)*(1.-exp(-2.2*dt))/2.2);
    }else{
      let ang=a-select(1.4,.8,gather)*6.2831853*u*u*(seed.w*.8+.6);
      p=vec3f(m*cos(ang),h,-m*sin(ang))*rad*pow(1.-u,select(2.6,2.2,gather));
    }
    let phase=dt*(vec3f(3.1,2.3,2.7)+seed.xzy*4.)+seed.ywx*40.;
    p+=sin(phase)*vec3f(1.,1.,-1.)*drive.y*u;
    if(!trail){p=goal+(rot*p)*drive.z;}
    if(i==0){head=p;}else{prev=p;}
  }
  let right=frame[0].xyz;
  let up=frame[1].xyz;
  let motion=head-prev;
  let vel=vec2f(dot(motion,right),dot(motion,up));
  let speed=length(vel);
  let along=select(right,(right*vel.x+up*vel.y)/max(.00001,speed),speed>1e-5);
  let across=cross(along,frame[2].xyz);
  let stretch=select(select(select(1.6,1.5,gather),1.4,burst),.5,trail);
  let width=mix(select(select(select(.012,.008,gather),.02,burst),.01,trail),
                select(select(select(.035,.02,gather),.07,burst),.03,trail),fract(seed.y*7.31+seed.z));
  let size=width*saturate(age/.1)*saturate((1.-age)/.4);
  let q=head+along*(corner.x*(size+stretch*speed))+across*(corner.y*size);
  return vec4f(q,age);
}
`)

export function stardust(
  cast: Cast,
  path: Path,
  ph: Phases,
  tilt: T.Quaternion,
  glow: T.Texture,
  anchor: Anchor,
) {
  const flight = uniform(path.from!),
    pose = new T.Matrix4()
  for (const [name, count, kind, start, stop, turb, fade, gain] of [
    ['GatherGpu', 260, -1, -cast.offset, 0, 0.03, 0.4, 3],
    ['TrailGpu', 700, 3, 0, ph.open, 0.15, 0.4, 3],
    ['DustGpu', 3200, 0, ph.open, ph.silent, 0.2, 0.4, 1.4],
    ['EmbersGpu', 5000, 2, ph.blast, ph.blast + 0.04, 0.6, 0.6, 3],
  ] as const) {
    if (kind === -1 && cast.offset <= 0) continue
    const goal = uniform(kind === -1 ? anchor.position : path.goal)
    const rng = dotNet(12345)
    const geo = new T.InstancedBufferGeometry()
    geo.setAttribute(
      'position',
      new T.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0], 3),
    )
    geo.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2))
    geo.setIndex([0, 1, 2, 1, 3, 2])
    geo.setAttribute(
      'dustSeed',
      new T.InstancedBufferAttribute(Float32Array.from({ length: 4 * count }, rng), 4),
    )
    geo.instanceCount = count
    const phase = uniform(new T.Vector4(0, 0, start, stop)),
      drive = uniform(new T.Vector4(kind, turb, 1.9, ph.open))
    const orientation = new T.Matrix3()
    if (kind === 0) orientation.setFromMatrix4(new T.Matrix4().makeRotationFromQuaternion(tilt))
    const seed = attribute('dustSeed', 'vec4')
    const pos = move(
      seed,
      positionGeometry,
      phase,
      flight,
      goal,
      uniform(orientation),
      drive,
      cameraWorldMatrix,
    ) as RGBA
    const u = pos.w
    const a = u.div(0.15).saturate().mul(u.oneMinus().div(fade).saturate())
    const flicker = phase.y
      .mul(seed.x.mul(30).add(20))
      .add(seed.y.mul(50))
      .sin()
      .mul(-0.15)
      .add(0.85)
      .mul(gain)
    const rgb = vec4(seed.x.mul(-0.43).add(0.93), seed.x.mul(-0.62).add(0.9), 1, 1)
    const col = varying(vec4(rgb.xyz.mul(flicker).mul(a), a))
    const mat = cast.material('BlackHole | ' + name, col.mul(texture(glow).r), 'add')
    mat.positionNode = pos.xyz
    const mesh = cast.mesh(geo, mat, 108)
    cast.layers.push(({ t }) => {
      mesh.visible = t >= start && t < stop + (kind === 3 ? 1.1 : kind === 2 ? 2.6 : kind === -1 ? 0.25 : 0)
      if (!mesh.visible) return
      phase.value.x = t
      phase.value.y = cast.host.state.time.value
      if (kind === 0) drive.value.z = 1.9 * (1 - 0.7 * clamp((t - ph.collapse) / 0.45) ** 2)
      if (kind === -1) {
        drive.value.z = 1
        orientation.setFromMatrix4(pose.makeRotationFromQuaternion(anchor.rotation))
      }
    })
  }
}

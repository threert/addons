import * as T from 'three/webgpu'
import { cameraWorldMatrix, positionGeometry, sampler, texture, uniform, vec4 } from 'three/tsl'
import { locate, type Path } from '../../stage/frontier/paths.ts'
import { type Cast, code, smooth, up, v3 } from './common.ts'
import type { Phases } from './common.ts'

// SC/FX/QuasarPalm, with the shared rotating streak and vein maps.
const tide = code(`
fn quasarPalm(p:vec2f,t:f32,streak:texture_2d<f32>,veins:texture_2d<f32>,smp:sampler)->vec4f{
  let r=length(p);
  let a=atan2(p.y,p.x+1e-6);
  let s=log(max(.047,r));
  let phase=a-1.84*s+3.56*t;
  let u=phase*.159155;
  let warp=.11*sin(phase*3.+.85*t)+.048*cos(phase*7.+3.3*t);
  let m=textureSampleBias(streak,smp,vec2f(2.*u+.21*t,.52*s+warp+t*.82),.3).r;
  let n=textureSampleBias(streak,smp,vec2f(3.*u-.29*t,1.1*s+warp*.41+t*1.32),.58).r;
  let noise=textureSample(veins,smp,vec2f(cos(phase),sin(phase))*r*.47+.5).r;
  let fold=.5+.5*cos(3.*phase+.74*m+.5*sin(3.*t+2.*a));
  let stream=fold*fold*(.21+.88*m+.81*n*n);
  let wind=(1.-smoothstep(.34,.97,r))*(.42+.58*smoothstep(.082,.23,r));
  let trace=tideLobe(14.*sin(phase*2.+warp+.36*m));
  let wisps=(stream*.75+trace*(.09+.36*n)+.21*m*m+.08*noise)*wind;
  let well=1.-smoothstep(.22,.72+.12*fold+.08*m,r);
  let density=saturate((.978+.047*m)*well+.16*wind);
  let breakUp=smoothstep(.06,.69,fold*.7+.46*n);
  let violet=smoothstep(.128,.23,r)*(.73+.26*m+.24*fold);
  let shade=vec3f(.0042,.0008,.015)+vec3f(.029,.005,.058)*violet;
  var rgb=shade*density+vec3f(.201,.035,.421)*wisps*breakUp*smoothstep(.105,.31,r);
  rgb+=vec3f(.16,.043,.36)*trace*wind*breakUp*smoothstep(.19,.33,r);
  let kernel=r-.112-.004*sin(phase*3.+.87*t);
  let shell=tideLobe(kernel*133.)*(.44+.71*n)+.22*tideLobe(kernel*36.);
  let curl=tideLobe(18.*sin(phase*1.5+.26*m))*(1.-smoothstep(.11,.36,r));
  rgb+=vec3f(1.77,1.13,2.57)*shell+vec3f(.47,.19,1.08)*curl*(.15+m);
  rgb+=vec3f(.086,.017,.18)*tideLobe(r*8.1)*(.26+noise*.61+m*n);
  let gain=smoothstep(.014,.21,t)*(1.-smoothstep(.87,1.,r));
  return vec4f(rgb*gain,density*gain);
}
fn tideLobe(v:f32)->f32{return exp2(-v*v);}
`)

// Only the Void profile of the game's caster underpaint is used here.
const underpaint = code(`
fn quasarWash(p:vec2f,drive:vec2f)->vec4f{
  let r=length(p);
  let t=-2.5*drive.x;
  let drift=vec2f(.13,-.21)*t;
  let n=dyeGrain(p*4.6+drift)*.66+dyeGrain(p*12.5-drift)*.34-.5;
  let phase=atan2(p.y,p.x+.00001)*2.-r*12.+t;
  let lobe=.5+.5*cos(phase+n*1.4);
  let d=r*(1.10-.30*lobe)+.045*sin(phase*2.+r*6.+n*3.)-n*.24;
  let vein=.5+.5*cos(phase*2.+r*16.+n*5.);
  let pool=1.-smoothstep(.34,.75,d);
  let lip=smoothstep(.43,.56,d)*(1.-smoothstep(.58,.86,d));
  let wisp=smoothstep(.4,.8,vein+n)*smoothstep(.55,.68,d)*(1.-smoothstep(.7,.97,d));
  let haze=max(0.,mix(r,d,.27));
  let fall=exp2(-5.74*haze*haze)*(1.-smoothstep(.67,1.,r));
  let a=fall*(.84+.10*pool+.045*wisp+.057*lobe+.08*n)*drive.y*.385;
  let c=mix(vec3f(.022,.002,.055),vec3f(.15,.009,.22),saturate(.24+.21*lip+.12*vein+.13*n));
  return vec4f(c*a,a);
}
fn dyeHash(p:vec2f)->f32{
  var a=fract(p.xyx*vec3f(.1031,.11369,.13787));
  a+=dot(a,a.yzx+19.19);
  return fract((a.x+a.y)*a.z);
}
fn dyeGrain(p:vec2f)->f32{
  let cell=floor(p);
  let f=smoothstep(vec2f(0.),vec2f(1.),fract(p));
  return mix(mix(dyeHash(cell),dyeHash(cell+vec2f(1.,0.)),f.x),
             mix(dyeHash(cell+vec2f(0.,1.)),dyeHash(cell+1.),f.x),f.y);
}
`)

export interface Anchor {
  position: T.Vector3
  rotation: T.Quaternion
  seed: T.Vector3
}
export function palm(cast: Cast, path: Path, ph: Phases, flow: T.Texture, veins: T.Texture): Anchor {
  const anchor = { position: path.from!.clone(), rotation: new T.Quaternion(), seed: path.from!.clone() }
  const { position, rotation, seed } = anchor
  const clock = uniform(0),
    streak = texture(flow)
  const mat = cast.material(
    'Quasar | palm',
    tide(positionGeometry.xy.mul(2), clock, streak, texture(veins), sampler(streak)),
  )
  mat.positionNode = cameraWorldMatrix.mul(vec4(positionGeometry.xy, 0, 0)).xyz
  const unit = new T.PlaneGeometry()
  const whirl = cast.mesh(unit, mat, 49)
  const airState = uniform(new T.Vector2()),
    floorState = uniform(new T.Vector2())
  const wash = cast.mesh(
    unit,
    cast.material('Quasar | transmitted violet', underpaint(positionGeometry.xy.mul(2), airState)),
    -195,
  )
  const floor = cast.mesh(
    unit,
    cast.material('Quasar | ground wash', underpaint(positionGeometry.xy.mul(2), floorState)),
    -197,
  )
  wash.layers.set(29)
  floor.layers.set(29)
  floor.rotation.x = -Math.PI / 2
  const forward = v3(),
    vertical = v3(),
    axis = v3(),
    view = v3(),
    matrix = new T.Matrix4()
  const bearing = (a: T.Vector3, d: T.Vector3) => {
    if (d.lengthSq() > 2.2) a.subVectors(d, position)
    else a.copy(d)
    return a.normalize()
  }
  cast.layers.push(f => {
    const { t, marks, camera } = f
    const held = t < 0
    const age = held ? t + cast.offset : t
    const point = marks.holdPoint
    if (point && point.lengthSq() > 0.01) position.copy(point)
    else if (f.bones.RightHand) position.copy(f.bones.RightHand).addScaledVector(f.forward, 0.22)
    else position.copy(path.from!)
    bearing(forward, marks.holdF ?? f.forward)
    bearing(vertical, marks.holdU ?? up)
    axis.crossVectors(forward, vertical).normalize()
    vertical.crossVectors(axis, forward).normalize()
    if (axis.lengthSq() > 0.01)
      rotation.setFromRotationMatrix(matrix.makeBasis(axis, vertical, forward.negate()))
    else rotation.identity()
    if (t >= 0 && t < ph.open && marks.center?.lengthSq() > 0.01) seed.copy(marks.center)
    else locate(path, t, seed)
    whirl.visible = held && age >= 0
    if (whirl.visible) {
      whirl.position.copy(position)
      whirl.scale.setScalar(2.22 * (0.45 + 0.55 * smooth(0, 0.49, age)))
      clock.value = age
    }
    wash.visible = t < ph.silent
    floor.visible = t > ph.open && t < ph.silent
    if (!wash.visible) return
    const open = smooth(ph.open, ph.open + 0.35, t),
      close = smooth(ph.collapse, ph.silent, t)
    const r = 1.9 * (0.86 + 4.9 * open) * (1 - 0.77 * close)
    const origin = held ? position : seed
    const z = -view.copy(origin).applyMatrix4(camera.matrixWorldInverse).z
    if (z <= camera.near) {
      wash.visible = false
      return
    }
    const w = (held ? 0.38 * 2.6 : r * 1.29) * 1.12,
      h = (held ? 0.38 * 1.87 : r * 0.88) * 0.99
    const limit = z * Math.tan((camera.fov * Math.PI) / 360)
    const k = Math.min(1, (limit * 1.16) / Math.max(0.001, w * 0.62, h))
    const strength = held ? 0.86 * smooth(0, 0.19, age) : 0.88 * (1 - close)
    airState.value.set(age, strength * smooth(0.09, 0.48, k))
    wash.position.copy(origin).addScaledVector(camera.getWorldDirection(view), 0.08 * h * k)
    wash.quaternion.copy(camera.quaternion)
    wash.scale.set(2 * w * k, 2 * h * k, 1)
    if (floor.visible) {
      const radius = r * 1.7
      floor.position.copy(origin).setY(Math.min(0.1, 0.045 * radius))
      floor.scale.set(2 * radius, 1.46 * radius, 1)
      floorState.value.set(age, 0.66 * open * (1 - close))
    }
  })
  return anchor
}

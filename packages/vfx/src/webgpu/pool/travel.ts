import { xSize, type EmitterProfile } from '../../model.ts'
import { motionColumns, motionGravity, noiseFactors } from '../../execution/pool-motion.ts'
import { birthPhaseMask, birthPhaseShift } from '../../execution/launch-phase.ts'
import { pairKernel, randomKernel } from './analytic.ts'
import type { Motion } from '../../motion.ts'
import { curveBody } from '../lifecycle/pose.ts'
import { number as f, vector } from './ir.ts'

// Same lattice keys and independent streams as motion.ts. Saturating float
// to uint casts would collapse the entire negative half of the vector field.
function turbulence(m: Motion) {
  const n = m.noise
  if (!n) return ''
  const { scale, gain } = noiseFactors(n)
  return `
fn driftCell(key:u32)->vec3f {
  return vec3f(launchRandom(key,22u),launchRandom(key,23u),launchRandom(key,24u));
}
fn turbulence(point:vec3f,age:f32,origin:f32,offsetZ:f32)->vec3f {
  let probe=point*${f(scale)}+vec3f(.25,.25,.25+offsetZ+age*${f(n.scroll)});
  let cell=bitcast<vec3u>(vec3i(floor(probe)));
  let dy=0x1b873593u;
  let dz=0x85ebca6bu;
  let base=cell.x+cell.y*dy+(cell.z+bitcast<u32>(i32(origin)))*dz;
  let u=fract(probe);
  let blend=u*u*(3.-2.*u);
  let a=mix(driftCell(base),driftCell(base+1u),blend.x);
  let b=mix(driftCell(base+dy),driftCell(base+dy+1u),blend.x);
  let c=mix(driftCell(base+dz),driftCell(base+dz+1u),blend.x);
  let d=mix(driftCell(base+dy+dz),driftCell(base+dy+dz+1u),blend.x);
  let field=mix(mix(a,b,blend.y),mix(c,d,blend.y),blend.z);
  return ${f(gain)}*(2.*field-1.);
}`
}

function sizeCurve(profile: EmitterProfile) {
  const limit = profile.motion.limit,
    keys = xSize(profile)
  if (!limit?.drag || !limit.bySize || !keys) return ''
  return 'fn dragSize(t:f32)->f32 {\n' + curveBody(keys) + '\n}'
}

// Use the rotation increment directly. Subtracting the old position from
// a rotated large coordinate would amplify f32 cancellation by the tick rate.
function flow(m: Motion, hz: number) {
  const v = m.velocity
  if (!v) return ''
  const [x, y, z] = v.orbital.map(a => (0.5 * a * v.multiplier) / hz)
  const sx = Math.sin(x),
    sy = Math.sin(y),
    sz = Math.sin(z),
    cx = Math.cos(x),
    cy = Math.cos(y),
    cz = Math.cos(z)
  const turn = [
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz - sx * sy * cz,
    cx * cy * cz + sx * sy * sz,
  ]
  return `
      var rotation=vec4f(${turn.map(f).join(',')});
      if(firstPart){
        let angles=${vector(v.orbital)}*(stepInterval*${f(0.5 * v.multiplier)});
        let a=residentPair(angles.x);
        let b=residentPair(angles.y);
        let c=residentPair(angles.z);
        rotation=vec4f(a.y*b.x*c.x+a.x*b.y*c.y,a.x*b.y*c.x-a.y*b.x*c.y,
                       a.x*b.x*c.y-a.y*b.y*c.x,a.x*b.x*c.x+a.y*b.y*c.y);
      }
      let twice=2.*cross(rotation.xyz,local-${vector(v.center)});
      let displacement=rotation.w*twice+cross(rotation.xyz,twice);
      let radius=local+displacement;
      let radiusSize=length(radius);
      let radial=radius/select(radiusSize,1.,radiusSize==0.);
      total=displacement/stepInterval+
        (raw+${vector(v.linear)}+radial*${f(v.radial)})*${f(v.multiplier)};`
}

function limit(profile: EmitterProfile, hz: number) {
  const l = profile.motion.limit
  if (!l) return ''
  const damp = 1 - (1 - l.dampen) ** (60 / hz)
  const bySize = l.drag && l.bySize
  return `
      let magnitude=length(total);
      var drag=${f(l.drag)};
      ${
        bySize
          ? `
      var diameter=launchSize;
      ${xSize(profile) ? 'if(age>0.){diameter*=dragSize(age/life);}' : ''}
      drag*=${f(Math.PI * 0.25)}*diameter*diameter;`
          : ''
      }
      ${l.bySpeed ? 'drag*=magnitude;' : ''}
      var factor=max(0.,1.-drag*stepInterval);
      if(magnitude>${f(l.speed)}){
        var damping=${f(damp)};
        ${l.dampen > 0 && l.dampen < 1 ? `if(firstPart){damping=1.-pow(${f(1 - l.dampen)},stepInterval*60.);}` : ''}
        factor*=1.-damping*(1.-${f(l.speed)}/magnitude);
      }
      raw+=(factor-1.)*total;
      total*=factor;`
}

/** Evaluate exactly one free interval. Both the committed compute path and
 * the read-only vertex preview use the same launch size, lattice and drag. */
export function travelKernel(profile: EmitterProfile, hz: number) {
  const m = profile.motion
  return `
${turbulence(m)}
${sizeCurve(profile)}
fn travelVelocity(start:vec4f,speed:vec4f,gravity:vec3f,age:f32,life:f32,launchSize:f32,
    stepInterval:f32,firstPart:bool)->mat2x3f {
  let local=start.xyz;
  var raw=speed.xyz+gravity*stepInterval;
  var total=raw;
  ${flow(m, hz)}
  ${m.noise ? 'total+=turbulence(local,age,start.w,speed.w);' : ''}
  ${limit(profile, hz)}
  return mat2x3f(raw,total);
}`
}

/** Keep the post-limit raw velocity for the next interval and the total
 * velocity for stretched geometry, world-space forces and collisions. */
export const travel = `
      let local=p.localPosition.xyz;
      let interval=travelVelocity(p.localPosition,p.rawVelocity,MOTION_GRAVITY,p.pa.w,p.vl.w,p.axisX.w,stepInterval,firstPart);
      let raw=interval[0];
      let total=interval[1];
      let shift=total*dt;
      let finalVelocity=select(total,mix(p.localVelocity.xyz,total,clamp(dt/stepInterval,0.,1.)),expires);
      p.rawVelocity=vec4f(raw,p.rawVelocity.w);
      p.localPosition=vec4f(local+shift,p.localPosition.w);
      p.localVelocity=vec4f(finalVelocity,p.localVelocity.w);`

/** Return display age, unfinished interval length and full interval length
 * in seconds. Only the first step subtracts the sub-tick birth fraction. */
export function predictionKernel(profile: EmitterProfile | undefined, hz: number) {
  const time = `
fn visualTime(age:f32,life:f32,flags:u32,units:f32)->vec3f {
  let birth=f32((flags&${birthPhaseMask}u)>>${birthPhaseShift}u);
  let start=select(0.,birth,age==0.);
  let elapsed=max(0.,units-start)*1.e-6/${f(hz)};
  let stepInterval=(1.e6-start)*1.e-6/${f(hz)};
  return vec3f(min(life,age+elapsed),elapsed,stepInterval);
}`
  if (!profile || motionColumns(profile) !== 3) return time
  const m = profile.motion
  return `
${time}
${m.velocity ? pairKernel : ''}
${m.noise ? randomKernel : ''}
${travelKernel(profile, hz)}
fn visualVelocity(velocity:vec3f,age:f32,life:f32,timing:vec3f,localPosition:vec4f,
    rawVelocity:vec4f,localVelocity:vec3f,x:vec4f,y:vec4f,z:vec4f)->vec3f {
  if(timing.y<=0.||timing.x>=life){return velocity;}
  let axes=mat3x3f(x.xyz,y.xyz,-z.xyz);
  let firstPart=age==0.&&timing.z<${f(1 / hz)};
  let interval=travelVelocity(localPosition,rawVelocity,${vector(motionGravity(m))},age,life,x.w,timing.z,firstPart);
  return axes*interval[1]+(velocity-axes*localVelocity);
}`
}

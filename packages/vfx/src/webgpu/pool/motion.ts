import type { PoolPlan } from './plan.ts'
import { motionColumns, motionGravity } from '../../execution/pool-motion.ts'
import { number as f, vector } from './ir.ts'
import { forces } from './physics.ts'
import { pathStep } from '../lifecycle/path-wgsl.ts'
import { directSweep, sweepHelpers } from './sweep.ts'
import { travel, travelKernel } from './travel.ts'

// Emitter coordinates precede its motion quaternion and handedness flip.
// The public row retains world-space motion and any external correction.
const basis = 'mat3x3f(p.axisX.xyz,p.axisY.xyz,-p.axisZ.xyz)'

const sweepTime = 'select(sweepClock(ageTicks,u32(birthUnits)),u32(floor(age*1.e6+.5)),expires)'

function sample(clock: string) {
  return `
      let path=sweepPose(p.pathStart.xyz,p.pathSpeed.xyz,p.cycleSeed,${clock},SWEEP,CYCLE);
      let phase=path[0].w;
      let period=path[1].w;
      let pathElapsed=phase*period;
      p.localPosition=vec4f(path[0].xyz+MOTION_GRAVITY*(.5*pathElapsed*pathElapsed),0.);
      p.localVelocity=vec4f(select(path[1].xyz+MOTION_GRAVITY*pathElapsed,vec3f(0.),phase>=1.),p.localVelocity.w);
      p.cycle=vec4f(phase,period,0.,0.);`
}

// Full pose records store actual local speed, including any components
// hidden by a singular socket. Turned stretched outputs project it at draw.
function streak(plan: PoolPlan) {
  // For a simple path the renderer reconstructs local speed analytically
  // from its initial value and gravity, including singular axes.
  if (!motionColumns(plan.profile)) return ''
  return `
      p.style=vec4f(p.localVelocity.xy,p.style.zw);
      p.launch.w=-p.localVelocity.z;`
}

// Store the current launch origin in spare scalar lanes. Comparing the
// last projection with the public row preserves corrections by sockets and
// external stages without accumulating rounding error on ordinary seeks.
function project(plan: PoolPlan, wake: boolean) {
  const offset = wake ? '+p.wake.xyz' : ''
  return `
      let origin=vec3f(p.pathStart.w,p.pathSpeed.w,p.cycle.z);
      let previous=origin+mapLocal*p.localPosition.xyz${offset};
      let drift=previousVelocity-oldVelocity;
      let pivot=origin+(x-previous)+drift*dt;
      ${sample(sweepTime)}
      ${wake ? 'p.wake=vec4f(wakeOffset(p.identity.x,pathElapsed),0.);' : ''}
      p.pathStart.w=pivot.x;
      p.pathSpeed.w=pivot.y;
      p.cycle.z=pivot.z;
      ${streak(plan)}
      let v=mapLocal*p.localVelocity.xyz+drift;
      let next=pivot+mapLocal*p.localPosition.xyz${offset};`
}

function initialState(plan: PoolPlan) {
  const { sweep, velocity, noise, position } = plan.profile!.motion
  if (!sweep) {
    const initial = velocity
      ? '(velocity+' + vector(velocity.linear) + ')*' + f(velocity.multiplier)
      : 'velocity'
    return `
      p.rawVelocity=vec4f(velocity,${noise ? 'ay.w' : '0.'});
      p.localPosition=vec4f(local,${noise ? 'ax.w' : '0.'});
      p.localVelocity=vec4f(${initial},0.);`
  }
  const wake = !plan.path && sweep.kind === 'wake'
  const offset = wake ? '+p.wake.xyz' : ''
  const project = directSweep(plan)
    ? `
      let pivot=start.xyz+basis*launchRotate(direction,${vector(position)});
      p.pathStart.w=pivot.x;
      p.pathSpeed.w=pivot.y;
      p.cycle.z=pivot.z;
      p.pa=vec4f(pivot+mapLocal*p.localPosition.xyz${offset},0.);`
    : `
      p.pa=vec4f(p.pa.xyz+mapLocal*(p.localPosition.xyz-local)${offset},0.);`
  return `
      p.pathStart=vec4f(local,0.);
      p.pathSpeed=vec4f(velocity,0.);
      p.cycleSeed=sweepSeeds(seed,motionSeed);
      ${sample('0u')}
      ${wake ? 'p.wake=vec4f(wakeOffset(p.identity.x,pathElapsed),0.);' : ''}
      ${project}`
}

export function beginMotion(plan: PoolPlan) {
  if (!plan.motionColumns) return ''
  return `
    {
      let mapLocal=${basis};
      ${initialState(plan)}
      p.localVelocity.w=f32(words[at+4u].w>>1u);
      p.vl=vec4f(speed.xyz+mapLocal*p.localVelocity.xyz,life);
      ${streak(plan)}
    }`
}

export function motionFields(plan: Pick<PoolPlan, 'profile' | 'motionColumns'>) {
  if (!plan.motionColumns) return []
  const sweep = plan.profile!.motion.sweep
  return [
    'localPosition',
    'localVelocity',
    ...(sweep
      ? ['pathStart', 'pathSpeed', 'cycleSeed', ...(sweep.kind === 'wake' ? ['wake'] : []), 'cycle']
      : ['rawVelocity']),
  ]
}

function integrate(plan: PoolPlan, wake: boolean) {
  if (directSweep(plan)) return project(plan, wake)
  const profile = plan.profile!
  const next = profile.motion.sweep
    ? `
      let priorPosition=p.localPosition.xyz;
      ${sample(sweepTime)}
      let shift=p.localPosition.xyz-priorPosition;
      ${
        wake
          ? `
      let offsetNow=wakeOffset(p.identity.x,pathElapsed);
      let anchorDelta=offsetNow-p.wake.xyz;
      p.wake=vec4f(offsetNow,0.);`
          : ''
      }`
    : travel
  const world = plan.path
    ? pathStep(plan)
    : `
      let reference=mapLocal*p.localVelocity.xyz;
      var v=reference+(previousVelocity-oldVelocity);
      ${forces(plan)}
      var next=x+(mapLocal*shift+(v-reference)*dt${wake ? '+anchorDelta' : ''});`
  return `
      ${plan.path ? 'p.axisX.w=p.pathPoint.w;' : ''}
      ${next}
      ${streak(plan)}
      ${world}`
}

export function authoredMotion(plan: PoolPlan) {
  if (!plan.motionColumns) return { members: '', valid: '', helpers: '', move: '', step: '' }
  const profile = plan.profile!,
    s = profile.motion.sweep,
    wake = !plan.path && s?.kind === 'wake'
  const columns = motionFields(plan)
  const helpers =
    'const MOTION_GRAVITY=' +
    vector(motionGravity(profile.motion)) +
    ';\n' +
    (s ? sweepHelpers(plan) : travelKernel(profile, plan.hz))
  const move = wake
    ? `
  if((p.identity.w & REST)==0u){
    let sampleOffset=wakeOffset(p.identity.x,p.cycle.x*p.cycle.y);
    p.pa=vec4f(p.pa.xyz+(sampleOffset-p.wake.xyz),p.pa.w);
    p.wake=vec4f(sampleOffset,0.);
  }`
    : ''
  const step = `
      let mapLocal=${basis};
      let oldVelocity=mapLocal*p.localVelocity.xyz;
      ${integrate(plan, wake)}`
  return {
    members: columns.map(k => k + ':vec4f,').join(''),
    valid: columns.map(k => 'finite4(p.' + k + ') &&').join(' '),
    helpers,
    move,
    step,
  }
}

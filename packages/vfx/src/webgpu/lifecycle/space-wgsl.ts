import { cameraWords } from '../../execution/storage.ts'
import { number, vector } from '../pool/ir.ts'
import type { PoolPlan } from '../pool/plan.ts'

export function socketMatrix(plan: PoolPlan, at: number) {
  const frame = `mat3x3f(floats(${at + 1}u).xyz,floats(${at + 2}u).xyz,floats(${at + 3}u).xyz)`
  if (plan.attachment !== 'oriented') return frame
  const q = `select(vec4f(0.,0.,0.,1.),p.eventAxis,floats(${at + 1}u).w!=0.)`
  return (
    frame +
    `*mat3x3f(launchRotate(${q},vec3f(1.,0.,0.)),
    launchRotate(${q},vec3f(0.,1.,0.)),launchRotate(${q},vec3f(0.,0.,1.)))`
  )
}

/** Geometry, material data, events, stages and sorting all read the same
 * public world-space row. Update that row before integrating the next tick.
 * Preserve world-space residuals from external forces or custom stages. */
export function spaceShader(plan: PoolPlan) {
  const mode = plan.attachment
  const directed = mode === 'oriented'
  const axis = directed ? 'eventAxis:vec4f,' : ''
  const validate = directed ? 'finite4(p.eventAxis) &&' : ''
  const birth = directed ? `p.eventAxis=floats(at+${plan.commandWords / 4 - 1}u);` : ''
  if (!mode || plan.path) return { members: axis, valid: validate, birth, move: '', advance: '' }
  const at = 4 + (plan.depth ? cameraWords / 4 : 0)
  if (mode === 'origin')
    return {
      members: 'originOffset:vec4f,',
      valid: 'finite4(p.originOffset) &&',
      birth: 'p.originOffset=vec4f(p.pa.xyz-start.xyz,0.);',
      move: `
  if(floats(${at}u).w!=0. && (p.identity.w & REST)==0u){
    let held=floats(${at}u).xyz+p.originOffset.xyz;
    let pinned=p.originOffset.xyz+(p.pa.xyz-held);
    p.originOffset=vec4f(pinned,0.);
    p.pa=vec4f(floats(${at + 1}u).xyz+pinned,p.pa.w);
  }`,
      advance: 'p.originOffset=vec4f(p.originOffset.xyz+(next-x),0.);',
    }
  const m = plan.profile!.motion
  const orientation = m.rotation.map(x => number(x / Math.hypot(...m.rotation)))
  const q = 'vec4f(' + orientation.join(',') + ')'
  const inverse =
    'vec4f(' + m.rotation.map((x, i) => number((i < 3 ? -x : x) / Math.hypot(...m.rotation))).join(',') + ')'
  const matrix = (a: number) => socketMatrix(plan, a)
  const members = plan.motionColumns ? '' : 'localPosition:vec4f,localVelocity:vec4f,'
  return {
    members: axis + members,
    valid: validate + (members ? 'finite4(p.localPosition) && finite4(p.localVelocity) &&' : ''),
    birth,
    move: `
  if(floats(${at}u).w!=0. && (p.identity.w & REST)==0u){
    let earlier=${matrix(at)};
    let current=${matrix(at + 4)};
    let rotation=${q};
    let anchor=launchRotate(rotation,p.localPosition.xyz)+${vector(m.position)};
    let velocity=launchRotate(rotation,p.localVelocity.xyz);
    let correction=p.pa.xyz-(floats(${at}u).xyz+earlier*anchor);
    let drift=p.vl.xyz-earlier*velocity;
    p.pa=vec4f(floats(${at + 4}u).xyz+current*anchor+correction,p.pa.w);
    p.vl=vec4f(current*velocity+drift,p.vl.w);
    p.axisX=vec4f(current*launchRotate(rotation,vec3f(1.,0.,0.)),p.axisX.w);
    p.axisY=vec4f(current*launchRotate(rotation,vec3f(0.,1.,0.)),p.axisY.w);
    p.axisZ=vec4f(current*launchRotate(rotation,vec3f(0.,0.,-1.)),p.axisZ.w);
    p.launch=vec4f(current*${vector(m.gravity)},p.launch.w);
  }`,
    advance: members
      ? `
      p.localVelocity=vec4f(p.localVelocity.xyz+launchRotate(${inverse},${vector(m.gravity)})*dt,0.);
      p.localPosition=vec4f(p.localPosition.xyz+p.localVelocity.xyz*dt,0.);`
      : '',
  }
}

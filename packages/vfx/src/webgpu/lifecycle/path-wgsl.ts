import { cameraWords } from '../../execution/storage.ts'
import { spaceWords } from '../../execution/space.ts'
import { pathColumns } from '../../execution/paths.ts'
import { number as literal, vector } from '../pool/ir.ts'
import { forces } from '../pool/physics.ts'
import type { PoolPlan } from '../pool/plan.ts'
import { cubic } from './curve-wgsl.ts'
import { socketMatrix } from './space-wgsl.ts'

const line = `
struct PathSample {position:vec3f, axes:mat3x3f, velocity:vec3f,}
fn pathLine(u:f32)->PathSample {
  let a=floats(PATH_BASE).xyz;
  let b=floats(PATH_BASE+1u).xyz;
  let x=floats(PATH_BASE+2u).xyz;
  let y=floats(PATH_BASE+3u).xyz;
  let axes=mat3x3f(x,y,cross(x,y));
  return PathSample(mix(a,b,u)+axes*PATH_OFFSET,axes,b-a);
}`

function refreshSocket(plan: PoolPlan, at: number, q: string) {
  if (!plan.attachment) return ''
  return `
    let frame=${socketMatrix(plan, at + 4)};
    let rotation=${q};
    p.baseX=vec4f(frame*launchRotate(rotation,vec3f(1.,0.,0.)),p.baseX.w);
    p.baseY=vec4f(frame*launchRotate(rotation,vec3f(0.,1.,0.)),p.baseY.w);
    p.baseZ=vec4f(frame*launchRotate(rotation,vec3f(0.,0.,-1.)),p.baseZ.w);`
}

/** Keep launch axes, path parameters and the previous world-space reference
 * alongside each particle. External motion survives a change of path frame. */
export function pathShader(plan: PoolPlan, index: string) {
  const path = plan.path
  if (!path) return { members: '', valid: '', helpers: '', birth: '', move: '' }
  const { mode = 'travel', from = 0, to = 1, spread = 0, align = true, offset, stretchX } = path.rule
  const at = 4 + (plan.depth ? cameraWords / 4 : 0)
  const start = at + spaceWords(plan.attachment) / 4
  const { rotation, position } = plan.profile!.motion
  const q = rotation.map(n => literal(n / Math.hypot(...rotation)))
  const inverse =
    'vec4f(' + rotation.map((n, i) => literal((i < 3 ? -n : n) / Math.hypot(...rotation))).join(',') + ')'
  const control = path.kind === 'bezier'
  const helpers = `
const PATH_BASE=${start}u;
const PATH_OFFSET=${vector(offset ?? [0, 0, 0])};
${line}
${control ? cubic(path.arcLength, mode === 'travel' && (align || !!offset?.some(v => v !== 0))) : ''}
fn pathPose(row:ptr<function,Particle>,age:f32) {
  let rate=(*row).baseY.w;
  let u=(*row).baseX.w+age*rate;
  let launch=mat3x3f((*row).baseX.xyz,(*row).baseY.xyz,-(*row).baseZ.xyz);
  let center=(*row).localPosition.xyz+launchRotate(${inverse},${vector(position)});
  let sample=${control ? `pathCubic(clamp(u,0.,1.),PATH_OFFSET${align ? '+launch*center' : ''})` : 'pathLine(clamp(u,0.,1.))'};
  let axes=${align ? 'sample.axes*' : ''}launch;
  let drift=select(vec3f(0.),sample.velocity*rate,u>=0. && u<=1.);
  let initial=(*row).pathPoint.w;
  let width=initial${stretchX === undefined ? '' : '*(*row).baseZ.w*floats(PATH_BASE).w'};
  (*row).axisX=vec4f(axes[0],width);
  (*row).axisY=vec4f(axes[1],(*row).axisY.w);
  (*row).axisZ=vec4f(-axes[2],(*row).axisZ.w);
  (*row).ns=vec4f(sample.axes[1],(*row).ns.w);
  (*row).pathPoint=vec4f(sample.position+axes*center,initial);
  (*row).pathVelocity=vec4f(axes*(*row).localVelocity.xyz+drift,0.);
}`
  const spacing = mode === 'distribute' ? `${literal(to - from)}/max(1.,settings.y-1.)` : '1.'
  const coords = mode === 'distribute' ? `+interval*f32(${index})` : ''
  const rate = mode === 'travel' ? `${literal(to - from)}/life` : '0.'
  const birth = `
  {
    let interval=${spacing};
    let u=${literal(from)}+(2.*launchUnit(seed,7u)-1.)*${literal(spread)}${coords};
    p.baseX=vec4f(p.axisX.xyz,u);
    p.baseY=vec4f(p.axisY.xyz,${rate});
    p.baseZ=vec4f(p.axisZ.xyz,abs(interval)*${literal(stretchX ?? 1)});
    p.pathPoint.w=p.axisX.w;
    pathPose(&p,0.);
    p.pa=vec4f(p.pathPoint.xyz,0.);
    p.vl=vec4f(p.pathVelocity.xyz,life);
  }`
  const move = `
  if(floats(PATH_BASE+1u).w!=0. && (p.identity.w & REST)==0u){
    let positionError=p.pa.xyz-p.pathPoint.xyz;
    let velocityError=p.vl.xyz-p.pathVelocity.xyz;
    ${refreshSocket(plan, at, 'vec4f(' + q.join(',') + ')')}
    pathPose(&p,p.pa.w);
    p.pa=vec4f(p.pathPoint.xyz+positionError,p.pa.w);
    p.vl=vec4f(p.pathVelocity.xyz+velocityError,p.vl.w);
  }`
  return {
    members: pathColumns.map(k => k + ':vec4f,').join(''),
    valid: pathColumns.map(k => 'finite4(p.' + k + ') &&').join(' '),
    helpers,
    birth,
    move,
  }
}

export function pathStep(plan: PoolPlan) {
  return `
      let correction=x-p.pathPoint.xyz;
      let residual=previousVelocity-p.pathVelocity.xyz;
      pathPose(&p,age);
      let reference=p.pathVelocity.xyz;
      var v=reference+residual;
      ${forces(plan)}
      var next=p.pathPoint.xyz+correction+(v-reference)*dt;`
}

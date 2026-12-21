import type { Vec3 } from '../../types.ts'
import type {
  BehaviorLibrarySource,
  BehaviorInput,
  BehaviorLeaf,
  BehaviorPoint,
  BehaviorProgramPlan,
} from '../../behaviors/types.ts'

export const f = (n: number) => String(Math.fround(n)) + 'f'
const vector = (v: Vec3) => 'vec3f(' + v.map(f).join(',') + ')'

/** The first word marks a complete table. Reset clears both banks, so a new
 * play gets authored defaults unless the caller has already written controls. */
export function anchorBody(source: BehaviorLibrarySource, program: BehaviorProgramPlan) {
  const values = [1, ...program.anchors.flatMap(key => source.anchors![key])]
  return `
    if(read0(0)==0.){
      let initial=array<f32,${values.length}>(${values.map(f).join(',')});
      write0(i32(index),initial[index]);
    }`
}

function block(m: BehaviorLeaf, program: BehaviorProgramPlan) {
  const point = (p: BehaviorPoint) => {
    if (typeof p !== 'string') return vector(p)
    const offset = program.anchors.indexOf(p) * 3 + 1
    return `vec3f(read1(${offset}),read1(${offset + 1}),read1(${offset + 2}))`
  }
  switch (m.kind) {
    case 'swarm': {
      const read = program.anchors.length ? 'read2' : 'read1'
      return `
      let row=i32(index);
      acceleration=vec3f(${read}(vec2i(0,row)),${read}(vec2i(1,row)),${read}(vec2i(2,row)));`
    }
    case 'arrive':
      return `
      let delta=${point(m.target)}-pos;
      let distanceLeft=length(delta);
      let stopRadius=${f(m.stopRadius ?? 0)};
      let speed=${f(m.speed)}*saturate((distanceLeft-stopRadius)/(${f(m.slowRadius)}-stopRadius));
      acceleration=(delta*(speed/max(distanceLeft,1e-6))-velocity)/${f(m.response)};`
    case 'vortex':
      return `
      let start=${point(m.from)};
      let segment=${point(m.to)}-start;
      let extent=length(segment);
      if(extent>1e-6){
        let axis=segment/extent;
        let delta=pos-start;
        let along=dot(delta,axis);
        let t=saturate(along/extent);
        let radial=(delta-axis*along)/${f(m.radius)};
        let fade=saturate(1.-length(radial));
        let lateral=cross(axis,radial)*${f(m.swirl)}-radial*${f(m.pull)};
        acceleration=(lateral+axis*${f(m.lift)})*(4.*t*(1.-t)*fade*fade);
      }`
    case 'surface':
      return `
      let axis=normalize(${vector(m.normal)});
      let height=dot(pos-${point(m.point)},axis);
      acceleration=axis*((${f(m.height)}-height)*${f(m.stiffness)}-dot(velocity,axis)*${f(m.damping)});`
    case 'avoid':
      return `
      let start=${point(m.from)};
      let spine=${point(m.to)}-start;
      let path=velocity*${f(m.anticipation)};
      let delta=pos-start;
      let a=dot(path,path);
      let b=dot(path,spine);
      let c=dot(spine,spine);
      let d=dot(path,delta);
      let e=dot(spine,delta);
      let determinant=a*c-b*b;
      var t=0.f;
      var u=0.f;
      if(a>1e-12){
        if(c<=1e-12){t=saturate(-d/a);}
        else{
          if(determinant>a*c*1e-6){t=saturate((b*e-c*d)/determinant);}
          u=(b*t+e)/c;
          if(u<0.){t=saturate(-d/a);}
          if(u>1.){t=saturate((b-d)/a);}
          u=saturate(u);
        }
      }else if(c>1e-12){u=saturate(e/c);}
      var away=delta+path*t-spine*u;
      let distanceToSpine=length(away);
      let outerRadius=${f(m.radius)}+${f(m.clearance)};
      if(distanceToSpine<outerRadius){
        if(distanceToSpine<1e-6){
          away=delta;
          if(c>1e-12){away-=spine*saturate(e/c);}
          if(length(away)<1e-6){
            away=vec3f(1.,0.,0.);
            if(c>1e-12){
              away=cross(spine,select(vec3f(0.,1.,0.),away,abs(spine.x)<.9*sqrt(c)));
            }
          }
        }
        let falloff=saturate((outerRadius-distanceToSpine)/${f(m.clearance)});
        acceleration=away*(falloff*${f(m.strength)}/max(length(away),1e-12));
      }`
  }
}

function combine(inputs: readonly BehaviorInput[]) {
  return inputs.map(({ slot, weight }) => 'force' + slot + '*' + f(weight)).join('+')
}

/** Normalize before computing the length so even six stacked weighted sums
 * can be clamped without overflowing the f32 dot product. */
function bounded(value: string, max: number) {
  return `{
    let magnitude=max(1.,max(abs(${value}.x),max(abs(${value}.y),abs(${value}.z))));
    let relative=length(${value}/magnitude);
    ${value}*=min(1.,(${f(max)}/magnitude)/max(relative,1e-6));
  }`
}

/** Emit a local result per unique node. IDs never enter generated shader text. */
export function resolveBody(program: BehaviorProgramPlan) {
  const { capacity, maxAcceleration, maxSpeed } = program.source
  const { graph } = program
  const steps = graph.steps.map(({ module, inputs }, slot) => {
    const key = 'force' + slot
    if (module.kind === 'stack') {
      const limit = module.maxAcceleration
      if (limit === undefined) return `let ${key}=${combine(inputs)};`
      return `var ${key}=${combine(inputs)}; ${bounded(key, limit)}`
    }
    return `var ${key}=vec3f(0.);
    {
      var acceleration=vec3f(0.);
      ${block(module, program)}
      ${key}=acceleration;
    }`
  })
  return `
    if(particleCount>${capacity}u){
      if(index==0u){write1(0,particleCount-${capacity}u);}
      return;
    }
    if(dt==0.){return;}
    let pos=particle.position;
    let velocity=particle.velocity;
    ${steps.join('\n')}
    var total=${combine(graph.output)};
    ${bounded('total', maxAcceleration)}
    let nextVelocity=velocity+total*dt;
    particle.velocity=nextVelocity*min(1.,${f(maxSpeed)}/max(length(nextVelocity),1e-6));`
}

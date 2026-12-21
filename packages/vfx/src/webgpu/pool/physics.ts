import { number as f, vector } from './ir.ts'
import { movingCast } from '../sampling/moving.ts'
import type { PoolPlan } from './plan.ts'

/** Generate force application in exactly the authored order. Dynamic source
 * positions remain in the small upload, not in shader or launch variants. */
export function forces(plan: PoolPlan) {
  return plan.ops
    .map(op => {
      switch (op.kind) {
        case 'force':
        case 'gravity':
          return `v+=${vector(op.value)}*dt;`
        case 'drag':
          return `v*=exp(-${f(op.rate)}*dt);`
        case 'field':
          return `v+=fieldAt(${plan.fieldNames.indexOf(op.field)}u,x,tick-1u)*(dt*${f(op.scale ?? 1)});`
        case 'attract': {
          const target =
            'binding' in op.target
              ? `floats(words[2].w+${plan.bindings.indexOf(op.target.binding)}u).xyz`
              : vector(op.target)
          const weight = op.radius === undefined ? '1.' : `max(0.,1.-d/${f(op.radius)})`
          return `{
          let goal=${target};
          let diff=goal-x;
          let d=length(diff);
          if(d>1.e-6*max(1.,max(length(goal),length(x)))){
            v+=diff*(${f(op.strength)}*dt*${weight}/d);
          }
        }`
        }
      }
    })
    .join('\n')
}

/** A segment crossing gets a time of impact and continues on the outgoing
 * velocity for the remaining fraction. Constant acceleration for this tick
 * is already included in the incoming velocity (semi-implicit Euler). */
export function collision(plan: PoolPlan) {
  const c = plan.contact ?? plan.captured ?? plan.depth ?? plan.sdf
  if (!c) return ''
  const stop = c.response === 'rest' || c.response === 'kill'
  const bounce = c.response === 'bounce' ? (c.restitution ?? 0.5) : 0
  const plane = plan.contact || plan.captured
  const coefficients = plan.contact
    ? `vec4f(${vector(plan.contact.normal)},${f(plan.contact.offset ?? 0)})`
    : `floats(words[2].w+${plan.bindings.length}u)`
  const moving = plan.movingSurface
  const begin = moving
    ? movingCast(moving.kind, !!plan.motionColumns)
    : plane
      ? `
    let coefficients=${coefficients};
    let n=coefficients.xyz;
    let offset=coefficients.w;
    let d0=dot(x,n)-offset;
    let d1=dot(next,n)-offset;
    let vn=dot(v,n);
    let travel=dot(next-x,n);
    if(d1<=0. && travel<0.){
      let fraction=clamp(max(0.,d0)/(-travel),0.,1.);
      let segment=dt*fraction;
      let whereHit=x+(next-x)*fraction;
      let hit=whereHit-n*(dot(whereHit,n)-offset);`
      : plan.sdf
        ? `
    let accelerationLoss=previousVelocity-v;
    var castStart=x;
    var elapsed=0.;
    let wasTouching=(p.identity.w&TOUCHING)!=0u;
    p.identity.w&=~TOUCHING;
    for(var entry=0u;entry<4u;entry++){
      let impact=sdfSweep(castStart,next);
      if(impact.fraction>1.){break;}
      p.identity.w&=~TOUCHING;
      if(entry==0u&&wasTouching){p.identity.w|=TOUCHING;}
      let n=impact.normal;
      let vn=dot(v,n);
      elapsed+=(dt-elapsed)*impact.fraction;
      let segment=elapsed;
      let hit=impact.point;`
        : `
    let impact=depthSweep(x,next,select(vec3f(0.),p.ns.xyz,(p.identity.w&HIT)!=0u));
    if(impact.w<=1.){
      let n=impact.xyz;
      let vn=dot(v,n);
      let segment=dt*impact.w;
      let hit=x+(next-x)*impact.w;`
  const end = moving
    ? `
      ${stop ? '' : 'if(dot(v-carrier,n)>1.e-8){p.identity.w&=~TOUCHING;}'}
    }else{p.identity.w&=~TOUCHING;}`
    : plane
      ? `
    }else if(d1<0.){
      next-=n*d1;
    }
    if(dot(next,n)-offset>1.e-6){
      p.identity.w&=~TOUCHING;
    }`
      : plan.sdf
        ? `
      ${
        c.response === 'kill'
          ? ''
          : stop
            ? 'break;'
            : `
      if(entry==3u){p.identity.w|=REST;v=vec3f(0.);next=hit;break;}
      if(dot(v,n)>1.e-8){p.identity.w&=~TOUCHING;}
      let epsilon=max(1.e-8,length(hit)*1.2e-7);
      castStart=hit+n*epsilon;
      next=castStart+v*max(0.,dt-segment);
      if(segment>=dt||all(v==vec3f(0.))){break;}`
      }
    }`
        : `
      ${stop ? '' : 'if(dot(v,n)>1.e-6){p.identity.w&=~TOUCHING;}'}
    }else{p.identity.w&=~TOUCHING;}`
  return `${begin}
      let hitAge=p.pa.w+segment;
      let hitTime=beginTime+segment;
      if((p.identity.w & TOUCHING)==0u){
        atomicAdd(&counters.contacts,1u);
        ${plan.provenance?.depth ? 'p.origin[1]++;' : ''}
        if(${c.once === false ? 'true' : '(p.identity.w & HIT)==0u'}){
          emitEvent(i,1u,p,hitTime,hitAge,p.vl.w,hit,v,n);
        }
      }
      p.identity.w|=HIT|TOUCHING;
      p.ns=vec4f(n,p.ns.w);
      ${
        c.response === 'kill'
          ? `
      emitEvent(i,2u,p,hitTime,hitAge,p.vl.w,hit,v,n);
      atomicAdd(&counters.killed,1u);
      return false;`
          : stop
            ? `
      p.identity.w|=REST;
      v=${moving ? 'carrier' : 'vec3f(0.)'};
      next=${moving ? 'hit+carrier*(dt-segment)' : 'hit'};`
            : `
      let tangent=${moving ? 'v-carrier' : 'v'}-n*vn;
      let bounce=max(0.,-vn)*${f(bounce)};
      let support=max(0.,dot(${plan.sdf ? 'accelerationLoss' : 'previousVelocity-v'},n));
      v=${moving ? 'carrier+' : ''}tangent*(1.-${f(c.friction ?? 0)})+n*(max(0.,vn)+select(0.,bounce,bounce>support));
      next=hit+v*(dt-segment);`
      }
    ${end}`
}

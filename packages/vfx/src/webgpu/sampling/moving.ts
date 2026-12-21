import { motionRows, type MovingPrimitive } from '../../surfaces/device.ts'
import type { PoolPlan } from '../pool/plan.ts'

export function receiverStep(plan: PoolPlan) {
  if (!plan.movingSurface) return ''
  const phase = plan.profile ? 'select(0.,birthUnits*1.e-6,firstPart)' : '0.'
  return `
    let receiverRow=words[2].w+${plan.bindings.length}u+k*${motionRows}u;
    let receiverOrigin=floats(receiverRow);
    let receiverJump=receiverOrigin.w!=0.;
    let receiverDelta=floats(receiverRow+1u).xyz;
    let carrier=receiverDelta*HZ;
    let receiverStart=receiverOrigin.xyz+receiverDelta*${phase};
    let receiverShape=floats(receiverRow+2u).xyz;`
}

export const carry = `
      if(receiverJump){
        p.identity.w&=~(REST|TOUCHING);
        p.vl=vec4f(0.,0.,0.,p.vl.w);
      }else{
        p.pa=vec4f(p.pa.xyz+carrier*dt,p.pa.w);
        p.vl=vec4f(carrier,p.vl.w);
      }`

const plane = `
    let d0=dot(relativeStart,receiverShape);
    let travel=dot(relativeRay,receiverShape);
    if(d0>=0.&&travel<0.&&d0+travel<=0.){
      movingFraction=clamp(d0/(-travel),0.,1.);
      movingNormal=receiverShape;
    }`

// Project onto the ray and recover the half chord from the perpendicular
// distance. This avoids subtracting two large, nearly equal squared ranges.
const sphere = `
    let radius=receiverShape.x;
    let reach=length(relativeRay);
    let range=length(relativeStart);
    if(reach>0.&&range>=radius){
      let direction=relativeRay/reach;
      let along=-dot(relativeStart,direction);
      let lateral=cross(relativeStart,direction);
      let distanceToRay=length(lateral);
      if(along>0.&&distanceToRay<radius){
        let chord=sqrt((radius-distanceToRay)*(radius+distanceToRay));
        let entry=(range-radius)*((range+radius)/(along+chord));
        if(entry<=reach){
          movingFraction=entry/reach;
          movingNormal=normalize(cross(direction,lateral)-direction*chord);
        }
      }
    }`

const box = `
    var enter=-1.e30;
    var leave=1.e30;
    var validFace=false;
    var collapsed=false;
    for(var axis=0u;axis<3u;axis++){
      let speed=relativeRay[axis];
      let value=relativeStart[axis];
      let halfSize=receiverShape[axis];
      if(speed==0.){
        if(abs(value)>halfSize){leave=-1.;break;}
        continue;
      }
      let a=(-halfSize-value)/speed;
      let b=(halfSize-value)/speed;
      collapsed=collapsed||a==b;
      let nearTime=min(a,b);
      if(nearTime>enter){
        enter=nearTime;
        movingNormal=vec3f(0.);
        movingNormal[axis]=-sign(speed);
        validFace=true;
      }
      leave=min(leave,max(a,b));
    }
    if(validFace&&enter>=0.&&enter<=1.&&(enter<leave||(collapsed&&enter==leave))){
      movingFraction=enter;
    }`

export function movingCast(kind: MovingPrimitive, displaced: boolean) {
  // For integrated motion subtract velocities before scaling. Subtracting
  // world endpoints can otherwise turn a shared speed into another impact.
  const ray = displaced ? '(next-x)-carrier*dt' : '(v-carrier)*dt'
  return `
    let relativeStart=x-receiverStart;
    let relativeRay=${ray};
    var movingFraction=2.;
    var movingNormal=vec3f(0.);
    ${kind === 'plane' ? plane : kind === 'sphere' ? sphere : box}
    if(!receiverJump&&movingFraction<=1.){
      let n=movingNormal;
      let vn=dot(v-carrier,n);
      let segment=dt*movingFraction;
      let hit=x+(next-x)*movingFraction;`
}

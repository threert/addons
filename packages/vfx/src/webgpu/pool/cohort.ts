import type { Provenance } from '../../execution/provenance.ts'

/** An authored event listener runs complete fixed steps measured from the
 * triggering particle's own birth. The world tick still drives scheduling,
 * fields, stages and raw pool submissions. Keep seconds and microseconds
 * separate so a long pre-roll cannot erase a child's first or last step. */
export const cohortHelpers = `
fn cohortBirth(id:vec4u)->vec2u {
  let rate=u32(HZ);
  let phase=(id.w&PHASE_MASK)>>PHASE_SHIFT;
  let fraction=(id.z%rate)*1000000u+phase;
  // At an exact half-microsecond tie the scheduler has snapped the
  // earlier integer launch forward. The later one has a positive phase.
  return vec2u(id.z/rate,(fraction+(rate-1u)/2u)/rate);
}
fn cohortKey(time:vec2u)->vec2u {
  let rate=u32(HZ);
  let fraction=time.y*rate;
  let tick=(fraction+rate/2u)/1000000u;
  let phase=fraction-min(fraction,tick*1000000u);
  return vec2u(time.x*rate+tick,phase);
}
fn cohortTime(birth:vec2u,age:f32)->f32 {
  return f32(birth.x)+(f32(birth.y)*1.e-6+age);
}
fn cohortEnd(birth:vec2u,life:f32)->vec2u {
  let rate=u32(HZ);
  let now=vec2u(words[0].x/rate,words[1].w>>2u);
  if(now.x<birth.x||(now.x==birth.x&&now.y<birth.y)){return vec2u(0u);}
  let borrow=u32(now.y<birth.y);
  let whole=now.x-birth.x-borrow;
  let micros=now.y+borrow*1000000u-birth.y;
  let full=whole*rate+(micros*rate+rate/2u)/1000000u;
  let end=u32(life);
  let due=whole>end||(whole==end&&micros>=u32(floor(fract(life)*1.e6+.5)));
  // The final, partial lifetime interval may end before the next step.
  return vec2u(full+u32(due&&f32(full)<life*HZ),u32(due));
}`

export function cohortSteps(ids: Provenance) {
  const step = ids.columns * 4 - 1
  return `
  let born=cohortBirth(p.identity);
  let lastStep=cohortEnd(born,p.vl.w);
  let prior=p.origin[${step}];
  p.origin[${step}]=lastStep.x;
  for(var k=prior;k<lastStep.x;k++){
    let ageTicks=k+1u;
    let tick=p.identity.z+ageTicks;
    let stamp=tick;
    let birthUnits=0.;
    let stepInterval=1./HZ;
    let expires=f32(ageTicks)>=p.vl.w*HZ||(lastStep.y!=0u&&ageTicks==lastStep.x);
    let age=select(f32(ageTicks)/HZ,p.vl.w,expires);
    let dt=select(stepInterval,max(0.,p.vl.w-p.pa.w),expires);
    let beginTime=cohortTime(born,p.pa.w);
    let now=cohortTime(born,age);`
}

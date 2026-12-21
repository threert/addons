import type { PoolPlan } from './plan.ts'
import { birthPhaseMask, birthPhaseShift } from '../../execution/launch-phase.ts'
import { width, fieldWords } from './plan.ts'
import { collision, forces } from './physics.ts'
import { expressions, helpers } from './ir.ts'
import { launchCode, launchHelpers } from '../lifecycle/launch.ts'
import { spaceShader } from '../lifecycle/space-wgsl.ts'
import { pathShader } from '../lifecycle/path-wgsl.ts'
import { depthShader } from './depth-shader.ts'
import { skinShader, sampleSkin } from '../sampling/skin-sample.ts'
import { sdfShader } from '../sampling/sdf-sweep.ts'
import { originCode } from './provenance.ts'
import { cohortHelpers, cohortSteps } from './cohort.ts'
import { carry, receiverStep } from '../sampling/moving.ts'
import { scan } from './scan.ts'
import { authoredMotion } from './motion.ts'
import { directSweep } from './sweep.ts'
import { frameClock, frameUpdate } from './frame.ts'

/** Three dispatches form a stable stream. No invocation overwrites a live
 * input during simulation. Each scatter destination has exactly one writer. */
export function poolSources(plan: PoolPlan, replay = false) {
  const e = expressions(plan)
  const ids = originCode(plan.provenance)
  const cohort = !!plan.provenance?.cohort
  const frame = plan.frame
  const history = plan.provenance?.extraEventWords ?? 0
  const pose = plan.poseColumns
  const space = spaceShader(plan)
  const path = pathShader(plan, ids.local)
  const motion = authoredMotion(plan)
  const seek = directSweep(plan)
  const { capacity, hz, groups, eventCapacity, events } = plan
  const eventMask = eventCapacity
    ? Number(events.includes('birth')) +
      2 * Number(events.includes('contact')) +
      4 * Number(events.includes('death'))
    : 0
  const header = `
const CAP=${capacity}u;
const HZ=${hz}f;
const TILE=${width}u;
const SPAN=${Math.ceil(groups / width)}u;
const HIT=1u;
const TOUCHING=2u;
const REST=4u;
const BAD=8u;
${replay ? 'const RETIRED=16u;' : ''}
${
  plan.profile
    ? `const PHASE_MASK=${birthPhaseMask}u;
const PHASE_SHIFT=${birthPhaseShift}u;`
    : ''
}
const EVENT_CAP=${Math.max(1, eventCapacity)}u;

struct Particle {
  pa:vec4f, vl:vec4f, tg:vec4f, ns:vec4f, identity:vec4u,
  offsetSize:vec4f, outputColor:vec4f,
  ${e.members}
  ${ids.member}
  ${frame ? 'frameClock:vec4u,' : ''}
  ${space.members}
  ${path.members}
  ${motion.members}
  ${pose ? 'axisX:vec4f,axisY:vec4f,axisZ:vec4f,poseKeys:vec4f,' : ''}
  ${plan.profile ? 'sprite:vec4f,style:vec4f,launch:vec4f,' : ''}
}
struct Counters {
  draw:vec4u,
  prior:u32, admitted:u32, requested:u32, dropped:u32,
  killed:atomic<u32>, expired:atomic<u32>, faults:atomic<u32>, contacts:atomic<u32>,
  events:atomic<u32>, tick:u32, steps:u32, frame:u32,
}
struct EventRow {
  header:vec4u, positionTime:vec4f, velocityAge:vec4f, normalLifetime:vec4f,
}
struct EventLog {
  entries:array<EventRow,EVENT_CAP>,
  ${ids.extra ? 'descendants:array<u32' + (e.publish ? ',' + history * Math.max(1, eventCapacity) : '') + '>,' : ''}
  ${e.publish ? 'pubSource:u32,pubOwner:u32,pubFaults:atomic<u32>,outgoing:array<u32>,' : ''}
}
@group(0) @binding(0) var<storage,read> words:array<vec4u>;
@group(0) @binding(1) var<storage,read_write> particles:array<Particle>;
@group(0) @binding(2) var<storage,read_write> moved:array<Particle>;
@group(0) @binding(3) var<storage,read_write> prefix:array<u32>;
@group(0) @binding(4) var<storage,read_write> counters:Counters;
@group(0) @binding(5) var<storage,read_write> logRows:EventLog;
var<workgroup> tile:array<u32,${width}>;
`
  const common = `
fn floats(at:u32)->vec4f {return bitcast<vec4f>(words[at]);}
fn finite4(a:vec4f)->bool {
  let exponent=vec4u(0x7f800000u);
  return all((bitcast<vec4u>(a)&exponent)!=exponent);
}
fn valid(p:Particle)->bool {
  return (p.identity.w & BAD)==0u && finite4(p.pa) && finite4(p.vl) && finite4(p.offsetSize) &&
    finite4(p.outputColor) && finite4(p.ns) && finite4(p.tg) && p.tg.w>=0. && p.offsetSize.w>=0. && p.outputColor.w>=0. &&
    ${space.valid}
    ${path.valid}
    ${motion.valid}
    ${pose ? 'finite4(p.axisX) && finite4(p.axisY) && finite4(p.axisZ) &&' : ''}
    ${plan.profile ? 'finite4(p.sprite) && finite4(p.style) && finite4(p.launch) &&' : ''} ${e.valid};
}
${plan.depth ? depthShader : ''}
${ids.helpers}
${cohort ? cohortHelpers : ''}
${frame ? frameClock : ''}
fn emitEvent(destination:u32,kind:u32,source:Particle,time:f32,age:f32,life:f32,position:vec3f,velocity:vec3f,normal:vec3f){
  // The channel publication and DAG signal have independent capacities.
  var axis=normal;
  if(all(axis==vec3f(0.))){
    let peak=max(abs(velocity.x),max(abs(velocity.y),abs(velocity.z)));
    axis=vec3f(0.,1.,0.);
    if(peak>0.){axis=normalize(velocity/peak);}
  }
  ${e.publish}
  if(((1u<<kind)&${eventMask}u)==0u){return;}
  let slot=atomicAdd(&counters.events,1u);
  if(slot<${eventCapacity}u){
    let header=vec4u(kind,source.identity.xy,${ids.seed});
    logRows.entries[slot]=EventRow(header,vec4f(position,time),vec4f(velocity,age),vec4f(axis,life));
    ${ids.extra}
  }
}
fn fieldAt(id:u32,pos:vec3f,stamp:u32)->vec3f {
  ${
    frame
      ? `return fieldAtFrame(id,pos,frameFieldTime(stamp));
}
fn fieldAtFrame(id:u32,pos:vec3f,clock:vec2u)->vec3f {`
      : 'let now=f32(stamp)/HZ;'
  }
  var total=vec3f(0.);
  for(var i=0u;i<words[1].y;i++){
    let at=words[2].z+i*${fieldWords / 4}u;
    if(words[at+1u].w!=id){continue;}
    let source=floats(at);
    let motion=floats(at+2u);
    let window=words[at+3u];
    ${
      frame
        ? `
    if(beforeClock(clock,window.xy)||!beforeClock(clock,window.zw)){continue;}
    let center=source.xyz+motion.xyz*elapsedTime(clock,window.xy);`
        : `
    if(stamp<window.x || stamp>=window.y){continue;}
    let center=source.xyz+motion.xyz*(now-motion.w);`
    }
    let weight=max(0.,1.-distance(pos,center)/source.w);
    total+=weight*floats(at+1u).xyz;
  }
  return total;
}
${helpers}
fn randomSeed(seed:u32,i:u32)->u32 {
  var s=seed^((i+1u)*0x9e3779b1u);
  s=(s^(s>>16u))*0x7feb352du;
  s=(s^(s>>15u))*0x846ca68bu;
  return s^(s>>16u);
}
fn rng(seed:u32,i:u32)->f32 {
  return f32(randomSeed(seed,i)>>8u)*(1./16777216.);
}
${launchHelpers(plan)}
${motion.helpers}
${path.helpers}
${plan.spawn ? skinShader(plan.spawn) : ''}
${plan.sdf ? sdfShader(plan.sdf) : ''}
fn cancelled(id:vec2u)->bool {
  var lo=0u;
  var hi=words[1].x;
  let base=words[2].y;
  while(lo<hi){
    let mid=(lo+hi)>>1u;
    let k=words[base+mid];
    if(k.x<id.x || (k.x==id.x && k.y<id.y)){lo=mid+1u;}else{hi=mid;}
  }
  if(lo==words[1].x){return false;}
  let key=words[base+lo];
  return key.x==id.x && (key.y==id.y || key.y==0xffffffffu);
}
fn evaluate(original:Particle,stamp:u32)->Particle {
  let now=${
    frame
      ? 'frameTime()'
      : cohort
        ? 'cohortTime(cohortBirth(original.identity),original.pa.w)'
        : plan.profile
          ? '(f32(stamp)+select(0.,f32((original.identity.w&PHASE_MASK)>>PHASE_SHIFT)*1.e-6,stamp==original.identity.z))/HZ'
          : 'f32(stamp)/HZ'
  };
  var p=original;
  ${e.output}
  return p;
}
`
  const birth = `fn launchAt(destination:u32,at:u32,index:u32,eventPosition:vec3f,eventNormal:vec3f,eventVelocity:vec3f,factors:vec4f,eventId:u32${ids.args}${cohort ? ',clockKey:vec2u,occurrence:u32' : ''})->Particle {
  let batch=words[at];
  let seed=randomSeed(batch.w^eventId,${ids.local}${plan.profile ? '+words[at+4u].z' : ''}${cohort ? '+occurrence*batch.x' : ''});
  ${sampleSkin(plan.spawn, ids.local)}
  let settings=floats(at+4u);
  let random=2.*vec3f(rng(seed,1u),rng(seed,2u),rng(seed,3u))-1.;
  let life=start.w+(speed.w-start.w)*${plan.profile ? 'launchUnit' : 'rng'}(seed,0u);
  let stamp=${cohort ? 'clockKey.x' : 'words[0].x'};
  ${cohort ? 'let phase=clockKey.y;' : plan.profile ? 'let phase=words[at+4u].w>>1u;' : ''}
  let now=${frame && !cohort ? 'frameTime()' : plan.profile ? '(f32(stamp)+f32(phase)*1.e-6)/HZ' : 'f32(stamp)/HZ'};
  var p:Particle;
  p.pa=vec4f(start.xyz,0.);
  p.vl=vec4f(speed.xyz${plan.profile ? '' : '+random*settings.y'},life);
  p.tg=floats(at+3u)*factors;
  p.ns=vec4f(${plan.spawn ? 'point.normal' : plan.profile ? 'vec3f(0.)' : 'eventNormal'},settings.x);
  p.identity=vec4u(batch.y,index,stamp,${plan.profile ? '(phase<<PHASE_SHIFT)&PHASE_MASK' : '0u'});
  ${plan.spawn ? 'if(all(point.normal==vec3f(0.))){p.identity.w|=BAD;}' : ''}
  ${ids.assign}
  ${launchCode(plan)}
  ${path.birth}
  ${plan.spawn || plan.path ? '' : 'p.pa=vec4f(p.pa.xyz+eventPosition,0.);'}
  p.vl=vec4f(p.vl.xyz+eventVelocity,life);
  ${space.birth}
  ${frame ? (cohort ? 'p.frameClock=vec4u(cohortBirth(p.identity),cohortBirth(p.identity));' : 'p.frameClock=vec4u(frameStamp(),frameStamp());') : ''}
  ${e.initialize}
  p=evaluate(p,stamp);
  if(!valid(p)){
    atomicAdd(&counters.faults,1u);
    var hidden:Particle;
    hidden.identity=vec4u(p.identity.xyz,BAD);
    hidden.vl.w=1.;
    return hidden;
  }
  emitEvent(destination,0u,p,now,0.,life,p.pa.xyz,p.vl.xyz,p.ns.xyz);
  return p;
}
fn launch(destination:u32,slot:u32)->Particle {
  let base=words[2].x;
  let stride=${plan.commandWords / 4}u;
  var lo=0u;
  var hi=words[0].w;
  while(lo<hi){
    let mid=(lo+hi)>>1u;
    if(words[base+mid*stride].x<=slot){lo=mid+1u;}else{hi=mid;}
  }
  let at=base+lo*stride;
  var prior=0u;
  if(lo>0u){prior=words[at-stride].x;}
  let index=words[at].z+(slot-prior);
  ${ids.host}
  return launchAt(destination,at,index,vec3f(0.),vec3f(0.),vec3f(0.),vec4f(1.),0u${ids.call}${cohort ? ',vec2u(words[0].x,words[at+4u].w>>1u),0u' : ''});
}
`
  const update = `
fn integrate(i:u32,incoming:bool)->bool {
  var p=particles[i];
  if((p.identity.w & BAD)!=0u){return false;}
  if(!incoming){
  ${space.move}
  ${path.move}
  ${motion.move}
  }
  let firstTick=words[0].x-words[0].y;
  if(cancelled(p.identity.xy)){
    emitEvent(i,2u,p,f32(firstTick)/HZ,p.pa.w,p.vl.w,p.pa.xyz,p.vl.xyz,p.ns.xyz);
    atomicAdd(&counters.killed,1u);
    return false;
  }
  ${
    plan.profile
      ? `
  if((words[1].w&1u)!=0u){p.tg=vec4f(floats(3u).xyz,p.tg.w);}
  if((words[1].w&2u)!=0u){p.tg.w=floats(3u).w;}`
      : ''
  }
  ${
    cohort
      ? cohortSteps(plan.provenance!)
      : `
  for(var k=${seek ? 'max(1u,words[0].y)-1u' : '0u'};k<words[0].y;k++){
    let tick=firstTick+k+1u;
    let stamp=tick;
    let ageTicks=tick-p.identity.z;
    ${
      plan.profile
        ? `
    let birthUnits=f32((p.identity.w&PHASE_MASK)>>PHASE_SHIFT);
    let firstPart=ageTicks==1u&&birthUnits>0.;
    let remainder=(1.e6-birthUnits)*1.e-6;
    let stepInterval=select(1.,remainder,firstPart)/HZ;
    let clockTicks=f32(ageTicks-1u)+remainder;
    let expires=clockTicks>=p.vl.w*HZ;
    let age=select(clockTicks/HZ,p.vl.w,expires);
    let dt=${seek ? 'age-p.pa.w' : 'select(stepInterval,max(0.,p.vl.w-p.pa.w),expires)'};
    let beginTime=(f32(tick-1u)+select(0.,birthUnits*1.e-6,firstPart))/HZ;`
        : `
    let expires=f32(ageTicks)>=p.vl.w*HZ;
    let dt=select(1./HZ,max(0.,p.vl.w-p.pa.w),expires);
    let age=select(f32(ageTicks)/HZ,p.vl.w,expires);
    let beginTime=f32(tick-1u)/HZ;`
    }
    let now=select(f32(tick)/HZ,beginTime+dt,expires);`
  }
    ${receiverStep(plan)}
    if((p.identity.w & REST)==0u){
      let x=p.pa.xyz;
      let previousVelocity=p.vl.xyz;
      ${
        motion.step ||
        `
      var v=previousVelocity;
      ${plan.profile ? 'v+=p.launch.xyz*dt;' : ''}
      ${forces(plan)}
      var next=x+v*dt;`
      }
      ${collision(plan)}
      ${space.advance}
      p.pa=vec4f(next,age);
      p.vl=vec4f(v,p.vl.w);
    }else{
      ${plan.movingSurface ? carry : ''}
      p.pa.w=age;
    }
    if(expires){
      emitEvent(i,2u,p,now,age,p.vl.w,p.pa.xyz,p.vl.xyz,p.ns.xyz);
      atomicAdd(&counters.expired,1u);
      return false;
    }
    ${frame ? '' : e.step}
    if(!valid(p)){
      ${replay ? 'particles[i].identity.w|=BAD;' : ''}
      atomicAdd(&counters.faults,1u);
      return false;
    }
  }
  ${
    plan.profile && !plan.path && !cohort
      ? `
  // A full timeline burst may end within the current unfinished interval.
  // Only free layers under capacity pressure request this early compaction.
  if(words[0].w>0u && p.identity.x<=words[words[2].x+4u].y){
    atomicAdd(&counters.expired,1u);
    return false;
  }`
      : ''
  }
  ${frame ? frameUpdate(e.step) : ''}
  p=evaluate(p,words[0].x);
  if(!valid(p)){
    ${replay ? 'particles[i].identity.w|=BAD;' : ''}
    atomicAdd(&counters.faults,1u);
    return false;
  }
  moved[i]=p;
  return true;
}
`
  const advance = `
@compute @workgroup_size(${width})
fn advance(@builtin(global_invocation_id) global:vec3u,@builtin(local_invocation_index) lane:u32,
           @builtin(workgroup_id) block:vec3u){
  let i=global.x;
  // A wholly empty tile skips its parallel scan. The previous live count
  // is uniform for the group, so every lane takes the same barrier path.
  if(lane==0u){tile[0]=counters.draw.y;}
  let liveCount=workgroupUniformLoad(&tile[0]);
  if(block.x*TILE>=liveCount){return;}
  var alive=false;
  if(i<counters.draw.y){alive=integrate(i,false);}
  let rank=inclusive(lane,select(0u,1u,alive));
  if(i<CAP){prefix[i]=select(0u,rank,alive);}
  if(lane==TILE-1u){prefix[CAP+i/TILE]=rank;}
}
`
  const offsets = `
// One workgroup scans disjoint runs of tile totals. This supports more than
// TILE*TILE particles without a serial scan across the whole capacity.
@compute @workgroup_size(${width})
fn offsets(@builtin(local_invocation_index) lane:u32){
  let begin=lane*SPAN;
  let previous=counters.draw.y;
  let end=min((previous+TILE-1u)/TILE,begin+SPAN);
  var n=0u;
  for(var i=begin;i<end;i++){n+=prefix[CAP+i];}
  let last=inclusive(lane,n);
  var base=last-n;
  for(var i=begin;i<end;i++){
    let count=prefix[CAP+i];
    prefix[CAP+i]=base;
    base+=count;
  }
  storageBarrier();
  if(lane==TILE-1u){
    let requested=words[0].z;
    let admitted=min(CAP-last,requested);
    counters.prior=previous;
    counters.admitted=admitted;
    counters.requested=requested;
    counters.dropped=requested-admitted;
    counters.draw=vec4u(6u,last+admitted,0u,0u);
    counters.tick=words[0].x;
    counters.steps=words[0].y;
    counters.frame=words[1].z;
  }
}
`
  const compact = `
@compute @workgroup_size(${width})
fn compact(@builtin(global_invocation_id) global:vec3u){
  let i=global.x;
  if(i<counters.prior){
    let rank=prefix[i];
    if(rank!=0u){
      let destination=prefix[CAP+i/TILE]+rank-1u;
      particles[destination]=moved[i];
    }
  }
  let survivors=counters.draw.y-counters.admitted;
  if(i>=survivors && i<counters.draw.y){
    particles[i]=launch(i,i-survivors);
  }
}
`
  const repair = `
// A checked attribute or material expression can reject a birth. Only
// submitted birth frames with expressions need this one workgroup. The
// ordinary path returns before reading any particle. If needed, process
// the newborn suffix in ascending tiles, loading a full tile before a
// single write so in-place packing cannot clobber an unread record.
@compute @workgroup_size(${width})
fn repair(@builtin(local_invocation_index) lane:u32){
  if(lane==0u){
    ${
      replay
        ? `
    tile[0]=atomicLoad(&counters.faults)|atomicLoad(&counters.killed)|atomicLoad(&counters.expired);
    tile[1]=counters.draw.y-counters.prior;
    tile[2]=counters.prior;`
        : `
    tile[0]=atomicLoad(&counters.faults);
    tile[1]=counters.admitted;
    tile[2]=counters.draw.y-counters.admitted;`
    }
  }
  let errors=workgroupUniformLoad(&tile[0]);
  if(errors==0u){return;}
  let n=workgroupUniformLoad(&tile[1]);
  let first=workgroupUniformLoad(&tile[2]);
  var kept=0u;
  ${replay ? 'var dropped=0u;' : ''}
  for(var base=0u;base<n;base+=TILE){
    let i=base+lane;
    var item:Particle;
    if(i<n){item=particles[first+i];}
    storageBarrier();
    ${
      replay
        ? `
    // Expiration and impact after a successful birth must not count
    // as failed admissions or reduce the number of accepted births.
    let invalid=i<n && (item.identity.w & BAD)!=0u;
    let failed=inclusive(lane,select(0u,1u,invalid));
    dropped+=workgroupUniformLoad(&tile[TILE-1u]);
    let ok=i<n && (item.identity.w & (BAD|RETIRED))==0u;`
        : `
    let ok=i<n && (item.identity.w & BAD)==0u;`
    }
    let rank=inclusive(lane,select(0u,1u,ok));
    let total=workgroupUniformLoad(&tile[TILE-1u]);
    if(ok){particles[first+kept+rank-1u]=item;}
    storageBarrier();
    kept+=total;
  }
  if(lane==0u){
    counters.draw.y=first+kept;
    ${
      replay
        ? `
    counters.admitted-=dropped;
    counters.dropped+=dropped;`
        : `
    counters.admitted=kept;
    counters.dropped+=n-kept;`
    }
  }
}`
  // Keep event replay and native consumers on their original unified module.
  // Standalone authored draws need launch constants only for newborn scatter.
  return { header, common, birth, update, advance, offsets, compact, repair }
}

/** Generate either the full route kernel or the union of missing stages.
 * Each independent source is also its exact reuse key. */
export function combined(source: ReturnType<typeof poolSources>, simulate = true, pack = true, emit = true) {
  const { header, common, birth, update, advance, offsets, compact, repair } = source
  return (
    header +
    (simulate || emit ? common : '') +
    (emit ? birth : '') +
    (simulate ? update : '') +
    (simulate || pack ? '\n' + scan + '\n' : '') +
    (simulate ? advance : '') +
    (pack ? offsets : '') +
    (emit ? compact : '') +
    (pack ? repair : '')
  )
}

export function shader(plan: PoolPlan, replay = false) {
  return combined(poolSources(plan, replay))
}

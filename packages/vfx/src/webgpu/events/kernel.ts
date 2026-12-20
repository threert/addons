import { width, type PoolPlan } from '../pool/plan.ts'
import { shader } from '../pool/shader.ts'
import { originCode } from '../pool/provenance.ts'
import { timing } from './schedule.ts'

/** Each edge temporarily substitutes a shared scan buffer for the target's
 * ordinary compaction prefix. It has room for one rank and one compacted
 * index per source event, one subtotal per tile and one admission count.
 * Space is independent of fanout, even when the target is already full. */
export { routeBytes } from '../../execution/storage.ts'

export function routeKernel(plan: PoolPlan, channel?: { source: string; launch: string }, scheduled = false) {
  const ids = originCode(plan.provenance, scheduled)
  const cohort = !!plan.provenance?.cohort
  const replay = cohort && !channel
  const source =
    channel?.source ??
    `
struct Route {
  ordinal:u32, kind:u32, velocity:f32, normalSpeed:f32,
  ${scheduled ? 'limits:vec4u, timing:vec4u, clock:vec4u,' : ''}
}
// Binding 0 is used by depth only in the independent advance pipeline.
@group(1) @binding(1) var<storage,read> sourceCounters:array<u32>;
@group(1) @binding(2) var<storage,read> sourceLog:array<u32>;
@group(1) @binding(3) var<uniform> route:Route;
${scheduled ? timing : ''}

fn routeAt()->u32 {
  return words[2].x+(words[0].w+route.ordinal+${Number(!!plan.channels?.subscription)}u)*${plan.commandWords / 4}u;
}
// Event rows precede private columns used by multi-generation signals.
fn sourceCapacity()->u32 {return route.kind>>3u;}
fn sourceCount()->u32 {return min(sourceCounters[12],sourceCapacity());}
fn takeEvent(i:u32)->bool {return sourceLog[16u*i]==(route.kind&3u);}`
  const launch =
    channel?.launch ??
    `
  let offset=16u*sourceIndex;
  let position=select(vec3f(0.),sourceXYZ(offset+4u),(route.kind&4u)!=0u);
  let normal=sourceXYZ(offset+12u);
  let velocity=route.velocity*sourceXYZ(offset+8u)+route.normalSpeed*normal;
  let factors=vec4f(1.);
  let id=${plan.provenance ? 'sourceLog[offset+3u]' : '0u'};
  ${ids.device}`
  return (
    shader(plan, replay) +
    source +
    `
fn tileCount()->u32 {return (sourceCapacity()+TILE-1u)/TILE;}
fn listBase()->u32 {return sourceCapacity()+tileCount();}
fn keptSlot()->u32 {return listBase()+sourceCapacity();}
fn sourceXYZ(i:u32)->vec3f {
  return bitcast<vec3f>(vec3u(sourceLog[i],sourceLog[i+1u],sourceLog[i+2u]));
}

// A stable selection over reservation order. Log append order across
// concurrent producers is intentionally unspecified, as in readEvents().
@compute @workgroup_size(${width})
fn selectEvents(@builtin(global_invocation_id) global:vec3u,
                @builtin(local_invocation_index) lane:u32,
                @builtin(workgroup_id) block:vec3u){
  if(lane==0u){tile[0]=sourceCount();}
  let n=workgroupUniformLoad(&tile[0]);
  if(block.x*TILE>=n){return;}
  let i=global.x;
  let take=i<n && takeEvent(i);
  ${
    scheduled
      ? `
  var amount=0u;
  if(take){amount=sourceLog[16u*i+2u];}
  let rank=inclusive(lane,amount);`
      : 'let rank=inclusive(lane,select(0u,1u,take));'
  }
  if(i<n){prefix[i]=select(0u,rank,take);}
  if(lane==TILE-1u){prefix[sourceCapacity()+block.x]=rank;}
}

@compute @workgroup_size(${width})
fn reserveBirths(@builtin(local_invocation_index) lane:u32){
  let count=(sourceCount()+TILE-1u)/TILE;
  let span=(count+TILE-1u)/TILE;
  let start=span*lane;
  let end=min(start+span,count);
  let cap=sourceCapacity();
  var n=0u;
  for(var i=start;i<end;i++){n+=prefix[cap+i];}
  let last=inclusive(lane,n);
  var base=last-n;
  for(var i=start;i<end;i++){
    let amount=prefix[cap+i];
    prefix[cap+i]=base;
    base+=amount;
  }
  if(lane==TILE-1u){
    let requested=last*words[routeAt()].x;
    let admitted=min(CAP-counters.draw.y,requested);
    prefix[keptSlot()]=admitted;
    ${replay ? 'counters.prior=counters.draw.y;' : ''}
    counters.draw.y+=admitted;
    counters.requested+=requested;
    counters.admitted+=admitted;
    counters.dropped+=requested-admitted;
  }
}

@compute @workgroup_size(${width})
fn packEvents(@builtin(global_invocation_id) global:vec3u){
  let i=global.x;
  if(i>=sourceCount()){return;}
  let rank=prefix[i];
  ${
    scheduled
      ? `
  prefix[listBase()+i]=prefix[sourceCapacity()+i/TILE]+rank;`
      : `
  if(rank!=0u){
    let ordinal=prefix[sourceCapacity()+i/TILE]+rank-1u;
    prefix[listBase()+ordinal]=i;
  }`
  }
}

// Launch a lane per child rather than looping over a potentially very large
// fanout on one lane. Every admitted ordinal has exactly one destination.
@compute @workgroup_size(${width})
fn launchEvents(@builtin(global_invocation_id) global:vec3u){
  let i=global.x;
  let admitted=prefix[keptSlot()];
  if(i>=admitted){return;}
  let at=routeAt();
  ${
    scheduled
      ? `
  // Each queue row can cover several missed periods. Search a prefix
  // of occurrence counts without materializing individual event copies.
  let which=i/words[at].x;
  var lo=0u;
  var hi=sourceCount();
  while(lo<hi){
    let mid=(lo+hi)>>1u;
    if(prefix[listBase()+mid]<=which){lo=mid+1u;}else{hi=mid;}
  }
  let sourceIndex=lo;
  let end=prefix[listBase()+lo];
  let occurrence=sourceLog[16u*lo+1u]+which-(end-sourceLog[16u*lo+2u]);`
      : 'let sourceIndex=prefix[listBase()+i/words[at].x];'
  }
  ${launch}
  let dst=counters.draw.y-admitted+i;
  particles[dst]=launchAt(dst,at,i,position,normal,velocity,factors,id${ids.call}${
    cohort
      ? channel
        ? ',cohortKey(vec2u(words[0].x/u32(HZ),words[1].w>>2u)),0u'
        : ',cohortKey(vec2u(seconds,micros)),' + (scheduled ? 'occurrence' : '0u')
      : ''
  });
  ${
    replay
      ? `
  // A slow producer may reach its tick after several complete target
  // steps. Apply them now, before downstream edges inspect the event log.
  if(integrate(dst,true)){
    particles[dst]=moved[dst];
  }else{
    particles[dst].identity.w|=RETIRED;
  }`
      : ''
  }
}`
  )
}

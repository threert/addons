import { width, type PoolPlan } from '../pool/plan.ts'
import { scan } from '../pool/scan.ts'
import { header, prefix, type Ring } from './state.ts'

export const outbox = (plan: PoolPlan) => plan.sizes.events / 4 - plan.channels!.publishWords

/** Keep a contiguous prefix or suffix of the ordered stream before writing
 * any ring slot. Even extreme overflows issue at most one write per slot. */
export function publishShader(plan: PoolPlan, ring: Ring) {
  const oldest = ring.spec.overflow === 'drop-oldest'
  return `
const TILE=${width}u;
const CAP=${plan.capacity}u;
const GROUPS=${plan.groups}u;
const SPAN=${Math.ceil(plan.groups / width)}u;
const LIMIT=${ring.spec.capacity}u;
const ROW=${ring.stride}u;
const INBOX=${ring.base}u;
const OUT=${outbox(plan)}u;
const TAGS=OUT+3u;
const DATA=INBOX+${header}u;
const META=${prefix}u;
@group(0) @binding(0) var<storage,read> messages:array<u32>;
@group(0) @binding(1) var<storage,read_write> ranks:array<u32>;
@group(0) @binding(2) var<storage,read_write> bank:array<u32>;
@group(0) @binding(3) var<uniform> clock:vec4u;
var<workgroup> tile:array<u32,${width}>;
${scan}
fn addCount(at:u32,n:u32){
  let prior=bank[at];
  bank[at]=prior+min(0xffffffffu-prior,n);
}

@compute @workgroup_size(${width})
fn rankRows(@builtin(global_invocation_id) global:vec3u,
    @builtin(local_invocation_index) lane:u32,@builtin(workgroup_id) block:vec3u){
  let i=global.x;
  let valid=i<CAP && messages[TAGS+i]!=0u;
  let rank=inclusive(lane,select(0u,1u,valid));
  if(i<CAP){ranks[i]=select(0u,rank,valid);}
  if(lane==TILE-1u){ranks[CAP+block.x]=rank;}
}

@compute @workgroup_size(${width})
fn reserve(@builtin(local_invocation_index) lane:u32){
  let start=lane*SPAN;
  let end=min(start+SPAN,GROUPS);
  var count=0u;
  for(var i=start;i<end;i++){count+=ranks[CAP+i];}
  let last=inclusive(lane,count);
  var base=last-count;
  for(var i=start;i<end;i++){
    let n=ranks[CAP+i];
    ranks[CAP+i]=base;
    base+=n;
  }
  if(lane==TILE-1u){
    let head=bank[INBOX];
    let size=bank[INBOX+1u];
    let room=LIMIT-size;
    let dropped=last-min(last,room);
    let skipped=${oldest ? 'last-min(last,LIMIT)' : '0u'};
    let kept=${oldest ? 'min(last,LIMIT)' : 'min(last,room)'};
    bank[INBOX]=${oldest ? '(head+dropped)%LIMIT' : 'head'};
    bank[INBOX+1u]=min(LIMIT,size+last);
    addCount(INBOX+2u,${oldest ? 'last' : 'kept'});
    addCount(INBOX+3u,dropped);
    addCount(INBOX+5u,messages[OUT+2u]);
    bank[INBOX+6u]=(head+size+skipped)%LIMIT;
    bank[INBOX+7u]=skipped;
    bank[INBOX+8u]=kept;
  }
}

@compute @workgroup_size(${width})
fn scatter(@builtin(global_invocation_id) global:vec3u){
  let i=global.x;
  if(i>=CAP || ranks[i]==0u){return;}
  let rank=ranks[CAP+i/TILE]+ranks[i]-1u;
  let skip=bank[INBOX+7u];
  if(rank<skip || rank-skip>=bank[INBOX+8u]){return;}
  let dst=DATA+((bank[INBOX+6u]+rank-skip)%LIMIT)*ROW;
  let src=TAGS+CAP+i*(ROW-META+1u);
  bank[dst]=clock.z;
  bank[dst+1u]=clock.x;
  bank[dst+2u]=clock.y;
  bank[dst+3u]=messages[OUT];
  bank[dst+4u]=messages[TAGS+i];
  bank[dst+5u]=messages[src];
  bank[dst+6u]=messages[OUT+1u];
  for(var j=0u;j<ROW-META;j++){bank[dst+META+j]=messages[src+1u+j];}
}`
}

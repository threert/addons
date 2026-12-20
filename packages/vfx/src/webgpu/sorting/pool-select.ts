import { mappedView } from './pool-shader.ts'

/** Unsorted meshes require only stable filtering. A block records 64 bits of
 * membership and a population count. Scan counts in a single workgroup and
 * use the preceding population within each mask to recover each draw slot. */
export function compactSelection(center: string, cull: boolean) {
  return (
    mappedView(center, cull, true) +
    `
@group(0) @binding(4) var<storage,read_write> blocks:array<vec4u>;
var<workgroup> mask:array<atomic<u32>,2>;
var<workgroup> counts:array<u32,64>;

fn appendMember(m:vec2u,start:u32,i:u32,lane:u32) {
  let bit=1u<<(lane&31u);
  let word=m[lane>>5u];
  if((word&bit)==0u){return;}
  let before=countOneBits(word&(bit-1u))+select(0u,countOneBits(m.x),lane>=32u);
  indices[start+before]=i;
}

@compute @workgroup_size(64)
fn selectMeshes(@builtin(global_invocation_id) gid:vec3u,@builtin(local_invocation_index) lane:u32){
  let base=gid.x*config.stride;
  if(gid.x<min(config.grant,live.y)&&meshSelected(base)${cull ? '&&inView(outputCenter(base))' : ''}){
    atomicOr(&mask[lane>>5u],1u<<(lane&31u));
  }
  workgroupBarrier();
  let bits=vec2u(atomicLoad(&mask[0]),atomicLoad(&mask[1]));
  if(lane==0u){
    let n=countOneBits(bits.x)+countOneBits(bits.y);
    if(config.grant<=64u){writeDraw(n);}
    else{blocks[gid.x/64u]=vec4u(bits,n,0u);}
  }
  if(config.grant<=64u){appendMember(bits,0u,gid.x,lane);}
}

// Each lane handles a contiguous range of at most 256 blocks, even for the
// largest legal pool. The workgroup exchanges only the 64 partial totals.
@compute @workgroup_size(64)
fn scanMeshes(@builtin(local_invocation_index) lane:u32){
  let n=(config.grant+63u)/64u;
  let span=(n+63u)/64u;
  let start=span*lane;
  let stop=min(n,start+span);
  var sum=0u;
  for(var i=start;i<stop;i++){
    let count=blocks[i].z;
    blocks[i].z=sum;
    sum+=count;
  }
  counts[lane]=sum;
  workgroupBarrier();
  for(var jump=1u;jump<64u;jump=jump<<1u){
    let j=(lane+1u)*2u*jump-1u;
    if(j<64u){counts[j]+=counts[j-jump];}
    workgroupBarrier();
  }
  if(lane==0u){
    writeDraw(counts[63]);
    counts[63]=0u;
  }
  workgroupBarrier();
  for(var jump=32u;jump>0u;jump=jump>>1u){
    let j=(lane+1u)*2u*jump-1u;
    if(j<64u){
      let left=counts[j-jump];
      counts[j-jump]=counts[j];
      counts[j]+=left;
    }
    workgroupBarrier();
  }
  for(var i=start;i<stop;i++){blocks[i].z+=counts[lane];}
}

@compute @workgroup_size(64)
fn emitMeshes(@builtin(global_invocation_id) gid:vec3u,@builtin(local_invocation_index) lane:u32){
  let block=blocks[gid.x/64u];
  appendMember(block.xy,block.z,gid.x,lane);
}
`
  )
}

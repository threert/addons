// Compare unsigned (ordered key, source ordinal) pairs. Padding uses an
// impossible source ordinal so even a legal 0xffffffff key precedes it.
const common = `
struct SortConfig {
  count:u32,
  kind:u32,
  descending:u32,
  components:u32,
  eye:vec4f,
  forward:vec4f,
}
@group(0) @binding(0) var<storage,read_write> pairs:array<vec2u>;
@group(0) @binding(1) var<uniform> config:SortConfig;
@group(0) @binding(2) var<uniform> merge:vec2u;
`

export const orderedFloat = `
fn orderedFloat(bits:u32)->u32 {
  let raw=select(bits,0u,(bits & 0x7fffffffu)==0u);
  return raw ^ select(0x80000000u,0xffffffffu,(raw >> 31u)!=0u);
}
`
const ordinaryKeys = `
@group(1) @binding(0) var<storage,read> rows:array<vec4f>;
@group(1) @binding(1) var<storage,read> scalar:array<u32>;

fn pairAt(i:u32)->vec2u {
  if(i>=config.count){return vec2u(0xffffffffu);}
  var key:u32;
  if(config.kind<2u){
    let delta=rows[i*6u].xyz-config.eye.xyz;
    let value=select(dot(delta,config.forward.xyz),dot(delta,delta),config.kind==1u);
    key=orderedFloat(bitcast<u32>(value));
  }else{
    let raw=scalar[i];
    key=select(orderedFloat(raw),raw,config.kind==3u);
  }
  return vec2u(select(key,~key,config.descending!=0u),i);
}
`

// Both draw paths provide pairAt, pairs and merge. The sorting network is
// shared, including its stable second key and boundary-safe first tile.
export const bitonicNetwork = `
fn later(a:vec2u,b:vec2u)->bool {
  return a.x>b.x || (a.x==b.x && a.y>b.y);
}
fn leftIndex(i:u32,jump:u32)->u32 {
  return i+(i/jump)*jump;
}

var<workgroup> tile:array<vec2u,128>;
fn mergeTile(base:u32,lane:u32,span:u32,first:u32){
  for(var jump=first;jump>0u;jump=jump>>1u){
    let i=leftIndex(lane,jump);
    let a=tile[i];
    let b=tile[i+jump];
    if(later(a,b)==(((base+i)&span)==0u)){
      tile[i]=b;
      tile[i+jump]=a;
    }
    workgroupBarrier();
  }
}
fn storeTile(base:u32,lane:u32){
  if(base+lane<arrayLength(&pairs)){pairs[base+lane]=tile[lane];}
  if(base+lane+64u<arrayLength(&pairs)){pairs[base+lane+64u]=tile[lane+64u];}
}
@compute @workgroup_size(64)
fn initialize(@builtin(workgroup_id) block:vec3u,@builtin(local_invocation_index) lane:u32){
  let base=block.x*128u;
  tile[lane]=pairAt(base+lane);
  tile[lane+64u]=pairAt(base+lane+64u);
  workgroupBarrier();
  for(var span=2u;span<=128u;span=span<<1u){
    mergeTile(base,lane,span,span>>1u);
  }
  storeTile(base,lane);
}
@compute @workgroup_size(64)
fn crossBlock(@builtin(global_invocation_id) gid:vec3u){
  let i=leftIndex(gid.x,merge.y);
  let j=i+merge.y;
  let a=pairs[i];
  let b=pairs[j];
  if(later(a,b)==((i & merge.x)==0u)){
    pairs[i]=b;
    pairs[j]=a;
  }
}
@compute @workgroup_size(64)
fn finishBlock(@builtin(workgroup_id) block:vec3u,@builtin(local_invocation_index) lane:u32){
  let base=block.x*128u;
  tile[lane]=pairs[base+lane];
  tile[lane+64u]=pairs[base+lane+64u];
  workgroupBarrier();
  mergeTile(base,lane,merge.x,64u);
  storeTile(base,lane);
}
`

export const bitonic = common + orderedFloat + ordinaryKeys + bitonicNetwork

// Copy the actual vertex streams bit for bit. The input stays in submission
// order on the device for the next camera, including resident simulation rows.
export function gather(sidecar: boolean) {
  return (
    common +
    `
@group(1) @binding(0) var<storage,read> inputRows:array<vec4u>;
@group(1) @binding(1) var<storage,read> inputScale:array<vec4u>;
@group(1) @binding(2) var<storage,read_write> outputRows:array<vec4u>;
@group(1) @binding(3) var<storage,read_write> outputScale:array<vec4u>;
${
  sidecar
    ? `
@group(1) @binding(4) var<storage,read> inputMaterials:array<u32>;
@group(1) @binding(5) var<storage,read_write> outputMaterials:array<u32>;`
    : ''
}

@compute @workgroup_size(64)
fn gather(@builtin(global_invocation_id) gid:vec3u){
  let dst=gid.x;
  if(dst>=config.count){return;}
  let src=pairs[dst].y;
  for(var k=0u;k<6u;k++){
    outputRows[6u*dst+k]=inputRows[6u*src+k];
  }
  outputScale[dst]=inputScale[src];
  ${
    sidecar
      ? `
  let width=config.components;
  for(var k=0u;k<width;k++){
    outputMaterials[width*dst+k]=inputMaterials[width*src+k];
  }`
      : ''
  }
}
`
  )
}

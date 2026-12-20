import { bitonicNetwork, orderedFloat } from './shader.ts'

function argumentsFor(extra = '') {
  return `
struct Order {
  grant:u32,
  count:u32,
  stride:u32,
  column:u32,
  ${extra}
}
@group(0) @binding(0) var<uniform> config:Order;
@group(0) @binding(1) var<storage,read> live:vec4u;
@group(0) @binding(2) var<storage,read_write> draw:array<u32>;

fn writeDraw(instances:u32) {
  draw[0]=config.count;
  draw[1]=instances;
  draw[2]=0u;
  draw[3]=0u;
  if(arrayLength(&draw)>4u){draw[4]=0u;}
}
`
}

export const direct =
  argumentsFor() +
  `
@compute @workgroup_size(1)
fn restrictDraw(){
  writeDraw(min(config.grant,live.y));
}
`

export const centerFromState = `
fn outputCenter(base:u32)->vec3f {
  return rows[base].xyz+rows[base+5u].xyz;
}
`

// Every mesh in a group uses the same particle-space bound. Individual mesh
// offsets, transforms and sort policies are deliberately downstream of this
// test, so crossing a threshold cannot duplicate a particle or leave a hole.
const meshSelection = `
fn particleScale(base:u32)->f32 {
  let size=abs(rows[base+5u].w);
  if(config.choice.x==2u){return size;}
  let at=base+config.stride-7u;
  let a=rows[at]; let b=rows[at+1u]; let c=rows[at+2u];
  let basis=mat3x3f(a.xyz,b.xyz,c.xyz);
  let gram=transpose(basis)*basis;
  let sums=abs(gram[0])+abs(gram[1])+abs(gram[2]);
  let stretch=sqrt(max(sums.x,max(sums.y,sums.z)));
  return size*stretch*max(a.w,max(b.w,c.w));
}
fn meshSelected(base:u32)->bool {
  let level=config.choice.z;
  let last=config.choice.w-1u;
  if(config.choice.x<2u){
    let raw=rows[base+config.choice.y].x;
    if(config.choice.x==1u){return min(bitcast<u32>(raw),last)==level;}
    return u32(min(select(0.,raw,raw>0.),f32(last)))==level;
  }
  let center=rows[base].xyz+rows[base+5u].xyz;
  let depth=dot(center-config.eye.xyz,config.forward.xyz);
  let w=select(1.,max(depth,1.e-6),config.forward.w!=0.);
  let diameter=particleScale(base)*config.lod.x*config.lod.y/w;
  return (level==0u||diameter<config.lod.w)&&(level==last||diameter>=config.lod.z);
}
`

export function mappedView(center: string, cull: boolean, selection: boolean) {
  const header = argumentsFor(`
  kind:u32,
  descending:u32,
  pad:vec2u,
  eye:vec4f,
  forward:vec4f,
  ${cull ? 'planes:array<vec4f,6>,' : ''}
  ${selection ? 'choice:vec4u, lod:vec4f,' : ''}`)
  return (
    header +
    `
@group(0) @binding(3) var<storage,read> rows:array<vec4f>;
@group(0) @binding(5) var<storage,read_write> indices:array<u32>;

${center}
${selection ? meshSelection : ''}
${
  cull
    ? `
fn inView(position:vec3f)->bool {
  for(var j=0u;j<6u;j++){
    let plane=config.planes[j];
    if(dot(plane.xyz,position)+plane.w < -config.eye.w){return false;}
  }
  return true;
}`
    : ''
}
`
  )
}

// Invalid candidates sort behind every legal (key, ordinal), even UINT_MAX.
// A single invocation finds the cut by binary search without synchronizing
// the CPU with the live count.
export function ordered(center: string, cull: boolean, selection = false) {
  return (
    mappedView(center, cull, selection) +
    orderedFloat +
    `
@group(0) @binding(4) var<storage,read_write> pairs:array<vec2u>;
@group(0) @binding(6) var<uniform> merge:vec2u;

fn pairAt(i:u32)->vec2u {
  if(i>=min(config.grant,live.y)){return vec2u(0xffffffffu);}
  let base=i*config.stride;
  ${selection ? 'if(!meshSelected(base)){return vec2u(0xffffffffu);}' : ''}
  ${
    cull
      ? `
  let position=outputCenter(base);
  if(!inView(position)){return vec2u(0xffffffffu);}`
      : ''
  }
  var key=0u;
  if(config.kind<2u){
    let delta=${cull ? 'position' : 'outputCenter(base)'}-config.eye.xyz;
    let value=select(dot(delta,config.forward.xyz),dot(delta,delta),config.kind==1u);
    key=orderedFloat(bitcast<u32>(value));
  }else if(config.kind<4u){
    let raw=bitcast<u32>(rows[base+config.column].x);
    key=select(orderedFloat(raw),raw,config.kind==3u);
  }
  return vec2u(select(key,~key,config.descending!=0u),i);
}
` +
    bitonicNetwork +
    `
@compute @workgroup_size(64)
fn emitOrder(@builtin(global_invocation_id) gid:vec3u){
  let n=min(config.grant,live.y);
  if(gid.x==0u){
    var end=n;
    ${
      cull || selection
        ? `
    var start=0u;
    while(start<end){
      let middle=(start+end)>>1u;
      if(pairs[middle].y==0xffffffffu){end=middle;}else{start=middle+1u;}
    }`
        : ''
    }
    writeDraw(end);
  }
  if(gid.x<n){indices[gid.x]=pairs[gid.x].y;}
}
`
  )
}

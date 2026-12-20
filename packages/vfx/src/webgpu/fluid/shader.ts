import type { FluidPlan, FluidVector } from '../../fluid/index.ts'
import { jacobiWeight, momentum } from '../../fluid/plan.ts'

const scalar = (n: number) => Math.fround(n).toExponential(9)
const vector = (v: FluidVector) => 'vec3f(' + v.map(scalar).join(',') + ')'
function grid(plan: FluidPlan) {
  return `
const size=vec3i(${plan.resolution.join(',')});
const spacing=${vector(plan.spacing)};
const origin=${vector(plan.min)};
const axes=array<vec3i,3>(vec3i(1,0,0),vec3i(0,1,0),vec3i(0,0,1));
struct Cell { velocity:vec4f, dye:vec4f }
fn linearIndex(c:vec3i)->u32 {return u32(c.x+size.x*(c.y+size.y*c.z));}
fn inside(c:vec3i)->bool {return all(c>=vec3i(0)) && all(c<size);}
fn corner(n:u32)->vec3i {return vec3i(i32(n&1u),i32((n>>1u)&1u),i32((n>>2u)&1u));}
fn weight(bit:vec3i,delta:vec3f)->f32 {
  let w=select(vec3f(1.)-delta,delta,bit!=vec3i(0));
  return w.x*w.y*w.z;
}
`
}

/** Each cell owns its three positive MAC faces. The same one-sided flux
 * operator and its transpose are used for divergence and projection. */
export function fluidShader(plan: FluidPlan) {
  return (
    grid(plan) +
    `
@group(0) @binding(0) var<storage,read> ctl:array<vec4f>;
@group(0) @binding(1) var<storage,read_write> solid:array<u32>;
@group(0) @binding(2) var<storage,read> src:array<Cell>;
@group(0) @binding(3) var<storage,read_write> dst:array<Cell>;
@group(0) @binding(4) var<storage,read_write> divergence:array<f32>;
@group(0) @binding(5) var<storage,read_write> pressure:array<f32>;
@group(0) @binding(6) var<storage,read_write> result:array<f32>;
@group(0) @binding(7) var volume:texture_storage_3d<rgba16float,write>;

fn openCell(c:vec3i)->bool {return inside(c) && solid[linearIndex(c)]==0u;}
fn world(c:vec3i)->vec3f {return origin+spacing*(vec3f(c)+vec3f(.5));}
fn centre(c:vec3i)->vec3f {
  let own=src[linearIndex(c)].velocity;
  var v=vec3f(0.);
  for(var k=0u;k<3u;k++){
    let d=axes[k];
    if(openCell(c+d)){v[k]=own[k];}
    if(openCell(c-d)){v[k]+=src[linearIndex(c-d)].velocity[k];}
  }
  return .5*v;
}
fn backtrace(v:vec3f)->vec3f {
  return clamp(-ctl[0].x*v/spacing,vec3f(-.95),vec3f(.95));
}
// Stop each trilinear tap at the first solid or exterior cell. The ghost
// value for scalars is the local value, closed face speeds are zero.
fn tap(c:vec3i,offset:vec3i)->vec3i {
  var q=c;
  for(var k=0u;k<3u;k++){
    if(offset[k]!=0){
      q[k]+=offset[k];
      if(!openCell(q)){return vec3i(-1);}
    }
  }
  return q;
}
fn transport(c:vec3i,v:vec3f)->vec3f {
  let d=backtrace(v);
  let local=src[linearIndex(c)].dye.xyz;
  var dye=vec3f(0.);
  for(var n=0u;n<8u;n++){
    let bit=corner(n);
    let q=tap(c,bit*vec3i(sign(d)));
    var value=local;
    if(q.x>=0){value=src[linearIndex(q)].dye.xyz;}
    dye+=value*weight(bit,abs(d));
  }
  return dye;
}
fn speed(c:vec3i,k:u32,v:vec3f)->f32 {
  let d=backtrace(v);
  var value=0.;
  for(var n=0u;n<8u;n++){
    let bit=corner(n);
    let q=tap(c,bit*vec3i(sign(d)));
    if(q.x>=0 && openCell(q+axes[k])){
      value+=src[linearIndex(q)].velocity[k]*weight(bit,abs(d));
    }
  }
  return value;
}
fn strength(sphere:vec4f,p:vec3f)->f32 {
  let d=sphere.xyz-p;
  let t=max(0.,1.-dot(d,d)/(sphere.w*sphere.w));
  return t*t;
}
@compute @workgroup_size(4,4,4)
fn walls(@builtin(global_invocation_id) id:vec3u){
  let c=vec3i(id);
  if(!inside(c)){return;}
  let p=vec3f(c);
  var closed=0u;
  for(var n=0u;n<u32(ctl[0].z);n++){
    let j=3u+u32(ctl[0].y)*3u+n*2u;
    if(all(p>=ctl[j].xyz) && all(p<ctl[j+1u].xyz)){closed=1u;break;}
  }
  solid[linearIndex(c)]=closed;
}
@compute @workgroup_size(4,4,4)
fn advect(@builtin(global_invocation_id) id:vec3u){
  let c=vec3i(id);
  if(!inside(c)){return;}
  let i=linearIndex(c);
  if(solid[i]!=0u){
    dst[i]=Cell(vec4f(0.),vec4f(0.,0.,0.,1.));
    return;
  }
  let p=world(c);
  let v=centre(c);
  var dye=vec3f(0.);
  var force=ctl[1].xyz;
  for(var n=0u;n<u32(ctl[0].y);n++){
    let j=3u+n*3u;
    let sphere=ctl[j];
    dye+=strength(sphere,p)*ctl[j+2u].xyz;
    for(var k=0u;k<3u;k++){
      force[k]+=strength(sphere,p+.5*vec3f(axes[k])*spacing)*ctl[j+1u][k];
    }
  }
  let values=clamp(transport(c,v)*ctl[2].yzw+dye*ctl[0].x,vec3f(0.),vec3f(65504.));
  var flow=vec3f(0.);
  for(var k=0u;k<3u;k++){
    let q=c+axes[k];
    if(!openCell(q)){continue;}
    var face=.5*(v+centre(q));
    face[k]=src[i].velocity[k];
    if(k==1u){
      let gas=.5*(src[i].dye.xy+src[linearIndex(q)].dye.xy);
      force.y+=gas.y*${scalar(plan.buoyancy)}-gas.x*${scalar(plan.weight)};
    }
    flow[k]=clamp(speed(c,k,face)*ctl[2].x+force[k]*ctl[0].x,-${scalar(plan.maxVelocity)},${scalar(plan.maxVelocity)});
  }
  dst[i]=Cell(vec4f(flow,0.),vec4f(values,0.));
}
@compute @workgroup_size(4,4,4)
fn diverge(@builtin(global_invocation_id) id:vec3u){
  let c=vec3i(id);
  if(!inside(c)){return;}
  let i=linearIndex(c);
  var delta=src[i].velocity.xyz;
  for(var k=0u;k<3u;k++){
    if(c[k]>0){delta[k]-=src[linearIndex(c-axes[k])].velocity[k];}
  }
  divergence[i]=dot(delta,1./spacing);
  pressure[i]=0.;
  result[i]=0.;
}
@compute @workgroup_size(4,4,4)
fn relax(@builtin(global_invocation_id) id:vec3u){
  let c=vec3i(id);
  if(!inside(c)){return;}
  let i=linearIndex(c);
  if(solid[i]!=0u){result[i]=0.;return;}
  var diagonal=0.;
  var sum=0.;
  let w=1./(spacing*spacing);
  for(var k=0u;k<3u;k++){
    let a=c-axes[k];
    let b=c+axes[k];
    if(openCell(a)){diagonal+=w[k];sum+=pressure[linearIndex(a)]*w[k];}
    if(openCell(b)){diagonal+=w[k];sum+=pressure[linearIndex(b)]*w[k];}
  }
  if(diagonal>0.){
    let current=pressure[i];
    let correction=(sum-divergence[i])/diagonal-current;
    result[i]=current+${scalar(jacobiWeight)}*correction+${scalar(momentum)}*(current-result[i]);
  }
  else{result[i]=0.;}
}
@compute @workgroup_size(4,4,4)
fn project(@builtin(global_invocation_id) id:vec3u){
  let c=vec3i(id);
  if(!inside(c)){return;}
  let i=linearIndex(c);
  let dye=src[i].dye;
  var flow=src[i].velocity;
  if(solid[i]==0u){
    for(var k=0u;k<3u;k++){
      let q=c+axes[k];
      if(openCell(q)){flow[k]-=(pressure[linearIndex(q)]-pressure[i])/spacing[k];}
    }
  }
  dst[i]=Cell(flow,dye);
  textureStore(volume,c,dye);
}
`
  )
}

export function particleShader(plan: FluidPlan) {
  return (
    grid(plan) +
    `
struct Drag { fraction:f32, stride:u32, capacity:u32, unused:u32 }
@group(0) @binding(0) var<uniform> drag:Drag;
@group(0) @binding(1) var<storage,read> field:array<Cell>;
@group(0) @binding(2) var<storage,read> draw:array<u32>;
@group(0) @binding(3) var<storage,read_write> particles:array<vec4f>;

fn faceVelocity(q:vec3f,k:u32)->f32 {
  let start=vec3i(floor(q));
  let delta=fract(q);
  var v=0.;
  for(var n=0u;n<8u;n++){
    let bit=corner(n);
    let c=start+bit;
    if(inside(c)){v+=weight(bit,delta)*field[linearIndex(c)].velocity[k];}
  }
  return v;
}
@compute @workgroup_size(64)
fn couple(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=min(drag.capacity,draw[1])){return;}
  let row=id.x*drag.stride;
  let p=(particles[row].xyz-origin)/spacing;
  if(any(p<vec3f(0.)) || any(p>=vec3f(size))){return;}
  if(field[linearIndex(vec3i(p))].dye.w!=0.){return;}
  var v=vec3f(0.);
  for(var k=0u;k<3u;k++){v[k]=faceVelocity(p-vec3f(.5)-.5*vec3f(axes[k]),k);}
  let old=particles[row+1u];
  particles[row+1u]=vec4f(mix(old.xyz,v,drag.fraction),old.w);
}
`
  )
}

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

function reaction(plan: FluidPlan) {
  const settings = plan.combustion
  if (!settings) return ''
  const ignition = Math.fround(settings.ignitionTemperature)
  const activity = ignition ? `clamp((values.y-${scalar(ignition)})/${scalar(ignition)},0.,1.)` : '1.'
  const yields = vector([settings.smokeYield, settings.heatYield, settings.emissionYield])
  return `
  let consumed = values.w*ctl[0].w*${activity};
  values = vec4f(min(vec3f(65504.),values.xyz+consumed*${yields}),max(0.,values.w-consumed));
`
}

// Compute the curl of the original velocity during advection. Cell impulses
// are averaged at each open face before the pressure solve.
function confinement(plan: FluidPlan) {
  if (!plan.vorticityConfinement) return ''
  return `
@group(0) @binding(8) var<storage,read_write> curls:array<vec4f>;
const minSpacing=${scalar(Math.min(...plan.spacing))};
fn neighbourVelocity(c:vec3i, local:vec3f)->vec3f {
  if(openCell(c)){return centre(c);}
  return local;
}
fn derivative(c:vec3i,k:u32,local:vec3f)->vec3f {
  return (neighbourVelocity(c+axes[k],local)-neighbourVelocity(c-axes[k],local))*(.5/spacing[k]);
}
fn captureCurl(c:vec3i,i:u32,local:vec3f){
  let dx=derivative(c,0u,local);
  let dy=derivative(c,1u,local);
  let dz=derivative(c,2u,local);
  let omega=vec3f(dy.z-dz.y,dz.x-dx.z,dx.y-dy.x);
  curls[i]=vec4f(omega,length(omega));
}
fn magnitude(c:vec3i, local:f32)->f32 {
  if(openCell(c)){return curls[linearIndex(c)].w;}
  return local;
}
fn impulse(c:vec3i)->vec3f {
  let omega=curls[linearIndex(c)];
  var gradient=vec3f(0.);
  for(var k=0u;k<3u;k++){
    gradient[k]=(magnitude(c+axes[k],omega.w)-magnitude(c-axes[k],omega.w))*(.5*minSpacing/spacing[k]);
  }
  let scale=minSpacing*min(.5,${scalar(plan.vorticityConfinement)}*ctl[0].x);
  let factor=scale/max(length(gradient),.0001*max(1.,omega.w));
  return cross(gradient,omega.xyz)*factor;
}
@compute @workgroup_size(4,4,4)
fn confine(@builtin(global_invocation_id) id:vec3u){
  let c=vec3i(id);
  if(!inside(c)){return;}
  let i=linearIndex(c);
  let cell=src[i];
  if(solid[i]!=0u){dst[i]=cell;return;}
  let local=impulse(c);
  var flow=cell.velocity.xyz;
  for(var k=0u;k<3u;k++){
    let q=c+axes[k];
    if(openCell(q)){flow[k]+=.5*(local[k]+impulse(q)[k]);}
  }
  let limit=vec3f(${scalar(plan.maxVelocity)});
  dst[i]=Cell(vec4f(clamp(flow,-limit,limit),cell.velocity.w),cell.dye);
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
${confinement(plan)}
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
fn scalars(c:vec3i)->vec4f {
  let cell=src[linearIndex(c)];
  return vec4f(cell.dye.xyz,${plan.combustion ? 'cell.velocity.w' : '0.'});
}
fn transport(c:vec3i,v:vec3f)->vec4f {
  let d=backtrace(v);
  let local=scalars(c);
  var dye=vec4f(0.);
  for(var n=0u;n<8u;n++){
    let bit=corner(n);
    let q=tap(c,bit*vec3i(sign(d)));
    var value=local;
    if(q.x>=0){value=scalars(q);}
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
    ${plan.vorticityConfinement ? 'curls[i]=vec4f(0.);' : ''}
    dst[i]=Cell(vec4f(0.),vec4f(0.,0.,0.,1.));
    return;
  }
  let p=world(c);
  let v=centre(c);
  ${plan.vorticityConfinement ? 'captureCurl(c,i,v);' : ''}
  var dye=vec4f(0.);
  var force=ctl[1].xyz;
  for(var n=0u;n<u32(ctl[0].y);n++){
    let j=3u+n*3u;
    let sphere=ctl[j];
    dye+=strength(sphere,p)*ctl[j+2u];
    for(var k=0u;k<3u;k++){
      force[k]+=strength(sphere,p+.5*vec3f(axes[k])*spacing)*ctl[j+1u][k];
    }
  }
  var values=clamp(transport(c,v)*vec4f(ctl[2].yzw,ctl[1].w)+dye*ctl[0].x,vec4f(0.),vec4f(65504.));
  ${reaction(plan)}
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
  dst[i]=Cell(vec4f(flow,values.w),vec4f(values.xyz,0.));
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

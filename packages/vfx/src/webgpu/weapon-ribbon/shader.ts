import { ribbonPoints } from '../../execution/weapon-ribbons.ts'

/** One invocation owns a complete temporal history. The next two dispatches
 * assign contiguous segment ranges in timeline order, then fill those ranges.
 * Every quad belongs to one window, including a separate leading edge. */
export const weaponSource = `
const capacity=${ribbonPoints}u;
struct Request {
  grip:vec3f, elapsed:u32,
  tip:vec3f, width:f32,
  tint:vec3f, gain:f32,
  span:u32, slot:u32, flags:u32, pad:u32,
}
struct Input {
  count:u32, pad0:u32, pad1:u32, pad2:u32,
  items:array<Request>,
}
struct Pose {
  grip:vec3f, age:u32,
  tip:vec3f, u:f32,
}
struct Track {
  style:vec4f,
  info:vec4f, // width, count, first instance, leading edge
  poses:array<Pose,capacity>,
}
@group(0) @binding(0) var<storage,read> commands:Input;
@group(0) @binding(1) var<storage,read_write> tracks:array<Track>;
@group(0) @binding(2) var<storage,read_write> segments:array<vec2u>;
@group(0) @binding(3) var<storage,read_write> args:array<u32>;

@compute @workgroup_size(64)
fn sampleWeapon(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=commands.count){return;}
  let c=commands.items[id.x];
  let t=&tracks[c.slot];
  let live=(c.flags&2u)!=0u;
  var n=0u;
  if((c.flags&1u)==0u&&c.elapsed<c.span){
    let prior=u32((*t).info.y);
    for(var i=0u;i<prior;i++){
      let pose=(*t).poses[i];
      // Compare before adding, so even a very long pause cannot wrap age.
      if(pose.age>=c.span-c.elapsed){continue;}
      let age=pose.age+c.elapsed;
      if(live&&age==0u){continue;}
      let u=max(0.,1.-f32(age)/f32(c.span));
      (*t).poses[n]=Pose(pose.grip,age,pose.tip,u);
      n++;
    }
  }
  if(live){
    if(n==capacity){
      var next=1u;
      for(var i=2u;i<capacity-1u;i+=2u){
        (*t).poses[next]=(*t).poses[i];
        next++;
      }
      (*t).poses[next]=(*t).poses[capacity-1u];
      n=next+1u;
    }
    (*t).poses[n]=Pose(c.grip,0u,c.tip,1.);
    n++;
  }
  let edge=live&&any(c.grip!=c.tip);
  (*t).style=vec4f(c.tint,c.gain);
  (*t).info=vec4f(c.width,f32(n),0.,select(0.,1.,edge));
}

@compute @workgroup_size(1)
fn ranges(){
  var instances=0u;
  for(var i=0u;i<commands.count;i++){
    let c=commands.items[i];
    if((c.flags&4u)==0u){continue;}
    let info=tracks[c.slot].info;
    tracks[c.slot].info.z=f32(instances);
    instances+=u32(max(0.,info.y-1.)+info.w);
  }
  args[0]=6u;
  args[1]=instances;
  args[2]=0u;
  args[3]=0u;
  args[4]=0u;
}

@compute @workgroup_size(64)
fn scatter(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=commands.count){return;}
  let c=commands.items[id.x];
  if((c.flags&4u)==0u){return;}
  let info=tracks[c.slot].info;
  var dst=u32(info.z);
  for(var i=1u;i<u32(info.y);i++){
    segments[dst]=vec2u(c.slot,i-1u);
    dst++;
  }
  if(info.w>0.){segments[dst]=vec2u(c.slot,capacity);}
}`

/** Two separate geometries use the original silk program. The swept surface
 * follows the actual weapon endpoints. Only its leading edge faces the eye. */
export const weaponVertex = `
fn weaponVertex(grip:vec3f,tip:vec4f,width:f32,style:vec4f,edge:bool,end:f32,side:f32)->mat4x4f {
  let d=tip.xyz-grip;
  let axis=d*inverseSqrt(max(1e-20,dot(d,d)));
  let halfWidth=.5*width;
  var span=vec4f(0.);
  var u=tip.w;
  var alpha=.85*u;
  let near=mix(grip,tip.xyz,1.-(.15+.56*u)*min(1.,width/.08))-axis*halfWidth;
  var p=mix(near,tip.xyz+axis*halfWidth,side);
  if(edge){
    p=mix(grip,tip.xyz,end);
    u=mix(.01,.97,end);
    alpha=mix(.05,.8,end);
    span=vec4f(axis,(2.*side-1.)*halfWidth);
  }
  return mat4x4f(vec4f(p,u),span,vec4f(style.xyz,alpha*style.w),vec4f(0.));
}`

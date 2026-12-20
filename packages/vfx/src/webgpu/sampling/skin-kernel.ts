/** Each leaf stores twice the animated world area. Adjacent pairs are added
 * in a fixed order. Zero-area faces keep their original indices but cannot
 * be selected. The packed texture is sampled directly by the launch shader. */
export const skinKernel = `
struct Vertex { position:vec4f, bones:vec4u, weight:vec4f }
struct Transform {
  bind:mat4x4f, world:mat4x4f,
  vertices:u32, triangles:u32, leaves:u32, reversed:u32,
}
@group(0) @binding(0) var<storage,read> vertices:array<Vertex>;
@group(0) @binding(1) var<storage,read> indices:array<u32>;
@group(0) @binding(2) var<storage,read> palette:array<mat4x4f>;
@group(0) @binding(3) var<storage,read_write> deformed:array<vec4f>;
@group(0) @binding(4) var<storage,read_write> area:array<f32>;
@group(0) @binding(5) var outputMap:texture_storage_2d<rgba32float,write>;
@group(0) @binding(6) var<uniform> frame:Transform;
@group(0) @binding(7) var<uniform> level:vec4u;
fn writeTexel(i:u32,value:vec4f) {
  let width=textureDimensions(outputMap).x;
  textureStore(outputMap,vec2u(i%width,i/width),value);
}
@compute @workgroup_size(64)
fn deform(@builtin(global_invocation_id) id:vec3u) {
  if(id.x>=frame.vertices){return;}
  let v=vertices[id.x];
  let p=frame.bind*v.position;
  var blended=vec3f(0.);
  for(var i=0u;i<4u;i++){
    if(v.weight[i]>0.){blended+=(palette[v.bones[i]]*p).xyz*v.weight[i];}
  }
  deformed[id.x]=frame.world*vec4f(blended,1.);
}
@compute @workgroup_size(64)
fn faces(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x;
  if(i>=frame.leaves){return;}
  if(i>=frame.triangles){area[frame.leaves+i]=0.;return;}
  let a=deformed[indices[3u*i]];
  let b=deformed[indices[3u*i+1u+frame.reversed]];
  let c=deformed[indices[3u*i+2u-frame.reversed]];
  let size=length(cross(b.xyz-a.xyz,c.xyz-a.xyz));
  area[frame.leaves+i]=select(0.,size,size>0. && size<3.4028234e38);
  writeTexel(3u*i,a);
  writeTexel(3u*i+1u,b);
  writeTexel(3u*i+2u,c);
}
@compute @workgroup_size(64)
fn reduce(@builtin(global_invocation_id) id:vec3u) {
  let width=level.x;
  if(id.x>=width){return;}
  let node=width+id.x;
  area[node]=area[2u*node]+area[2u*node+1u];
}
@compute @workgroup_size(64)
fn pack(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x*4u;
  if(i>=2u*frame.leaves){return;}
  var v=vec4f(area[i],area[i+1u],0.,0.);
  if(i+2u<2u*frame.leaves){v.z=area[i+2u];v.w=area[i+3u];}
  writeTexel(3u*frame.triangles+id.x,v);
}`

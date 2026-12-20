import type { GpuParticleSpawn } from './types.ts'
import { number as f } from '../pool/ir.ts'

/** Reuse the core sampler's random streams. Tree leaves follow draw order,
 * including degenerate faces. An empty pose is a launch fault, never a NaN. */
export function skinShader({ surface: { triangles } }: GpuParticleSpawn) {
  const first = 2 ** Math.ceil(Math.log2(triangles))
  return `
@group(0) @binding(7) var skinAtlas:texture_2d<f32>;
struct SkinPoint { position:vec3f, normal:vec3f }
fn skinLoad(i:u32)->vec4f {
  let width=textureDimensions(skinAtlas,0).x;
  return textureLoad(skinAtlas,vec2u(i%width,i/width),0);
}
fn skinArea(i:u32)->f32 {return skinLoad(${3 * triangles}u+i/4u)[i%4u];}
fn skinUnit(seed:u32,i:u32)->f32 {return (f32(randomSeed(seed,i))+.5)*(1./4294967296.);}
fn skinPoint(seed:u32)->SkinPoint {
  let total=skinArea(1u);
  let empty=SkinPoint(vec3f(0.),vec3f(0.));
  if(!(total>0. && total<3.4028234e38)){return empty;}
  var node=1u;
  var draw=skinUnit(seed,0u)*total;
  while(node<${first}u){
    node*=2u;
    let left=skinArea(node);
    if(draw>=left&&skinArea(node+1u)>0.){
      node+=1u;
      draw-=left;
    }
  }
  let base=3u*(node-${first}u);
  let a=skinLoad(base).xyz;
  let ab=skinLoad(base+1u).xyz-a;
  let ac=skinLoad(base+2u).xyz-a;
  let n=cross(ab,ac);
  let size=length(n);
  if(!(size>0.)){return empty;}
  let r=sqrt(skinUnit(seed,1u));
  let s=skinUnit(seed,2u);
  return SkinPoint(a+ab*(r*(1.-s))+ac*(r*s),n/size);
}
fn skinAlignment(n:vec3f)->mat3x3f {
  // Preserve the tilt towards the negative Y pole, where 1+n.y can
  // otherwise collapse to zero in float32.
  var w0=1.+n.y;
  if(n.y<0.){w0=dot(n.xz,n.xz)/(1.-n.y);}
  let raw=vec4f(n.z,0.,-n.x,w0);
  var q=vec4f(0.,0.,1.,0.);
  if(dot(raw,raw)>1.e-16){q=normalize(raw);}
  let x=q.x; let z=q.z; let w=q.w;
  return mat3x3f(vec3f(1.-2.*z*z,2.*z*w,2.*x*z),
                 vec3f(-2.*z*w,1.-2.*(x*x+z*z),2.*x*w),
                 vec3f(2.*x*z,-2.*x*w,1.-2.*x*x));
}`
}

export function sampleSkin(spawn: GpuParticleSpawn | undefined, local: string) {
  if (!spawn)
    return `let start=floats(at+1u);
  let speed=floats(at+2u);`
  const turn = spawn.align === false ? '' : 'skinTurn*'
  return `let point=skinPoint(randomSeed(seed,${local}));
  ${turn ? 'let skinTurn=skinAlignment(point.normal);' : ''}
  let start=vec4f(point.position+point.normal*${f(spawn.offset ?? 0)},floats(at+1u).w);
  let speed=vec4f(${turn}floats(at+2u).xyz+point.normal*${f(spawn.normalSpeed ?? 0)},floats(at+2u).w);`
}

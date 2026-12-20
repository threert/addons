import type { EmitterProfile, Output } from '../../model.ts'
import { trailPoints } from '../../execution/trails.ts'
import { motionColumns } from '../../execution/pool-motion.ts'
import { predictionKernel } from '../pool/travel.ts'
import { number as literal, vector } from '../pool/ir.ts'
import { orientation, drawTransform, curveBody } from '../lifecycle/pose.ts'
import { projection } from '../lifecycle/sprite.ts'
import type { GpuParticleLayout } from '../pool/types.ts'

/** Fixed records are never shuffled between tracks. Only the tiny directory
 * changes order as heads expire. The stable compacted pool is sorted by
 * (batch,index), so every tracked live head precedes every unadmitted head. */
export function trailShader(
  profile: EmitterProfile,
  o: Output,
  layout: GpuParticleLayout,
  trails: number,
  visualHz?: number,
) {
  const s = o.shape
  if (s.kind !== 'trail') throw TypeError('Expected a trail output')
  const frozen = s.space === 'local' && profile.space === 'world'
  const stride = layout.stride / 16
  // Free motion can present its partially completed interval. All other
  // histories sample the committed state, including sweeps and contacts.
  const predict = visualHz
    ? `
${predictionKernel(profile, visualHz)}
fn trailTiming(base:u32)->vec3f {
  let flags=bitcast<u32>(rows[base+4u].w);
  return visualTime(rows[base].w,rows[base+1u].w,flags,history.clock.w);
}
fn alive(row:u32)->bool {
  let base=row*stride;
  return trailTiming(base).x<rows[base+1u].w;
}`
    : ''
  const tip = visualHz
    ? `
  let committed=rows[base];
  let timing=trailTiming(base);
  let velocity=rows[base+1u].xyz;
  let nextVelocity=${
    motionColumns(profile) === 3
      ? `visualVelocity(velocity,committed.w,life,timing,
    rows[a-3u],rows[a-1u],rows[a-2u].xyz,rows[a],rows[a+1u],rows[a+2u])`
      : 'velocity+rows[a+6u].xyz*timing.z'
  };
  let pos=vec4f(committed.xyz+timing.y*nextVelocity,timing.x);`
    : 'let pos=rows[base];'
  const size = Array.isArray(o.size) ? o.size : o.size?.x
  const factor = Array.isArray(o.scale) ? o.scale[0] : (o.scale ?? 1)
  const g = o.gain
  const gain = Array.isArray(g)
    ? 'gainCurve(phase)'
    : typeof g === 'object'
      ? `rows[base+${layout.attributes[g.attribute].offset / 16}u].x*${literal(g.scale)}+${literal(g.base)}`
      : literal(g ?? 1)
  return `
const capacity=${trails}u;
const stride=${stride}u;
const points=${trailPoints}u;
const absent=0xffffffffu;

struct Point {
  pos:vec4f,    // anchor coordinates and emission time
  color:vec4f,
  width:f32,
  phase:f32,
  u:f32,
  sequence:u32,
}
struct Track {
  key:vec2u,
  row:u32,
  serial:u32,
  count:f32,
  fade:f32,
  span:f32,
  death:f32,
  anchor:vec4f, // translation and width scale
  axes:array<vec4f,3>,
  path:array<Point,points>,
}
struct History {
  clock:vec4f,   // time, grant, width scale, sub-tick phase in millionths
  origin:vec4f,
  basis:array<vec4f,3>,
  inverseBasis:array<vec4f,3>,
  tracks:array<Track>,
}
struct Directory {
  count:u32,
  used:u32,
  freeCount:u32,
  reductions:atomic<u32>,
  retained:u32,
  samples:u32,
  clipped:u32,
  displayed:u32,
  list:array<u32,capacity>,
  free:array<u32,capacity>,
}
@group(0) @binding(0) var<storage,read> rows:array<vec4f>;
@group(0) @binding(1) var<storage,read> commands:array<u32>;
@group(0) @binding(2) var<storage,read_write> history:History;
@group(0) @binding(3) var<storage,read_write> directory:Directory;
@group(0) @binding(4) var<storage,read_write> order:array<u32>;
@group(0) @binding(5) var<storage,read_write> args:array<u32>;

${predict}
fn identity(row:u32)->vec2u{return bitcast<vec2u>(rows[row*stride+4u].xy);}
fn find(key:vec2u)->u32 {
  var lo=0u;
  var hi=commands[1];
  while(lo<hi){
    let mid=(lo+hi)>>1u;
    let v=identity(mid);
    if(all(v==key)){return ${visualHz ? 'select(absent,mid,alive(mid))' : 'mid'};}
    if(v.x<key.x||(v.x==key.x&&v.y<key.y)){lo=mid+1u;}
    else{hi=mid;}
  }
  return absent;
}

// Expiry is evaluated even when the pool has no live heads. The sample time
// comes from the same clock as the displayed head.
@compute @workgroup_size(64)
fn expire(@builtin(global_invocation_id) gid:vec3u){
  if(gid.x>=directory.count){return;}
  let h=&history.tracks[directory.list[gid.x]];
  let row=find((*h).key);
  (*h).row=row;
  let now=history.clock.x;
  if(row==absent){
    (*h).death=min((*h).death,now);
    ${s.dieWithParticles ? '(*h).count=0.; return;' : ''}
  }
  var n=u32((*h).count);
  var drop=0u;
  while(drop<n&&(*h).path[drop].pos.w<=now-(*h).span){drop++;}
  if(drop>0u){
    n-=drop;
    for(var i=0u;i<n;i++){(*h).path[i]=(*h).path[i+drop];}
    (*h).count=f32(n);
  }
}

// Compact only the slot numbers, then admit the oldest remaining births.
// No append atomics or dispatch-order dependence in the displayed prefix.
@compute @workgroup_size(1)
fn admit(){
  var n=0u;
  var first=0u;
  var free=directory.freeCount;
  var used=directory.used;
  for(var i=0u;i<directory.count;i++){
    let slot=directory.list[i];
    let h=&history.tracks[slot];
    if((*h).row==absent&&(*h).count==0.){
      directory.free[free]=slot;
      free++;
    }else{
      directory.list[n]=slot;
      n++;
      if((*h).row!=absent){first=(*h).row+1u;}
    }
  }
  while(n<capacity&&first<commands[1]){
    ${visualHz ? 'if(!alive(first)){first++;continue;}' : ''}
    var slot=used;
    if(free>0u){free--;slot=directory.free[free];}else{used++;}
    let h=&history.tracks[slot];
    (*h).key=identity(first);
    (*h).row=first;
    (*h).count=0.;
    directory.list[n]=slot;
    n++;
    first++;
  }
  directory.count=n;
  directory.freeCount=free;
  directory.used=used;
  directory.clipped=commands[1]-first;
}

${orientation(profile)}
${drawTransform(o)}
${frozen ? projection : ''}
${size ? `fn widthCurve(t:f32)->f32 {${curveBody(size)}}` : ''}
${o.opacity ? `fn opacityCurve(t:f32)->f32 {${curveBody(o.opacity)}}` : ''}
${Array.isArray(g) ? `fn gainCurve(t:f32)->f32 {${curveBody(g)}}` : ''}

fn sampleHead(slot:u32,row:u32,now:f32){
  let h=&history.tracks[slot];
  let base=row*stride;
  let a=base+stride-7u;
  let life=rows[base+1u].w;
  ${tip}
  let shift=rows[base+5u];
  let tint=rows[base+6u];
  let birthColor=rows[a+4u];
  let phase=${profile.motion.sweep ? 'rows[a-1u].x' : 'clamp(pos.w/life,0.,1.)'};
  let basis=drawBasis(rows[a],rows[a+1u],rows[a+2u],rows[a+3u],rows[a+5u],pos.w);
  let local=drawLocal(phase);
  let center=pos.xyz+shift.xyz+basis*(local[3].xyz*shift.w);
  ${
    frozen
      ? `
  // World births may have different frozen socket transforms. Recover the
  // launch basis before emitter rotation. Any common origin on the path is
  // equivalent for local distances, so the first sample anchors the strip.
  if((*h).count==0.){
    let launch=mat3x3f(rows[a].xyz,rows[a+1u].xyz,-rows[a+2u].xyz);
    let source=launch*transpose(drawRotation(normalize(vec4f(${profile.motion.rotation.map(literal).join(',')}))));
    (*h).anchor=vec4f(center,length(source[0]));
    (*h).axes=array<vec4f,3>(vec4f(source[0],0.),vec4f(source[1],0.),vec4f(-source[2],0.));
  }
  let frame=mat3x3f((*h).axes[0].xyz,(*h).axes[1].xyz,(*h).axes[2].xyz);
  let point=drawProjection(frame,center-(*h).anchor.xyz);`
      : `
  let inverse=mat3x3f(history.inverseBasis[0].xyz,history.inverseBasis[1].xyz,history.inverseBasis[2].xyz);
  let point=inverse*(center-history.origin.xyz);`
  }
  let scale=(*h).anchor.w;
  let gain=max(0.,${gain});
  let rgb=${vector(o.tint ?? [1, 1, 1])}*gain${s.inheritParticleColor ? '*birthColor.xyz*tint.xyz*tint.w' : ''};
  let alpha=${s.inheritParticleColor ? 'birthColor.w' : '1.'}${o.opacity ? '*clamp(opacityCurve(phase),0.,1.)' : ''};
  let width=${s.sizeAffectsWidth ? `length(basis*local[0].xyz)*rows[a].w*shift.w*${literal(factor)}${size ? '*max(0.,widthCurve(phase))' : ''}/select(1.,scale,scale>0.)` : '1.'};
  var n=u32((*h).count);
  var append=n==0u;
  if(n>0u&&(*h).path[n-1u].pos.w<now){
    append=n<2u;
    if(!append){
      let d=(*h).path[n-1u].pos.xyz-(*h).path[n-2u].pos.xyz;
      append=dot(d,d)>=${literal(Math.max(1e-16, s.minVertexDistance ** 2))};
    }
  }
  if(append){
    if(n==points){
      var j=1u;
      for(var i=2u;i<points-1u;i+=2u){
        (*h).path[j]=(*h).path[i];
        j++;
      }
      (*h).path[j]=(*h).path[points-1u];
      n=j+1u;
      atomicAdd(&directory.reductions,1u);
    }
    (*h).serial++;
    n++;
  }
  (*h).path[n-1u]=Point(vec4f(point,now),vec4f(rgb,alpha),width,phase,0.,(*h).serial);
  (*h).count=f32(n);
  (*h).span=life*${literal(s.lifetime)};
  (*h).death=now+max(0.,life-pos.w);
}

@compute @workgroup_size(64)
fn sampleTracks(@builtin(global_invocation_id) gid:vec3u){
  if(gid.x>=directory.count){return;}
  let slot=directory.list[gid.x];
  let h=&history.tracks[slot];
  let now=history.clock.x;
  ${
    frozen
      ? ''
      : `(*h).anchor=vec4f(history.origin.xyz,history.clock.z);
  (*h).axes=history.basis;`
  }
  if((*h).row!=absent){sampleHead(slot,(*h).row,now);}
  (*h).fade=clamp(1.-(now-(*h).death)/(*h).span,0.,1.);
  let n=u32((*h).count);
  var arc=0.;
  (*h).path[n-1u].u=0.;
  for(var i=n-1u;i>0u;i--){
    arc+=distance((*h).path[i].pos.xyz,(*h).path[i-1u].pos.xyz);
    (*h).path[i-1u].u=arc;
  }
  let normalizeArc=select(0.,1./max(arc,1e-7),arc>=1e-7);
  for(var i=0u;i<n;i++){(*h).path[i].u*=normalizeArc;}
}

// Shorter strips repeat their last pair. Thus padded triangles degenerate
// without ever crossing into a sibling strip, even on a fully indirect draw.
@compute @workgroup_size(1)
fn display(){
  var n=0u;
  var longest=1u;
  var retained=0u;
  var samples=0u;
  let limit=u32(history.clock.y);
  for(var i=0u;i<directory.count;i++){
    let slot=directory.list[i];
    let h=&history.tracks[slot];
    let count=u32((*h).count);
    retained+=u32((*h).row==absent);
    samples+=count;
    if(i<limit&&count>=2u&&(*h).path[0].u>0.){
      order[n]=slot;
      n++;
      longest=max(longest,count);
    }
  }
  directory.retained=retained;
  directory.samples=samples;
  directory.displayed=n;
  args[0]=6u*(longest-1u);
  args[1]=n;
  args[2]=0u;
  args[3]=0u;
  args[4]=0u;
}`
}

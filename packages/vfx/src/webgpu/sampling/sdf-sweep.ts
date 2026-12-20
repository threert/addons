import { vector } from '../pool/ir.ts'
import type { GpuParticleSdf } from './types.ts'

/** A trilinear field restricted to one line is cubic. Split at the extrema
 * so a thin negative interval is found even when both segment ends are
 * positive. Only descending zero crossings count as contacts. */
export function sdfShader({ surface: { origin, spacing } }: GpuParticleSdf) {
  return `
@group(0) @binding(6) var distanceMap:texture_3d<f32>;
const sdfOrigin=${vector(origin)};
const sdfSpacing=${vector(spacing)};
const sdfEps=0.000001;
struct SdfCell { low:vec4f, high:vec4f }
fn sdfCorners(i:vec3i)->vec4f {
  return vec4f(textureLoad(distanceMap,i,0).x,
    textureLoad(distanceMap,i+vec3i(1,0,0),0).x,
    textureLoad(distanceMap,i+vec3i(0,1,0),0).x,
    textureLoad(distanceMap,i+vec3i(1,1,0),0).x);
}
fn sdfValue(c:SdfCell,p:vec3f)->f32 {
  let plane=mix(c.low,c.high,p.z);
  let pair=mix(plane.xz,plane.yw,p.x);
  return mix(pair.x,pair.y,p.y);
}
fn sdfGradient(c:SdfCell,p:vec3f)->vec3f {
  let plane=mix(c.low,c.high,p.z);
  let d=c.high-c.low;
  return vec3f(mix(plane.y-plane.x,plane.w-plane.z,p.y),
               mix(plane.z-plane.x,plane.w-plane.y,p.x),
               mix(mix(d.x,d.y,p.x),mix(d.z,d.w,p.x),p.y));
}
fn sdfEntrance(c:SdfCell,p:vec3f,q:vec3f)->f32 {
  let start=sdfValue(c,p);
  let end=sdfValue(c,q);
  let changed=select(vec3u(0),vec3u(1),p!=q);
  if(changed.x+changed.y+changed.z<=1u){
    if(start<=end || start< -sdfEps || end>sdfEps){return 2.;}
    if(abs(start)<=sdfEps){return 0.;}
    if(abs(end)<=sdfEps){return 1.;}
    return start/(start-end);
  }
  let u=dot(sdfGradient(c,p),q-p);
  let v=dot(sdfGradient(c,q),q-p);
  if(abs(start)<=sdfEps && u<0.){return 0.;}
  let a=3.*(u+v-2.*(end-start));
  let b=2.*(3.*(end-start)-2.*u-v);
  var cuts=vec3f(1.);
  if(abs(a)<=1.e-7){
    if(b!=0.){cuts.x=clamp(-u/b,0.,1.);}
  }else{
    let disc=b*b-4.*a*u;
    if(disc>0.){
      let h=-.5*(b+select(-1.,1.,b>=0.)*sqrt(disc));
      let s=clamp(h/a,0.,1.);
      let t=clamp(u/h,0.,1.);
      cuts.x=min(s,t);
      cuts.y=max(s,t);
    }
  }
  var previous=0.;
  var above=start;
  for(var i=0u;i<3u;i++){
    let stop=cuts[i];
    let below=sdfValue(c,mix(p,q,stop));
    if(above>sdfEps && below< -sdfEps){
      var lo=previous;
      var hi=stop;
      for(var j=0u;j<22u;j++){
        let m=(lo+hi)*.5;
        if(sdfValue(c,mix(p,q,m))>0.){lo=m;}else{hi=m;}
      }
      return (lo+hi)*.5;
    }
    if(stop==1.){break;}
    previous=stop;
    above=below;
  }
  if(abs(end)<=sdfEps && v<0.){return 1.;}
  return 2.;
}

struct SdfImpact { normal:vec3f, fraction:f32, point:vec3f }
fn sdfSweep(p0:vec3f,p1:vec3f)->SdfImpact {
  let miss=SdfImpact(vec3f(0.),2.,p1);
  let upper=vec3i(textureDimensions(distanceMap,0))-vec3i(1);
  let bound=vec3f(upper);
  let source=(p0-sdfOrigin)/sdfSpacing;
  let dest=(p1-sdfOrigin)/sdfSpacing;
  let ray=dest-source;
  let peak=abs(ray);
  let travel=max(max(peak.x,peak.y),peak.z);
  if(!(travel>0.)){return miss;}
  let d=ray/travel;
  // Clip the dominant slab first to avoid subtracting two very large
  // distances to get the width of a thin crossed volume.
  let lead=select(select(2u,1u,peak.y==travel),0u,peak.x==travel);
  let front=clamp(source[lead],0.,bound[lead]);
  let back=clamp(dest[lead],0.,bound[lead]);
  if(front==back && source[lead]!=front && dest[lead]!=back){return miss;}
  let offset=abs(front-source[lead]);
  let span=abs(back-front);
  var start=fma(d,vec3f(offset),source);
  if(abs(dest[lead]-front)<offset){start=fma(-d,vec3f(abs(dest[lead]-front)),dest);}
  start[lead]=front;
  var enter=0.;
  var leave=span;
  for(var axis=0u;axis<3u;axis++){
    if(axis==lead){continue;}
    if(d[axis]==0.){
      if(start[axis]<0. || start[axis]>bound[axis]){return miss;}
    }else{
      let a=-start[axis]/d[axis];
      let b=(bound[axis]-start[axis])/d[axis];
      enter=max(enter,min(a,b));
      leave=min(leave,max(a,b));
    }
  }
  if(enter>leave){return miss;}
  // Rebase on entry into the grid. Subsequent traversal distances are
  // measured in cells, independent of how distant the segment origin was.
  let first=clamp(fma(d,vec3f(enter),start),vec3f(0.),bound);
  var cell=clamp(vec3i(select(floor(first),ceil(first)-vec3f(1.),d<vec3f(0.))),vec3i(0),upper-vec3i(1));
  let step=vec3i(sign(d));
  let end=leave-enter;
  var begin=0.;
  for(var visited=0;visited<=upper.x+upper.y+upper.z;visited++){
    if(any(cell<vec3i(0))||any(cell>=upper)){break;}
    let boundary=vec3f(cell)+select(vec3f(0.),vec3f(1.),d>vec3f(0.));
    var edges=vec3f(end+1.);
    for(var axis=0u;axis<3u;axis++){
      if(d[axis]!=0.){edges[axis]=(boundary[axis]-first[axis])/d[axis];}
    }
    let finish=max(begin,min(end,min(min(edges.x,edges.y),edges.z)));
    let lo=sdfCorners(cell);
    let hi=sdfCorners(cell+vec3i(0,0,1));
    let m=min(lo,hi);
    let n=max(lo,hi);
    let low=min(min(m.x,m.y),min(m.z,m.w));
    let high=max(max(n.x,n.y),max(n.z,n.w));
    let scale=max(-low,high);
    if(scale>0. && low<=sdfEps*scale && high>= -sdfEps*scale){
      let field=SdfCell(lo/scale,hi/scale);
      let p=clamp(first+d*begin-vec3f(cell),vec3f(0.),vec3f(1.));
      let q=clamp(first+d*finish-vec3f(cell),vec3f(0.),vec3f(1.));
      var local=2.;
      if(finish>begin){local=sdfEntrance(field,p,q);}
      else if(begin==end && abs(sdfValue(field,p))<=sdfEps && dot(sdfGradient(field,p),d)<0.){local=0.;}
      if(local<=1.){
        let voxel=mix(p,q,local);
        let g=sdfGradient(field,voxel)/sdfSpacing;
        let strength=max(max(abs(g.x),abs(g.y)),abs(g.z));
        if(strength>0.){
          let fraction=clamp((offset+enter+mix(begin,finish,local))/travel,0.,1.);
          let point=sdfOrigin+sdfSpacing*(vec3f(cell)+voxel);
          return SdfImpact(normalize(g/strength),fraction,point);
        }
      }
    }
    if(finish>=end){break;}
    cell+=select(vec3i(0),step,edges<=vec3f(finish));
    begin=finish;
  }
  return miss;
}`
}

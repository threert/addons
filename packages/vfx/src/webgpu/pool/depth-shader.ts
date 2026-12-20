/** A substep is a segment in world space. Clip its projection against the
 * pixel-centre rectangle, traverse the crossed texel cells, and intersect
 * each pair of world-space triangles. This catches lateral motion across
 * thin receivers and avoids treating all space behind a wall as solid. */
export const depthShader = `
@group(1) @binding(0) var sceneDepth:texture_depth_2d;
const MISS=vec4f(0.,0.,0.,2.);

fn depthClip(interval:vec2f,a:f32,b:f32)->vec2f {
  if(a<0. && b<0.){return vec2f(1.,0.);}
  if(a<0.){return vec2f(max(interval.x,a/(a-b)),interval.y);}
  if(b<0.){return vec2f(interval.x,min(interval.y,a/(a-b)));}
  return interval;
}

fn depthPoint(pixel:vec2i,size:vec2f,world:mat4x4f)->vec4f {
  let d=textureLoad(sceneDepth,pixel,0);
  if(d==floats(12u).x){return vec4f(0.);}
  let xy=((vec2f(pixel)+.5)/size-.5)*vec2f(2.,-2.);
  let p=world*vec4f(xy,d,1.);
  if(p.w<=0.){return vec4f(0.);}
  let result=vec4f(p.xyz/p.w,1.);
  return select(vec4f(0.),result,finite4(result));
}
fn depthEdge(a:vec4f,b:vec4f)->f32 {
  if(a.w*b.w==0.){return 3.402823e38;}
  return distance(a.xyz,b.xyz);
}
fn depthTriangle(a:vec4f,b:vec4f,c:vec4f,x:vec3f,delta:vec3f,zAxis:vec4f,prior:vec3f)->vec4f {
  if(a.w*b.w*c.w==0.){return MISS;}
  let limit=floats(12u).y;
  if(limit>0. && max(max(depthEdge(a,b),depthEdge(a,c)),depthEdge(b,c))>limit){return MISS;}
  let ab=b.xyz-a.xyz;
  let ac=c.xyz-a.xyz;
  let area=cross(ab,ac);
  let size=length(area);
  if(size<=0.){return MISS;}
  // d(world)/d(clip-z) points away from the eye unless depth is reversed.
  let ray=(zAxis.xyz-a.xyz*zAxis.w)*floats(12u).z;
  let normal=area/size;
  let front=select(normal,-normal,dot(normal,ray)>0.);
  let bias=2.e-6*max(1.,length(a.xyz));
  // The host DepthSurface is two-sided. Preserve the last contact side at
  // an exact endpoint so a rebound cannot collide again on departure.
  let side=dot(front,x-a.xyz);
  let behind=side < -bias || (abs(side)<=bias && dot(front,prior)<0.);
  let n=select(front,-front,behind);
  let distanceIn=-dot(n,delta);
  let originDistance=dot(n,x-a.xyz);
  if(distanceIn<=1.e-6*length(delta) || originDistance < -bias || originDistance>distanceIn+bias){return MISS;}
  let t=clamp(originDistance/distanceIn,0.,1.);
  let r=x+delta*t-a.xyz;
  let u=dot(cross(r,ac),normal)/size;
  let v=dot(cross(ab,r),normal)/size;
  if(u < -1.e-4 || v < -1.e-4 || u+v>1.0001){return MISS;}
  return vec4f(n,t);
}
fn depthSweep(x:vec3f,y:vec3f,prior:vec3f)->vec4f {
  let delta=y-x;
  if(all(delta==vec3f(0.))){return MISS;}
  let clip=mat4x4f(floats(4u),floats(5u),floats(6u),floats(7u));
  let world=mat4x4f(floats(8u),floats(9u),floats(10u),floats(11u));
  let a=clip*vec4f(x,1.);
  let b=clip*vec4f(y,1.);
  if(!finite4(a)||!finite4(b)){return MISS;}
  let dims=textureDimensions(sceneDepth);
  let size=vec2f(dims);
  let extent=vec2f(1.)-1./size;
  var span=depthClip(vec2f(0.,1.),a.z,b.z);
  span=depthClip(span,a.w-a.z,b.w-b.z);
  span=depthClip(span,a.w*extent.x+a.x,b.w*extent.x+b.x);
  span=depthClip(span,a.w*extent.x-a.x,b.w*extent.x-b.x);
  span=depthClip(span,a.w*extent.y+a.y,b.w*extent.y+b.y);
  span=depthClip(span,a.w*extent.y-a.y,b.w*extent.y-b.y);
  if(span.x>span.y){return MISS;}
  let ca=mix(a,b,span.x);
  let cb=mix(a,b,span.y);
  if(ca.w<=0. || cb.w<=0.){return MISS;}
  let p=(vec2f(.5)+ca.xy/ca.w*vec2f(.5,-.5))*size-.5;
  let q=(vec2f(.5)+cb.xy/cb.w*vec2f(.5,-.5))*size-.5;
  let hi=vec2i(dims)-2;
  var cell=clamp(vec2i(floor(p)),vec2i(0),hi);
  let last=clamp(vec2i(floor(q)),vec2i(0),hi);
  let step=sign(last-cell);
  let offset=vec2f(cell+max(step,vec2i(0)))-p;
  let diff=select(q-p,vec2f(1.),step==vec2i(0));
  let stride=abs(1./diff);
  var edge=select(offset/diff,vec2f(2.),step==vec2i(0));
  for(var i=0u;i<dims.x+dims.y;i++){
    let tl=depthPoint(cell,size,world);
    let tr=depthPoint(cell+vec2i(1,0),size,world);
    let bl=depthPoint(cell+vec2i(0,1),size,world);
    let br=depthPoint(cell+vec2i(1,1),size,world);
    var one:vec4f;
    var two:vec4f;
    if(depthEdge(tl,br)<depthEdge(tr,bl)){
      one=depthTriangle(tl,tr,br,x,delta,world[2],prior);
      two=depthTriangle(tl,br,bl,x,delta,world[2],prior);
    }else{
      one=depthTriangle(tl,tr,bl,x,delta,world[2],prior);
      two=depthTriangle(tr,br,bl,x,delta,world[2],prior);
    }
    let hit=select(one,two,two.w<one.w);
    if(hit.w<=1.){return hit;}
    if(all(cell==last)){break;}
    if(cell.y==last.y || (cell.x!=last.x && edge.x<=edge.y)){
      cell.x+=step.x;
      edge.x+=stride.x;
    }else{
      cell.y+=step.y;
      edge.y+=stride.y;
    }
  }
  return MISS;
}`

/** The GPU consumes the same adaptive knots as the CPU cubic sampler.
 * Distances are stored in units of the longest control edge. */
const integration = `
fn pathDerivative(a:vec3f,b:vec3f,c:vec3f,t:f32)->vec3f {
  return mix(mix(a,b,t),mix(b,c,t),t);
}
fn pathSpeed(a:vec3f,b:vec3f,c:vec3f,t:f32)->f32 {
  return 3.*length(pathDerivative(a,b,c,t));
}
fn pathIntegral(a:vec3f,b:vec3f,c:vec3f,lo:f32,hi:f32)->f32 {
  let middle=.5*(hi+lo);
  let radius=.5*(hi-lo);
  let x=.53846931*radius;
  let y=.90617985*radius;
  return radius*(.56888889*pathSpeed(a,b,c,middle)+
    .47862867*(pathSpeed(a,b,c,middle-x)+pathSpeed(a,b,c,middle+x))+
    .23692689*(pathSpeed(a,b,c,middle-y)+pathSpeed(a,b,c,middle+y)));
}
fn pathSolve(a:vec3f,b:vec3f,c:vec3f,left:vec2f,right:vec2f,s:f32)->f32 {
  if(s<=left.y){return left.x;}
  if(s>=right.y){return right.x;}
  var lo=left.x;
  var hi=right.x;
  let d=s-left.y;
  var f=d/(right.y-left.y);
  if(lo==0. && dot(a,a)==0.){
    f=select(pow(f,1./3.),sqrt(f),dot(b,b)>0.);
  }
  var t=mix(lo,hi,f);
  for(var i=0u;i<8u;i++){
    let err=pathIntegral(a,b,c,left.x,t)-d;
    if(abs(err)<1e-7*d){break;}
    if(err>0.){hi=t;}else{lo=t;}
    let next=t-err/max(1.e-14,pathSpeed(a,b,c,t));
    if(next==t){break;}
    t=select(.5*(lo+hi),next,next>lo && next<hi);
  }
  return t;
}`

export function cubic(arc: boolean, offset: boolean) {
  const speed = arc ? 'range/(3.*max(magnitude,1.e-12))' : '1.'
  return (
    integration +
    `
fn pathCubic(u:f32,localPoint:vec3f)->PathSample {
  let start=floats(PATH_BASE);
  let stop=floats(PATH_BASE+1u);
  let first=floats(PATH_BASE+2u);
  if(first.w==0.){return pathLine(u);}
  let middle=floats(PATH_BASE+3u);
  let end=floats(PATH_BASE+4u);
  let a=first.xyz;
  let b=middle.xyz;
  let c=end.xyz;
  let size=middle.w;
  let range=end.w;
  let request=${arc ? 'u*range' : 'u'};
  let knots=PATH_BASE+5u;
  var lo=0u;
  var hi=u32(first.w)-1u;
  if(u==1.){lo=hi;}
  while(lo+1u<hi){
    let m=(lo+hi)>>1u;
    if(floats(knots+2u*m${arc ? '+1u' : ''}).w<=request){lo=m;}else{hi=m;}
  }
  let tx=floats(knots+2u*lo);
  let ty=floats(knots+2u*lo+1u);
  let left=vec2f(tx.w,ty.w);
  let right=vec2f(floats(knots+2u*hi).w,floats(knots+2u*hi+1u).w);
  let t=${arc ? 'pathSolve(a,b,c,left,right,request)' : 'u'};
  let point=start.xyz+size*t*(a*(3.-3.*t+t*t)+b*(3.*t-2.*t*t)+c*(t*t));
  let d=pathDerivative(a,b,c,t);
  let magnitude=length(d);
  let tangent=select(tx.xyz,d/max(magnitude,1.e-12),t!=tx.w && magnitude>1.e-12);
  let denom=1.+dot(tx.xyz,tangent);
  let k=select(0.,dot(ty.xyz,tangent)/max(1.e-8,denom),denom>1.e-8);
  let guide=ty.xyz-k*(tx.xyz+tangent);
  let side=normalize(cross(tangent,guide));
  let normal=normalize(cross(side,tangent));
  let axes=mat3x3f(tangent,normal,side);
  var velocity=${arc ? 'start.w*tangent' : '3.*size*d'};
  ${
    offset
      ? `
  // Differentiate the shortest-rotation transport, including the offset
  // point. Subtracting adjacent world positions loses precision on device.
  if(magnitude>1.e-12 && denom>1.e-8){
    let acceleration=2.*mix(b-a,c-b,t);
    let tangentRate=(acceleration-tangent*dot(tangent,acceleration))/magnitude;
    let dk=(dot(ty.xyz,tangentRate)-k*dot(tx.xyz,tangentRate))/denom;
    let normalRate=-dk*(tx.xyz+tangent)-k*tangentRate;
    let sideRate=cross(tangentRate,normal)+cross(tangent,normalRate);
    velocity+=mat3x3f(tangentRate,normalRate,sideRate)*localPoint*(${speed});
  }`
      : ''
  }
  let location=select(point,stop.xyz,t==1.)+axes*PATH_OFFSET;
  return PathSample(location,axes,velocity);
}`
  )
}

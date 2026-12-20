export const randomKernel = `
fn launchBits(seed:u32,channel:u32)->u32 {
  var x=seed+0x9e3779b9u*channel;
  x=(x^(x>>16u))*0x7feb352du;
  x=(x^(x>>15u))*0x846ca68bu;
  return x^(x>>16u);
}
fn launchRandom(seed:u32,channel:u32)->f32 {
  return f32(launchBits(seed,channel))*(1./4294967296.);
}`

/** Camera roll and mesh orientation share this short-range sine/cosine pair.
 * Native trigonometry can differ by ~7e-5 on WebGPU adapters. Reduce to
 * [-pi/4,pi/4] and evaluate both components using the same argument. */
export const pairKernel = `
fn residentPair(angle:f32)->vec2f {
  if(abs(angle)>512.){return vec2f(cos(angle),sin(angle));}
  let q=round(angle*.6366197723675813);
  let x=(angle-q*1.57080078125)+q*.000004454455103380769;
  let a=x*x;
  let s=x+x*a*(-.166666666666667+a*(.008333333333333+a*(-.000198412698413+a*.000002755731922)));
  let c=1.+a*(-.5+a*(.041666666666667+a*(-.001388888888889+a*(.000024801587302-a*.000000275573192))));
  let turn=i32(q)&3;
  let pair=select(vec2f(c,s),vec2f(-s,c),(turn&1)!=0);
  return select(pair,-pair,turn>1);
}`

/** Position and analytic derivative use a shared microsecond cycle clock. */
export const sweepKernel = `
fn sweepPose(start:vec3f,launch:vec3f,seeds:vec4f,ageUs:u32,
             settings:vec4f,flags:vec2f)->mat4x4f{
  let ticks=max(1u,u32(seeds.z));
  let elapsed=ageUs+u32(seeds.w);
  let period=f32(ticks)*1.e-6;
  let local=select(min(ticks,elapsed),elapsed%ticks,flags.x>0.);
  // Keep the held endpoint exact even on devices with approximate f32 division.
  let u=select(min(.99999994,f32(local)/f32(ticks)),1.,local==ticks);
  let t=u*period;
  let rate=1./period;
  var p=start;
  var v=launch;
  if(settings.x<.5){
    let radians=settings.y;
    let theta=radians*u;
    let pair=residentPair(theta);
    let co=pair.x;
    let si=pair.y;
    let r=vec2f(co*p.x-si*p.y,si*p.x+co*p.y);
    let k=1.+settings.z*u;
    let z=settings.w*(.6+.4*seeds.x);
    p=vec3f(r*k,p.z+z*u)+v*t;
    v+=vec3f(settings.z*r+vec2f(-r.y,r.x)*radians*k,z)*rate;
  }else if(settings.x<1.5){
    let radians=settings.y*(.6+.8*seeds.x);
    let theta=radians*u*u;
    let pair=residentPair(theta);
    let co=pair.x;
    let si=pair.y;
    let power=settings.z;
    let k=pow(1.-u,power);
    let dk=-power*pow(max(1.-u,1.e-20),power-1.)*rate;
    let omega=2.*radians*u*rate;
    let a=p+v*t;
    let radial=vec3f(co*a.x+si*a.z,a.y,co*a.z-si*a.x);
    let speed=vec3f(co*v.x+si*v.z,v.y,co*v.z-si*v.x);
    p=radial*k;
    v=speed*k+radial*dk+omega*vec3f(p.z,0.,-p.x);
  }else if(settings.x<2.5){
    let x=settings.z*t;
    let decay=exp(-x);
    // Stable zero-drag limit of (1-exp(-x))/x near the origin.
    var travel=t*(1.+x*(-.5+x*(1./6.-x/24.)));
    if(x>.01){travel=(1.-decay)/settings.z;}
    p+=v*travel;
    v*=decay;
  }else{
    p=start*(.25+.75*u)+launch*t;
    v=launch+.75*start*rate;
  }
  if(flags.y>0.){
    var omega=vec3f(3.1,2.3,2.7)+4.*seeds.xyx;
    var shift=vec3f(40.*seeds.y,40.*seeds.x,20.*(seeds.x+seeds.y));
    if(settings.x>2.5){
      let xy=floor(seeds.xy*4096.)/4096.;
      let zw=fract(seeds.xy*4096.);
      omega=vec3f(3.1,2.3,2.7)+4.*vec3f(xy.x,zw.x,xy.y);
      shift=40.*vec3f(xy.y,zw.y,xy.x);
    }
    let angle=omega*t+shift;
    p+=flags.y*u*sin(angle);
    v+=flags.y*(rate*sin(angle)+u*omega*cos(angle));
  }
  return mat4x4f(vec4f(p,u),vec4f(v,period),vec4f(0.),vec4f(0.));
}`

// SC/FX/StarfallAir and QuasarCloud. Integrate in the actual object's local coordinate system.
import { code } from './common.ts'

export const gas = code(`
fn bolideGas(eye:vec3f,ray:vec3f,wall:f32,pixel:vec2f,_FallTime:vec4f,_FallAxis:vec4f,grain:texture_3d<f32>,smp:sampler)->vec4f {
  let hit=_FallTime.w>=0.;
  let dir=normalize(ray);
  let addedHalfLength=5.1*(_FallAxis.x-1.);
  let b=select(vec3f(2.43,2.43,6.95+addedHalfLength),vec3f(4.36,3.86,4.36),hit);
  let c=select(vec3f(0.,0.,4.85+addedHalfLength),vec3f(0.,1.51,0.),hit);
  let inv=1./(dir+1e-7);
  let a=(c-eye)*inv;
  let k=b*abs(inv);
  let lo=a-k; let hi=a+k;
  let begin=max(0.,max(lo.x,max(lo.y,lo.z)));
  let end=min(wall,min(hi.x,min(hi.y,hi.z)));
  if(end<=begin){discard;}
  let count=select(24,32,hit);
  let ds=(end-begin)/f32(count);
  let jitter=fract(52.982*fract(dot(pixel,vec2f(.06711,.005838))));
  var s=vec4f(0.);
  for(var j=0;j<count;j++){
    let p=eye+dir*(begin+(f32(j)+jitter)*ds);
    var d:vec4f;
    if(hit){
      // Outside the analytical plume trim the contribution is exactly zero.
      if(p.y< -2.28 || p.y>5.28 || dot(p.xz,p.xz)>18.6624){continue;}
      d=surge(p,_FallTime,_FallAxis,grain,smp);
    }else {
      // Invert the mantle stretch before sampling the authored density.
      let originalZ=p.z+max(0.,p.z-1.6)*(1./_FallAxis.x-1.);
      d=plasma(vec3f(p.xy,originalZ),dir,_FallTime,grain,smp);
    }
    s+=d*ds*(1.-s.a);
    if(s.a>.9995){break;}
  }
  let balance=select(vec3f(1.22,1.024,.954)*_FallAxis.y,vec3f(1.47,1.08,.899),hit);
  return vec4f(min(s.rgb*balance,vec3f(10.)),saturate(s.a))*_FallTime.z;
}
fn field(grain:texture_3d<f32>,smp:sampler,p:vec3f)->vec4f{return textureSampleLevel(grain,smp,p,0.);}
fn plasma(p:vec3f,ray:vec3f,_FallTime:vec4f,grain:texture_3d<f32>,smp:sampler)->vec4f{  var t:f32=_FallTime.x;var seed:f32=_FallTime.y;
  var z:f32=p.z;var rad:f32=length(p.xy);var len:f32=length(p*vec3f(1.,1.,.63));
  var q:vec3f=vec3f(p.xy*.15,z*.041-t*2.12)+seed;
  var a:vec4f=field(grain,smp,q);var b:vec4f=field(grain,smp,q*2.35+a.yxy*.24+vec3f(.23,.45,t*.75));
  var m:f32=.58*a.r+.26*b.g+.16*b.r;
  var h:f32=saturate((z-.2)*.09);
  var throat:f32=1.-.58*smoothstep(.18,7.2,z);
  var fill:f32=saturate(1.11-rad/(1.21*throat)+2.05*(m-.52))*(1.-smoothstep(1.23,2.12,rad/throat));
  var tail:f32=smoothstep(.03,1.29,z)*(1.-smoothstep(1.6,9.5,z+.98*(.5-m)));
  var body:f32=exp2(-12.*abs(len-1.026))*(1.-smoothstep(-1.54,-.91,z));
  var hot:f32=step(-1.5,_FallTime.w)*body*(.68+.92*m)*saturate((z+2.08)*4.5);
  var fire:f32=tail*fill*fill*(.125+.48*m)*exp2(-3.55*h);
  var vapor:f32=tail*fill*(.16+.26*m);
  var fleck:f32=smoothstep(.937,.996,b.g)*smoothstep(.55,1.48,rad)*(1.-smoothstep(1.48,2.28,rad))*tail;
  var col:vec3f=vec3f(.11,.56,1.21)*hot+vec3f(.29,.46,.81)*fire+vec3f(.137,.228,.385)*vapor;
  col+=vec3f(1.26,1.64,1.95)*max(0.,hot-.54)+vec3f(1.25,1.39,1.52)*max(0.,fire-.29);
  var haze:f32=exp2(-4.7*length(vec3f(p.xy,z+1.51)))*smoothstep(-2.12,-1.85,z)*step(-1.5,_FallTime.w);
  col+=vec3f(.23,.59,1.32)*haze;
  var dome:vec3f=vec3f(p.xy,min(z+.12,0.)*.685);
  var sleeve:f32=length(dome)-1.063+.133*(m-.49)+.14*smoothstep(.05,1.86,z);
  var path:f32=1.-smoothstep(.045,.56,abs(dot(vec3f(dome.xy,.685*dome.z),ray)));
  var flare:f32=smoothstep(-1.92,-1.21,z)*(1.-smoothstep(.92,3.57,z+1.5*(.53-m)))*step(-1.5,_FallTime.w);
  var lift:f32=smoothstep(-.85,1.15,z);
  var filaments:f32=smoothstep(.32,.76,m+.17*(b.r-.45));
  var hotRim:f32=exp2(-abs(sleeve)*(14.-4.*lift))*(.49+.75*filaments);
  var outer:f32=exp2(-abs(sleeve-.075)*5.7)*(.27+filaments);
  var lightWrap:vec3f=vec3f(.69,1.38,2.08)*hotRim+vec3f(.088,.37,.94)*outer;
  col+=lightWrap*(.009+1.17*path)*flare*(1.06-.29*lift)*smoothstep(.09,.19,t);
  col+=mix(vec3f(.45,1.46,2.7),vec3f(4.76,1.6,.27),step(.62,a.g))*fleck*.41;
  var coal:f32=smoothstep(.51,1.03,rad/throat)*(1.-smoothstep(1.03,2.06,rad/throat))*smoothstep(.0,1.4,z)*(1.-smoothstep(2.9,8.4,z))*smoothstep(.18,.81,m);
  col+=vec3f(.004,.013,.031)*coal;
  return vec4f(col,.33*vapor+.17*hot+.29*fire+.46*coal);
}
fn surge(p:vec3f,_FallTime:vec4f,_FallAxis:vec4f,grain:texture_3d<f32>,smp:sampler)->vec4f{   var t:f32=_FallTime.x/(1.+.13*_FallTime.w);var seed:f32=_FallTime.y;
  var r:f32=length(p.xz);var h:f32=p.y;var spread:f32=1.-exp(-8.2*t);var cool:f32=smoothstep(.18,.91,t);
  var strike:f32=_FallAxis.z*(.7+.30*_FallTime.w);
  var edge:f32=3.88*(1.-exp(-(5.2+4.1*strike)*t));
  var q:vec3f=(p-vec3f(0.,t*1.79,0.))*(.107-.028*spread)+seed;
  var f:vec4f=field(grain,smp,q);var g:vec4f=field(grain,smp,q*2.55+f.yxy*.16+vec3f(0.,-.19*t,0.));
  var k:vec4f=field(grain,smp,q*5.24+g.xyx*.18+vec3f(0.,-t*.64,0.));
  var n:f32=.44*f.r+.21*g.g+.19*g.r+.16*k.r;
  var radius:f32=.38+1.33*spread+.42*t+strike*(.16+.37*spread)*(1.-smoothstep(.34,.88,t));
  var b:vec3f=vec3f(p.xz,.87*(h-.36-t*1.46-.66*strike*spread*(1.-smoothstep(.34,.88,t))));
  var mass:f32=1.-length(b)/radius+(n-.486)*2.23+(k.g-.52)*.32;
  var baseFog:f32=1.-smoothstep(.31,1.24,t);
  var d:f32=smoothstep(.08,.32,mass)*baseFog;
  var fresh:f32=(1.-smoothstep(.21+.19*n,.79+.19*n,t));
  var flame:f32=smoothstep(.17,.81,mass+.46*(g.r-.4))*fresh*smoothstep(.16,.73,k.r+.3*f.r);
  var folds:f32=exp2(-8.4*abs(mass-.31))*smoothstep(.39,.64,n)*fresh;
  var shock:f32=exp2(-7.4*abs(r-edge+.63*(f.g-.5))-3.5*abs(h-.19))*exp(-3.83*t);
  var dust:f32=saturate(1.21-abs(r-edge*.74)/1.6-abs(h-.34-.41*t)/(.4+.51*t)+1.7*(n-.5))*smoothstep(.01,.18,t)*baseFog;
  var blast:f32=exp2(-2.9*length(p*vec3f(1.,.69,1.)))*exp(-10.*t);
  var smoke:vec3f=mix(vec3f(.022,.052,.091),vec3f(.009,.014,.026),cool)*(.44+1.04*f.g);
  var col:vec3f=smoke*(dust+d)+vec3f(.086,.39,.92)*(.78*flame+.85*folds)+vec3f(1.29,1.67,1.92)*flame*flame*flame*(.24+.8*g.g);
  col+=vec3f(.29,1.08,1.87)*shock+vec3f(1.63,2.96,4.51)*blast;
  col+=vec3f(1.93,.65,.096)*smoothstep(.62,.93,g.r)*folds;
   var train:f32=r-edge+.44*(f.g-.5)+.24*(g.g-.5);
  var rim:f32=exp2(-9.7*abs(train)-4.6*abs(h-.34-.56*(n-.5)));
  var curtain:f32=exp2(-5.1*abs(train+.39+h*.56)-1.63*abs(h-.51))*smoothstep(.34,.69,n);
  var skirt:f32=(rim*(.37+1.69*k.r)+curtain*2.32)*exp2(-4.2*t)*smoothstep(.0,.064,t);
  var core:f32=exp2(-1.79*length(vec3f(p.xz,(h-.61)*.84))-10.6*t)*(.39+1.18*g.g);
  col+=strike*(vec3f(.16,1.13,2.41)*skirt+vec3f(1.66,2.21,3.02)*core*exp2(-5.8*t)+vec3f(.15,.45,.9)*folds*exp2(-2.5*t));
  var trim:f32=(1.-smoothstep(3.56,4.32,r))*(1.-smoothstep(3.95,5.28,h))*smoothstep(-2.28,-1.31,h);
  var opacity:f32=.91*d+.41*dust+.31*flame;
  return vec4f(col,opacity)*trim;
}
`)

export const cloud = code(`
fn quasarAsh(ray:vec3f,center:vec3f,radius:f32,t:f32,scene:f32,pixel:vec2f,grainMap:texture_3d<f32>,smp:sampler)->vec4f{
  let projected=dot(center,ray);
  let h2=radius*radius-dot(center,center)+projected*projected;
  if(h2<0.){discard;}
  let h=sqrt(max(0.,h2));
  let entry=max(.09,projected-h);
  let near=scene/max(.1,projected);
  // Close fragments remain in front. Light scatters through the interior
  // as the fireball engulfs distant rubble and leaves suspended dust.
  let through=smoothstep(.37,.77,near)*(.88-.55*smoothstep(.24,.76,t)-.205*smoothstep(.77,1.12,t));
  let end=mix(min(projected+h,scene),projected+h,through);
  if(end<=entry+.001){discard;}
  let stepSize=(end-entry)/32.;
  let jitter=fract(52.982*fract(dot(floor(pixel),vec2f(.06711056,.00583715))));
  var p=(ray*(entry+jitter*stepSize)-center)/radius;
  let dp=ray*(stepSize/radius);
  var rgb=vec3f(0.);var trans=1.;
  let start=smoothstep(0.,.062,t);
  let dissolve=smoothstep(.29,1.52,t);
  let fuel=exp2(-t*6.85);
  let drift=t*.178;
  for(var s=0;s<32;s++){
    let r=length(p);
      var q:vec3f=p*(.735+.094*t)+vec3f(.29,.43-drift,.21);
      var n:vec2f=gas(grainMap,smp,q);
      var whorl:vec3f=vec3f(n.y,-n.x,n.x-n.y)-vec3f(.5,-.5,0.);
      var flake:vec2f=gas(grainMap,smp,q*2.17+whorl*.38+vec3f(-drift,.08,drift));
      var grain:vec2f=gas(grainMap,smp,q*4.91+vec3f(flake.y,flake.x,n.y)*.37-drift);
      var turbulence:f32=dot(n-.5,vec2f(.51,.265))+dot(flake-.5,vec2f(.233,.186))+.11*(grain.x-.5);
      var shell:f32=.705-r+turbulence;
      var eaten:f32=dissolve*(.41+.41*(1.-n.y)+.29*(1.-flake.x));
      var density:f32=smoothstep(-.119,.173,shell-eaten)*(1.-smoothstep(.79,.999,r));
      density*=smoothstep(0.,.095,(end-entry-(f32(s)+jitter)*stepSize)/radius);
      var opacity:f32=1.-exp2(-density*stepSize/radius*(5.5+4.5*n.y));
      var core:f32=saturate(.94-r+.56*turbulence+.31*(flake.y-.5));
      var fire:f32=smoothstep(.08,.64,core+.29*fuel-.39*dissolve);
      var seam:f32=exp2(-abs(shell-eaten-.04)*13.)*(.26+.89*grain.y);
      var smoke:vec3f=mix(vec3f(.014,.003,.042),vec3f(.23,.053,.57),saturate(.06+.73*flake.x+.23*p.y));
      var ember:vec3f=mix(vec3f(.69,.20,1.32),vec3f(3.8,2.55,5.1),fire);
      var lit:vec3f=smoke*(.26+.69*n.y)+ember*(.085+2.63*fuel)*(fire+.41*seam)*(1.-dissolve);
      rgb+=lit*opacity*trans;
      trans*=1.-opacity;
      if(trans<.018){break;}
      p+=dp;
  }
  var fade:f32=start*(1.-smoothstep(.83,1.64,t));
  let cooling=smoothstep(.31,.92,t);
  let ashHeat=vec3f(.89,.97,.79)*cooling*(1.-smoothstep(1.,1.63,t));
  let fire=vec3f(1.21,1.08,.97)*(1.-cooling);
  let matter=rgb*(fire+cooling+ashHeat)*(1.-.29*smoothstep(.54,1.1,t));
  let depth=.21+.53*smoothstep(.4,.81,t);
  let h2Norm=h2/(radius*radius);
  let rim=smoothstep(.0,.93,h2Norm)*saturate((end-entry)*.5/radius);
  // A suspended core of scattering dust remains after the hot eddies fade.
  let afterglow=smoothstep(.74,1.26,t);
  let offset=(projected*ray-center)/radius;
  let wisps=gas(grainMap,smp,offset*.73+vec3f(.29,.43-drift,.21));
  let weight=1.+afterglow*(.24*(wisps.x-.5)-.28*offset.y);
  let haze=mix(vec3f(.070,.020,.189),vec3f(.52,.345,.96),afterglow*afterglow)*rim*depth*cooling*weight;
  let scatter=through*smoothstep(.03,.63,h2Norm)*afterglow*(1.-smoothstep(1.285,1.64,t));
  let mistCore=.135*afterglow*pow(rim,6.)*vec3f(1.,.82,1.);
  let residue=1.-.31*smoothstep(.63,1.12,t);
  return vec4f((matter+(haze+mistCore)*residue)*fade,max((1.-trans)*fade,.997*scatter));
}
fn gas(tex:texture_3d<f32>,smp:sampler,p:vec3f)->vec2f{return textureSampleLevel(tex,smp,p,0.).rg;}

`)

// The atlas packs the source greyscale material maps, never rendered frames.
// Tiles are indexed bottom-up. GroundScar's G and A are kept independently.
export const particles = `
fn particleLight(q:vec2f,style:vec4f,atlas:texture_2d<f32>,smp:sampler)->vec4f {
  let i=i32(round(style.x));
  let tiles=array<i32,10>(0,1,1,2,3,4,5,2,6,3);
  let id=tiles[i];
  let tile=vec2f(f32(id%3),f32(id/3));
  let uv=(tile+clamp(q*.5+vec2f(.5),vec2f(.001),vec2f(.999)))/3.;
  let value=textureSampleBias(atlas,smp,uv,select(0.,-.76,i==4||i==9)).r;
  let v=select(value,value*(.75+.25*value),i==5);
  let white=vec3f(.92,.97,1.);
  let ice=vec3f(.55,.85,1.);
  let blue=vec3f(.20,.50,1.);
  var rgb:vec3f;
  switch i {
    case 0: { rgb=mix(blue,white,smoothstep(.05,.75,v))*style.z; }
    case 1: { rgb=ice*1.32; }
    case 2: { rgb=white*1.92; }
    case 3: { rgb=mix(vec3f(.05,.16,.70),blue,smoothstep(0.,1.,v))*1.5; }
    case 4: { rgb=mix(blue,white,smoothstep(.11,.67,v))*5.1; }
    case 5: { rgb=mix(blue,white,smoothstep(.15,.8,v))*1.8; }
    case 6: { rgb=mix(blue,white,smoothstep(.15,.8,v))*1.5; }
    case 7: { rgb=mix(blue,white,smoothstep(.0,1.,v))*2.4; }
    case 8: { rgb=mix(vec3f(.036,.056,.096),vec3f(.30,.42,.52),smoothstep(0.,1.,v))*1.1; }
    default: { rgb=mix(vec3f(.04,.20,.74),vec3f(.51,.8125,1.45),smoothstep(.2,.8,v))*3.; }
  }
  return vec4f(rgb*vec3f(1.17,1.05,.96),saturate(v*style.y));
}`

const noise = `
fn grainHash(p:vec2f)->f32 {
  var a=fract(p.xyx*vec3f(.1031,.11369,.13787));
  a+=vec3f(dot(a,a.yzx+vec3f(19.19)));
  return fract((a.x+a.y)*a.z);
}
fn grain(p:vec2f)->f32 {
  let i=floor(p); let f0=fract(p); let f=f0*f0*(vec2f(3.)-2.*f0);
  return mix(mix(grainHash(i),grainHash(i+vec2f(1,0)),f.x),
             mix(grainHash(i+vec2f(0,1)),grainHash(i+vec2f(1.)),f.x),f.y);
}
`

export const chroma = `
fn astral(p:vec2f,style:vec4f)->vec4f {
  let r=length(p); let t=style.z*1.2;
  let drift=vec2f(.13,-.21)*t;
  let n=grain(p*4.6+drift)*.66+grain(p*12.5-drift)*.34-.5;
  let phi=atan2(p.y,p.x+.00001);
  let phase=phi*7.+r*2.+t;
  let lobe=.5+.5*cos(phase+n*1.4);
  let d=r*(1.19-.39*lobe*lobe)+.032*sin(phase*2.-r*8.)-n*.24;
  let vein=.5+.5*cos(phase*2.+r*16.+n*5.);
  let pool=1.-smoothstep(.34,.75,d);
  let lip=smoothstep(.43,.56,d)*(1.-smoothstep(.58,.86,d));
  let wisp=smoothstep(.4,.8,vein+n)*smoothstep(.55,.68,d)*(1.-smoothstep(.7,.97,d));
  let haze=max(0.,mix(r,d,.27));
  let falloff=exp2(-5.74*haze*haze)*(1.-smoothstep(.67,1.,r));
  let mask=falloff*(.84+.10*pool+.045*wisp+.057*lobe+.08*n);
  let c=mix(vec3f(.009,.014,.084),vec3f(.083,.056,.26),saturate(.24+.21*lip+.12*vein+.13*n));
  return vec4f(c,mask*saturate(style.y)*.385);
}
${noise}`

export const strike = `
fn strikeFront(q:vec2f,style:vec4f)->vec4f {
  let r=dot(q,q);
  let base=vec3f(1.,.31,.06);
  let color=select(mix(base,vec3f(1.),.56),base,style.x>.5);
  let v=select((exp2(-r*9.)+exp2(-r*69.)*3.4)*saturate(1.-r),exp2(-q.y*q.y*9.)*saturate(1.-q.x*q.x),style.x>.5);
  return vec4f(color*v*style.y,1.);
}`

// GroundScar's crater profile. The luminous print contracts inside the
// excavated bed. Reduce energy where the displaced centre falls below water.
export const crater = `
fn crater(p:vec2f,style:vec4f,atlas:texture_2d<f32>,smp:sampler,clock:f32,eye:vec3f)->vec4f {
  let uv=p*.5+vec2f(.5);
  let r=length(p);
  let age=style.x; let life=style.y; let seed=style.z;
  let a=saturate(age/life);
  let nuv=uv*1.7+seed*vec2f(3.71,1.93);
  let n=textureSampleLevel(atlas,smp,(vec2f(2,2)+fract(nuv))/3.,0.).r;
  let n2=textureSampleLevel(atlas,smp,(vec2f(2,2)+fract(nuv*2.3+vec2f(.37)))/3.,0.).r;
  let line=textureSample(atlas,smp,(vec2f(1,2)+uv)/3.).r;
  let open=smoothstep(0.,.2,age/.09*1.2-r);
  let depth=line*open;
  let flash=exp(-age*9.);
  let shrink=smoothstep(.3,.95,a);
  let th=mix(.2,.3,saturate(age/.25))+shrink*.56;
  let e=smoothstep(th,th+.10,depth+(n-.5)*(.10+.5*shrink))*(1.-smoothstep(.86,.97,a));
  let core=smoothstep(th+.16,th+.34,depth)*.85*mix(1.,.35,shrink);
  let breathe=1.-.3*(.5+.5*sin(clock*(7.+seed*5.)+seed*40.+n2*9.))*saturate(age*3.);
  let blue=vec3f(.35,.75,1.6);
  let energy=mix(blue,vec3f(1.6*1.15),core);
  var light=energy*e*(3.2*1.7*mix(1.,.6,shrink)+5.*flash)*breathe;
  let warm=depth*(1.-smoothstep(.35,.92,a))*(.5+.5*n)*3.;
  light+=blue*warm*.5*(1.+3.*flash);
  let bloom=saturate(1.-r);
  light+=blue*bloom*bloom*flash*.9;
  let gone=smoothstep(.8,1.,a)*1.05;
  let eat=n*.72+depth*.28;
  let left=smoothstep(gone-.06,gone+.02,eat)*step(.0001,1.05-gone);
  let dark=smoothstep(.03,.22,depth+(n2-.5)*.10)*.86*left;
  let ember=saturate(1.-abs(eat-gone-.03)/.05)*step(.02,gone)*smoothstep(.08,.3,depth);
  light+=blue*ember*.7*(1.-smoothstep(.9,1.,a));
  let fade=step(.0,eye.y)*mix(.017,1.,exp(-15.*age));
  return vec4f((vec3f(.012,.012,.016)*dark+light*left)*fade,dark*fade);
}`

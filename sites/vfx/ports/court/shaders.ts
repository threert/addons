import * as T from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  normalWorld,
  positionGeometry,
  positionView,
  positionWorld,
  tangentWorld,
  texture,
  uniform,
  uv,
  wgslFn,
} from 'three/tsl'

// The original queues write premultiplied radiance including additive light at alpha=0.
// Set the blend factors directly so Three doesn't multiply that radiance by alpha again.
export function surface(name: string, faces: T.Side = T.DoubleSide, depthWrite = false) {
  const mat = new T.MeshBasicNodeMaterial()
  mat.name = 'Court | ' + name
  mat.transparent = true
  mat.fog = false
  mat.toneMapped = false
  mat.side = faces
  mat.forceSinglePass = true
  mat.depthWrite = depthWrite
  mat.blending = T.CustomBlending
  mat.blendSrc = T.OneFactor
  mat.blendDst = T.OneMinusSrcAlphaFactor
  mat.blendSrcAlpha = T.ZeroFactor
  mat.blendDstAlpha = T.OneFactor
  return mat
}

export const clock = () => uniform(0)
export type Clock = ReturnType<typeof clock>

const noise = /* wgsl */ `
fn courtHash(p:vec2f) -> f32 {
  let a=fract(p.xyx*vec3f(.1031,.1030,.0973));
  let b=a+vec3f(dot(a,a.yzx+vec3f(33.33)));
  return fract((b.x+b.y)*b.z);
}
fn courtN(p:vec2f) -> f32 {
  let a=floor(p);
  let f=fract(p);
  let u=f*f*(vec2f(3.)-2.*f);
  return mix(mix(courtHash(a),courtHash(a+vec2f(1.,0.)),u.x),
             mix(courtHash(a+vec2f(0.,1.)),courtHash(a+vec2f(1.)),u.x),u.y);
}
`

const air = wgslFn(
  /* wgsl */ `
fn courtAir(tc:vec4f, fx:vec4f, eyeDepth:f32, t:f32, eyeY:f32) -> vec4f {
  let p=tc.xy;
  let x=abs(p.x);
  let y=abs(p.y);
  let r2=dot(p,p);
  let k=tc.z;
  let s=tc.w;
  var rgb=fx.rgb;
  var a=0.;
  var gain=1.;
  if(k<.5) {
    gain=(exp2(-5.7*r2)*.78+exp2(-19.*r2)*.22)*saturate(1.-r2);
  }else if(k<1.5) {
    let e=saturate(1.-r2);
    let rays=exp2(-56.*y-4.*x)+exp2(-51.*x-5.*y);
    let arms=exp2(-60.*abs(x-y)-11.*(x+y));
    gain=(1.07*rays+.5*arms+exp2(-176.*r2)+.137*exp2(-7.*r2))*e;
  }else if(k<2.5) {
    let v=saturate(.5+p.y*.5);
    let l=exp2(-7.7*x*x)+.94*exp2(-24.*x)+.3*exp2(-67.*abs(x-.29));
    gain=l*smoothstep(0.,.09,v)*(1.-v)*(1.-v)*saturate(1.-x);
  }else if(k<3.5) {
    let w=sin(saturate(p.y)*3.14159);
    let b=abs(p.x+.24*sin(8.*p.y+s*43.+t*5.));
    let q=.5+.5*sin(p.y*11.+s*12.-t*6.);
    let d=exp2(-12.*b*b)+(.9+q)*exp2(-29.*b)+.35*exp2(-48.*abs(b-.41));
    gain=w*w*d*(.34+.65*q)*saturate(1.-x*x);
  }else if(k<4.5) {
    let q=courtTurn(p,(s-.5)*1.8)+vec2f(s*74.,s*74.-.5*t);
    let h=courtFolds(q*2.6+vec2f(courtN(q*3.-vec2f(t*.39))*.84));
    let cloud=smoothstep(.1,.83,1.-r2*1.21+(h-.52)*1.52)*saturate(1.-r2);
    let rim=smoothstep(.42,.81,h)*(.6+.4*p.y);
    a=cloud; rgb=rgb*(.32+.49*h+rim*1.42+.14*p.y)*cloud;
  }else if(k<5.5) {
    let u=vec2f(sin(p.x),cos(p.x));
    let v=p.y;
    let q=courtTurn(u,v*.13-t*.24);
    let foam=courtFolds(q*9.+vec2f(v*2.,v*4.-t*6.));
    let jet=courtN(q*76.+vec2f(v*.46-t*.91));
    let m=saturate(.21+.95*foam+.27*jet-v);
    let sheet=smoothstep(.01,.18,m)*smoothstep(0.,.12,v)*(1.-smoothstep(.86,1.,v));
    let lip=exp2(-33.*abs(m-.09));
    let light=.26+.38*foam+.5*pow(jet,3.)+lip*1.24+.52*exp2(-7.*v);
    rgb=mix(rgb*.53,rgb*1.13+vec3f(.36,.53,.52),lip+.21*jet)*light*sheet;
    a=sheet*(.55+.35*foam);
  }else if(k<6.5) {
    let r=sqrt(r2);
    let q=courtTurn(p,5.6*r-.27*t);
    let h=courtFolds(7.*q+vec2f(1.2,t*.12));
    let sw=courtTurn(q,1.36*h+.56*r);
    let h2=courtFolds(sw*19.+vec2f(h*2.5-t*.11));
    let dist=r+.034*h2+.068*h;
    let band=.5+.5*sin(dist*66.+t*1.6);
    let layer=saturate(.88*h+.55*h2+.25*band-.42);
    let core=exp2(-17.*r);
    let shaft=exp2(-10.*r)*(.43+.57*h2);
    var sky=vec3f(.004,.008,.034)+vec3f(.042,.085,.221)*layer*layer;
    sky+=vec3f(.111,.167,.36)*layer*exp2(-6.*r)+vec3f(.20,.31,.82)*shaft;
    sky+=vec3f(.87,1.16,1.91)*core*core;
    a=.91*(1.-smoothstep(.34,1.,r));
    rgb*=sky*a;
  }else if(k<7.5) {
    let d=1.-abs(p.x-.25*p.y)-abs(p.y+.07*p.x);
    gain=smoothstep(0.,.13,d)*(.3+.61*step(p.x*.91,p.y)+.38*step(d,.22));
  }else if(k<8.5) {
    let v=p.y*.5+.5;
    let q=vec2f(p.x*3.9+s*70.,v*2.4-t*4.1);
    let m=courtN(q)+.44*courtN(q*3.13)+.23*courtN(q*6.27);
    let n=abs(p.x+.091*sin(v*7.+s*31.+t*2.));
    let cut=saturate((m-.55)*1.44+.92-1.18*v-n);
    gain=smoothstep(.0,.14,v)*saturate(1.-v)*saturate(1.-x)*cut*(.21+1.83*m*m);
    rgb=mix(rgb+vec3f(.28,.31,.22),rgb,saturate(v*2.7));
  }else{
    let r=sqrt(r2);
    let h=courtFolds(courtTurn(p*6.,r*2.-t*.4));
    let edge=abs(r-.76+.06*h);
    gain=exp2(-5.*r2)*(.28+h)+exp2(-44.*edge)*(.31+h)*smoothstep(.18,.6,h);
    gain*=1.-smoothstep(.81,1.,r);
  }
  let visibility=fx.w*smoothstep(.14,.72,eyeDepth);
  // The lake sees the emission through the submerged side of the night
  // veil. Tint the transmitted light separately from the primary surface.
  let transmission=select(.19,1.,eyeY>0.);
  let cold=mix(.039,.089,smoothstep(4.67,6.46,t));
  let energy=rgb*vec3f(1.02,1.014,.945)+vec3f(cold,.009,0.)*rgb.z;
  return vec4f(max(vec3f(0.),energy*gain)*visibility*transmission,saturate(a*visibility));
}
fn courtBend(p:vec2f) -> vec2f {
  return vec2f(p.x*1.72-p.y*1.36,p.x*1.36+p.y*1.72);
}
fn courtFolds(p:vec2f) -> f32 {
  let b=courtBend(p); let c=courtBend(b);
  return .51*courtN(p)+.267*courtN(b)+.15*courtN(c)+.073*courtN(courtBend(c));
}
fn courtTurn(p:vec2f,a:f32) -> vec2f {
  let v=sin(a); let u=cos(a);
  return vec2f(p.x*u-p.y*v,p.x*v+p.y*u);
}
` + noise,
)

export function airMaterial(t: Clock) {
  const mat = surface('Atmosphere & stars')
  mat.fragmentNode = air(
    attribute('courtUv', 'vec4'),
    attribute('courtFx', 'vec4'),
    positionView.z.negate(),
    t,
    cameraPosition.y,
  )
  return mat
}

const steel = wgslFn(
  /* wgsl */ `
fn courtSteel(tc:vec4f, fx:vec4f, eye:vec3f, t:f32, eyeY:f32) -> vec4f {
  let rawX=tc.x; let y=tc.y; let id=tc.z; let s=fx.w;
  var opacity=fx.x*smoothstep(.17,.56,eye.z);
  let energy=fx.y; let gone=fx.z;
  let dN=cross(dpdx(eye),dpdy(eye));
  let normal=dN*inverseSqrt(max(dot(dN,dN),1e-22));
  let V=normalize(eye);
  let N=normal*select(1.,-1.,dot(normal,V)<0.);
  let grazing=1.-saturate(dot(N,V));
  let fres=grazing*grazing;
  let X=tc.w/max(.045,saturate(y/.088)); let x=abs(X);
  let aa=clamp(fwidth(X),.005,.9);
  let detail=1.-smoothstep(.12,.54,aa);
  let pulse=y*18.-t*4.+s*34.;
  let pearl=vec3f(1.13,1.42,1.66);
  let silver=vec3f(.49,.83,1.24);
  let rim=silver;
  var c=vec3f(0.); var density=.78;
  var phase=y*vec2f(29.,19.)-x*vec2f(1.65,.71)+vec2f(s*7.,s*13.);
  phase+=vec2f(.17,.24)*sin(y*vec2f(58.,81.)+vec2f(s*41.)+X*vec2f(.6,-.85));
  let fw=max(fwidth(phase),vec2f(.004));
  if(id<.5) {
    let bevel=smoothstep(.63-.14*aa,.92,x);
    let edge=smoothstep(.83-.31*aa,.99-.12*aa,x);
    let ridge=courtWire(X,.016,aa*.68);
    let wave=.5+.5*sin(pulse+X*2.3+sin(y*32.-s*9.));
    let sheen=pow(saturate(.5+.5*sin(pulse*.65+X*.69)),8.);
    let facetLight=saturate(.48+.76*N.x+.32*N.y);
    c=mix(vec3f(.019,.049,.102),vec3f(.093,.228,.36),facetLight)*(.74+.43*wave);
    c+=rim*(.044*sheen+.16*fres);
    let inner=detail*smoothstep(.03,.115,y)*(1.-smoothstep(.66,.72,y));
    phase.y+=dot(N.xy,vec2f(.19,-.11));
    let seam=abs(fract(phase+vec2f(.5))-vec2f(.5));
    let veins=(vec2f(1.)-smoothstep(vec2f(.008),vec2f(.052)+fw*.62,seam))*
              (vec2f(1.)-smoothstep(vec2f(.1),vec2f(.42),fw));
    let sheets=saturate(.5+seam.x-seam.y);
    let core=inner*(1.-smoothstep(.49,.69,x));
    c*=1.+core*(sheets-.5)*.63;
    c+=silver*core*(.33*veins.x+.19*veins.y)*(.53+.55*wave);
    let arc=abs(fract(y*13.32+.5)-.5)*2.;
    let engraving=courtWire(x-(.13+.43*arc*arc),.009,aa*.68);
    c+=rim*inner*(.115*engraving+.21*courtWire(x-.65,.012,aa*.74));
    c+=silver*ridge*(.22+.23*sheen+.41*fres);
    let coat=mix(grazing,1.,bevel);
    c+=rim*coat*coat*(.15+.30*facetLight+.34*fres);
    c+=pearl*edge*(1.03+.32*sheen+.54*fres);
    c+=pearl*(.49+.47*sheen)*exp2(-y*29.)+vec3f(.17,.27,.48)*(1.-detail);
    density=saturate(.5+.07*facetLight+.33*bevel+.11*fres+.07*core*sheets);
  }else if(id<1.5) {
    let wrap=abs(fract(y*49.+X*.18)-.5);
    c=vec3f(.018,.045,.092)+silver*(.06+.31*x*x+.47*fres)+pearl*detail*.21*courtWire(wrap,.046,.092);
    c+=pearl*.61*smoothstep(.79-.3*aa,1.,x);
    density=.73+.19*fres;
  }else if(id<2.5) {
    let glint=pow(saturate(.5+.5*cos(X*3.+pulse*1.6)),5.);
    c=vec3f(.024,.073,.134)+rim*(.21*step(X,0.)+.12*glint+.42*fres);
    c+=pearl*(smoothstep(.68-.22*aa,.98,x)*(.92+.42*glint+.42*fres)+.32*courtWire(X,.04,aa));
    c+=silver*.32*courtWire(x-.53,.022,aa)*detail;
    density=.68+.17*fres+.12*x;
  }else{
    c=rim*(.27+.14*sin(pulse)+.46*fres)+pearl*(.13+.76*courtWire(X,.09,aa)+.69*x*x); density=.87;
  }
  if(gone>.0001) {
    let p=vec2f(rawX*2.7,y*72.)+vec2f(s*113.);
    let n=courtN(p)*.63+courtN(p*3.41)*.37;
    let d=(1.-y)*.61+.39*n-gone;
    opacity*=smoothstep(-.031,.021,d);
    c+=rim*(1.-smoothstep(.0,.058,d))*1.43;
  }
  let transmitted=select(.18,1.,eyeY>0.);
  let tint=c*vec3f(1.17,1.08,1.)+vec3f(.064,.018,0.)*c.z;
  return vec4f(tint*energy*opacity*transmitted,saturate(density*opacity));
}
fn courtWire(d:f32,w:f32,aa:f32) -> f32 {
  return 1.-smoothstep(w-aa*.3,w+aa,abs(d));
}
` + noise,
)

export function steelMaterial(t: Clock) {
  const mat = surface('Frostwork', T.FrontSide)
  mat.fragmentNode = steel(
    attribute('courtUv', 'vec4'),
    attribute('courtFx', 'vec4'),
    positionView.negate(),
    t,
    cameraPosition.y,
  )
  return mat
}

const silver = wgslFn(/* wgsl */ `
fn courtRime(alb:vec3f, bump:vec2f, finish:vec2f, pos:vec3f, nor:vec3f, tan:vec3f,
             signW:f32, view:vec3f, cue:vec4f) -> vec4f {
  let t=cue.x; let h=pos.y; let x=pos.x; let z= -pos.z;
  let N=normalize(nor); let T=normalize(tan); let B=cross(N,T)*signW;
  let mirrorZ=vec3f(1.,1.,-1.);
  let V=normalize(view)*mirrorZ;
  let xy=bump*2.-vec2f(1.);
  let tn=vec3f(.74*xy,sqrt(1.-saturate(dot(xy,xy))));
  let n=normalize(N*tn.z+T*tn.x+B*tn.y)*mirrorZ;
  let rim=pow(1.-saturate(abs(dot(n,V))),3.);
  let r=reflect(-V,n);
  let l=normalize(vec3f(-.41,.72,-.62));
  let fres=smoothstep(.19,.93,abs(r.y+.24*r.x));
  let bands=courtVein(r.x+.41*r.y-.34*sin(t*2.13)-.28,.043)+.7*courtVein(r.y+.38*r.z-.61,.11);
  let m=saturate(finish.y);
  let rough=clamp(finish.x,.14,.89);
  let spec=pow(saturate(dot(n,normalize(l+V))),mix(94.,11.,rough));
  let pearl=vec3f(.81,1.19,1.79); let polar=vec3f(.15,.67,1.89);
  var c=alb*(vec3f(.32,.43,.62)+vec3f(1.14,1.11,1.04)*saturate(dot(n,l))+vec3f(.45*fres));
  c+=pearl*(.037+.34*m+.085*rough)*(bands+.49*spec)+polar*rim*(.14+.31*m);
  let arrivalTime=6.53+.77*h+.86*abs(x);
  let pulse=courtVein(t-arrivalTime,.079)+.62*courtVein(t-arrivalTime-.29,.13);
  let fine=sin(113.*h-17.*t+147.*x+sin(279.*x+11.*t)+5.*r.y);
  let facets=saturate(.58+fine*.24+.48*r.x-.26*r.y);
  let ingress=courtVein(h+.6*abs(x)+.83*(t-6.47),.17);
  let chord=pow(.5+.5*cos(h*43.-t*6.5+sin(x*91.+h*53.)*1.54),5.);
  c+=polar*(.12+.35*chord)*facets*(1.-m)*(.33+.67*(1.-rough));
  c+=pearl*(facets+.23)*(pulse*.89+ingress*.57)*(vec3f(.34)+alb);
  c+=polar*(.14+.19*chord)*courtVein(length(vec2f(x,(h-.717)*1.12)),.018);
  c*=1.-.21*smoothstep(.57,.71,h);
  let edge=1.-h+.106*sin(78.*h+54.*x+2.7*t)*sin(227.*x+z*191.)+.088*(rough-.4)+.024*fine;
  let cut=.19+.76*edge-1.19*cue.w;
  if(cut<0. || cue.y<.004) { discard; }
  let ablating=1.-smoothstep(.001,.092,cut);
  c+=pearl*ablating*(1.17+facets*1.65);
  let a=saturate(cue.y)*(.91+.09*rim);
  let tint=c*vec3f(1.46,1.17,1.07)+vec3f(.032,.01,0.)*c.z;
  return vec4f(min(tint*(.95+.21*(cue.z-1.)),vec3f(6.))*a,a);
}
fn courtVein(x:f32,w:f32) -> f32 {
  return exp2(-abs(x)/max(.0001,w));
}
`)

export function silverMaterial(ice: T.Texture, bump: T.Texture, polish: T.Texture) {
  const mat = surface('Rime glass', T.FrontSide, true)
  const arrival = uniform(new T.Vector4())
  mat.fragmentNode = silver(
    texture(ice, uv()).rgb,
    texture(bump, uv()).rg,
    texture(polish, uv()).gb,
    positionGeometry,
    normalWorld,
    tangentWorld,
    attribute('tangent', 'vec4').w,
    cameraPosition.sub(positionWorld),
    arrival,
  )
  return { mat, arrival }
}

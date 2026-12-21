import { arenaSky } from './space.ts'

// A column carries position, a second carries the rotated face normal. The
// other two hold interpolants for the silver bevel and the transient glints.
export const shape = `
fn shardVertex(v:vec3f,n0:vec3f,rgba:vec4f,pivot:vec4f,rnd:vec4f,clock:f32,opening:f32)->mat4x4f {
  let piv=pivot.xyz; let chip=rgba.g; let core=pivot.w;
  let r=max(length(piv.xy),.0001);
  let dirR=piv.xy/r;
  let inner=max(saturate((1.4-r)/.7),chip);
  let mid=saturate((1.7-r)/.5)*(1.-inner);
  let o1=saturate(opening*1.35-(1.-inner)*.25-rnd.z*.1);
  let e=1.-pow(1.-o1,3.);
  let bump=sin(o1*3.14159)*(1.-o1);
  let lift=inner*inner*.42+chip*(rnd.w-.3)*.22;
  var finalPiv=vec3f(piv.xy*(1.+.05*inner*(rnd.x-.5)),piv.z+lift);
  let startPiv=vec3f(piv.xy*mix(1.,.35,chip),0.);
  finalPiv=mix(finalPiv,vec3f(piv.xy*(1.5+.9*rnd.x)+dirR*.2,.5+.35*rnd.y),core);
  let a=atan2(piv.y,piv.x+.00001);
  let bank=saturate(.48+.29*sin(3.*a-1.28)+.24*cos(5.*a+.64)+.18*sin(9.*a));
  let band=inner*(1.-core);
  finalPiv+=vec3f(dirR*band*(.172-.17*bank+.137*(rnd.z-.42)),-.105*band);
  var p=mix(startPiv,finalPiv,e);
  p+=vec3f(dirR*bump*(.10+.55*inner),-bump*.30*inner+(rnd.x-.5)*.16*mid*e);
  let tangent=vec3f(-dirR.y,dirR.x,0.);
  let lean=(-inner*.9*e*(.6+.8*rnd.y)+(rnd.y-.5)*.9*mid*e)*.73;
  let axis=normalize(rnd.xyz-vec3f(.499));
  let spin=((rnd.w-.5)*(inner*inner*2.2+chip*5.)*e+
            clock*.22*(rnd.x-.5)*2.*(.15+inner+2.*chip)*e+
            bump*(rnd.y-.5)*5.*inner+
            (rnd.w-.5)*1.5*mid*e+
            (rnd.z-.5)*9.*core*e)*.86;
  var off=(v-piv)*mix(1.,e,chip)*mix(1.,pow(saturate(1.-e),.6),core);
  let thin=mix(1.,.112+.083*rnd.x,e);
  var n=normalize(vec3f(n0.xy,n0.z/thin)+vec3f(.000001));
  let size=mix(.12,1.39,smoothstep(.23,.95,rnd.y*.68+bank*.55));
  let scale=mix(1.,size,e*band)*mix(1.,.62+.58*rnd.z,e*mid);
  off*=vec3f(scale,scale,thin);
  off=rot(rot(off,axis,spin),tangent,lean);
  n=rot(rot(n,axis,spin),tangent,lean);
  p+=vec3f(sin(clock*.6+rnd.x*40.),cos(clock*.5+rnd.y*40.),sin(clock*.4+rnd.z*40.))*.012*(inner+chip)*e;
  return mat4x4f(vec4f(p+off,e),vec4f(n,saturate((1.6-r)/.8)),vec4f(inner*e,rgba.r,rgba.b,chip),vec4f(bank,r,rnd.y,0.));
}
fn rot(v:vec3f,axis:vec3f,ang:f32)->vec3f {
  let c=cos(ang);
  return v*c+cross(axis,v)*sin(ang)+axis*dot(axis,v)*(1.-c);
}`

export const crystal = `
fn shardFragment(p:vec4f,n:vec4f,data:vec4f,optics:vec4f,eye:vec3f,basis:mat3x3f,sun:vec3f,clock:f32,seam:f32,skyTex:texture_2d<f32>,smp:sampler)->vec4f {
  let V=normalize(basis*(eye-p.xyz));
  var N=normalize(basis*n.xyz);
  N=select(N,-N,dot(N,V)<0.);
  let inner=data.x; let edge=data.y; let rnd=data.z; let fragm=data.w;
  let sky=arenaSky(-V,0.,sun,clock,skyTex,smp);
  let toCore=normalize(basis*(vec3f(0.,0.,.55)-p.xyz));
  let lit=saturate(dot(N,toCore)*.5+.5);
  let facet=lit*lit;
  let R=reflect(-V,N);
  let spec=pow(saturate(dot(R,toCore)),18.)+.6*pow(saturate(dot(R,normalize(vec3f(.3,-.5,-.4)))),30.);
  let fres=pow(1.-saturate(dot(N,V)),3.);
  let tipped=saturate((1.-abs(dot(N,basis[2])))*7.);
  let prox=n.w;
  let k=saturate(.71*inner+.29*prox);
  let bank=optics.x;
  let density=saturate(.31*prox+.57*inner+.19*tipped+.21*fragm);
  let through=normalize(mix(-V,refract(-V,N,.681),.64+.18*inner));
  let pane=arenaSky(through,.14,sun,clock,skyTex,smp);
  let reflection=arenaSky(normalize(vec3f(R.x,abs(R.y)+.024,R.z)),.36,sun,clock,skyTex,smp);
  var col=mix(pane,reflection,.16+.56*fres)*1.57;
  col*=mix(vec3f(.83,.95,1.08),vec3f(.51,.86,1.36),k)*(.63+.58*rnd);
  col+=vec3f(.034,.16,.445)*(.29+bank)*density*(.24+.71*facet);
  col+=vec3f(.14,.5,2.1)*pow(facet,2.)*(.052+.26*rnd)*k;
  let edgeLine=smoothstep(.936-min(fwidth(edge)*.41,.12),.998,edge);
  let glow=pow(saturate(edge),7.)*density;
  let reflectance=pow(saturate(dot(R,normalize(vec3f(.52,.65,.33)))),86.);
  let spark=pow(saturate(dot(R,toCore)),115.);
  let glint=(reflectance+.73*spec+.67*spark)*(.24+.82*rnd);
  let silver=vec3f(.76,1.13,1.49);
  col+=silver*(.119*glow+edgeLine*(.062+.93*facet*facet+.32*fres)*(.22+1.23*density)*(.28+.76*rnd));
  col+=vec3f(2.2,2.6,3.2)*glint*(.23+1.21*density);
  let twinkle=pow(saturate(.5+.5*sin(clock*3.6+rnd*37.4+N.x*9.)),7.);
  col+=vec3f(.34,.67,1.15)*(.18+1.42*twinkle)*density*edgeLine*(.39+.61*facet);
  col+=vec3f(.092,.29,.62)*smoothstep(.56,.94,rnd)*facet*(.41+.49*density)*k;
  let edgeTint=vec3f(.35,.75,2.2);
  col+=edgeTint*(fres*(.073+.14*edgeLine)+.036*edgeLine)*density;
  col=mix(sky,col,saturate(.12+1.43*density+.48*tipped)*(1.-smoothstep(1.23,1.78,optics.y)));
  let reveal=saturate(p.w*4.);
  col=mix(sky,col,reveal);
  col+=edgeTint*(edgeLine*seam*(1.-reveal)*prox);
  let transmission=saturate(.21+.31*rnd+.19*fres+.33*edgeLine+.23*glint+.22*facet);
  let alpha=mix(1.,transmission*(.19+.81*density),p.w);
  return vec4f(col,alpha);
}
${arenaSky}`

export const glitter = `
fn glintVertex(v:vec3f,rgba:vec4f,pivot:vec4f,rnd:vec4f,corner:vec2f,clock:f32,opening:f32,eye:vec3f,right:vec3f,up:vec3f)->vec3f {
  let p=shardVertex(v,vec3f(0.,0.,-1.),rgba,pivot,rnd,clock,opening)[0].xyz;
  let flash=pow(saturate(.5+.5*cos(clock*(3.65+2.65*rnd.y)+37.*rnd.x+11.*rnd.w)),9.);
  let bold=smoothstep(.59,.92,rnd.w);
  let scale=(.022+.078*bold+.009*rnd.y)*(.40+.60*flash);
  return p-.009*normalize(p-eye)+(right*corner.x+up*corner.y)*scale;
}
${shape}`

export const stars = `
fn glintFragment(q:vec2f,rnd:vec4f,clock:f32,opening:f32,rainDim:f32)->vec4f {
  let flash=pow(saturate(.5+.5*cos(clock*(3.65+2.65*rnd.y)+37.*rnd.x+11.*rnd.w)),9.);
  let g=(.07+.93*flash)*smoothstep(.215,.66,opening)*(1.-.57*rainDim);
  let big=smoothstep(.59,.92,rnd.w);
  let a=(rnd.x-.5)*.91+.13*sin(clock*1.3+18.*rnd.y);
  let sn=sin(a); let cs=cos(a);
  let ray=abs(vec2f(cs*q.x-sn*q.y,sn*q.x+cs*q.y));
  let d=length(q);
  let beam=exp2(-3.13*ray.x-69.*ray.y)+exp2(-4.25*ray.y-84.*ray.x);
  let glow=exp2(-7.3*d);
  let centre=exp2(-23.*d);
  let fire=mix(vec3f(.37,.59,1.02),vec3f(.96,.98,1.),rnd.w);
  let flare=fire*(8.1*centre+beam*(.78+1.85*big))+vec3f(.14,.4,1.07)*glow;
  return vec4f(flare,g*(1.-smoothstep(.65,1.,d)));
}`

// M_FX_Sky_Crack has _Jitter = 0. Growth distances follow the original
// Voronoi edge graph, including the delayed second-order fractures.
export const crack = `
fn crackFragment(uv:vec2f,data:vec4f,clock:f32,params:vec3f)->vec4f {
  let grow=params.x; let gain=params.y; let hole=params.z;
  let y=abs(uv.y);
  let reach=grow-uv.x;
  let a=smoothstep(0.,.03,reach);
  let tip=exp(-max(reach,0.)*22.)*a;
  let ridge=uv.x*89.+data.x*1.73;
  let shear=mix(crackHash(floor(ridge)),crackHash(floor(ridge)+1.),smoothstep(.0,1.,fract(ridge)));
  let span=.215+.15*shear;
  let feather=clamp(fwidth(y),.06,.21);
  let core=1.-smoothstep(span-feather,span+feather,y);
  let glow=pow(saturate(1.-y),1.72)+.37*exp(-abs(y-span*1.48)*17.)*shear;
  let level=data.y;
  let flick=1.-.45*crackHash(floor(clock*30.)+level*7.+floor(data.x*4.));
  let fade=(1.-.25*saturate(uv.x))*mix(1.,.55,saturate(level*.5));
  var col=(vec3f(1.5,2.3,3.8)*core*(1.+1.5*tip)+vec3f(.10,.42,2.2)*glow*(.55+tip))*(a*flick*fade*gain);
  col*=mix(mix(.12,.79,saturate(level*.5)),1.,smoothstep(.11,.36,gain));
  col*=smoothstep(hole*.96,hole*1.12+.0001,data.z);
  let peak=mix(vec3f(1.17,1.,.9),vec3f(.88,.76,.61),smoothstep(2.,4.5,gain));
  return vec4f(col*peak,1.);
}
fn crackHash(n:f32)->f32 { return fract(sin(n*12.9898)*43758.5453); }`

const optics = `
fn astLine(x:f32,w:f32,aa:f32)->f32 {return 1.-smoothstep(max(0.,w-aa*.65),w+aa*.65,abs(x));}
fn astBand(x:f32,a:f32,b:f32,aa:f32)->f32 {return smoothstep(a-aa,a+aa,x)*(1.-smoothstep(b-aa,b+aa,x));}
fn astStar(p:vec2f,s:f32)->f32 {
  let q=abs(p)/s;
  return exp2(-2.1*length(q))+exp2(-min(q.x+23.*q.y,23.*q.x+q.y));
}
fn astDust(p:vec2f,aa:f32,clock:f32)->f32 {
  let cell=floor(p*21.); let uv=fract(p*21.)-vec2f(.5);
  var h=fract(cell.xyx*vec3f(.1031,.1030,.0973));
  h+=vec3f(dot(h,h.yzx+vec3f(33.33)));
  h=fract((h.xxy+h.yzz)*h.zyx);
  let q=(uv-.74*(h.xy-vec2f(.5)))/21.;
  return smoothstep(.72,.99,h.z)*(.67+.33*sin(clock*8.+32.*h.y))*exp2(-1.6*dot(q,q)/(aa*aa));
}
fn scopeOverlay(c:vec3f,uv:vec2f,scope:vec4f,view:vec4f)->vec3f {
  let radius=max(.01,scope.z); let aa=max(.001,1./(radius*view.y));
  let d=(uv-scope.xy)*vec2f(view.x,1.)/radius;
  let r=length(d); let a=atan2(d.y,d.x+1e-7); let turn=a*.159154943;
  let charge=saturate(view.z); let spin=view.w; let locked=smoothstep(.82,1.,charge);
  let inside=1.-smoothstep(.977,.994,r);
  let frost=vec3f(.26,.64,1.14); let pearl=vec3f(.73,.94,1.17); let brass=vec3f(1.49,.78,.24);
  let luma=dot(c,vec3f(.2126,.7152,.0722));
  let outer=mix(c,luma*vec3f(.38,.55,1.03),.47)*(.31-.22*smoothstep(1.,2.15,r));
  var glass=c*vec3f(.94,1.19,1.48)+sqrt(max(luma,0.))*vec3f(.042,.113,.201);
  glass+=vec3f(.002,.008,.026)+vec3f(.006,.03,.073)*pow(saturate(r),3.);
  let tint=mix(vec3f(1.43,1.27,1.14),vec3f(1.1,1.,.96),smoothstep(.14,.39,luma));
  var col=mix(outer,glass*tint,inside);
  let rim=exp2(-abs(r-.978)*18.);
  let sheen=pow(abs(cos(a+.92+spin*.41)),12.);
  col+=rim*(frost*(.034+.19*sheen)+vec3f(.046,.012,.082)*pow(abs(sin(a+.92)),8.));
  col+=astDust(d,aa*1.02,spin)*smoothstep(.21,.52,r)*frost*(.13+.38*inside);
  var tracery=0.;
  for(var j=0;j<2;j++){
    let phase=select(.64,-.38,j==0);
    let u=vec2f(cos(phase),sin(phase));
    let q=vec2f(dot(d,u),dot(d,vec2f(-u.y,u.x)));
    let axes=select(vec2f(1.17,.796),vec2f(1.49,.62),j==0);
    let e=q/axes;
    let theta=select(-1.,1.,j==0)*(spin*1.28+1.08+f32(j)*.96);
    let star=vec2f(cos(theta),sin(theta));
    let proximity=saturate(dot(star,e));
    tracery+=astLine(length(e)-1.,.00094,aa)*(.12+.28*pow(proximity,8.))*(.48+.52*inside);
    col+=select(brass,pearl,j==0)*astStar(q-axes*star,.018)*(.61+.27*locked);
  }
  let oct=abs(fract(turn*8.+.5)-.5); let gate=smoothstep(.027,.061,oct);
  let meter=abs(fract((turn+.021*spin)*144.+.5)-.5)*.043633;
  let major=abs(fract((turn+.021*spin)*24.+.5)-.5)*.2618;
  tracery+=astLine(r-.987,.0021,aa)*(.42+.61*sheen)+astLine(r-.904,.0011,aa)*.42;
  tracery+=gate*(astLine(r-1.014,.0012,aa)*.47+.62*astLine(meter,.0014,aa)*astBand(r,.937,.966,aa));
  tracery+=.79*astLine(major,.0021,aa)*astBand(r,.919,.973,aa);
  let hair=min(abs(d.x),abs(d.y));
  let facet=abs(r-1.017)+hair*.54;
  let gold=astLine(facet-.043,.0023,aa)+.84*astLine(facet,.016,aa);
  let bridge=astBand(abs(d.x),1.07,1.76,aa)*astLine(d.y,.0011,aa);
  tracery+=.38*bridge+astLine(hair,.0013,aa)*astBand(r,.746,.96,aa)*.65;
  tracery+=astLine(abs(r-.763)+hair*.37-.022,.0017,aa);
  let sector=abs(fract(4.*turn+.5)-.5);
  let fill=1.-smoothstep(.44*charge,.44*charge+.009,sector);
  let band=astLine(r-.878,.004,aa);
  col+=band*mix(frost*.092,mix(frost,brass,.82*locked),fill)*smoothstep(.014,.07,sector);
  let focus=mix(.52,.212,charge*(2.-charge));
  let p=r-focus;
  let pointer=astLine(p-hair*.91,.0026,aa)*astBand(hair,0.,.042,aa);
  let diamond=astLine(abs(r-focus-.061)+hair*.62-.022,.002,aa);
  tracery+=astLine(p,.0014,aa)*astBand(sector,.15,.36,.008)*.7;
  tracery+=astLine(hair,.0012,aa)*astBand(p,.096,.165,aa)*.61;
  col+=mix(pearl,brass,locked)*(pointer+diamond)+frost*tracery+brass*gold*.86;
  col+=locked*(.75+.25*sin(spin*8.))*brass*astStar(vec2f(hair,r-.878),.036)*.91;
  return mix(c,col,saturate(scope.w));
}
fn exposurePulse(colour:vec3f,uv:vec2f,aspect:vec2f,origin:vec3f,phase:vec3f)->vec3f {
  let delta=(uv-origin.xy)*aspect;
  let r=length(delta)/clamp(origin.z,.062,.67);
  let halo=exp2(-1.8*r*r);
  let centre=exp2(-9.4*r);
  let iris=phase.x*(.31-.23*halo);
  let pulse=.133*phase.x+.72*phase.y+phase.z;
  let transmitted=colour*(1.-iris+.39*pulse*halo);
  let cool=mix(vec3f(.36,.59,.85),vec3f(.45,.68,1.),saturate(phase.z*2.));
  return transmitted+cool*pulse*(.042+.74*halo+1.45*centre)+vec3f(1.32,1.1,.92)*centre*phase.z;
}
fn blurSample(tex:texture_2d<f32>,smp:sampler,uv:vec2f,dir:vec2f,scales:vec2f)->vec3f {
  return .25*(textureSampleLevel(tex,smp,uv+dir*scales.x,0.).rgb+3.*textureSampleLevel(tex,smp,uv+dir*scales.y,0.).rgb);
}
`

export const opticsFragment = `
fn skyOptics(tex:texture_2d<f32>,smp:sampler,uv:vec2f,dimensions:vec2f,view:vec4f,scope:vec4f,origin:vec3f,phase:vec3f,
             ripple:vec4f,blur:vec4f,air:vec2f,shelter:vec4f,depth:f32,m0:mat4x4f,m1:mat4x4f,m2:mat4x4f,m3:mat4x4f,m4:mat4x4f)->vec4f {
  let aspect=vec2f(view.x,1.);
  var v=uv;
  var offset=vec2f(0.);
  let matrices=array<mat4x4f,5>(m0,m1,m2,m3,m4);
  for(var i=0;i<i32(air.x);i++){
    let m=matrices[i/2];
    let p=m[(i%2)*2];
    let shape=m[(i%2)*2+1];
    let d=(uv*aspect-p.xy)/p.z;
    let rr=dot(d,d);
    if(rr>=1.){continue;}
    let radial=sqrt(max(1e-7,rr)); let n=d/radial;
    let clock=shape.x;
    let swirl=sin(6.4*d.x+3.6*d.y+clock*1.3)*cos(5.8*d.y-2.2*d.x+clock*.87);
    let wave=radial-shape.y+.082*swirl;
    let compression=exp2(-wave*wave*36.)-.72*exp2(-52.*(wave-.225)*(wave-.225));
    let heat=sin(17.*d.y+clock*1.84+swirl*2.)*.38+.62*swirl;
    let gate=smoothstep(.083,shape.y*.71,radial)*(1.-smoothstep(.78,1.,radial));
    let exposed=smoothstep(shape.z-.54,shape.z+.23,depth);
    offset+=(n*(compression+.47*heat)+vec2f(n.y,-n.x)*(.57*heat))*gate*exposed*p.w;
  }
  if(ripple.w>0.){
    let delta=(uv-ripple.xy)*aspect;
    let r=length(delta)+.00001;
    let x=(r-ripple.z)/max(blur.w,.0001);
    v-=delta/r/aspect*(x*exp(-x*x)*2.33*ripple.w);
    let ratio=r/max(.0001,ripple.z);
    if(ripple.w>.004&&ripple.z>.02&&ratio<1.1&&ratio>.21){
      let n=delta/r;
      let curl=sin(n.x*12.+17.*air.y)*sin(n.y*16.-12.24*air.y);
      let edge=(ratio-.78+.057*curl)*6.;
      let fade=smoothstep(.004,.039,ripple.w)*smoothstep(.026,.135,ripple.z);
      offset+=(n*edge+vec2f(n.y,-n.x)*curl*.33)*exp2(-edge*edge)*fade*.0165;
    }
  }
  let edgeDist=min(uv,vec2f(1.)-uv)*aspect;
  var gain=smoothstep(.001,.036,min(edgeDist.x,edgeDist.y));
  if(shelter.w>0.){
    let scale=vec2f(1.,.49)/max(.005,shelter.z);
    let actor=(uv*aspect-shelter.xy)*scale;
    gain*=smoothstep(.61,1.26,min(length(actor),length(actor+offset*scale)));
  }
  v+=(offset/aspect)*(gain*inverseSqrt(1.+dot(offset,offset)*2150.));
  let s=blur.z*saturate(distance(v,blur.xy)/.4);
  let noise=fract(52.9829189*fract(dot(dimensions*uv,vec2f(.06711056,.00583715))));
  let scales=s*(vec2f(-.2,-.08)+vec2f(noise*.1));
  var fringe=(v-vec2f(.5))*(s*.05);
  if(scope.w>.001){
    let sd=v-scope.xy;
    let sr=length(sd*aspect)/max(scope.z,.001);
    let inside=1.-smoothstep(.89,1.,sr);
    let edge=smoothstep(.57,.98,sr)*inside;
    let bend=(.156+.031*view.z)*inside*(1.-.46*sr*sr)+.032*edge;
    v=scope.xy+sd*(1.-scope.w*bend);
    fringe+=sd*(.014*scope.w*edge);
  }
  var col:vec3f;
  if(abs(blur.z)+scope.w<.00001){col=textureSampleLevel(tex,smp,v,0.).rgb;}
  else {
    let center=v-blur.xy;
    col=vec3f(blurSample(tex,smp,v,center,scales).r,blurSample(tex,smp,v+fringe,center,scales).g,
              blurSample(tex,smp,v+fringe*2.,center,scales).b);
  }
  if(scope.w>.001){col=scopeOverlay(col,uv,scope,vec4f(view.x,dimensions.y,view.zw));}
  if(phase.x+phase.y+phase.z>.001){col=exposurePulse(col,uv,aspect,origin,phase);}
  return vec4f(col,1.);
}
${optics}`

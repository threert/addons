import { common } from './constants.ts'

const descent = /* wgsl */ `
${common}
fn rotate2(q:vec2f, theta:f32) -> vec2f {
  let s=sin(theta);
  let c=cos(theta);
  return vec2f(q.x*c-q.y*s,q.x*s+q.y*c);
}

fn cylinder(ro:vec2f, rd:vec2f, radius:f32) -> vec2f {
  let a=dot(rd,rd);
  let b=dot(ro,rd);
  let c=dot(ro,ro)-radius*radius;
  if(a<1e-9) { return select(vec2f(1.,-1.),vec2f(-1e5,1e5),c<0.); }
  let disc=b*b-a*c;
  if(disc<0.) { return vec2f(1.,-1.); }
  let s=sqrt(disc);
  return vec2f(-b-s,-b+s)/a;
}

// The solid ellipsoid and the bent, turbulent wake use separate intersections.
// Both are attenuated later by the air between their own depth and the camera.
fn descent(ro:vec3f, rd:vec3f, startD:f32, endD:f32, t:f32, head:f32, gain:f32,
  grain:texture_3d<f32>, grainS:sampler, cover:ptr<function,f32>) -> vec4f {
  let hit=cylinder(ro.xz,rd.xz,7.9);
  var lo=max(startD,hit.x);
  var hi=min(endD,hit.y);
  let foot=max(0.,head);
  if(lo>=hi || max(ro.y+lo*rd.y,ro.y+hi*rd.y)<foot || min(ro.y+lo*rd.y,ro.y+hi*rd.y)>30.) {
    return vec4f(0.);
  }
  let beat=.64*sin(18.6*t)+.36*sin(29.1*t+1.3);
  let cy=head+1.98;
  let bend=dropPath(cy);
  let centre=vec3f(bend.x,cy,bend.y);
  let size=vec3f(1.92+.13*beat,1.98,1.86+.11*beat);
  let o=(ro-centre)/size;
  let v=rd/size;
  let vv=dot(v,v);
  let dc=-dot(o,v)/vv;
  let nearest=o+dc*v;
  let miss=length(nearest);
  let faceD=dc-sqrt(saturate(1.-miss*miss)/vv);
  var fire=vec3f(0.);
  var solid=0.;
  var depth=hi;
  if(miss<1.24 && faceD>lo && faceD<hi) {
    let n=o+v*faceD;
    let lava=textureSampleLevel(grain,grainS,vec3f(n.xz*.29,n.y*.26+t*.98),0.).rg;
    let flint=textureSampleLevel(grain,grainS,vec3f(n.zx*.67,n.y*.44+t*1.72)+lava.x*.19,0.).rg;
    let tear=(lava.x-.5)*.32+(flint.x-.5)*.136;
    let bottom=smoothstep(-.99,-.53,nearest.y);
    let rear=smoothstep(.04,.9,nearest.y);
    let r=miss+tear*bottom+rear*(.13+.24*(flint.y-.5));
    let y=ro.y+rd.y*faceD;
    solid=(1.-smoothstep(.934-.39*rear,1.,r))*smoothstep(foot,foot+.07,y)*smoothstep(0.,.27,hi-faceD)*smoothstep(.46,2.6,faceD);
    let split=smoothstep(.17,.69,lava.y+.51*flint.y-.31*n.y+.17*n.x-.33);
    var molten=nearest-vec3f(.054,-.09,.031);
    molten.x+=rear*(.26+.35*(lava.y-.5));
    molten.y*=1.-rear*.64;
    let seed=length(molten)+tear*.83;
    let coal=1.-smoothstep(.37,.62,seed+.09*split);
    let deep=1.-smoothstep(.09,.36,seed);
    let lip=smoothstep(.65,.805,r+.12*(flint.y-.48))*(1.-smoothstep(.88,1.,r));
    let gap=1.-smoothstep(.065,.159,abs(seed-.595-.084*n.x-.088*(flint.y-.5)));
    let fracture=gap*smoothstep(.07,.61,split+.42*lava.x-.24);
    let crust=(.19+2.47*saturate(lava.y+flint.x-.58))*(1.-fracture);
    let bow=lip*(.52+3.05*split)*(1.-.86*rear);
    fire=vec3f(1.,.004,.007)*(crust+bow);
    fire+=vec3f(7.8,.22,.046)*coal+vec3f(5.7,2.25,.74)*deep;
    fire*=solid;
    depth=faceD;
  }
  let lower=max(foot,head+1.43);
  if(abs(rd.y)>.0001) {
    let ends=(vec2f(lower,30.)-ro.y)/rd.y;
    lo=max(lo,min(ends.x,ends.y));
    hi=min(hi,max(ends.x,ends.y));
  }
  var through=1.;
  var wake=vec3f(0.);
  let stride=max(.122,(hi-lo)/72.);
  let shift=t-1.14;
  for(var j=0; j<72 && through>.018 && lo<hi; j++){
    let dl=min(hi-lo,stride);
    let d=lo+.5*dl;
    lo+=stride;
    let p=ro+rd*d;
    let y=p.y;
    let u=y-head;
    let q=p.xz-dropPath(y);
    if(dot(q,q)>10.24 || y<lower){ continue; }
    let z=y+32.7*shift;
    let fast=y+48.6*shift;
    let bill=textureSampleLevel(grain,grainS,vec3f(rotate2(q,-t*3.18)*.155,z*.076),0.).rg;
    let roll=textureSampleLevel(grain,grainS,vec3f(q.yx*.284,fast*.129)+bill.y*.16,0.).rg;
    let fold=textureSampleLevel(grain,grainS,vec3f(q*.471,z*.178)+roll.x*.16,0.).rg;
    let noise=1.2*(bill.x-.5)+.64*(roll.x-.5)+.35*(fold.y-.5);
    let phase=1.15*z+1.1*sin(z*.587+1.18)+noise*2.9;
    let hook=vec2f(cos(phase),sin(phase))*(.32+.45*bill.y);
    let flank=length(q-hook+.57*(roll-.5));
    let edge=length(q)-noise*.89;
    let pulse=smoothstep(-.43,.71,sin(.87*z+.72*sin(z*.63)+2.8*noise));
    let tongue=1.-smoothstep(.19,.63+.34*pulse,flank-.39*noise);
    let cuff=1.-smoothstep(.06,.29,abs(edge-1.12-.24*bill.x));
    let bank=1.-smoothstep(.55,1.65+.41*pulse,edge);
    let seam=sin(1.88*fast+1.48*q.x-.92*q.y+4.57*noise+1.19*bill.y);
    let ember=smoothstep(-.44,.31,seam+.47*(fold.x-.5));
    let ribs=smoothstep(.08,.76,noise+.48*bill.y+.22*roll.y);
    let flame=bank*(.11+.67*pulse+.92*noise)+tongue*(1.94+2.23*pulse)+cuff*ribs*1.47;
    let light=max(0.,flame)*(.042+.958*ember);
    var heat=vec3f(1.65,.007,.009)*light+vec3f(.71,.098,.014)*max(0.,light-1.74);
    heat+=vec3f(2.7,.076,.014)*ribs*cuff*ember*ember;
    let soot=1.-smoothstep(1.48,2.58,edge-.38*(roll.y-.5));
    let dens=.31*soot+1.38*bank+.95*tongue+.74*cuff*ribs;
    var fade=smoothstep(1.43,3.57,u)*smoothstep(0.,1.3,y)*(1.-smoothstep(22.5,29.6,y+noise*1.97));
    fade*=smoothstep(.38,2.7,d)*smoothstep(0.,.27,endD-d);
    let alpha=1.-exp(-dens*fade*dl);
    wake+=through*alpha*(heat+vec3f(.018,.006,.016));
    if(through>.68 && alpha>.001) { depth=min(depth,d); }
    through*=1.-alpha;
  }
  *cover=gain*(1.-(1.-solid)*through);
  return vec4f((fire+wake*(1.-solid))*gain,depth);
}

fn lipFlash(ro:vec3f,rd:vec3f,startD:f32,endD:f32,t:f32,gain:f32) -> vec4f {
  let hit=cylinder(ro.xz,rd.xz,10.6);
  let d=select(hit.y,hit.x,hit.x>=startD);
  if(hit.x>hit.y || d<startD || d>endD) {return vec4f(0.);}
  let p=ro+rd*d;
  if(p.y<16. || p.y>26.) {return vec4f(0.);}
  let sector=(atan2(p.z,p.x)+3.141593)*1.9098593;
  let key=floor(sector);
  let phase=t*(3.71+.44*sin(key*7.31))+key*.413;
  let seed=fract((key+1.7)*.618034+floor(phase)*.731);
  let x=(fract(sector)-.5)*5.55+(seed-.5)*1.23;
  let a=fract(phase);
  let spread=1.-smoothstep(.74,1.94,abs(x));
  let burst=smoothstep(0.,.09,a)*(1.-smoothstep(.31,.91,a))*(.31+.69*sq(cos(7.1*a)));
  let y=p.y-20.95-2.85*(seed-.5)-x*(1.37*seed-.66);
  let zig=.26*sin(2.67*x+key)+.114*sin(7.7*x+35.*seed)+.045*sin(16.7*x+key)+.064*abs(sin(12.*x+seed));
  let e=abs(y-zig);
  let corona=exp2(-sq(e/.39))+.31*exp2(-sq(e/1.17));
  let arc=exp2(-sq(e/.077))*smoothstep(.02,.38,spread);
  let light=vec3f(1.39,.19,.25)*arc+vec3f(.46,.021,.041)*corona;
  return vec4f(light*(gain*burst*spread*smoothstep(.3,3.,d)*smoothstep(0.,.42,endD-d)),d);
}
`

// Integrate the storm (60 x 48 x 60 m) front to back. Each step combines the
// pressure field with two rotating turbulence frames, heat and self-occlusion.
export const air = /* wgsl */ `
fn vesperAir(roWS:vec3f, deltaWS:vec3f, viewZ:f32, sceneZ:f32, pixel:vec2f, t:f32, storm:vec4f,
  grain:texture_3d<f32>, grainS:sampler, grid:texture_3d<f32>, gridS:sampler) -> vec4f {
  let handedness=vec3f(1.,1.,-1.);
  let ro=roWS*handedness;
  let rd=normalize(deltaWS)*handedness;
  let surface=sceneZ*length(deltaWS)/max(.0001,-viewZ);
  // The capture integrates through distant debris inside the storm. Keep
  // ordinary depth clipping for the actor, nearby walls and close-up views.
  let hitPoint=ro+rd*surface;
  let inStorm=max(1.-smoothstep(19.,29.,length(hitPoint.xz)),smoothstep(1.,5.,hitPoint.y));
  let wall=surface+52.*inStorm*smoothstep(7.,16.,surface);
  let corner=vec3f(-30.,-4.6,-30.);
  let bounds=vec3f(60.,48.,60.);
  let inv=1./(rd+1e-7);
  let a=(corner-ro)*inv;
  let b=a+inv*bounds;
  let aa=min(a,b);
  let bb=max(a,b);
  var enter=max(.04,max(aa.x,max(aa.y,aa.z)));
  var leave=min(wall,min(bb.x,min(bb.y,bb.z)));
  if(leave<=enter) {return vec4f(0.);}
  let jitter=fract(52.982*fract(dot(pixel,vec2f(.06711056,.00583715))));
  let L=normalize(vec3f(-.49,.77,.47));
  let sun=pow(saturate(dot(rd,L)),5.);
  let age=t-1.68;
  let gate=saturate((9.1-t)*.81);
  let surge=smoothstep(-.035,.022,age)*exp(-max(0.,age)*5.4);
  let spin=smoothstep(.12,.46,age)*(1.-smoothstep(5.03,6.57,age));
  let mature=smoothstep(.89,1.48,age)*spin;
  let wind=windClock(t)*storm.y;
  let head=25.*(1.-max(0.,(t-1.14)/.54));
  let plunge=smoothstep(1.,1.18,t)*(1.-smoothstep(.05,.47,age));
  let nearEye=1.-smoothstep(2.,9.,length(ro.xz));
  let openEye=smoothstep(.45,1.03,t)*(1.-smoothstep(1.69,2.74,t));
  let onset=smoothstep(.04,.75,t);
  let breakup=smoothstep(7.,8.84,t);
  let irisGate=smoothstep(.21,1.,t)*(1.-smoothstep(1.25,2.18,t));
  let ringGate=smoothstep(-.03,.03,age)*(1.-smoothstep(.17,.54,age));
  let yMax=ro.y+max(rd.y*enter,rd.y*leave);
  let hull=cylinder(ro.xz,rd.xz,17.+13.*smoothstep(12.,20.,yMax));
  enter=max(enter,hull.x);
  leave=min(leave,hull.y);
  if(leave<=enter) {return vec4f(0.);}
  let detail=cylinder(ro.xz,rd.xz,10.);
  let fine=max(0.,min(leave,detail.y)-max(enter,detail.x));
  let scale=max(1.,(fine/.172+(leave-enter-fine)/.435)/145.);
  let vigil=1.-smoothstep(.055,.47,age);
  let cloudRise=smoothstep(.24,1.12,t)*(1.-smoothstep(.085,.62,age));
  var falling=vec4f(0.);
  var pulse=vec4f(0.);
  var cover=0.;
  if(plunge>0.) {falling=descent(ro,rd,enter,leave,t,head,plunge,grain,grainS,&cover);}
  if(irisGate*vigil>0.) {pulse=lipFlash(ro,rd,enter,leave,t,irisGate*vigil);}
  var trans=1.;
  var d=enter;
  var sum=vec3f(0.);
  for(var j=0;j<157 && d<leave && trans>.009;j++){
    let radius=length(ro.xz+rd.xz*d);
    var stride=scale*mix(.172,.435,smoothstep(7.5,12.5,radius));
    let y0=ro.y+rd.y*d;
    let lower=17.+13.*smoothstep(12.,20.,y0);
    if(radius>lower+1.){d+=max(stride,.25*(radius-lower));continue;}
    stride=min(stride,leave-d);
    let at=d+stride*jitter;
    d+=stride;
    let p=ro+rd*at;
    let uv=(p-corner)/bounds;
    let y=p.y;
    let h=saturate(y/30.);
    let sky=smoothstep(18.,30.,y);
    let q=p.xz-axis(y,t)*(1.-vigil);
    let r=length(q);
    let dens=textureSampleLevel(grid,gridS,uv,0.).r;
    if(dens<.001 && y<13. && r>15. && ringGate<.001) {continue;}
    if(dens<.001 && y<15. && t<.96 && cloudRise<.002) {continue;}
    let distToFloor=y;
    if(distToFloor<-.65) {continue;}
    let edge=17.+13.*smoothstep(12.,20.,y);
    var fade=(1.-smoothstep(edge-4.,edge,length(p.xz)))*smoothstep(.002,.088,min(uv.y,1.-uv.y));
    fade*=smoothstep(-.6,.03,distToFloor)*smoothstep(0.,.37,wall-at)*smoothstep(.14,1.4,at);
    fade*=mix(1.,smoothstep(2.62,5.6,at),nearEye);
    let coreWind=rotate2(q,-wind*3.36+y*.224);
    let highWind=rotate2(q,-wind*.73+.073*r);
    let under=textureSampleLevel(grain,grainS,vec3f(highWind*.033,y*.056-t*.049),0.).rg;
    let f=mix(textureSampleLevel(grain,grainS,vec3f(coreWind*.083,(y-4.87*t)*.094),0.).rg,under,sky);
    let g=textureSampleLevel(grain,grainS,vec3f(rotate2(q,-wind*1.65+y*.086)*.143,(y-2.92*t)*.167)+f.x*.16,0.).rg;
    let wisps=textureSampleLevel(grain,grainS,vec3f(highWind.yx*.31,y*.34-t*.78)+g.x*.21,0.).rg;
    let billow=(f.x-.49)*1.87+(g.y-.5)*.89+(wisps.x-.5)*.49;
    let offset=(vec3f(f.x-.5,g.x-.5,f.y-.5)+.4*(wisps.x-.5))*mix(2.25,5.65,sky)/bounds;
    let body=textureSampleLevel(grid,gridS,uv+offset,0.).r;
    var density=max(0.,mix(dens,body,.78)*(1.+billow*1.44)-.062);
    let foot=exp2(-sq(distToFloor*.27));
    let az=q/max(.01,r);
    let theta=atan2(az.y,az.x+.00001);
    let w=theta+.44*y-.18*max(y-12.,0.)-5.04*wind+1.12*(f.y-.5)+.41*sin(y*.77-t*3.2);
    let gust=sin(theta-.49*r+y*.27-3.48*wind+1.54*billow);
    let pocket=.5+.5*sin(2.*w+1.91*billow+1.06*sin(y*.63-t*3.1)+.46*gust);
    var band=saturate(pocket*(.69+.48*smoothstep(-.64,.91,gust))+.12*saturate(.57+1.38*(f.x-g.x)));
    band=mix(band,smoothstep(.21,.89,band+.23*(g.y-.5)+.13*(wisps.y-.5)),spin*.41);
    let rad=(1.66+h*3.76+sky*4.16+foot*2.04+.28*gust)*storm.x;
    let rag=sin(2.9*y+theta*3.-wind*11.+2.7*billow);
    let vapor=smoothstep(.03,.42,.24+billow*.44+.21*rag);
    let column=spin*smoothstep(y-3.,y+2.,(age-.13)*43.)*(1.-smoothstep(27.,34.,y));
    let coil=exp2(-sq((r-rad*(.76+.18*band+.31*billow+.065*rag))/(rad*.247)))*column;
    let mantle=exp2(-sq((r-rad*(1.27+.29*billow+.16*rag))/(rad*.51)))*column*vapor*(.74+.58*g.y);
    let wispy=smoothstep(.21,.67,billow+.47+.13*rag);
    var shroud=0.;
    var stormBank=0.;
    if(cloudRise>.001) {
      let baseY=mix(21.,.24,smoothstep(.29,1.54,t))+2.43*gust+3.25*billow;
      let veil=smoothstep(baseY-4.6,baseY+3.4,y)*(1.-smoothstep(20.,29.,y));
      let billows=smoothstep(-.38,.49,billow+.17*gust+.13*sin(2.1*theta+1.43*y+t*5.));
      let folds=exp2(-sq((r-7.4-1.3*gust-3.9*billow)*.219));
      stormBank=cloudRise*veil*folds*(.079+.334*billows)*smoothstep(2.3,4.6,r)*(1.-smoothstep(12.,16.,r));
    }
    if(plunge>0. && r<10.) {
      let droop=smoothstep(max(0.,head)+1.2,max(0.,head)+7.7,y+1.66*gust+1.33*billow);
      let side=2.18+2.53*h+.61*gust+1.42*billow;
      let bodyFog=exp2(-sq((r-side)/(1.03+.89*h)));
      shroud=plunge*droop*bodyFog*(.19+.94*wispy)*(.29+.71*band);
      shroud*=smoothstep(.97,2.14,r)*(1.-smoothstep(8.,10.,r))*(1.-smoothstep(23.,29.,y));
    }
    let blast=surge*exp2(-.049*r*r-.12*sq(y-1.));
    let ring=exp2(-sq((r-1.-max(0.,age)*31.)*.92)-sq(distToFloor*1.34))*ringGate;
    let iris=exp2(-sq((r-4.46-1.03*billow)*.58)-sq((y-24.32)*.57))*irisGate;
    var apron=exp2(-sq((r-5.2+1.6*billow)*.41)-sq(distToFloor*.76))*column;
    let scour=exp2(-sq((r-7.45+1.8*billow)*.29)-sq((distToFloor-.83-.67*billow)*.67))*column*saturate(.56+.61*rag+.26*billow);
    let lane=saturate(.5+.5*sin(2.*theta-.92*r-5.1*wind+1.54*billow));
    let inflow=exp2(-sq((r-7.8)*.312)-sq((distToFloor-.32-max(0.,8.-r)*.41-.55*billow)*1.08));
    apron+=scour*.81+inflow*sq(lane)*column*.79;
    var cap=0.;
    var wave=0.;
    if(y>15.) {
      wave=sin(theta*2.+.21*r-1.57*wind+1.31*(under.y-.5));
      let bank=25.+.153*r+1.33*wave+3.5*(under.y-.5)+1.75*billow;
      let shelf=exp2(-sq((y-bank)*.396))*(1.-smoothstep(18.,29.,r))*onset;
      let deck=exp2(-sq((y-34.3-.058*r-3.86*billow)*.295))*(1.-smoothstep(20.,30.,r))*onset;
      let lipR=15.2+2.4*wave+2.9*(under.x-.5);
      let roll=vec2f(r-lipR,y-bank+2.4);
      let curl=dot(roll,vec2f(cos(1.83*t),sin(1.83*t)));
      var lip=exp2(-sq(roll.x*.218)-sq((roll.y-.73*sin(curl*.9+2.1*billow))*.42));
      lip*=smoothstep(.13,.87,t)*(.26+1.42*wispy)*(.44+.56*spin);
      cap=(shelf*(.23+1.05*wispy)+deck*(.53+.71*wispy)+lip)*smoothstep(15.,18.,y);
    }
    let cut=1.-openEye*(1.-smoothstep(2.38,4.57,r+.64*billow))*smoothstep(20.,24.,y);
    let outside=smoothstep(rad*.97,rad*1.47,r);
    let tower=mantle*(.53+1.12*wispy+.2*gust)+apron*(.23+.96*wispy);
    let smoke=(tower+cap)*(1.-breakup)*saturate(1.-breakup*(.84-billow));
    density*=mix(1.,.053+.947*smoothstep(2.4,5.6,r)*smoothstep(14.,24.,y),vigil);
    density=(density*.83+coil*(.45+.63*band)+smoke+shroud+stormBank+blast*.94+ring*.71+iris*.66)*cut;
    density*=mix(1.,storm.z,smoothstep(16.,26.,y));
    if(density*fade<.0008){continue;}
    let hot=textureSampleLevel(grid,gridS,uv+offset*.65,0.).g*(1.-vigil);
    let shadow=textureSampleLevel(grid,gridS,uv+L*.029,0.).r+.61*textureSampleLevel(grid,gridS,uv+L*.072,0.).r;
    var radiance=hot*(.12+.41*band)+coil*(.22+2.41*band*band*band)+apron*sq(band)*1.31;
    radiance+=mantle*.53*sq(saturate(gust*.77+billow+.18))*wispy;
    radiance*=saturate(.39+f.y*.94+billow*.48)*(1.-sky*.59);
    radiance*=mix(1.,.085,outside*vapor)*(.42+1.34*wisps.y);
    radiance+=blast*3.7+ring*2.7+iris*(1.52+billow*1.2)*(1.-vigil);
    let back=exp2(-shadow*1.67)*(.43+.78*wispy);
    var soot=mix(vec3f(.008,.007,.014),vec3f(.084,.107,.138),back*(.57+.56*h))*(.7+.48*g.x);
    soot+=vec3f(.064,.076,.103)*sky*back*(1.+sun);
    let sculpt=normalize(vec3f(f.x-.5,billow*.92,f.y-.5)+.38*vec3f(az.x,.58,az.y));
    let ridge=saturate(.33+dot(sculpt,L)*.67)*(.49+.81*g.x);
    soot+=vec3f(.15,.174,.204)*ridge*(.4+sky+outside*.23)*saturate(smoke*2.4)*(.27+1.11*smoothstep(.33,.64,under.y));
    soot*=1.-.28*saturate(cap+shadow)*smoothstep(16.,26.,y);
    var lit=vec3f(1.55,.035,.006)*radiance+vec3f(1.53,.269,.038)*sq(max(0.,radiance-.54));
    lit+=vec3f(.93,.66,.34)*max(0.,radiance-2.35);
    lit+=vec3f(.37,.026,.012)*(hot+.56*column*exp2(-sq(r*.167))+.68*iris*(1.-vigil))*exp2(-body*1.1);
    lit+=vec3f(.39,.023,.018)*saturate(cap)*exp2(-sq((r-6.)*.179))*(irisGate*(1.-vigil)+column*.52)*(.5+.5*wave);
    if(vigil>0.) {
      let velvet=saturate(shroud*5.+iris+cap*.79+stormBank*6.);
      let cold=vec3f(.009,.006,.015)+vec3f(.062,.061,.095)*(.14+ridge)*(.25+.83*wispy);
      soot=mix(soot,cold,vigil*velvet*.88);
      let inner=exp2(-sq((r-2.75)*.72))*saturate(.17+.68*band+.56*billow);
      lit+=vigil*inner*vec3f(1.46,.008,.012)*(irisGate*saturate(iris*2.4)+plunge*shroud*1.9);
      lit+=vec3f(.56,.003,.007)*vigil*plunge*stormBank*exp2(-sq((r-4.1)*.31))*sq(band+.18);
      let flashFilter=1.-.954*vigil*saturate(blast*3.2+ring*3.1);
      lit*=vec3f(1.,flashFilter,flashFilter);
    }
    // Compensate for the shared stage's cooler shadows and per-channel
    // tonemapper. Preserve the blue-grey separation in the upper cloud deck.
    let deckFade=smoothstep(18.-.5*mature,27.-mature*3.5,y);
    soot*=mix(vec3f(1.06,1.125,1.063),vec3f(.78,.86,.78)-vec3f(.111,.107,.085)*mature,deckFade);
    lit*=1.-.24*deckFade*mature;
    let color=soot+min(lit*vec3f(1.06,.79,.76),vec3f(8.,3.7,1.65))*(1.-.67*nearEye)*storm.w;
    let alpha=1.-exp(-density*stride*.84*fade*gate);
    sum+=color*alpha*trans;
    trans*=1.-alpha;
    if(vigil>0.) {
      if(at<falling.w){falling*=vec4f(vec3f(1.-alpha*mix(.72,.141,saturate((stormBank+shroud)*9.))),1.);}
      if(at<pulse.w){pulse*=vec4f(vec3f(1.-alpha),1.);}
    }
  }
  let occlusion=cover*vigil*(1.-saturate(surge*1.2));
  var rgb=sum*(1.-.67*occlusion)+falling.rgb*storm.w+pulse.rgb;
  let red=clamp(rgb.r-.84*rgb.b,0.,1.45);
  let incandescent=smoothstep(.35,1.1,rgb.r);
  let redGain=-.04+.195*incandescent*(1.-vigil)-.11*vigil*(1.-incandescent)+.22*surge*incandescent;
  rgb+=red*vec3f(redGain,.065-.011*vigil,.05-.005*vigil);
  return vec4f(rgb,1.-trans*(1.-occlusion));
}
${descent}
`

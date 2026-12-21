export const arenaSky = `
fn arenaSky(dir: vec3f, lod: f32, sun: vec3f, clock: f32, sky: texture_2d<f32>, smp: sampler) -> vec3f {
  let elevation=asin(clamp(dir.y,-1.,1.))*.63661977;
  let uv=vec2f(atan2(dir.x,dir.z)*.15915494+.5+clock*.0006,clamp(elevation,.004,.996));
  let cloud=pow(max(textureSampleLevel(sky,smp,uv,lod).rgb,vec3f(.0001)),vec3f(1.7))*vec3f(.787412,.911408,1.)*.42;
  let f=saturate(dot(dir,sun));
  let back=vec3f(.673860,.848089,.977402)*.7;
  let shade=cloud*(1.-.6*saturate(elevation*1.4))*(1.+.9*f*f*f*f)+back*(.108*pow(f,35.));
  let haze=vec3f(.013412,.019607,.024515)+back*(.04+.1*f*f*f+.18*pow(f,14.));
  return mix(shade,haze,exp(-max(elevation,0.)*11.));
}
`

const noise = `
fn hash(p:vec2f)->f32 {
  let xy=fract(p*vec2f(123.34,456.21));
  let mid=xy*(xy+vec2f(45.32));
  let v=xy+vec2f(mid.x+mid.y);
  return fract(v.x*v.y);
}
fn hash2(p:vec2f)->vec2f {
  let n=hash(p);
  return vec2f(n,hash(p+vec2f(n*17.1)));
}
fn noise(p:vec2f)->f32 {
  let i=floor(p); let q=fract(p);
  let f=q*q*(vec2f(3.)-2.*q);
  return mix(mix(hash(i),hash(i+vec2f(1,0)),f.x),mix(hash(i+vec2f(0,1)),hash(i+vec2f(1)),f.x),f.y);
}
fn fbm(arg:vec2f)->f32 {
  var p=arg; var a=.5; var s=0.;
  for(var k=0;k<4;k++){s+=a*noise(p); p=p*2.03+vec2f(7.1); a*=.5;}
  return s;
}
fn faultNoise(u:f32,key:f32)->f32 {
  let n=floor(u);
  return mix(hash(vec2f(n,key)),hash(vec2f(n+1.,key)),fract(u))-.5;
}
fn faultAxis(x:f32,id:f32)->f32 {
  let u=x*(7.5+3.1*hash(vec2f(id,7.2)));
  return min(x*.41,.126)*(faultNoise(u,id+2.7)+.42*faultNoise(u*2.69,id+31.8)+.105*faultNoise(u*7.27,id+51.2));
}
fn aperture(x:f32,id:f32,seed:f32,taper:f32)->f32 {
  return (.031+.067*seed)*(.50+1.17*abs(faultNoise(x*9.7,id+8.)))*taper;
}
`

// Two narrow strips rise off each of the nine moving lips. The same random
// numbers and piecewise-linear axis are evaluated by the fragment pass below.
export const shaftVertex = `
fn shaftVertex(v:vec3f, phase:f32)->vec3f {
  let id=floor(v.z*.5); let wing=fract(v.z*.5)*4.-1.;
  let seed=hash(vec2f(id,13.12));
  let a=(id+(seed-.5)*.57)*.6981317+.081;
  let axis=vec2f(cos(a),sin(a));
  let extent=.62+.57*hash(vec2f(id,5.72));
  let u=v.x; let x=u*extent; let d=v.y;
  let remain=phase*extent-x;
  let taper=(1.-u)*smoothstep(0.,.16,remain);
  let gap=aperture(x,id,seed,taper);
  let root=vec2f(x,faultAxis(x,id)+wing*gap*.69);
  let spread=select(.096,.168,wing>0.)*(.76+.66*seed);
  let shaft=root+d*vec2f(.016+.063*u,spread*wing);
  return vec3f(shaft.x*axis+shaft.y*vec2f(-axis.y,axis.x),-.002-.114*d);
}
${noise}`

export const shaftFragment = `
fn shaftFragment(v:vec3f,phase:f32,clock:f32)->vec4f {
  let u=v.x; let d=v.y;
  let id=floor(round(v.z)*.5); let wing=fract(round(v.z)*.5)*4.-1.;
  let seed=hash(vec2f(id,13.12));
  let remain=(phase-u)*(.62+.57*hash(vec2f(id,5.72)));
  let gate=smoothstep(.115,.29,u)*(1.-smoothstep(.71,.992,u))*smoothstep(.004,.112,remain);
  let key=seed*16.17+wing*.68;
  let scroll=.057*clock+key;
  let crossUV=u+(.028+.021*seed)*d;
  let bands=noise(vec2f(crossUV*16.4+key,scroll));
  let fibre=noise(vec2f(crossUV*75.3+key,scroll*1.3));
  let streaks=smoothstep(.42,.89,.6*bands+.4*fibre);
  let shafts=(.052+.43*streaks+.14*pow(fibre,6.))*pow(saturate(1.-d),2.24)*(.51+.49*bands);
  let halo=exp2(-10.*d)*(.084+.28*bands);
  let scatter=vec3f(.21,.51,1.04)*shafts+vec3f(.42,.71,1.06)*halo;
  return vec4f(scatter*vec3f(1.32,1.04,.95),smoothstep(0.,.035,d)*gate*select(.48,1.24,wing>0.));
}
${noise}`

export const fracture = `
fn fracture(pos:vec3f,ro:vec3f,basis:mat3x3f,sun:vec3f,clock:f32,phase:f32,sky:texture_2d<f32>,smp:sampler)->vec4f {
  let rd=normalize(pos-ro);
  let m=(ro+rd*(-ro.z/max(rd.z,.001))).xy;
  let r0=length(m); let ang=atan2(m.y,m.x);
  let cloud=fbm(m*3.7+vec2f(.012,-.014)*clock);
  let pixel=max(.0006,fwidth(r0)*.67);
  let sector=floor(ang*1.43239449+.5);
  var cuts=vec3f(0); var shade=0.;
  var bend=vec2f(0); var sideMask=0.; var foil=0.;
  for(var j=-1;j<=1;j++){
    let id=round((sector+f32(j)+9.)%9.);
    let seed=hash(vec2f(id,13.12));
    let a=(id+(seed-.5)*.57)*.6981317+.081;
    let si=sin(a); let co=cos(a);
    let x=dot(m,vec2f(co,si)); let y=dot(m,vec2f(-si,co));
    let extent=.62+.57*hash(vec2f(id,5.72));
    let remain=phase*extent-x;
    let front=smoothstep(-.005,.055,remain)*smoothstep(.0,.026,x);
    let side=y-faultAxis(x,id);
    let origin=.145+.33*hash(vec2f(id,1.44));
    let u=x-origin;
    let signDir=select(-1.,1.,seed>.5);
    let fork=y-faultAxis(origin,id)-signDir*(u*(.44+.5*seed)+min(.066,max(0.,u)*.69)*faultNoise(u*22.,id+7.));
    let reach=.125+.19*hash(vec2f(23.,id));
    let twig=smoothstep(-.002,.012,u)*(1.-smoothstep(reach*.65,reach,u));
    let taper=saturate(1.-x/extent)*smoothstep(.0,.16,remain);
    let width=aperture(x,id,seed,taper);
    let lip=abs(side)-width;
    let fine=abs(fork)-width*.28*twig+(1.-twig)*.18;
    let gap=min(lip,fine);
    let facing=step(0.,select(fork,side,lip<fine));
    let t=max(gap,0.);
    let split=1.-smoothstep(-pixel,pixel,gap);
    let facet=(1.-smoothstep(-pixel,pixel,t-.014*taper))*facing;
    let rimLight=1.-smoothstep(.0006,.0017+pixel,abs(gap));
    let frontLight=front*(.37+.76*taper)*(.8+.32*cloud);
    let depth=saturate(.5+.5*select(fork,side,lip<fine)/max(width*select(.28,1.,lip<fine),.001));
    let lightPath=smoothstep(.24,.74,cloud*.65+.46*seed+.27*faultNoise(x*14.,id)-.06*x);
    let hot=pow(depth,5.)*(.15+1.56*lightPath);
    var illumination=mix(vec3f(.0006,.0017,.016),vec3f(.094,.36,1.03),depth*depth*.29)*split;
    illumination+=vec3f(.58,1.19,1.98)*hot*split;
    illumination+=vec3f(.37,.81,1.32)*rimLight*(.24+.82*facing)*(.28+lightPath);
    illumination+=vec3f(.08,.29,.64)*facet*(1.-split)*(.16+.78*lightPath);
    illumination+=vec3f(.034,.129,.26)*exp(-t*17.)*step(.0,side)*(.19+lightPath)*(.35+cloud);
    let shaftSeed=noise(vec2f(x*31.+id,3.17));
    let jewel=smoothstep(.57,.91,shaftSeed)*smoothstep(.12,.31,x);
    let seamLight=(.17+.48*jewel)*(.36+.64*lightPath);
    let lineDepth=saturate(1.-abs(depth-.49)*1.74);
    illumination+=split*vec3f(.23,.65,1.48)*lineDepth*seamLight;
    illumination+=vec3f(.045,.119,.256)*exp(-abs(gap)*36.)*(.48+.76*jewel);
    illumination+=rimLight*vec3f(.56,.92,1.21)*(.23+2.11*jewel);
    illumination+=vec3f(.085,.34,.91)*exp(-45.*t)*seamLight;
    cuts=max(cuts,illumination*frontLight);
    sideMask=max(sideMask,split*front);
    let lens=front*exp(-t*7.4)*(1.-split);
    foil=max(foil,lens);
    bend+=vec2f(-si,co)*lens*(facing-.44)*(.084+.24*seed);
    shade=max(shade,front*(1.-facing)*exp(-t*7.));
  }
  let centre=exp(-r0*12.)*(.36+phase*1.12);
  let refracted=arenaSky(basis*normalize(rd+vec3f(bend,0)),0.,sun,clock,sky,smp);
  let backing=(refracted*(1.+.96*foil)+vec3f(.015,.04,.066)*foil)*(1.-.76*shade)*(1.-.95*sideMask);
  let rays=pow(saturate(.48+.52*faultNoise(ang*15.6,8.2)*2.),3.);
  let cold=backing+cuts+centre*vec3f(.38,.87,1.49)*(1.+1.66*rays)+vec3f(1.67,2.45,3.66)*exp(-r0*37.);
  let cover=(1.-smoothstep(.87,1.32,r0))*smoothstep(.0,.13,phase)*saturate((foil+sideMask+centre)*4.);
  let ice=mix(vec3f(1.03,1.03,.97),vec3f(1.36,1.06,.94),smoothstep(.09,.62,cold.b));
  return vec4f(cold*ice,cover);
}
${noise}
${arenaSky}`

// Ray intersections with four spheres and a tilted dust ring give the planet,
// moons, ring shadows and solar bead parallax from every flight camera.
const celestial = `
const planet=vec4f(.40,.17,1.25,.44);
struct SphereLight {
  rgb:vec3f,
  hit:f32,
  halo:f32
}
fn ball(ro:vec3f,rd:vec3f,c:vec3f,rad:f32,L:vec3f)->SphereLight {
  let oc=ro-c; let b=dot(oc,rd);
  let disc=b*b-(dot(oc,oc)-rad*rad);
  let nearest=oc-rd*b;
  let miss=length(nearest);
  let halo=exp(-max(miss-rad,0.)/rad*7.)*saturate(dot(nearest/max(miss,.0001),L)*.8+.35);
  if(disc<0.||b>0.) {return SphereLight(vec3f(0),0.,halo);}
  let n=(oc-rd*(b+sqrt(disc)))/rad;
  let day=saturate(dot(n,L));
  let air=pow(1.-saturate(dot(n,-rd)),4.5);
  let surf=fbm(n.xy*4.+vec2f(n.z*2.));
  let gulf=fbm(n.xy*vec2f(9,18)+vec2f(surf*3.,n.z*3.));
  var col=vec3f(.0012,.0032,.009)*(.57+.52*surf+.74*gulf);
  col+=vec3f(.002,.009,.036)*smoothstep(-.46,.06,dot(n,L))*(.37+gulf*gulf);
  col+=vec3f(1.3,1.9,3.2)*pow(day,2.26)*(.35+.41*surf+.35*gulf);
  col+=vec3f(.094,.365,1.35)*air*(.016+1.58*saturate(dot(n,L)+.145));
  return SphereLight(col,1.,halo);
}
fn shepherd(col:vec3f,ro:vec3f,rd:vec3f,L:vec3f,hit:f32,clock:f32)->vec3f {
  let c=planet.xyz;
  let N=normalize(vec3f(-.39,.91,.31));
  let f=dot(rd,N);
  if(abs(f)<.004){return col;}
  let t=dot(c-ro,N)/f;
  let q=(ro+rd*t-c)/planet.w;
  let r=length(q);
  if(t<0.||r<1.10||r>2.32||(hit>.5&&dot(q,rd)>0.)){return col;}
  let angle=atan2(q.z,q.x);
  let width=smoothstep(1.14,1.39,r)*(1.-smoothstep(1.83,2.22,r));
  let body=exp2(-32.*(r-1.52)*(r-1.52))+.34*exp2(-96.*(r-1.905)*(r-1.905));
  let division=1.-.94*exp2(-2300.*(r-1.711)*(r-1.711));
  let grain=noise(vec2f(r*226.,2.41))*.71+noise(vec2f(r*65.,1.55))*.52;
  let bands=body*division*width*(.13+grain*grain);
  let lineA=exp2(-264.*abs(r-1.81))+.51*exp2(-197.*abs(r-1.276));
  let lineB=exp2(-142.*abs(r-2.094));
  let occlusion=select(1.,smoothstep(.84,1.18,length(q-L*dot(L,q))),dot(q,L)<0.);
  let flare=pow(saturate(.55+.45*sin(angle*2.-.43*clock)),8.);
  let light=mix(vec3f(.056,.168,.51),vec3f(.36,.69,1.16),smoothstep(1.23,1.99,r)+.12*flare);
  let debris=pow(saturate(noise(vec2f(angle*97.-clock*4.,r*83.))),7.)*width;
  let shine=light*(bands*(.22+.62*flare)+.69*lineA+.35*lineB+2.81*debris)*(.095+.905*occlusion);
  return col*(1.-saturate(.64*bands))+shine;
}
fn prismStars(space:vec2f,density:f32,salt:f32,magnitude:f32,rays:f32,clock:f32)->vec3f {
  let p=space*density;
  let cell=floor(p); let h=hash2(cell+vec2f(salt));
  let v=fract(p)-(vec2f(.21)+.58*h);
  let b=hash(cell+vec2f(salt+14.3));
  let px=clamp(max(length(dpdx(p)),length(dpdy(p))),.003,.31);
  let size=max(px*.84,.009+.012*b);
  let r=length(v); let glow=exp2(-r*r/(size*size));
  let tw=.5+.5*sin(clock*(2.4+h.y*4.3)+h.x*42.+space.y*4.8);
  let crest=pow(tw,9.);
  let hit=smoothstep(.46,.99,b)*(.51+.76*tw+2.8*crest);
  let s=abs(vec2f(.967*v.x-.255*v.y,.255*v.x+.967*v.y));
  let glint=exp2(-min(s.x,s.y)*1.65/size-19.*max(s.x,s.y));
  let spark=rays*smoothstep(.76,.96,b)*(.29+2.28*crest);
  let amp=(glow+.119*exp2(-r*23.))*hit+spark*(glint*2.12+.47*exp2(-r*12.));
  var tint=mix(vec3f(.16,.43,1.28),vec3f(.77,.92,1.12),h.y);
  tint=mix(tint,vec3f(.29,.61,1.14),smoothstep(.81,.97,h.x));
  return tint*amp*magnitude*(1.-smoothstep(.157,.21,r));
}
`

export const cosmos = `
fn cosmos(pos:vec3f,ro:vec3f,basis:mat3x3f,sunDir:vec3f,clock:f32,opening:vec3f,skyTex:texture_2d<f32>,smp:sampler)->vec4f {
  let rd=normalize(pos-ro);
  let m=(ro+rd*(-ro.z/max(rd.z,.001))).xy;
  let r0=length(m); let ang=atan2(m.y,m.x);
  let hole=opening.x;
  let jag=1.+.07*(noise(vec2f(ang*3.,1.3))-.5)+.05*(noise(vec2f(ang*11.,5.1))-.5)+.03*(noise(vec2f(ang*37.,9.7))-.5);
  let edge=hole*jag;
  let boundary=fbm(m*4.8+vec2f(2.54,1.93));
  let normR=r0/max(.001,edge);
  let mask=1.-smoothstep(.71,1.28,normR+.18*(boundary-.5));
  let aa=max(.0009,fwidth(r0)*.74);
  if(mask<=.001){discard;}
  let L=normalize(vec3f(-.55,.62,.56));
  let n1=(ro+rd*((4.-ro.z)/max(rd.z,.001))).xy;
  let n2=(ro+rd*((7.-ro.z)/max(rd.z,.001))).xy;
  let f1=fbm(n1*.9+vec2f(3.)); let f2=fbm(n2*.55-vec2f(5.));
  var col=vec3f(.0006,.0015,.0055);
  let ridge=fbm(n2*1.59+vec2f(f2,f1)*1.86);
  let cloudSheet=fbm(n1*3.68+vec2f(ridge,f1)*2.37);
  let wisps=pow(saturate(f1*.41+ridge*.42+cloudSheet*.36),3.87);
  col+=vec3f(.02,.09,.42)*(wisps*.58+.037*f2*f2);
  let mag=smoothstep(.42,.75,f2)*(1.-smoothstep(.2,1.6,length(n2-vec2f(-1.6,1.7))));
  col+=vec3f(.075,.115,.43)*mag*(.12+.72*cloudSheet)*.29;
  let radial=saturate(normR);
  let mist=fbm(m*vec2f(3.1,4.5)+vec2f(f1,f2)*1.82+vec2f(clock*.014,0));
  let aurora=smoothstep(.29,.94,radial)*pow(saturate(.6*mist+.47*ridge+.27*boundary),3.3);
  col+=mix(vec3f(.049,.028,.204),vec3f(.028,.19,.48),smoothstep(.39,.83,radial+.26*(f1-.5)))*aurora;
  col+=vec3f(.017,.068,.19)*exp(-abs(radial-.81)*6.)*mist*(.34+ridge);
  let sky=mix(m,n1*.224,.47);
  let wave=vec2f(.835*sky.x+.55*sky.y,.835*sky.y-.55*sky.x);
  let warp=fbm(wave*vec2f(3.11,5.4)+vec2f(-.009*clock,2.25));
  let knot=wave.y-.198+.136*sin(wave.x*3.+.76)+.325*(warp-.47)+.146*(cloudSheet-.46);
  let veinUV=vec2f(wave.x*4.8-.039*clock,knot*13.7);
  let veil=fbm(veinUV+vec2f(ridge,warp)*2.9);
  let micro=fbm(veinUV*3.73+vec2f(veil*2.7));
  let dust=knot+.124*(veil-.54)+.047*(micro-.5);
  let arm=exp2(-24.*dust*dust);
  let gap=exp2(-248.*dust*dust);
  let ribbon=exp2(-275.*(dust-.101)*(dust-.101))+.54*exp2(-362.*(dust+.073)*(dust+.073));
  let clumps=pow(saturate(.69*veil+.56*micro+.44*warp-.21),3.62);
  let hue=mix(vec3f(.017,.125,.49),vec3f(.046,.121,.48),smoothstep(-.52,.24,wave.x+.42*warp));
  col=col*(.66-.39*gap)+hue*arm*(.115+1.02*clumps)*(1.-gap*.96);
  col+=mix(vec3f(.096,.36,.91),vec3f(.15,.42,.92),smoothstep(-.72,-.18,wave.x+.39*veil))*ribbon*clumps*.68;
  col+=vec3f(.36,.49,.92)*prismStars(n2,17.4,20.7,.29,0.,clock)*(.28+1.38*arm);
  col+=prismStars(n1,8.27,8.1,.91,.13,clock)*(.42+arm*.51)*1.4;
  col+=prismStars(sky,8.64,1.11,1.09,.82,clock)*1.4;
  let drift=wave+vec2f(-.071*clock,-.014*clock);
  col+=prismStars(drift,36.2,4.03,1.07,.19,clock)*(.16+1.44*ribbon)*vec3f(.36,.68,1.12);
  let globe=ball(ro,rd,planet.xyz,planet.w,L);
  col=mix(col,globe.rgb,globe.hit);
  col+=vec3f(.067,.26,1.21)*globe.halo*(1.-globe.hit)*.37;
  let ray=normalize(planet.xyz-ro);
  let lw=normalize(L-ray*dot(ray,L));
  let s=planet.w/length(planet.xyz-ro);
  let sun=ray*sqrt(saturate(1.-s*s))+s*lw;
  let delta=(rd-sun).xy;
  let d=length(rd-sun);
  let bead=exp(-d*246.)*5.6+exp(-d*61.)*.38+exp(-abs(delta.y)*841.-abs(delta.x)*24.)*.19;
  col+=vec3f(1.39,1.77,2.08)*bead+vec3f(.065,.21,.76)*exp(-d*25.);
  col=shepherd(col,ro,rd,L,globe.hit,clock);
  let moon1=ball(ro,rd,planet.xyz+vec3f(-.78,.33,-.25),planet.w*.16,L);
  col=mix(col,moon1.rgb,moon1.hit)+vec3f(.08,.3,1.2)*moon1.halo*(1.-moon1.hit)*.25;
  let moon2=ball(ro,rd,planet.xyz+vec3f(-.50,-.16,-.45),planet.w*.075,L);
  col=mix(col,moon2.rgb,moon2.hit);
  let moon3=ball(ro,rd,planet.xyz+vec3f(-.95,-.05,.3),planet.w*.1,L);
  col=mix(col,moon3.rgb,moon3.hit);
  let rim=exp(-max(edge-r0,0.)/max(.26*saturate(hole),.001));
  col+=vec3f(.10,.42,1.8)*rim*rim*(.016+.044*boundary);
  let lens=m/max(.001,hole);
  var seam=4.; var faceID=0.; var localU=0.;
  let cell=floor(ang*2.546479+.5);
  for(var j=-1;j<=1;j++){
    let id=(cell+f32(j)+16.)%16.;
    let h=hash2(vec2f(id,5.21));
    let phi=(id+.19*(h.y-.5))*.39269908;
    let sn=sin(phi); let cs=cos(phi);
    let e=vec2f(dot(lens,vec2f(cs,sn)),dot(lens,vec2f(-sn,cs)));
    let u=e.y+(h.x-.5)*.31*(e.x-.89);
    let endFace=e.x-(.708+.263*h.x+(.82*h.y-.46)*u+.062*faultNoise(u*12.7,2.7+id)+.021*faultNoise(u*39.2,17.5+id));
    let lateral=.188*e.x+.068*h.y-abs(u)+.036*faultNoise(13.*e.x,id+3.1);
    let cut=min(min(endFace,lateral),.69*endFace+.51*lateral-.037);
    if(-cut<seam){seam=-cut; faceID=id; localU=u;}
  }
  let h=hash2(vec2f(faceID,3.6));
  let pane=1.-smoothstep(-aa,aa,seam);
  let seamGlow=1.-smoothstep(.00058,.00154+aa,abs(seam));
  let bevel=exp(-abs(seam+.004)*134.);
  let flare=smoothstep(.37,.91,noise(lens*9.76)+.31*boundary);
  let skyDir=basis*normalize(rd+vec3f((h-vec2f(.5))*.29+vec2f(localU,.67*localU)*.37,0));
  let mirrored=arenaSky(skyDir,.12,sunDir,clock,skyTex,smp);
  let filigree=pow(saturate(cloudSheet*.67+boundary*.5+mist*.37),3.5);
  var sheet=mirrored*(1.06+3.64*h.y)+vec3f(.028,.088,.174)*filigree;
  let silverCloud=pow(saturate(.83*cloudSheet+.54*boundary+.24*ridge),5.1);
  sheet+=vec3f(.15,.263,.4)*silverCloud*(.37+.81*h.x);
  sheet+=vec3f(.049,.124,.241)*exp(-abs(seam)*11.)*(.09+flare);
  sheet+=vec3f(.19,.44,.71)*bevel*(.24+.71*flare);
  col=mix(col,sheet,pane*(.65+.28*h.x));
  col+=vec3f(.59,.97,1.41)*seamGlow*(.21+1.5*flare)*(.64+.88*h.y);
  col+=vec3f(.061,.137,.255)*exp(-abs(seam)*55.)*(.32+flare);
  let iris=abs(vec2f(localU-.072*(h.y-.46),seam));
  let sparkle=exp(-length(iris)*227.)+exp(-iris.x*645.-iris.y*36.);
  col+=vec3f(1.85,2.04,2.5)*sparkle*pow(saturate(h.y+.28),5.);
  col=col*opening.y+vec3f(.5,.95,2.6)*opening.z*smoothstep(edge-.03,edge,r0);
  return vec4f(col,mask);
}
${noise}
${arenaSky}
${celestial}`

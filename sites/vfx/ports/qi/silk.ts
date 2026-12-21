import { weaveTime } from './clock.ts'

// Premultiplied linear radiance and independent absorptive coverage. Both woven
// layers use the original four-channel noise atlas, with authored mip biases.
const heat = /* wgsl */ `
fn heatS(value:f32) -> vec3f {
    let v=max(0.,value);
    return v*vec3f(1.,.261,.038)+v*smoothstep(.42,5.,v)*vec3f(.04,.29,.175);
}
fn clipSolar(c:vec4f, distanceToEye:f32, near:f32, visibility:f32) -> vec4f {
    let fade=smoothstep(near+.04,near+.49,distanceToEye);
    // Compensate for the shared linear-sRGB filmic curve. Keep the low
    // copper shadow subdued while lifting the blue scatter of hot silk.
    let amber=max(c.r-c.b,0.);
    let crest=smoothstep(.04,.65,amber);
    let rgb=c.rgb+amber*vec3f(mix(-.22,-.012,crest),.023,mix(.060,.044,crest));
    let launch=select(0.,1.-smoothstep(.012,.27,FIRE),FIRE>=0.);
    let grade=vec3f(1.)-launch*vec3f(.111,.058,.121);
    let peak=smoothstep(.88,2.7,c.r);
    let adjusted=rgb*grade*mix(vec3f(1.),vec3f(.99,1.,.948),peak);
    return min(vec4f(adjusted*visibility,c.a)*fade,vec4f(26.,22.,18.,1.));
}
`

export const velvet = /* wgsl */ `
fn copperFrag(tag:vec2f, coords:vec4f, aux:vec4f, clock:vec4f, span:vec4f, near:f32,
              visibility:f32, hazeTex:texture_2d<f32>, hazeSampler:sampler) -> vec4f {
    solarTime(clock,span);
    let k=tag.x;
    let j=tag.y;
    let u=coords.x;
    let y=coords.y;
    let x=coords.z;
    var uv:vec2f;
    var gate=1.;
    var falloff=0.;
    var glow=0.;
    var peak=0.;
    if(k<.5){
        uv=vec2f(x*.61+.41*AGE+.217*j,.37*y+.04*AGE);
        let haze=textureSample(hazeTex,hazeSampler,uv);
        let v=y+.12*(haze.r-.5);
        gate=RISE*(1.-PUSH)*(1.-smoothstep(.61,1.,u))*wakeS(u+.022,j);
        let rim=1.-smoothstep(.56,.98,abs(y));
        falloff=gauss(v*2.39)*rim*(.65+.47*haze.g);
        peak=packetS(x,j)+bowS(u,j);
        glow=gauss(v*2.08)*rim*(.68+.43*haze.r+.46*peak);
    }else if(k<1.5){
        let p=coords.xy;
        let r=length(p);
        uv=rotS(.58*p,AGE*.38)+vec2f(.024*AGE);
        let v=r+.06*(textureSample(hazeTex,hazeSampler,uv).r-.5);
        peak=select(beatS(),exp(-FIRE*6.),FIRE>=0.);
        gate=RISE*TAIL*(1.-smoothstep(.61,.997,r));
        if(FIRE<0.){gate*=min(1.,.18+nucleusS());}
        falloff=gauss(v*2.26);
        glow=gauss(v*2.42)*(.86+.38*peak);
    }else if(k<4.5){
        uv=vec2f(u*.053-.382*FIRE,y*.32);
        let h=y+.098*(textureSample(hazeTex,hazeSampler,uv).r-.5);
        gate=TAIL*coords.w*(1.-smoothstep(.6,.996,abs(y)))*smoothstep(.045,.87,u);
        falloff=gauss(h*2.21)*(1.+.16*gauss((abs(h)-.26)*6.1));
        glow=gauss(h*2.27)*(.54+.38*gauss((fract(.067*u-2.43*FIRE)-.61)*5.));
    }else{
        let intake=k>7.5;
        uv=vec2f(3.*u-.24*AGE,y*.37+.25*AGE);
        let v=y+.19*(textureSample(hazeTex,hazeSampler,uv).g-.48);
        gate=1.-smoothstep(.58,.986,abs(y));
        if(intake){gate*=RISE*(1.-PUSH)*smoothstep(.025,.23,x)*(1.-smoothstep(.78,.977,x))*.69;}
        else{gate*=1.-smoothstep(.2,.742,FIRE);}
        falloff=gauss(v*2.7)*.89;
        glow=gauss(v*2.23)*.76;
    }
    let dye=textureSample(hazeTex,hazeSampler,uv*.73+vec2f(.23));
    let soft=textureSample(hazeTex,hazeSampler,uv*1.7+.12*dye.rg);
    let low=saturate(.74*dye.r+.36*soft.g);
    let alpha=gate*falloff*(.68+.23*low);
    let wine=mix(vec3f(.052,.0017,.012),vec3f(.157,.009,.007),low);
    let copper=vec3f(.142,.014,.0025)*glow*gate*(.28+.75*low);
    return clipSolar(vec4f((wine*alpha+copper)*vec3f(.87,.95,.86),saturate(alpha)),aux.w,near,visibility);
}
${weaveTime}
${heat}
`

const gather = /* wgsl */ `
fn gatherFrag(coords:vec4f, j:f32, A:texture_2d<f32>, S:sampler, B:texture_2d<f32>, T:sampler) -> vec4f {
    let u=coords.x;
    let y=coords.y;
    let t=coords.z;
    let flow=driveS()*.69;
    var q=vec2f(t*.46+flow+j*.353,.5+y*.48);
    let jit=j*.414;
    let n=textureSample(A,S,vec2f(q.x*.52+jit,q.y*.175+.036*AGE));
    q.y+=.088*(n.r-.49)+.012*(n.g-.5);
    let texA=textureSampleBias(B,T,q,.76);
    let texB=textureSampleBias(B,T,vec2f(q.x*.69+jit+.126*AGE,1.-q.y+.04*n.r),1.15);
    let light=2.66*pow(abs(texA.r),3.42)+.46*pow(abs(texA.g),2.89)+.57*pow(abs(texB.a),3.72)+.046*texA.b;
    let glimmer=.58+.42*smoothstep(.19,.8,n.r);
    var a=heatS(light*glimmer*1.58)+vec3f(.031,.017,.004)*texB.b;
    let crest=packetS(t,j);
    let chase=packetS(t+.092,j);
    let phase=t*5.7+driveS()*3.08+j*4.4;
    let fold=.236*sin(phase)+.068*cos(t*3.71+AGE*3.45+j);
    let axis=y-fold;
    let fibre=textureSample(A,S,vec2f(t*.31+flow*.74,.14*y+j*.32));
    let lane=gauss((axis+.061*(fibre.r-.5))*27.)+.63*gauss((axis-.13-.075*cos(phase))*52.);
    let pilot=bowS(u,j);
    a+=heatS((.58+crest*1.65+pilot*2.18)*lane+.11*gauss(axis*5.3)*(.61+fibre.r));
    let gate=(1.-smoothstep(.68,1.,abs(y)))*(1.-smoothstep(.77,1.,u));
    var pulse=.82+.126*cos(AGE*8.1+u*5.2+j*3.7)+1.27*crest+.46*chase;
    pulse=mix(1.57+2.3*pilot,pulse,smoothstep(.185,.317,AGE-launchS(j)));
    let streak=gauss(axis*5.8)*crest+gauss((axis+.22)*14.)*chase;
    a+=heatS((.35+.69*fibre.r)*streak+pilot*(.43*gauss(y*3.6)+.69*gauss(axis*6.4)));
    let amp=(1.06+2.35*gauss(t*9.))*(.74+.66*POWER)*pulse*select(1.,.78,j>1.5);
    let edge=gauss((abs(y+.052*sin(phase))-.57-.088*cos(AGE*2.3+u*5.8))*57.);
    a+=heatS(edge*pow(abs(.5+.5*cos(6.*t+5.*AGE+j)),2.)*.58);
    let veil=gate*RISE*(1.-PUSH*.81)*wakeS(u,j);
    let ink=veil*gauss(y*1.55)*(.14+.14*fibre.r+.05*crest);
    let copper=vec3f(.182,.004,.011)*(.23+.63*fibre.g+fibre.b);
    var color=a*amp*veil;
    color/=1.+.064*color.r;
    color*=mix(vec3f(1.,.48,.42),vec3f(1.,.96,.91),smoothstep(.22,2.8,color.r));
    return vec4f(color+copper*ink,ink);
}
`

// Dual plasma coils use explicit Cartesian gradients across the polar seam.
const core = /* wgsl */ `
fn heart(xy:vec2f,projectedAxis:vec2f,A:texture_2d<f32>,S:sampler,B:texture_2d<f32>,T:sampler) -> vec4f {
    let t=AGE*3.24;
    let r=length(xy);
    let a=atan2(xy.y,xy.x+1.e-6)/TAU_S+.5;
    var hot=heatS(9.*gauss(r*18.)+2.7*gauss(r*10.)+.31*gauss(r*4.6)+.056*gauss(r*1.65));
    hot+=vec3f(1.,.7,.38)*1.7*gauss(r*22.);
    if(FIRE>=0.){
        let blow=exp(-8.82*FIRE);
        let q=rotS(xy,-.09);
        let flare=gauss(q.y*81.)*gauss(q.x*2.34)+gauss(q.y*12.)*gauss(q.x*1.76)*.21;
        let size=.521+.058*blow+.011*sin(17.2*FIRE);
        let p=xy/size;
        let slope=length(projectedAxis);
        let axis=projectedAxis/max(.0001,slope);
        let along=dot(p,axis);
        let across=dot(p,vec2f(-axis.y,axis.x));
        let visible=smoothstep(.018,.17,slope);
        let join=visible*smoothstep(-.29,.69,along);
        let shellP=p-axis*max(0.,along)*join*.73;
        let d=length(shellP)+.19*join*smoothstep(.03,1.49,along);
        let h=sqrt(saturate(1.-d*d));
        let surface=shellP*(1.-.28*h)-axis*join*(FIRE*.83);
        let veins=textureSample(A,S,rotS(surface*.46,.94*FIRE)+vec2f(-.72,.37)*FIRE);
        let lens=textureSample(A,S,rotS(surface*.28,2.1*h-FIRE)+vec2f(.43,-.18)*FIRE+.087*veins.rg);
        let rim=d+.043*(veins.r-.5)+.036*(lens.g-.5);
        let body=1.-smoothstep(.86,1.04,rim);
        let facing=saturate(.51+.36*p.y-.28*p.x+.41*(veins.r-.5));
        let caustic=gauss((rim-.92-.048*sin(a*TAU_S*3.+FIRE*7.))*38.);
        let band=gauss((rim-.803+.19*(lens.r-.5))*18.);
        let glint=gauss((rim-.98)*17.)*(.27+3.*facing)+caustic*(.4+2.12*lens.r);
        var sphere=heatS(body*(.17+.35*h+.74*facing*veins.b+.96*band*veins.g)*(1.-.83*join)+glint*(1.-.69*join));
        let core=length(p-axis*max(0.,along)*join*.69);
        sphere+=(vec3f(1.,.74,.38)*gauss(core*2.6)*3.25+heatS(gauss(core*1.94)*3.15))*(1.-.83*join);
        sphere+=vec3f(.72,.159,.013)*gauss((d-1.)*3.63)*(.32+.87*facing)*(1.-.74*join);
        let lip=abs(across)+.054*(veins.g-.5)-mix(.91,.60,smoothstep(0.,1.46,along));
        sphere+=heatS(join*(.33+.89*lens.g)*gauss(lip*17.))*(1.-smoothstep(.84,1.47,along));
        hot=hot*(.56+.76*blow)+sphere*(.90+.22*blow)+heatS((.17+1.76*blow)*flare+blow*gauss(r*2.64)*.28);
        hot/=1.+.057*hot.r;
        let fade=1.-smoothstep(.74,1.,r);
        return vec4f(hot*TAIL*fade,.91*body*TAIL*(1.-.99*join)*fade);
    }
    var plasma=vec3f(0.);
    for(var k=0;k<2;k++){
        let j=f32(k);
        let p=rotS(xy,2.6*j+select(-1.13,.82,k==0)*t);
        let n=textureSample(A,S,.73*p+vec2f(.23*j+.05*t));
        let z=r+.088*(n.r-.5)+.028*(n.g-.47);
        let b=vec2f(a*(1.+j)+.31*t-z*(.46+.42*j),.5+z*.86+.18*n.r);
        let l=textureSampleGrad(B,T,b,dpdx(p)*.86,dpdy(p)*.86);
        var ridges=pow(abs(l.r),4.1)*12.9+1.84*pow(abs(l.a),4.6)+n.b*n.b*1.03;
        let coils=rotS(xy,select(-1.,1.,k==0)*r*8.+t*select(-1.1,.92,k==0));
        let flame=textureSample(A,S,.52*coils+vec2f(.17*n.r+.17*j));
        ridges+=gauss((z-.262-.088*sin(TAU_S*a*3.+t*3.+j*3.7))*147.)*(.36+n.r);
        ridges+=gauss((flame.r-.57)*94.)*1.86+flame.b*flame.b*.58+5.84*pow(abs(flame.a),4.77);
        let filament=.331+.071*sin(TAU_S*a*2.+t*1.34+2.3*j)+.035*cos(TAU_S*a*5.-t);
        ridges+=gauss((r-filament)*262.)*(1.26+3.4*flame.g);
        plasma+=heatS(ridges*(.34+.74*n.r))*(1.-smoothstep(.29,.54,z));
        plasma+=heatS((gauss((z-.412)*248.)*1.49+.21*gauss((z-.405)*43.))*saturate((n.r-.24)*2.8));
    }
    hot+=plasma*(.72+.45*POWER);
    hot+=heatS((.25+.36*POWER)*gauss(r*3.7)+.88*gauss((r-.46+.38*fract(AGE*2.52))*53.)*gauss((fract(AGE*2.52)-.51)*3.8));
    let pulse=beatS();
    let shell=gauss((r-.484)*6.26)*(.22+.11*cos(a*18.85+AGE*9.))*RISE;
    let shadow=vec3f(.16,.0034,.017)*shell;
    hot*=vec3f(1.,.72,.63)+vec3f(.47,.58,.46)*pulse;
    return vec4f(shadow+hot*RISE*nucleusS()*(1.+.58*PUSH)*(1.-smoothstep(.73,1.,r)),shell);
}
`

const pressure = /* wgsl */ `
fn streamFrag(coords:vec4f, front:f32, j:f32, A:texture_2d<f32>, S:sampler, B:texture_2d<f32>, T:sampler) -> vec4f {
    let t=FIRE;
    let z=coords.x;
    let y=coords.y;
    let s=z*.052-t*2.76;
    let rise=gauss((fract(.067*z-t*2.43)-.61)*4.84);
    let k=(1.01+.38*rise+.74*exp(-t*10.)+.41*front)*TAIL*coords.w;
    let n=textureSample(A,S,vec2f(s*.85,.5+.27*y+j*.23));
    let l=textureSampleBias(B,T,vec2f(s*.65+.091*j,.5+y*.46+.067*(n.r-.5)),.67);
    let v=y+.064*(n.r-.5)+.015*(n.g-.5);
    var col=vec3f(0.);
    if(j==0.){
        let body=gauss(v*3.85)*(.153+.65*n.a+1.31*l.g*l.g);
        let mouth=smoothstep(.10,.42,z)*(1.-smoothstep(1.18,7.65,z));
        let flare=mouth*mix(1.,.57,smoothstep(.36,2.74,z));
        let halfCore=1./18.2+.137*flare*(.96+.057*rise+.058*l.g);
        let core=gauss(v/halfCore)*(2.22+2.46*l.r);
        let shoulder=.103*flare;
        let inner=gauss((v-.165+.045*n.r-shoulder)*43.)+gauss((v+.135-.038*n.b+shoulder)*48.);
        let lanes=vec2f(.136*z-4.51*t,.23*y+.117*n.r);
        let streak=textureSample(A,S,lanes);
        let edge=abs(v)-.296+.093*streak.r-.097*front-.069*flare;
        var lineGlow=gauss(edge*38.)*(.11+1.94*streak.b+1.36*front);
        lineGlow+=gauss((edge-.107+.05*n.g)*61.)*(.27+2.41*streak.a)*rise;
        let crest=gauss((abs(v)-.385+.093*streak.g)*29.)*pow(saturate(streak.a+.25*l.g),3.);
        col=heatS(body+core+inner*(.56+2.63*l.a)+lineGlow+crest*(.41+1.42*rise+1.83*front))+vec3f(1.,.81,.55)*gauss(v*29.)*.63;
    }else if(j==1.){
        let haze=gauss(v*2.16)*(.021+.041*l.b+.037*n.a);
        col=heatS(haze+gauss(y*2.4)*2.68*pow(abs(l.a),4.));
    }else{
        var f=(3.01*pow(abs(l.r),4.2)+1.81*pow(abs(l.g),4.4)+.025*l.b+1.75*pow(abs(l.a),4.5))*(.29+1.4*n.r);
        f+=gauss((v+.107*sin(s*4.6+j))*31.)*(.39+1.35*n.a);
        col=heatS(f)*(.21+.79*smoothstep(.03,1.5,z))*(1.-smoothstep(16.,46.,z));
    }
    let root=select(select(smoothstep(.088,.48+.31*hashS(j),z),smoothstep(.09,.78,z),j==1.),smoothstep(.026,.235,z),j==0.);
    col*=k;
    col/=1.+.052*col.r;
    return vec4f(col*root*(1.-smoothstep(.75,1.,abs(y))),0.);
}
fn pressureFrag(coords:vec4f, aux:vec4f, screen:vec2f, gap:f32,
                A:texture_2d<f32>, S:sampler, B:texture_2d<f32>, T:sampler, scene:texture_2d<f32>, sceneS:sampler) -> vec4f {
    let x=coords.x;
    let y=coords.y;
    let t=FIRE;
    let life=1.-smoothstep(.19,.76,t);
    let q=vec2f(x*4.-.77*t,.386*y-1.08*t);
    let slow=textureSample(A,S,q*.5);
    let n=textureSample(A,S,q+slow.rg*.152);
    let curls=textureSample(A,S,vec2f(12.*x+.114*t,y*.71-t*1.31)+.12*n.rg);
    let v=y+(slow.r-.5)*.23+(n.r-.5)*.22+(curls.r-.5)*.091;
    let hot=textureSample(B,T,vec2f(x*5.+t*.96,.49+v*.87+.062*curls.a));
    let strands=(pow(abs(hot.r),3.8)*3.3+pow(abs(hot.a),3.7)*2.4+.074*hot.b)*gauss(v*3.3);
    var front=gauss((v+.085*(n.b-.5))*109.)*5.06+gauss(v*21.)*.31;
    front+=gauss((v+.086*(curls.r-.5))*154.)*2.86*curls.g;
    let breakup=saturate((n.r*.54+curls.g*.28+slow.g*.33-.31+.21*curls.b)*3.84-t*.91);
    var density=life*(1.-smoothstep(.68,.98,abs(y)));
    let filaments=(strands+front)*breakup*(.27+1.91*n.a+.58*curls.b);
    let mist=(.024+.46*curls.g*curls.g+.12*n.b)*gauss((v+.12)*2.2)*(.43+.78*slow.g);
    density*=smoothstep(.0,.22,gap);
    let bend=aux.xy*vec2f(.56,1.)*(.023*gauss(v*6.)+.019*mist)*(1.-t);
    let d=saturate(gauss(v*5.)*.55+mist*.62)*density;
    let back=textureSampleLevel(scene,sceneS,saturate(screen+bend),0.).rgb;
    let wisps=textureSample(A,S,vec2f(24.*x+v*.39+.14*n.a,v*.32-.84*t));
    let eject=gauss((v+.24)*2.4)*pow(abs(wisps.b),2.)*saturate(n.g+.3*curls.g-.32);
    let radial=gauss((v+.34)*2.8)*pow(abs(wisps.a),3.5)*smoothstep(.06,.24,t);
    let dust=gauss((wisps.r-.55)*68.)*pow(abs(curls.b),3.8)*gauss(v*2.86);
    var glow=heatS(1.44*filaments+eject*3.66+.46*radial+dust*9.)+vec3f(1.12,.79,.49)*mist;
    glow*=1.+.56*gauss((t-.16)*9.);
    return vec4f(glow*density+d*back,d);
}
`

export const silk = /* wgsl */ `
fn solarFrag(tag:vec2f, coords:vec4f, aux:vec4f, clock:vec4f, span:vec4f, near:f32,
        visibility:f32, A:texture_2d<f32>, S:sampler, B:texture_2d<f32>, T:sampler,
        scene:texture_2d<f32>, sceneS:sampler, screen:vec2f, eyeDepth:f32) -> vec4f {
    solarTime(clock,span);
    let k=tag.x;
    let j=tag.y;
    let p=coords.xy;
    let u=p.x;
    let y=p.y;
    let x=coords.z;
    let seed=coords.w;
    var outC=vec4f(0.);
    if(k<.5){
        outC=gatherFrag(coords,j,A,S,B,T);
    }else if(k<1.5){
        outC=heart(p,aux.xy,A,S,B,T);
    }else if(k<3.5){
        let r=length(vec2f(u*2.-1.,y));
        var light:vec3f;
        if(k<2.5){
            light=heatS(9.*gauss(r*9.)+2.1*gauss(r*5.)+.28*gauss(r*2.5))+vec3f(1.,.77,.45)*3.*gauss(r*11.);
        }else{
            light=heatS(1.17*pow(abs(1.-saturate(u)),2.2)*gauss(y*2.1));
        }
        outC=vec4f(light*x*(.54+seed)*RISE,0.);
    }else if(k<4.5){
        outC=streamFrag(coords,aux.x,j,A,S,B,T);
    }else if(k<5.5){
        if(FIRE<.76){outC=pressureFrag(coords,aux,screen,eyeDepth-aux.w,A,S,B,T,scene,sceneS);}
    }else if(k<6.5){
        let b=gauss(y*4.4)*gauss((u-.6)*4.7)*x*1.06;
        outC=vec4f(heatS(b*(.48+5.4*pow(abs(seed),2.6))),0.);
    }else if(k<7.5){
        let r=length(p);
        let flare=gauss(y*51.)*gauss(u*2.1);
        var v=gauss(r*7.7)*9.4+gauss(r*3.8)*2.07+.177*gauss(r*1.7)+flare*1.44;
        v*=(.89+1.43*beatS()+PUSH*.91)*nucleusS();
        if(PUSH>0.){
            let pinch=smoothstep(.23,.97,PUSH);
            let arc=.68-.27*pinch+.074*sin(atan2(y,u+1.e-6)*3.+4.*PUSH);
            v+=smoothstep(.08,.55,PUSH)*(2.45*gauss((r-arc)*42.)+.62*gauss((r-arc)*9.)+3.4*pinch*flare);
        }
        outC=vec4f((heatS(v)+vec3f(1.,.91,.61)*gauss(r*10.)*2.09)*RISE*(.86+.2*POWER)*(1.-smoothstep(.71,1.,r)),0.);
    }else if(k<8.5){
        let a=u*TAU_S;
        let q=vec2f(u*2.+seed+.22*x,y*.29+.35*x);
        let n=textureSample(A,S,q);
        let vort=textureSample(A,S,2.*q+.24*n.rg);
        let v=y+.155*(n.r-.5)+.045*(vort.r-.5)+.026*(vort.g-.5);
        let membrane=textureSample(B,T,vec2f(u*2.+.18*seed+.37*x,.5+.74*v));
        let arc=saturate(.32+.44*cos(3.*a+seed-x*1.56)+.45*sin(2.*a+2.*seed+x*2.)+.71*(n.g-.5));
        var gate=smoothstep(.03,.25,x)*(1.-smoothstep(.81,.972,x))*(1.-smoothstep(.6,.99,abs(y)))*RISE*(1.-PUSH);
        gate*=1.+1.03*(1.-smoothstep(.36,.62,AGE));
        let rim=gauss(v*59.)*(.28+1.44*vort.b)+gauss((v-.142)*124.)*vort.a;
        let curl=pow(abs(membrane.r),3.)*2.4+pow(abs(membrane.a),4.)*3.1;
        let energy=(rim*1.91+curl*gauss(v*2.77)+.072*gauss(v*5.))*arc*(.28+1.47*x)*gate;
        let haze=gate*gauss((v-.17)*2.52)*(.047+.195*n.r+.14*arc)*(.76+.24*POWER);
        let bend=aux.xy*vec2f(.56,1.)*(.023*gauss(v*4.5)+.01*n.r)*(1.-x);
        let base=textureSampleLevel(scene,sceneS,saturate(screen-bend),0.).rgb;
        let dye=vec3f(.134,.005,.014)*(.45+vort.g*.68)+base*vec3f(.37,.092,.13);
        outC=vec4f(heatS(energy)+haze*dye,haze);
    }else if(k<9.5){
        let axis=gauss(y*6.3);
        let head=gauss((u-.088)*12.);
        let envelope=smoothstep(.0,.086,u)*sqrS(1.-u)*x;
        var filament=heatS(axis*(2.9+4.6*head)+gauss(y*2.19)*(.24+head*.83));
        filament+=vec3f(1.,.88,.59)*head*axis*3.;
        outC=vec4f(filament*envelope,0.);
    }else if(k<10.5){
        let q=aux.x;
        let n=textureSample(A,S,vec2f(.43*u+.21*q+seed,.18*y+.24*q));
        let v=y+.18*(n.r-.5)+.19*aux.y*sin(5.83*u+seed+q*2.6);
        let film=textureSample(B,T,vec2f(u*.53+q*.26+seed,.5+.45*v));
        let gate=x*smoothstep(.0,.103,u)*(1.-smoothstep(.48,1.,u))*(1.-smoothstep(.68,.99,abs(y)));
        let head=gauss((u-.21)*6.1);
        let edge=gauss((v-.29*aux.y)*24.)*(.25+1.25*n.g);
        let spine=gauss(v*9.4)*(1.08+2.84*head+1.22*film.b);
        let fibres=(4.35*pow(abs(film.r),3.3)+2.8*pow(abs(film.a),3.8)+.42)*gauss(v*2.47);
        let glow=heatS(spine+edge+fibres)*(.77+.34*POWER);
        let ink=.48*gate*gauss(y*1.58);
        outC=vec4f(gate*glow+ink*vec3f(.119,.007,.003),ink);
    }else{
        let gate=smoothstep(.0,.12,u)*(1.-smoothstep(.39,1.,u))*x;
        let tip=gauss((u-.17)*8.1);
        let v=y+.17*sin(7.*u+.54*j);
        let glow=gauss(v*8.7)*(.92+1.69*seed+tip*2.24)+.27*gauss(v*2.34);
        outC=vec4f(heatS(glow)*gate,0.);
    }
    return clipSolar(outC,aux.w,near,visibility);
}
${weaveTime}
${heat}
${gather}
${core}
${pressure}
`

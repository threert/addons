import { weaveTime } from './clock.ts'

// Parameter-grid vertex kernel. Local Z follows the original forward vector.
// TSL consumes the first three matrix columns as world position, UV, and auxiliary data.
export const surface = /* wgsl */ `
fn solarVertex(param:vec3f, id:vec2f, clock:vec4f, span:vec4f, pivot:vec3f, basis:mat3x3f,
               eye:mat4x4f, under:f32, intake:vec3f, shotShape:vec4f) -> mat4x4f {
    solarTime(clock,span);
    wS=pivot;
    frameS=basis;
    screenS=mat3x3f(eye[0].xyz,eye[1].xyz,-eye[2].xyz);
    cameraS=eye[3].xyz;
    velvetS=under>.5;
    let kind=param.z;
    let j=id.x;
    let u=param.x;
    let y=2.*param.y-1.;
    let xy=vec2f(u*2.-1.,y);
    // Scale the intake paths about the palm without moving the emitter.
    // Undo that scale for ribbon widths, so both controls remain independent.
    if(FIRE<0.){frameS=basis*intake.y;}
    let widthScale=intake.z/max(.001,intake.y);
    let orbSize=mix(intake.x,1.,PUSH);
    if(kind==11.){blastVertex(j,u,y,id.y,shotShape.w);}
    else if(kind==10.){gustVertex(j,u,y,widthScale);}
    else if(kind==9.){firstRay(j,u,y,id.y);}
    else if(kind==8.){intakeVertex(j,u,y);}
    else if(kind==7.){
        let depth=max(.2,distance(wS,cameraS));
        let pinch=smoothstep(.28,.93,PUSH);
        let scale=(.21+.093*POWER)*(1.-.46*pinch)+.372*sin(3.14159*PUSH);
        wS+=normalize(cameraS-wS+vec3f(1.e-6))*min(.31,depth*.3)+eyeQuad(xy*scale*orbSize);
        uvS=vec4f(xy,0.,0.);
    } else if(kind==1.){
        let size=(.29+.44*POWER)*(.5+.5*RISE)*(.93+.127*beatS())*(.51+.49*smoothstep(.29,.473,onsetS())+.33*arrivalS());
        var scale=select(.79,mix(size,.218+.059*POWER,smoothstep(.32,.94,PUSH)),FIRE<0.);
        scale*=select(orbSize,shotShape.x,FIRE>=0.);
        if(velvetS){scale*=1.89;}
        if(FIRE>=0.){
            wS+=frameS[2]*.17;
            let centerVS=transpose(screenS)*(wS-cameraS);
            let beamVS=transpose(screenS)*frameS[2];
            auxS=beamVS.xy-centerVS.xy*(beamVS.z/max(.01,centerVS.z));
            scale*=.62+.38*TAIL;
        }
        wS+=eyeQuad(xy*scale);
        uvS=vec4f(xy,0.,0.);
    } else if(kind<4.){gatherVertex(kind,j,u,y,widthScale);}
    else{pressureVertex(kind,j,u,y,span.x,shotShape);}
    let z=dot(wS-cameraS,screenS[2]);
    return mat4x4f(vec4f(wS,1.),uvS,vec4f(auxS,0.,z),vec4f(kind,j,0.,0.));
}
${weaveTime}
var<private> wS:vec3f;
var<private> uvS:vec4f;
var<private> auxS:vec2f;
var<private> cameraS:vec3f;
var<private> frameS:mat3x3f;
var<private> screenS:mat3x3f;
var<private> velvetS:bool;
fn eyeQuad(p:vec2f) -> vec3f {return p.x*screenS[0]+p.y*screenS[1];}
fn inflow(u:f32,j:f32) -> vec3f {
    let t=AGE*1.57+2.6*j;
    let v=1.-u;
    var b:vec3f;
    var c:vec3f;
    var d:vec3f;
    if(j<.5){
        b=vec3f(-1.61,.33,.43);
        c=vec3f(-1.86,1.24,-.36);
        d=vec3f(.52,2.35,.11);
    }else if(j<1.5){
        b=vec3f(.18,2.21,.32);
        c=vec3f(2.59,-1.09,.19);
        d=vec3f(4.46,1.81,-.62);
    }else{
        b=vec3f(1.3,-.16,1.03);
        c=vec3f(1.02,-.93,-.25);
        d=vec3f(-1.96,-1.38,-.32);
    }
    var p=u*(3.*v*(b*v+c*u)+d*u*u);
    let amp=smoothstep(.02,.49,u);
    let phase=driveS()*2.16+3.4*u+j*2.24;
    p+=amp*vec3f(.136*sin(t+u*3.4),.161*sin(t+3.94*u),.19*cos(u*3.5+t));
    let bend=rotS(p.xy,.108*sin(phase)*smoothstep(.02,.62,u));
    return vec3f(bend*(1.+.105*(1.-smoothstep(.08,.47,onsetS()))-.062*arrivalS()),p.z);
}
fn firstRay(j:f32,u:f32,y:f32,seed:f32){
    if(AGE>.48){return;}
    let lane=floor(j/8.);
    let loose=lane>=3.;
    let k=j-lane*8.;
    let birth=select(max(0.,launchS(lane)-.048)+.044*seed,.036*seed,loose);
    let dur=select(.167+.044*hashS(j+10.),.113+.054*seed,loose);
    let q=saturate((AGE-birth)/dur);
    let a=j*2.39996+.51;
    let head=select(.75+.18*seed,.91,loose)*(1.-q*(.77+.23*q));
    let t=head+u*(.32+.22*hashS(j+1.));
    var rayPos:vec3f;
    var tangent:vec3f;
    if(loose){
        let angle=a+t*.21;
        tangent=vec3f(cos(angle),sin(angle),.31*seed-.13);
        rayPos=tangent*t*(1.65+1.29*seed);
    }else{
        let arc=min(t,1.04);
        let offset=vec3f(cos(a),sin(a),.34*cos(2.*a))*(.19+.36*seed);
        rayPos=inflow(arc,lane)+arc*offset;
        tangent=inflow(arc+.002,lane)-inflow(arc-.002,lane)+.004*offset;
    }
    let side=normalize(vec2f(-tangent.y,tangent.x)+vec2f(1.e-6));
    let radius=select(.027+.021*hashS(j+24.),.016,loose)*(1.-.76*u);
    wS+=frameS*(rayPos+vec3f(side*y*radius,0.));
    let gate=smoothstep(.0,.095,q)*(1.-smoothstep(.79,1.,q))*(1.-smoothstep(.78,1.02,t));
    uvS=vec4f(u,y,gate*select(1.,.61,loose)*(.69+.63*seed),k);
}

fn mote(u:f32,j:f32) -> vec3f {
    let a=j*2.39996;
    let seed=hashS(j+2.17);
    let r=(.75+2.88*seed)*u;
    let phi=a+(u-.1)*(.35+.61*hashS(j+7.6))+.11*u*sin(u*4.+AGE*1.3+a);
    var p=vec3f(cos(phi),sin(phi),.85*hashS(j+12.7)-.28)*r;
    if(j<18.){p=inflow(u,j-3.*floor(j/3.))+u*vec3f(sin(a),cos(a),0.)*.48;}
    if(j>=177.){
        let arc=a+(.48+.32*seed)*u+.09*sin(3.7*u+a);
        let dist=(1.28+1.93*seed)*u*(1.-.91*PUSH);
        return vec3f(cos(arc),sin(arc),.56*hashS(j+5.2)-.1)*dist;
    }
    if(j>=57.){
        let group=floor((j-57.)/10.);
        let side=group-3.*floor(group/3.);
        let angle=2.39*j+1.4*driveS()+u*1.8;
        let radius=(.18+.55*seed)*smoothstep(.004,.71,u);
        p=inflow(min(1.1,u),side)+vec3f(cos(angle),sin(angle),.44*sin(angle))*radius;
    }
    return p;
}
fn gatherVertex(kind:f32,j:f32,u:f32,y:f32,widthScale:f32){
    if(kind<.5){
        let k=1.-.94*PUSH;
        let t=u*k;
        var p=inflow(t,j);
        let tangent=normalize(inflow(t+.001,j)-inflow(t-.001,j));
        let side=normalize(vec3f(-tangent.y,tangent.x,0.));
        let binorm=cross(tangent,side);
        var f=.67*sin(t*5.2+driveS()*2.4+j*3.07)+.23*cos(t*3.8-AGE+j);
        var width=(.018+.45*pow(saturate(t*1.81),.71))*(.96+.123*sin(t*5.1+AGE*2.6+j*4.1))*(.82+.18*POWER)*(1.-.57*PUSH);
        width*=.92+.24*packetS(t,j)+.32*bowS(t,j);
        width*=mix(.41+.59*smoothstep(-.018,.155,u-leadS(j)),1.,smoothstep(.41,.6,onsetS()));
        if(velvetS){width=width*2.04+.082; f*=.72;}
        width*=widthScale;
        p+=width*y*(side*cos(f)+binorm*(sin(f)+.23*y));
        wS+=frameS*p;
        uvS=vec4f(u,y,t,f);
        auxS.x=k;
    }else{
        let seed=hashS(j+17.34);
        let speed=.44+seed*.4;
        var x=fract(speed*driveS()+hashS(j+3.97));
        let freeSpark=j>=177.;
        if(freeSpark){x=fract((.45+seed*.39)*driveS()+hashS(j+6.71));}
        else if(j>=57.){let group=floor((j-57.)/10.); x=fract(driveS()+group*.269+.17*seed);}
        var r=(1.-x)*(1.+.46*x);
        let v=select(u,0.,kind<2.5);
        let groupID=max(0.,floor((j-57.)/10.));
        let laneID=groupID-3.*floor(groupID/3.);
        let front=leadS(laneID);
        let laneAge=AGE-launchS(laneID);
        let train=j>=57. && !freeSpark && laneAge<.264;
        let tip=front+.136*seed+.047*hashS(j+3.)-max(0.,laneAge-.192)*1.67;
        r=select(r,max(0.,tip),train);
        let q=r+select(select(.14,.053,j>=57.)+.173*hashS(j+5.6),.064+.096*seed,freeSpark)*v;
        let p=mote(q,j);
        let axis=normalize(mote(q+.001,j).xy-p.xy+vec2f(1.e-6));
        var life=smoothstep(0.,.18,x)*smoothstep(.001,.087,r)*(1.-PUSH);
        if(freeSpark){ life*=smoothstep(.295,.518,AGE)*(.72+.28*cos(18.*AGE+6.28*seed)); }
        else if(j>=57.){
            life=select(life*smoothstep(.264,.322,laneAge),smoothstep(.0,.076,laneAge)*smoothstep(.007,.158,r)*(1.-smoothstep(.218,.264,laneAge)),train);
        }
        if(j<57.){life*=smoothstep(.015,.165,r-leadS(0.)+.11);}
        var scale=(.38+.61*seed)*(.51+.54*smoothstep(.05,.61,r))*select(1.,.53,j>=57.);
        if(freeSpark){scale=(.46+.49*seed)*(.6+.43*smoothstep(.03,.5,r));}
        wS+=frameS*p;
        if(kind<2.5){wS+=eyeQuad(vec2f(2.*u-1.,y)*(.068*scale));}
        else{wS+=eyeQuad(vec2f(-axis.y,axis.x)*y*.009*scale*(1.-.83*u));}
        uvS=vec4f(u,y,life,seed);
    }
}

// Pulsed paired gusts and two contracting, tilted intake wavefronts.
fn gustVertex(j:f32,u:f32,y:f32,widthScale:f32){
    let last=j>=6.;
    let lane=select(floor(j*.5),j-6.,last);
    let twin=select(j-2.*lane,0.,last);
    let wave=gustClockS();
    let cycle=select(floor(wave),7.,last);
    let key=cycle*4.+lane;
    let seed=hashS(key+13.76);
    let spread=hashS(key+2.14);
    let delay=.079*lane+.024*twin+.027*seed;
    let age=select(fract(wave)-delay,PUSH-.049*lane,last);
    let travel=select(.335+.053*spread,.68,last);
    let trail=select(.145+.032*seed,.246,last);
    if(age<=0. || age>=travel+trail || (!last && (PUSH>.73 || (lane>1.5 && seed<.38)))){return;}
    let q=saturate((age-u*trail)/travel);
    let v=(1.-q)*(1.+.44*q);
    let chirality=select(1.,-1.,hashS(key+5.7)<.5);
    let sweep=chirality*(.53+.55*seed);
    var az=select(select(select(5.18,1.72,spread>.5),3.42,lane<1.5),-.16,lane<.5);
    az+=(hashS(key+9.73)-.5)*select(1.07,.83,lane<.5)+chirality*.094*twin;
    let angle=az+sweep*(1.-v)*(1.-.31*v);
    let ray=vec2f(cos(angle),sin(angle));
    let perp=vec2f(-ray.y,ray.x);
    let normal=normalize(perp+ray*(sweep*v*(1.31-.62*v)));
    let reach=select(2.45,3.28,lane<.5)*(.84+.28*spread);
    let r=v*reach*select(1.-.84*PUSH,1.13,last);
    let taper=sqrt(saturate(4.*u*(1.-u)))*(1.-.54*u);
    let width=(.173+.075*seed)*taper*smoothstep(.0,.21,r)*(1.-.71*twin)*widthScale;
    let xy=ray*r+normal*y*width;
    let depth=r*(.15+.33*spread)+.061*sin(3.14*v)*y;
    wS+=frameS*vec3f(xy,depth);
    var envelope=smoothstep(.01,.16,q)*(1.-smoothstep(.902,1.,q))*smoothstep(.086,.328,r);
    envelope*=select(1.-smoothstep(.15,.73,PUSH),1.-smoothstep(.885,1.,PUSH),last);
    uvS=vec4f(u,y,envelope*(1.-.35*twin),seed);
    auxS=vec2f(q,chirality);
}
fn intakeVertex(j:f32,u:f32,y:f32){
    let wave=driveS();
    var x=fract(wave+.47*j);
    let draw=saturate((onsetS()-.024)/.485);
    if(j<.5 && wave<1.){x=draw*.988;}
    let seed=floor(wave+.47*j);
    let a=TAU_S*u;
    let ray=vec2f(cos(a),sin(a));
    let phase=seed*2.4+j*2.71;
    let reach=1.-x*x*.61-x*.39;
    let r=.075+(1.32+.73*POWER+.94*(1.-smoothstep(.20,.58,onsetS())))*reach;
    let ripple=.055*cos(3.*a+phase+x*2.)+.034*sin(a*5.-4.*x+phase)+.013*sin(a*12.+5.*x);
    var b=ray*r*(1.+.27*y+ripple);
    if(velvetS){b+=ray*.27*y*r;}
    let angle=phase+(.41+.45*j)*x;
    let disk=rotS(b*vec2f(1.,.68+.12*sin(phase)),angle);
    let pos=vec3f(disk,r*(.22+ray.y*.49-.16*y));
    wS+=frameS*(pos*(1.-PUSH));
    uvS=vec4f(u,y,x,phase);
    auxS=rotS(ray,angle);
}

// The discharge uses separate grids for the first blades, nine along-beam sheets,
// a pressure wave, and outward travelling sparks.
fn blastVertex(j:f32,u:f32,y:f32,seed:f32,scale:f32){
    let travel=.16+.104*seed;
    let q=(FIRE-.036*hashS(4.71+j))/travel;
    if(q<=0. || q>=1.){return;}
    let x=saturate(q-u*(.27+.13*seed));
    let reach=(.91+1.68*hashS(j+7.33))*(1.-sqrS(1.-x))*scale;
    let az=j*2.39996+.14*seed+(.093+.168*seed)*x;
    let ray=vec2f(cos(az),sin(az));
    let width=(.038+.086*seed)*sqrt(saturate(u*(1.-u)*4.))*(1.-q*.61);
    let pos=ray*(.183+reach)+vec2f(-ray.y,ray.x)*y*width;
    let z=.12+reach*(.11+.64*seed-.32*ray.y);
    wS+=frameS*vec3f(pos,z);
    uvS=vec4f(u,y,smoothstep(0.,.11,x)*(1.-smoothstep(.45,1.,q)),seed);
}
fn streamPoint(d:f32,j:f32,twist:f32) -> vec3f {
    let seed=j*2.394;
    let t=FIRE*1.13;
    let amp=(.39+.54*smoothstep(0.,5.,d))*mix(.42,1.,smoothstep(.08,1.32,d));
    let a=seed+d*.222*twist-2.86*t+.19*sin(d*.61-4.22*t+seed);
    var width=amp*(.72+.13*sin(.68*d-4.4*t+j)+.046*cos(1.28*d-6.72*t+seed));
    width*=select(.81,1.31,j>5.5);
    return vec3f(width*cos(a),width*sin(a),d);
}
fn pressureVertex(kind:f32,j:f32,u:f32,y:f32,spanX:f32,shape:vec4f){
    let t=max(0.,FIRE);
    if(kind<4.5){
        let reach=spanX*saturate(.013+t/.12);
        let d=(exp2(log2(1.+reach*.38)*u)-1.)/.38;
        let forward=frameS[2];
        // Reflection across world Z reverses the source cross product.
        let side=normalize(cross(cameraS-wS,forward)+vec3f(1.e-6,1.e-6,-1.e-6));
        let cone=smoothstep(.025,select(select(.51+.16*hashS(j),.64,j==1.),.32,j==0.),d);
        var baseWidth=(.36+.21*smoothstep(.03,2.7,d)+min(1.35,d*.004))*(.21+.79*TAIL);
        let front=gauss((d-54.*t)*.48)*exp(-t*7.8);
        let open=mix(.87,1.,smoothstep(.08,1.93,d));
        let punch=exp(-t*5.2)*smoothstep(.0,.046,t);
        var diameter=1.+(1.08+.31*front+.27*punch)*open;
        if(j<1.5){diameter*=1.+.095*open;}
        diameter*=shape.x;
        baseWidth*=mix(select(select(.31,.44,j==1.),.82,j==0.),1.,cone)*diameter;
        if(velvetS){baseWidth*=2.82;}
        if(j<1.5){
            wS+=forward*d+side*y*baseWidth*select(2.6,1.36,j==0.);
        }else{
            let p=streamPoint(d,j,shape.z);
            let scale=select(.71,.29,j>5.5)*baseWidth;
            wS+=frameS*vec3f(p.xy*(diameter*shape.y*(.19+.81*TAIL)),p.z)+side*scale*y;
        }
        uvS=vec4f(d,y,u,1.-smoothstep(.91,.997,u));
        auxS.x=front;
    }else if(kind<5.5){
        let a=u*TAU_S;
        let ray=vec2f(cos(a),sin(a));
        if(t>=.76){return;}
        let k=saturate(t/.86);
        let r=(.26+3.72*(1.-pow(abs(1.-k),2.14))+.76*(1.-exp(-t*28.))*exp(-t*5.1))*shape.w;
        let crinkle=.014*sin(9.*a+t*9.)+.017*sin(6.*a-t*7.)+.007*sin(24.*a+3.*t);
        var radius=r*(1.+y*.34+crinkle)+.027*sin(a*17.+y*4.-t*7.);
        if(velvetS){radius+=.297*y*r;}
        let plane=radius*ray;
        let z=.27+t*2.3-.64*plane.y+.30*plane.x-.22*y*r+.061*cos(5.*a+t*8.);
        wS+=frameS*vec3f(plane,z);
        uvS=vec4f(u,y,r,t);
        auxS=ray;
    }else{
        let a=j*2.39996;
        let h=hashS(j+1.22);
        let onset=hashS(j+13.5)*.16;
        let life=.21+.66*hashS(j+19.36);
        let x=saturate((t-onset)/life);
        let r=.15+(.46+hashS(j+37.14))*(1.-pow(abs(1.-x),2.2))*3.26*shape.w;
        let dir=vec2f(cos(a),sin(a));
        let z=.1+(hashS(j+4.78)-.32)*3.3*x;
        let len=.019+.158*h*h*(1.-x);
        wS+=frameS*vec3f(dir*(r+len*(2.*u-1.))+vec2f(-dir.y,dir.x)*y*.021,z);
        uvS=vec4f(u,y,smoothstep(.001,.15,x)*(1.-smoothstep(.26,1.,x)),h);
    }
}
`

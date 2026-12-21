// Clocked mesh deformation. The same computation supplies the fragment chart in a vertex varying.
// All transforms here are in the cast's metre-based right / up / forward coordinates.
export const shale = `fn shaleVertex(seed:vec3f, uv:vec2f, aux:vec4f, ctl:vec4f, chart:bool)->vec3f {
    var p=seed;
    let h=aux.x;
    let b=aux.y;
    let k=ctl.w;
    let t=ctl.y;
    let life=saturate((k-b*.58)*1.48);
    if (chart) {return vec3f(h,life,aux.w);}
    let corner=uv*2-1;
    let angle=27.*h+life*(2.+h*5.);
    let sn=sin(angle);
    let cs=cos(angle);
    let q=vec2f(cs*corner.x-sn*corner.y,sn*corner.x+cs*corner.y);
    var size=aux.z*(.22+life*life*1.64)*smoothstep(0.,.24,life);
    p.x=p.x*(.32+.72*life)+sign(p.x)*(.022+.07*life)+.036*sin(2.*angle);
    p.y=mix(-.14,p.y,life)+.125*sin(3.14*life);
    if (aux.w>3.) {
        let fly=saturate((t-3.41-.09*b)*1.79);
        let sideOfLane=select(1.,-1.,fract(aux.w*.5)>.1);
        p.x=sideOfLane*(.23+.31*h)+.08*sin(3.14*fly+aux.w);
        p.y=-.61+1.83*fly+.21*b;
        p.z=-.24-.25*fly;
        size=(.084+.121*fly)*(.75+.6*b);
    } else if(aux.w>1.) {
        let fly=saturate((t-3.20)*1.87);
        p.x=.27-.12*fly; p.y=-.28+fly*1.27;
        size=.048+.129*fly;
    }
    return vec3f(p.xy+q*size,p.z-.41*life);
}`

export const forge = `fn forgeVertex(seed:vec3f, uv:vec2f, aux:vec4f, ctl:vec4f, chart:bool)->vec3f {
    let t=ctl.y;
    let recall=ctl.x>14.5;
    let start=select(.143+.624*seed.x,3.39+.36*seed.x,recall);
    let span=select(.19+.39*aux.y,.235+.171*aux.z,recall);
    let u=saturate((t-start)/span);
    let life=smoothstep(.0,.064,u)*(1.-smoothstep(.45,1.,u));
    if (chart) {return vec3f(life,aux.x,aux.z);}
    let a=6.283185*seed.z;
    var p:vec3f;
    let q=uv*2.-1.;
    var radius=.0026+.0081*aux.x*aux.x;
    var axis:vec2f;
    if(recall){
        let r=(1.-u*u)*(.121+.73*seed.y)*(1.-.79*smoothstep(3.62,3.99,t));
        let phase=a+.65*u;
        axis=vec2f(cos(phase),sin(phase));
        p=vec3f(axis.x*r,(.34+.71*abs(axis.y))*r+.039,-.031-.18*r*aux.y);
        axis=normalize(-vec2f(axis.x,.38+abs(axis.y)));
        radius*=.21*(1.-.43*u);
    }else{
        let z=min(1.5,1.68*smoothstep(.14,.79,start));
        radius*=.83;
        let rim=.073*(1.-.91*smoothstep(1.32,1.52,z));
        let dist=pow(u,.85)*(.039+.36*seed.y*seed.y);
        let side=select(-1.,1.,seed.z>.5);
        p=vec3f(side*rim+side*dist*(.35+.77*aux.z),z+dist*(cos(a)*1.05+.39)-.16*u*u,.034*sin(a)-.015-.23*dist);
        axis=normalize(vec2f(side*.61,cos(a)+.17-u*.62));
    }
    let len=radius*(1.1+step(.67,aux.z)*select(4.6,13.,recall)*(.23+.77*u));
    let shift=(axis*q.y*len+vec2f(-axis.y,axis.x)*q.x*radius)*step(.0001,life)*1.78;
    return p+vec3f(shift,0.);
}`

export const debris = `fn ejectVertex(seed:vec3f, uv:vec2f, aux:vec4f, ctl:vec4f, chart:bool)->vec3f {
    let h=fract(seed+ctl.w*vec3f(.31,.47,.71));
    let direction=select(1.,-1.,h.x<.5);
    let kind=aux.w;
    let z=h.y*h.y*31.;
    let age=ctl.y-z*.008-.087*aux.y+.089;
    let span=select(select(.19+.42*aux.x,.52+.46*aux.x,kind<1.5),.77+.44*h.z,kind<.5);
    let u=saturate(age/span);
    let alive=smoothstep(0.,.061,u)*(1.-smoothstep(.47,1.,u));
    if(chart){return vec3f(aux.z,alive,kind);}
    let speed=select(select(13.+41.*aux.z,3.+19.*aux.z,kind<1.5),5.+10.*aux.z,kind<.5);
    let rise=select(select(1.5+36.*h.z*h.z,5.+22.*h.z,kind<1.5),3.2+6.3*aux.x,kind<.5);
    let clock=max(0.,age);
    let v=vec3f(direction*speed,rise,(h.x*2.-1.)*6.+3.7);
    var c=vec3f(direction*(.31+.75*aux.y),.13,z)+v*(clock*(1.-.32*u));
    if(kind>.5){c.y-=clock*clock*11.;}
    let width=select(select(.011+.041*h.y,.035+.42*aux.y*aux.y*aux.y,kind<1.5),(1.8+2.5*u)*(.49+.82*aux.y),kind<.5);
    let len=select(width,width*(1.42+12.1*aux.x)*(1.-.57*u),kind>1.5);
    let angle=select(aux.x*31.+clock*direction*select(8.6,1.1,kind<.5),atan2(v.y-18.*clock,v.x)-1.570796,kind>1.5);
    let sn=sin(angle);
    let cs=cos(angle);
    let q=(uv*2.-1.)*vec2f(width,len);
    return c+vec3f(vec2f(q.x*cs-q.y*sn,q.y*cs+q.x*sn)*step(.001,alive),0.);
}`

export const plow = `fn plowVertex(seed:vec3f, uv:vec2f, aux:vec4f, ctl:vec4f, chart:bool)->vec3f {
    let z=1.7+seed.y*seed.y*157.;
    let side=select(1.,-1.,seed.x<.5);
    let birth=.684*(sqrt(2401.+388.*max(0.,z-5.))-49.)/194.;
    let age=max(0.,ctl.y-birth-aux.x*.075);
    let rock=aux.w<1.5;
    let span=select(.22+.38*aux.y,.36+.56*aux.y,rock);
    let u=saturate(age/span);
    let life=smoothstep(0.,.055,u)*(1.-smoothstep(.46,1.,u))*step(z,ctl.w);
    if(chart){return vec3f(aux.y,life,select(2.,1.,rock));}
    let size=select(.016+.029*aux.z,.077+.32*aux.z*aux.z,rock)*(1.+z*.022);
    let c=vec3f(side*(.26+u*(1.47+9.3*seed.z)),.17+select(1.,1.56,rock)*(.63+aux.x*3.46)*4.*u*(1.-u),z+(2.7+5.*aux.y)*u);
    let angle=select(atan2(2.6-5.2*u,side*(.43+seed.z))-1.570796,seed.z*26.+side*u*10.,rock);
    let sn=sin(angle);
    let cs=cos(angle);
    let q=(uv*2.-1.)*size*vec2f(1.,select(6.1,.79,rock));
    return c+vec3f(vec2f(q.x*cs-q.y*sn,q.y*cs+q.x*sn)*step(.001,life),0.);
}`

export const ash = `fn ashVertex(seed:vec3f, uv:vec2f, aux:vec4f, ctl:vec4f, chart:bool, foot:f32, right:vec3f, up:vec3f)->vec3f {
    let u=saturate((ctl.y-aux.y)/aux.z);
    let side=sign(seed.x);
    let scale=aux.x;
    let drift=1.-exp2(-4.8*u);
    let radius=scale*(.72+2.01*drift+1.23*u)*(.64+.57*aux.w);
    if (chart) {return vec3f(seed.x,u,radius);}
    let x=side*scale*(.42+(.96+4.14*seed.y)*drift+.31*sin(6.*u+aux.w*5.));
    let h=scale*(.18+(.68+3.92*seed.z)*(.44*drift+.91*u));
    let center=vec3f(x,h,foot+scale*(.7+aux.w)*u);
    let q=(uv*2.-1.)*radius*vec2f(1.13,.81+.31*seed.z)*step(.0001,u)*step(u,.9999);
    return center+right*q.x+up*q.y;
}`

export const trench = `fn trenchVertex(point:vec3f, tag:vec4f, pivot:vec4f, ctl:vec4f, chart:bool)->vec3f {
    var heat=tag.x;
    let seed=tag.y;
    let kind=tag.z;
    var p=point;
    if (kind>.5) {
        let z=pivot.y;
        let t=ctl.y-ctl.w-.42*(1.-exp(-z/110.))-fract(seed*13.7)*.12;
        var at=vec3f(pivot.x,0.,z);
        var born=step(0.,t);
        if (kind<1.5) {
            let flight=max(pivot.w,.05);
            let f=saturate(t/flight);
            let a=fract(seed*37.61);
            let b=fract(seed*17.9);
            let turn=(1.-f)*(1.-f)*(4.+9.*b)*select(-1.,1.,a>.5);
            let sn=sin(turn);
            let cs=cos(turn);
            p=vec3f(cs*p.x-sn*p.y,sn*p.x+cs*p.y,p.z);
            let high=(1.2+5.5*a)*(1.+z*.01);
            at+=vec3f(pivot.z*f,high*4.*f*(1.-f),(b-.5)*3.*f);
            born*=1.-smoothstep(flight+.42,flight+1.22+.29*a,t);
            heat*=1.-.8*f;
        } else {
            let f=1.-pow(1.-saturate(t/.16),2.);
            let s=.6+.4*f;
            p=vec3f(p.x*s,p.y*f*mix(.51,.91,fract(seed*8.91))-.077*f,p.z*s);
        }
        p=at+p*born;
    }
    if(chart){return vec3f(heat,seed,kind);}
    return p;
}`

export const motion = { shale, forge, debris, plow, ash, trench }

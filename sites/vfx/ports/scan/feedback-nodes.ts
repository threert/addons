import { wgslFn } from 'three/tsl'

// M_FX_World_Arc, Fire and ShockRing. A ring's custom X controls dissolution,
// while reactor fire uses inverse vertex alpha and scrolls both noise fields.
export const reactor = wgslFn(`
fn scReactor(mainTex:texture_2d<f32>,s:sampler,noise:texture_2d<f32>,nr:sampler,
             mask:texture_2d<f32>,mr:sampler,st:vec2f,tint:vec4f,t:f32,kind:f32) -> vec4f {
    let glow=textureSample(mask,mr,st).r;
    let fire=kind<.5;
    let ring=kind>1.5;
    let mainUV=select(st,st*.7+vec2f(0.,-.5*t),fire);
    let v=pow(textureSample(mainTex,s,mainUV).r,select(select(2.2,1.,ring),1.6,fire));
    let cold=vec3f(.30,.72,1.);
    let white=vec3f(.86,.96,1.);
    let orange=vec3f(1.,.42,.08);
    let hot=vec3f(1.,.93,.8);
    let ramp=select(vec2f(.35,.95),vec2f(.1,.7),ring);
    var rgb=select(mix(cold,white,smoothstep(ramp.x,ramp.y,v)),mix(orange,hot,smoothstep(.3,.9,v)),fire);
    var alpha=select(glow,1.,ring)*saturate(v*select(select(1.6,1.,ring),1.8,fire));
    let d=textureSample(noise,nr,select(st*2.,st*1.2+vec2f(0.,-.4*t),fire)).r;
    if(fire || ring) {
        let amount=select(1.-tint.a,tint.x,ring);
        let soft=select(.12,.15,ring);
        let th=mix(-soft,1.+soft,amount);
        let keep=smoothstep(th-soft,th+soft,d);
        let band=keep*(1.-smoothstep(th+soft,th+soft+.1,d))*step(.002,amount);
        rgb+=select(orange,cold,ring)*2.*band;
        alpha*=keep;
    }
    alpha*=select(tint.a,1.,fire);
    return vec4f(rgb*alpha*select(3.,2.6,fire),alpha);
}
`)

export const strikeFront = wgslFn(`
fn scFront(st:vec2f,tint:vec4f,kind:f32)->vec4f {
    let p=st*2.-vec2f(1.);
    let r=dot(p,p);
    let core=(exp2(-r*9.)+3.4*exp2(-r*69.))*saturate(1.-r);
    let radial=exp2(-p.y*p.y*9.)*saturate(1.-p.x*p.x);
    return vec4f(tint.xyz*select(core,radial,kind>.5)*tint.a,0.);
}
`)

// FX_GroundScar crater variant. The green channel is the carved depth, and
// alpha is a tileable field used for irregular erosion and flicker.
export const crater = wgslFn(`
fn scCrater(map:texture_2d<f32>,s:sampler,uv:vec2f,tint:vec4f,t:f32)->vec4f {
    let age=tint.x;
    let seed=tint.y;
    let a=saturate(age/3.6);
    let r=length(uv-vec2f(.5))*2.;
    let depth=textureSample(map,s,uv).g*smoothstep(0.,.2,age/.09*1.2-r);
    let nuv=uv*1.7+seed*vec2f(3.71,1.93);
    let n=textureSample(map,s,nuv).a;
    let n2=textureSample(map,s,nuv*2.3+vec2f(.37)).a;
    let flash=exp(-age*9.);
    let shrink=smoothstep(.3,.95,a);
    let th=mix(.2,.3,saturate(age/.25))+shrink*.56;
    let e=smoothstep(th,th+.10,depth+(n-.5)*(.1+.5*shrink))*(1.-smoothstep(.86,.97,a));
    let core=smoothstep(th+.16,th+.34,depth)*.85*mix(1.,.35,shrink);
    let breathe=1.-.3*(.5+.5*sin(t*(7.+seed*5.)+seed*40.+n2*9.))*saturate(age*3.);
    let tintRGB=vec3f(.20,.72,1.);
    let energy=mix(tintRGB,vec3f(1.15),core);
    let warm=depth*(1.-smoothstep(.35,.92,a))*(.5+.5*n)*3.;
    let b=saturate(1.-r);
    let gone=smoothstep(.8,1.,a)*1.05;
    let eat=n*.72+depth*.28;
    let left=smoothstep(gone-.06,gone+.02,eat)*step(.0001,1.05-gone);
    let dark=smoothstep(.03,.22,depth+(n2-.5)*.10)*.86*left;
    let ember=saturate(1.-abs(eat-gone-.03)/.05)*step(.02,gone)*smoothstep(.08,.3,depth);
    var light=energy*e*(3.2*1.7*mix(1.,.6,shrink)+5.*flash)*breathe;
    light+=tintRGB*(warm*.5*(1.+3.*flash)+b*b*flash*.9+ember*.7*(1.-smoothstep(.9,1.,a)));
    return vec4f((vec3f(.012,.012,.016)*dark+light*left)*tint.a,dark*tint.a);
}
`)

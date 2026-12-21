// SC/Env/ArenaStoneCut and the noise dissolve in Env_Rebuild.
// marks.x is distance to the cutting plane on the outer shell, to the rim on the cap.
// marks.y distinguishes shell/cap. The remaining channels control seam ignition and tint.
export const molten = `fn exStone(skin:vec3f,point:vec3f,src:vec3f,n:vec3f,marks:vec4f,life:vec4f,t:f32,
        turn:vec4f,face:vec3f,view:vec3f,stone:texture_2d<f32>,relief:texture_2d<f32>,samp:sampler)->vec4f {
    let age=max(0.,t-marks.z);
    let live=step(marks.z,t);
    let fade=life.z;
    let glint=life.w;
    let unit=src;
    let w=pow(abs(n),vec3f(4.));
    let q=unit*.16;
    let weight=w/max(.001,dot(w,vec3f(1.)));
    let rock=textureSampleBias(stone,samp,q.zy,1.)*weight.x
        +textureSampleBias(stone,samp,q.xz,1.)*weight.y+textureSampleBias(stone,samp,q.xy,1.)*weight.z;
    let grain=rock.a;
    let tx=textureSampleBias(relief,samp,q.zy,1.).xyz;
    let ty=textureSampleBias(relief,samp,q.xz,1.).xyz;
    let tz=textureSampleBias(relief,samp,q.xy,1.).xyz;
    let confine=smoothstep(.2,.7,dot(weight,vec3f(tx.z,ty.z,tz.z)));
    let nx=(tx.xy*2.-1.)*.35;
    let ny=(ty.xy*2.-1.)*.35;
    let nz=(tz.xy*2.-1.)*.35;
    let detail=vec3f(0.,nx.y,nx.x)*weight.x+vec3f(ny.x,0.,ny.y)*weight.y+vec3f(nz,0.)*weight.z;
    let tangent=detail+2.*cross(turn.xyz,cross(turn.xyz,detail)+turn.w*detail);
    let bent=normalize(face+tangent*vec3f(1.,1.,-1.));
    let uv=q.zy*weight.x+q.xz*weight.y+q.xy*weight.z;
    let blotch=textureSampleBias(stone,samp,uv*.31+.17,2.).a;
    let fine=textureSample(stone,samp,uv*1.9+.31).a;
    let bed=textureSampleBias(stone,samp,vec2f(.013*src.x+.009*src.z,src.y*.11),2.).a;
    let variation=saturate((blotch*.55+grain*.25+fine*.2-.25)*1.9);
    let rim=saturate(1.-marks.x/(.3+.4*grain));
    let heat=saturate(glint);
    let flash=saturate(glint-1.);
    let h=saturate(heat*1.35-variation*(1.15-.35*heat)+rim*.15+flash*.6);
    let energy=vec3f(1.,marks.w,.1);
    let ember=mix(energy,vec3f(1.,.16,.03),.6)*.3;
    let hot=mix(energy,vec3f(1.),.55)*2.1;
    var molten=mix(ember,energy*1.15,smoothstep(.1,.5,h));
    molten=mix(molten,hot,smoothstep(.62,1.,h));
    molten*=smoothstep(0.,.14,h)*mix(.35,1.1,fine)*(.6+.4*confine);
    let liveEdge=saturate(glint*1.5);
    let hard=mix(energy,hot,liveEdge)*smoothstep(.75,.97,rim)*1.75*liveEdge;
    let intensity=live*max(0.,1.-pow(age/2.6,1.6));
    let scorch=max(smoothstep(0.,.9,rim)*.7,smoothstep(0.,.3,h)*.8);
    let ao=.8+.2*confine;
    let albedo=.22*mix(vec3f(1.),rock.rgb*3.2,.5)*vec3f(.5,.51,.53)*ao
        *mix(.6,1.15,bed)*mix(.82,1.08,blotch)*(1.-.7*scorch);
    let cut=exCliff(albedo,bent,face,normalize(view),ao)+molten+hard;
    let band=exp2(-marks.x*(15.+7.*fine));
    let glow=mix(energy,hot,saturate(glint*1.3))*intensity*band*(.65+1.4*grain+flash);
    var color=select(skin+glow,cut,marks.y>0.);
    if(fade>0.){
        let pos=point*vec3f(1.,1.,-1.)/life.x;
        let noise=exNoise3(pos+life.y)*.65+exNoise3(pos*2.7+life.y)*.35;
        let d=noise-fade*1.15+.05;
        if(d<0.){discard;}
        let edge=1.-smoothstep(0.,.09,d);
        color=color*(1.-.65*fade)+vec3f(.70,.93,1.)*(2.6*1.4*edge*edge);
    }
    return vec4f(color,1.);
}
// ArenaStoneLit, using the live stage's key light and ambient field.
fn exCliff(base:vec3f,n:vec3f,face:vec3f,eye:vec3f,ao:f32)->vec3f {
    let light=vec3f(.089136,.235573,-.96776);
    let sun=vec3f(1.88,2.38,2.8);
    let grazing=pow(1.-saturate(dot(n,eye)),5.);
    let fresnel=.04+.07*grazing;
    let power=exp2(1.+.22*9.);
    let gloss=fresnel*(power+8.)*.0398*pow(saturate(dot(n,normalize(light+eye))),power);
    let against=saturate(dot(-eye,light));
    let soft=normalize(mix(face,n,.3));
    let glint=pow(1.-saturate(dot(soft,eye)),3.)*against*against*saturate(dot(soft,light)*3.+.25);
    let direct=saturate(dot(n,light))*(base+gloss)+glint*.075*(.4+.6*ao);
    let toward=.5+.5*dot(n,normalize(vec3f(0.,185.,-834.4)));
    let ambient=base*vec3f(.14,.20,.26)*mix(.6,1.5,toward*toward);
    let sky=mix(vec3f(.010,.019,.028),vec3f(.10,.17,.23),saturate(.5+.5*reflect(-eye,n).y));
    return sun*direct*.59+(ambient+sky*(fresnel+.25*grazing))*ao;
}
fn exHash3(pos:vec3f)->f32 {
    let p=fract(pos*.3183099+.1)*17.;
    return fract(p.x*p.y*p.z*(p.x+p.y+p.z));
}
fn exNoise3(pos:vec3f)->f32 {
    let i=floor(pos);
    var f=fract(pos);
    f=f*f*(3.-2.*f);
    let a=mix(exHash3(i),exHash3(i+vec3f(1,0,0)),f.x);
    let b=mix(exHash3(i+vec3f(0,1,0)),exHash3(i+vec3f(1,1,0)),f.x);
    let c=mix(exHash3(i+vec3f(0,0,1)),exHash3(i+vec3f(1,0,1)),f.x);
    let d=mix(exHash3(i+vec3f(0,1,1)),exHash3(i+vec3f(1,1,1)),f.x);
    return mix(mix(a,b,f.y),mix(c,d,f.y),f.z);
}`

// source Env_ExTrench and the EX path of the camera's impact pass.
export const trench = `fn exTrench(local:vec3f, point:vec3f, toEye:vec3f, data:vec3f, ctl:vec4f, _Rock:texture_2d<f32>, samp:sampler)->vec4f {
    let world=point*vec3f(1.,1.,-1.);
    let age=ctl.y;
    let delay=age-ctl.w;
    var n=normalize(cross(dpdy(world),dpdx(world)));
    if(dot(n,toEye*vec3f(1.,1.,-1.))<0.){n=-n;}
    let uv=vec2f(world.x+world.z,world.y*1.3+(world.x-world.z)*.7);
    let rock=textureSample(_Rock,samp,uv*.17);
    let grain=textureSample(_Rock,samp,uv*vec2f(.071,.43)+.31);
    let depth=saturate((ctl.x-world.y)/3.);
    let strata=.75+.25*step(.5,fract(world.y*1.7+grain.r*.6));
    let stone=vec3f(.10,.105,.12)*(.45+1.3*rock.rgb)*strata*(1.-.75*depth);
    let lit=.30+.45*saturate(n.y)+.9*saturate(dot(n,normalize(vec3f(-.51,.7,.49))));
    var c=stone*lit*vec3f(1.39,1.34,1.28);
    let cool=.55+.45*exp(-max(delay,0.)*.55);
    let early=saturate(1.-delay*.6);
    let vein=1.-smoothstep(.02,.1,abs(rock.a*.6+grain.a*.4-.5));
    var h=data.x*cool*(.7+.5*vein)+data.x*early*.6;
    h*=.9+.1*sin(age*4.+world.z*.6+data.y*6.);
    let ember=vec3f(.55,.04,.02);
    let warm=vec3f(2.4,.55,.06);
    let hot=vec3f(3.4,2.3,.9);
    let fire=select(mix(ember+warm*.6,hot,saturate((h-.5)*2.)),ember*smoothstep(.14,.5,h)+warm*smoothstep(.3,.5,h)*.6,h<.5);
    let bounce=depth*depth*cool*(1.-data.x)*(.3+.7*saturate(-n.y*.5+.5));
    c+=fire+warm*bounce*.18;
    let before=1.-smoothstep(-.02,.168,delay);
    let facing=saturate(.49+.42*dot(n,vec3f(.74,.07,.63)));
    let hotKeel=smoothstep(.62,.93,data.x);
    let band=smoothstep(.38,.59,data.x);
    let curl=.72+.28*sin(local.z*1.63+grain.g*17.-age*12.);
    var glass=stone*(.52+facing)+vec3f(.041,.0007,.018)*strata;
    glass+=vec3f(1.32,.011,.039)*band*curl*(.82+.53*vein);
    glass+=vec3f(4.8,.73,.21)*hotKeel*(.9+.3*curl);
    glass+=vec3f(.46,.001,.03)*step(.45,rock.a)*vein*facing;
    let along=local.z*ctl.z;
    let w=abs(local.x)/max(.18,1.5+.009*local.z);
    let grain2=textureSample(_Rock,samp,uv*.74);
    let fault=abs(.41*grain2.a+.32*rock.a+.27*grain.a-.496);
    let edgeHot=exp2(-abs(w-.96-.064*(grain.a-.5))*8.);
    let ripple=.71+.29*sin(along*1.35-age*18.+4.3*grain2.a);
    let erupt=exp2(-1.72*max(0.,delay));
    let crest=smoothstep(.0,.17,delay)*erupt;
    let flow=exp2(-fault*26.)*(.45+.72*ripple);
    let wall=1.-smoothstep(.3,1.52,w);
    var basalt=mix(vec3f(.019,.009,.014),vec3f(.146,.084,.062),saturate(.21*grain.g+.87*rock.r+.48*grain2.a));
    basalt*=lit*(.42+.68*strata)*(.51+.49*(1.-depth));
    let magma=vec3f(2.32,.118,.013)*(flow+.33)*(.82*wall+.77*edgeHot);
    let whiteHot=vec3f(5.7,2.31,.77)*smoothstep(.47,.96,data.x)*(.67+.48*ripple);
    let rimHeat=vec3f(1.98,.165,.029)*edgeHot*(.44+.69*flow);
    var cutRock=basalt+(magma+whiteHot+rimHeat)*(.047+.93*erupt+1.18*crest);
    cutRock+=vec3f(.76,.063,.009)*wall*flow*(.104+.53*erupt);
    let shallow=glass*.54+vec3f(2.43,.052,.013)*wall*(.55+.51*ripple)+whiteHot*1.74+rimHeat;
    c=mix(mix(c*.68+basalt*.47,cutRock,1.-step(.5,data.z)),shallow,before);
    return vec4f(c,1.);
}`

// Runs only during the six breaklights or a radial impulse. Samples this frame's live 3D render.
export const cameraPass = `fn exPrint(uv:vec2f,ctl:vec4f,optics:vec4f,scene:texture_2d<f32>,samp:sampler)->vec4f {
    let size=vec2f(textureDimensions(scene));
    let noise=fract(52.9829189*fract(dot(floor(uv*size),vec2f(.06711056,.00583715))));
    var source=textureSampleLevel(scene,samp,uv,0.).rgb;
    if(optics.z>.00001) {
        let ray=uv-optics.xy;
        let s=optics.z*saturate(length(ray)/.4);
        let base=uv+ray*(s*(-.2+.1*noise));
        let ext=base+ray*s*.12;
        let fringe=(uv-.5)*(s*.05);
        source.r=exBlur(scene,samp,base,ext).r;
        source.g=exBlur(scene,samp,base+fringe,ext+fringe).g;
        source.b=exBlur(scene,samp,base+fringe*2.,ext+fringe*2.).b;
    }
    if(abs(ctl.z)+ctl.w<=.001){return vec4f(source,1.);}
    let delta=uv-ctl.xy;
    let q=delta*vec2f(size.x/size.y,1.);
    let r=length(q);
    let pull=ctl.w;
    let edge=smoothstep(.068,.44,r);
    let span=(.045+.24*edge)*pull;
    var dragged=source*2.;
    for(var j=0;j<7;j++){
        let u=(f32(j)+.15+.68*noise)/7.;
        dragged+=textureSampleLevel(scene,samp,uv-delta*span*u,0.).rgb*(1.-.56*u);
    }
    var c=mix(source,dragged/7.04,saturate(1.04*edge*pull));
    let y=max(0.,dot(c,vec3f(.2126,.7152,.0722)));
    let hot=max(c.r,max(c.g,c.b));
    let light=.67*y+.33*hot;
    let a=atan2(q.y,q.x+1.e-6)*.159154943+.5;
    let ray=a*197.;
    let cell=floor(ray);
    var seeds=fract(vec2f(cell,cell+31.)*vec2f(.1031,.13787));
    seeds=fract((seeds+dot(seeds,seeds.yx+19.19))*seeds.yx*83.7);
    let root=.119+.36*seeds.x+.13*(1.-pull);
    let blade=smoothstep(root,root+.24,r);
    let width=(.021+.158*seeds.y*seeds.y)*blade;
    let aa=clamp(31.4/(size.y*max(r,.04)),.006,.19);
    var nib=(1.-smoothstep(width-aa,width+aa,abs(fract(ray)-.5)))*blade;
    nib*=smoothstep(.18,.53,seeds.y)*(.57+.43*noise);
    let grain=(noise-.5)*.051;
    let key=smoothstep(.12,.31,light+grain);
    let hi=smoothstep(.57,1.32,light);
    var grey=.007+.061*smoothstep(.034,.124,light)+.78*key+1.32*hi;
    grey+=min(1.2,.20*max(0.,light-1.));
    let paper=1.18-.21*smoothstep(.02,.12,light)-.92*smoothstep(.14,.34,light+grain);
    // Compensate for the stage's highlight roll-off on the inverted drawing.
    let plate=.003+1.42*pow(saturate((paper-.05)/1.13),2.73);
    let negative=step(ctl.z,0.);
    let amount=saturate(abs(ctl.z));
    let stock=plate*(.875+.125*smoothstep(.39,.8,amount));
    let printed=mix(vec3f(1.,1.,.97)*grey,vec3f(1.02,.975,.925)*stock,negative);
    c=mix(c,printed,amount);
    return vec4f(mix(c,vec3f(mix(1.42,.003,negative)),nib*pull*(.29+.63*amount)),1.);
}
fn exBlur(scene:texture_2d<f32>,samp:sampler,base:vec2f,ext:vec2f)->vec3f {
    return (textureSampleLevel(scene,samp,base,0.).rgb+3.*textureSampleLevel(scene,samp,ext,0.).rgb)*.25;
}`

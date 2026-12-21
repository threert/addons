// Spellscape, EX. Native WGSL stages for WebGPU, specialized per mesh so idle branches cost no samples.
const common = `
fn exFlow(fieldTex: texture_2d<f32>, samp: sampler, p: vec2f) -> vec4f {
    return textureSample(fieldTex, samp, p) - .5;
}
fn rev(lo: f32, hi: f32, x: f32) -> f32 { return 1.-smoothstep(lo,hi,x); }
fn ridge(d: f32, a: f32) -> f32 { return exp2(-abs(d)/a); }
fn bell(x: f32, c: f32, w: f32) -> f32 {
    let d=(x-c)/w;
    return exp2(-1.44*d*d);
}
fn lum(c: vec4f) -> f32 { return sqrt(max(0.,c.r))*c.a; }
fn safeUV(p: vec2f) -> vec2f { return clamp(p,vec2f(.003),vec2f(.997)); }
`

const ashColor = `
fn ExAshColor(_Field:texture_2d<f32>,samp:sampler,p:vec2f,signedSeed:f32,age:f32,opacity:f32,strength:f32) -> vec4f {
var seed: f32 = abs(signedSeed); var side: f32 = sign(signedSeed);
var d2: f32 = dot(p,p);
var feather: f32 = (1.-smoothstep(.38,.97,d2))*smoothstep(-.89,-.34,p.y);
var q: vec2f = p*vec2f(side,1.);
// Advect the outside and inside of each puff at different angular velocities.
var sn: f32; var cs: f32;sn=sin((.47+seed)*age*(1.46-1.96*d2)); cs=cos((.47+seed)*age*(1.46-1.96*d2));
var turn: vec2f = vec2f(q.x*cs-q.y*sn,q.x*sn+q.y*cs);
var uv: vec2f = turn*.235+seed*vec2f(7.81,3.21)-age*vec2f(.031,.117);
var large: vec4f = textureSample(_Field,samp,uv)-vec4f(.41,.46,.50,.53);
var fold: vec4f = textureSample(_Field,samp,uv*1.91+large.ar*.137+vec2f(.06,-.12)*age)-.48;
var detail: vec4f = textureSample(_Field,samp,uv*3.73+fold.rg*.081+age*.077)-.49;
var clouds: f32 = .68*large.a+.58*fold.r+.24*fold.g+.16*detail.r;
var depth: f32 = .64-.84*d2+clouds-.27*age*age;
var soft: f32 = smoothstep(-.09,.72,depth);
var thin: f32 = saturate(1.-soft+.33*detail.g);
var light: f32 = saturate(.51-.54*q.x+.25*q.y+.48*large.r-.28*fold.r);
var ember: f32 = exp2(-3.52*age)*(.83+.44*seed);
var body: vec3f = mix(vec3f(.065,.047,.038),vec3f(.31,.235,.169),saturate(.33+.56*light+clouds));
var rim: vec3f = vec3f(1.27,.48,.164)*(.19+.94*thin)*light;
body+=rim*(.11+1.23*ember)+vec3f(.85,.204,.046)*ember*(.31+.48*light);
var a: f32 = opacity*strength*feather*soft*(.76+.24*light);
return vec4f(body*a,a);
}
`

export const fan = `fn exfan(texcoord: vec2f, chart: vec3f, control: vec4f, _Field: texture_2d<f32>, _Lava: texture_2d<f32>, _Ink: texture_2d<f32>, _Stroke: texture_2d<f32>, samp: sampler) -> vec4f {
    let uv=texcoord; let t=control.y; let k=control.w; let skirt=control.x<.5; let p=chart.xy;
    var x: f32 = abs(p.x); var y: f32 = max(0.,p.y); var u: f32 = uv.x*2.-1.; var a: f32 = abs(u); var r: f32 = uv.y;
    // Integrate acceleration at each break. A change in speed must not reset the texture phase.
    var clock: f32 = 1.83*t+.21*smoothstep(1.70,1.93,t)+.37*smoothstep(2.77,3.14,t);
    var f: vec2f = vec2f(u*.59,r*.98-clock*.69);
    var n: vec4f = exFlow(_Field,samp,f+vec2f(.31,.044));
    var m: vec4f = exFlow(_Field,samp,f*vec2f(1.72,.79)+vec2f(.08*n.r,.11*n.a-.45*clock));
    var wet: f32 = textureSample(_Lava,samp,vec2f(1.24*u+.12*m.r,r*.62-clock*.49)).a;
    var edge: f32 = rev(.88,.999,a)*rev(.84,.993,r+.054*n.g)*smoothstep(.0,.013,r);
    var first: f32 = rev(2.61,2.74,t);
    var open: f32 = bell(t,1.92,.188);
    var lock: f32 = bell(t,2.55,.175);
    var rise: f32 = bell(t,2.91,.17);
    var release: f32 = smoothstep(2.69,2.98,t);
    var flare: f32 = bell(t,1.82,.079)+bell(t,2.78,.075);
    var redbeat: f32 = .8+.19*sin(t*12.)+.12*sin(t*26.);
    var curl: vec2f = vec2f(r*1.39-clock*.82,a*3.13+.126*n.r+step(0.,u)*.36);
    var silk: f32 = lum(textureSample(_Stroke,samp,curl));
    var chop: f32 = (n.a*.11+.052*m.g+.045*(wet-.5))*smoothstep(.02,.54,r);
    var band: f32 = a+chop+.025*sin(r*17.-clock*8.+u*5.)*r;
    var breaks: f32 = smoothstep(.07,.74,wet+.51*silk+.47*m.a);
    var seam: f32 = rev(.04,.22,abs(band-.732+.28*chop+.12*silk));
    var prune: f32 = saturate(first*(1.-open)*.89+lock*.18);
    var pressure: f32 = saturate(.8*open+rise+flare);
    var result: vec4f = vec4f(0,0,0,0);
    if(skirt)
    {
        var mist: f32 = rev(.72,.965,band)*(.14+.18*wet+.22*silk);
        var vein: f32 = band-.83-.052*(n.r+.35*silk)-.044*sin(r*6.-t*5.+u*3.);
        var lower: f32 = ridge(vein,.029)*smoothstep(.08,.76,wet+.61*silk)*rev(.49,.9,r+.19*m.g);
        var c: vec3f = vec3f(.61,.001,.016)*mist;
        c+=vec3f(.064,.001,1.04)*lower*(.09+1.36*release+.19*open);
        c+=vec3f(.72,.001,.03)*ridge(band-.61,.093)*(.13+.37*wet);
        result=vec4f(c,.22*mist)*(1.-.68*prune)*(.21+.79*breaks);
    }
    else
    {
    // Broad split plume, then a narrower, scalloped second flare. Widths sampled at 18/38/60/76% of frame height.
    var firstOuter: f32 = .285*(1.-exp(-5.15*y))*(1.-.50*lock)+open*(.72*y*y-.049*y);
    var secondOuter: f32 = y*(.235+.13*rev(.0,.27,y)+.119*smoothstep(.53,.82,y)+rise*(.17+.16*smoothstep(.3,.71,y)));
    var outer: f32 = mix(secondOuter*.816,firstOuter,first)+.021*flare;
    outer*=1.-.16*smoothstep(3.24,3.64,t);
    var gap: f32 = mix(y*(.041+.05*rise)+.009*smoothstep(.17,.55,y),.127*(1.-exp(-3.1*y))*(1.-.5*lock),first);
    gap*=1.-.64*open;
    var taper: f32 = smoothstep(.0,.32,y);
    var cx: f32 = x+taper*(.022*n.r+.019*m.g+.019*(wet-.5)+.008*sin(6.*y+10.*t+u*2.));
    var d: f32 = cx-outer+chop*.73+.049*(silk-.35)*taper;
    d+=first*(.045*rev(.21,.55,y)+.041*lock*smoothstep(.5,.8,y))*(1.-open);
    d+=.042*release*smoothstep(.18,.61,y);
    // Flame tips fold back into the red body instead of ending on a smooth parabola.
    var swale: f32 = lum(textureSample(_Stroke,samp,vec2f(r*1.83-clock*1.1,x*3.12/(y+.32)+.19*n.r+u*.3)));
    d+=.092*open*swale*rev(.13,.48,abs(d));
    var slit: f32 = cx-gap+(.028*n.g+.026*(swale-.48))*taper;
    var aa: f32 = clamp(fwidth(d),.00085,.0031);
    var bank: f32 = rev(-aa,aa,d)*smoothstep(-aa,aa,slit);
    var inside: f32 = rev(-aa,aa,slit)*smoothstep(.0,.11,y);
    var brightLip: f32 = ridge(d-.014,.005+.005*pressure);
    var hot: f32 = rev(.016,.106+.036*open,d);
    var scallop: f32 = band-.55-.065*sin(8.*r-6.*t+u*3.)-.067*wet;
    var broken: f32 = smoothstep(.14,.67,silk+.67*wet+.22*n.r);
    var strip: f32 = ridge(scallop,.06)*broken+ridge(scallop-.175,.022)*smoothstep(.18,.62,wet);
    var torn: f32 = rev(.57,.67,band-.11*wet-.07*silk)*smoothstep(-.23,.22,wet+.34*silk+n.r-.31);
    var plumes: f32 = (.18+.44*redbeat+.52*pressure)*torn;
    // Black channels between the outward gusts; narrow violet underside rather than a continuous rainbow.
    var notch: f32 = smoothstep(.0,.095,abs(scallop+.098)+.04*wet);
    var mass: f32 = saturate(.49*plumes*notch+strip*.91);
    mass*=1.-.74*lock;
    mass*=mix(.8,1.26,open)*rev(.71,.86,band);
    mass*=.77+.23*smoothstep(.07,.55,wet+.44*silk);
    var rgb: vec3f = vec3f(1.35,.001,.018)*mass;
    rgb+=vec3f(.8,.001,.136)*ridge(scallop+.17,.046)*broken;
    rgb+=vec3f(1.56,.032,.34)*ridge(scallop-.04,.016)*silk;
    var jet: f32 = rev(.014,.116+.045*wet,d)*smoothstep(-.12,-.015,d);
    var undercut: f32 = smoothstep(.52,.88,band)*release;
    rgb*=.13+.98*breaks;
    rgb*=1.-.81*seam*(1.-silk);
    rgb=mix(rgb,vec3f(.095,.001,.085)*(.23+.69*silk),undercut);
    rgb=mix(rgb,vec3f(1.4,.001,.42)*(.81+.62*wet),hot);
    // First ripple exposes a red return stroke under the lip before the violet layer emerges.
    var returnStroke: f32 = ridge(scallop-.083+.032*silk,.069)*open*rev(.75,.91,band);
    rgb+=vec3f(2.34,.001,.022)*returnStroke;
    rgb+=vec3f(.78,.019,.84)*brightLip;
    rgb+=vec3f(.75,.001,1.72)*jet*(.18+.96*release+.25*open)*(.55+.66*wet);
    rgb+=vec3f(.77,.001,1.14)*release*ridge(d-.078,.062)*broken;
    var core: vec3f = vec3f(1.27,.618,.99)*(.86+.11*wet+.14*pressure);
    core+=vec3f(.39,.28,.29)*ridge(slit-.018,.018);
    rgb=mix(rgb,core,bank);
    rgb=mix(rgb,vec3f(1.64,.0006,.063)*(.78+.49*wet)+vec3f(.17,.013,.031)*open,inside);
    // Thin cracks carried up within the main white areas. UVs are skewed toward the axis.
    var ink: f32 = textureSample(_Ink,samp,vec2f((p.x/(.16+y))*7.64+.026*n.g,y*2.77-t*3.46)).a;
    var scratch: f32 = smoothstep(.46,.78,ink)*smoothstep(.15,.5,y)*bank;
    var dry: f32 = smoothstep(.21,.56,wet+.39*m.a-.18*silk);
    rgb*=1.-.92*scratch*dry*(.58+.42*release);
    rgb+=vec3f(.82,.12,.37)*ridge(x,.029)*rev(.12,.34,y);
    rgb+=vec3f(.38,.16,.32)*flare*hot;
    var lines: f32 = bell(t,1.748,.067)+bell(t,2.564,.056)+bell(t,2.875,.081);
    var scissor: f32 = .137*sin(32.*t)+.349;
    var bar: f32 = rev(.013,.041,abs(y-scissor-.005*n.r))+rev(.021,.062,abs(y-scissor-.117-.007*n.r));
    rgb*=1.-.96*saturate(lines*bar);
    var redRift: f32 = ridge(scallop+.03,.037)*swale;
    var ribbon: f32 = abs(band-.493-.093*sin(8.7*r-4.19*clock+u*3.)+.078*m.r);
    var fracture: f32 = smoothstep(.021,.077,ribbon+.013*silk);
    rgb*=mix(1.,.09+.91*fracture,smoothstep(.061,.14,d));
    rgb+=release*vec3f(1.86,.001,.026)*ridge(ribbon-.073,.014)*smoothstep(.1,.63,wet+n.a);
    rgb+=vec3f(1.7,.001,.011)*redRift;
    rgb*=mix(1.,.044,prune*smoothstep(.026,.128,d));
    rgb*=mix(1.,.29+.74*breaks,release*smoothstep(.05,.15,d));
    // Crisp negative space beside the white faces, directional highlight outside the cut.
    var outline: f32 = (rev(.004,.0065,abs(d-.011))+rev(.002,.004,abs(slit+.007)))*smoothstep(.06,.27,y);
    var shard: f32 = rev(.016,.021,abs(ribbon-.064))*smoothstep(.03,.38,wet+n.g)*smoothstep(.11,.31,r);
    var shard2: f32 = rev(.005,.008,abs(scallop-.01-.03*swale))*smoothstep(.14,.31,wet+.34*m.g);
    rgb=mix(rgb,vec3f(.093,.0006,.026),saturate(outline)*.88);
    rgb=mix(rgb,vec3f(1.25,.004,.033),shard*smoothstep(.08,.17,d)*(.88-.72*lock));
    rgb+=vec3f(.97,.016,.23)*shard2*smoothstep(.087,.14,d);
    var cover: f32 = saturate(max(hot,mass+.27*strip)+.72*shard+.8*outline);
    // Gather the brilliance on the central blade. Keep torn, receding layers of
    // red silk in the banks so the long exposure still shows motion and direction.
    var ordinate: f32 = x/(.11+y);
    var foldInk: f32 = lum(textureSample(_Stroke,samp,vec2f(r*1.34-clock*1.27,ordinate*2.08+.16*n.r+.19*u)));
    var foldRock: f32 = textureSample(_Ink,samp,vec2f(2.38*ordinate+.17*swale,r*1.83-clock*1.37)).a;
    var layers: f32 = smoothstep(.21,.79,.41*wet+.36*foldInk+.46*foldRock+.35*n.a);
    var fault: f32 = ridge(slit-.047-.019*m.r,.013)*smoothstep(.084,.36,y);
    var garnet: vec3f = vec3f(.039,.0006,.008)+vec3f(1.37,.012,.067)*(.07+.87*layers*layers)*(.38+swale+.22*wet);
    garnet+=vec3f(1.26,.16,.22)*fault*(.12+1.04*foldInk)+vec3f(.72,.019,.091)*foldRock*swale;
    var spine: f32 = ridge(x,.010+.008*y);
    var running: f32 = pow(.5+.5*sin(39.*y-18.4*t+1.8*n.g),5.);
    var ribs: f32 = ridge(x-.026-.009*y-.006*n.b,.004)*(.37+foldRock);
    rgb*=vec3f(.81,.55,.29);
    var eruptive: f32 = bell(t,1.91,.128)+.69*bell(t,2.096,.21)+.94*bell(t,2.96,.26);
    var shine: f32 = saturate(eruptive*(.41+.38*swale+.44*layers));
    garnet+=vec3f(1.67,.41,.67)*shine+vec3f(1.08,.06,.179)*foldInk*layers;
    rgb=mix(rgb,garnet,bank*(.94-.41*shine));
    rgb=mix(rgb,vec3f(.14,.002,.009)+vec3f(1.38,.054,.044)*(spine+.38*swale+.38*foldInk),inside*.92);
    rgb+=vec3f(1.93,.56,.36)*spine*(.37+.89*running)+vec3f(2.4,.18,.09)*ribs*(.49+.85*running);
    rgb+=vec3f(1.87,.093,.051)*ridge(abs(slit),.009)*(.21+foldRock)*(.46+.54*release);
    rgb*=mix(vec3f(.89,.53,.37),vec3f(1.,1.,1.),saturate(spine*3.+ribs*.47+inside*.6+shine));
    result=vec4f(rgb*(.86+.14*k),max(cover,inside*.88));
    }
    return result*edge*control.z;
}

${common}
`

export const front = `fn exfront(texcoord: vec2f, chart: vec3f, control: vec4f, _Field: texture_2d<f32>, _Lava: texture_2d<f32>, _Ink: texture_2d<f32>, _Stroke: texture_2d<f32>, _Rake: texture_2d<f32>, _Spray: texture_2d<f32>, samp: sampler) -> vec4f {
    let p=vec2f(texcoord.x*2.-1.,texcoord.y*1.08-.08); let t=control.y; let eruption=control.w;
    var peel: f32 = smoothstep(5.062,5.568,t)*rev(5.78,5.91,t);
    if (t>6.) { peel=smoothstep(6.99,7.41,t); }
    var x: f32 = abs(p.x); var y: f32 = p.y;
    var n: vec4f = exFlow(_Field,samp,vec2f(.51*p.x+1.26,y*.37-t*.84));
    var m: vec4f = exFlow(_Field,samp,vec2f(x*.79-t*.63,.61*y+.09*n.r));
    var bite: f32 = textureSample(_Lava,samp,vec2f(p.x*.71+n.r*.056,y*.74-t*.96)).a;
    var splinter: f32 = textureSample(_Ink,samp,vec2f(.91*p.x,y*.56-t*1.54)).a;
    var v: f32 = max(y,0.);
    var side: f32 = sign(p.x);
    // Signed blade profile. Fix the silhouette to the strike axis; turbulence lives outside it.
    var taper: f32 = rev(.36,.966,v);
    var channel: f32 = abs(p.x);
    var root: f32 = smoothstep(-.01,.071,v);
    var w: f32 = (.008+.011*root+.013*smoothstep(.046,.26,v)+.005*eruption)*taper+.0016;
    w*=mix(1.,.038,peel);
    var aa: f32 = clamp(fwidth(p.x),.00033,.003);
    var hull: f32 = rev(w-aa,w+aa,channel);
    var core: f32 = rev(.44*w-aa,.44*w+aa,channel)*taper;
    var aura: f32 = ridge(channel,.82*w);
    var crack: f32 = ridge(channel-.064-.047*v-.028*n.r,.004);
    var arch: f32 = .022+.79*x-.38*x*x+.09*x*eruption;
    var d: f32 = (y-arch-.003*n.r-.006*m.g-.004*side)/(1.-.89*peel);
    // Distance along the crescent, not screen x. Both banks pull away from the bright keel.
    var ribbonUV: vec2f = vec2f(1.96*x-t*2.54+side*.23,d*5.1+.47+.158*m.r+.08*bite);
    var silk: f32 = lum(textureSample(_Stroke,samp,ribbonUV));
    var whisker: f32 = textureSample(_Ink,samp,vec2f(d*4.2+.071*n.g+.23*side,x*2.93-t*3.76)).a;
    var edgeNoise: f32 = textureSample(_Lava,samp,vec2f(x*1.49-t*1.71,d*4.72+.25*silk)).a;
    var shear: f32 = smoothstep(.069,.46,x)*rev(.59,.95,x);
    var span: f32 = rev(.23,.93,x+.11*m.r);
    var wing: f32 = rev(.0028-aa,.0028+aa,abs(d))*span;
    var wing2: f32 = rev(.0015,.003,abs(d+.11*x+.012*bite))*span;
    var razor: f32 = textureSample(_Rake,samp,safeUV(vec2f(1.-x,(d+.26)*1.92))).a*(.35+.95*silk);
    var bash: f32 = textureSample(_Spray,samp,safeUV(vec2f(.5+.48*p.x,y+.02))).a;
    var spray: f32 = rev(.21,.71,v)*smoothstep(-.22,.17,.37*bash+.63*bite+.28*m.g-.50-.33*v);
    var floorWake: f32 = ridge(y-.005,.034)*rev(.1,.87,x);
    var fill: f32 = rev(-.05,.01,d)*rev(.22,.93,x)*smoothstep(.05,.42,bite+.41*n.g);
    var burn: f32 = rev(.91,1.,eruption); var shave: f32 = smoothstep(.1,.52,bite+.35*m.r);
    var col: vec3f = vec3f(.83,.001,.03)*(aura+.11*fill+.21*spray*eruption*shave);
    col+=vec3f(1.52,.001,.29)*(.65*crack+.84*wing2+.51*razor)*span;
    col+=vec3f(.76,.003,.033)*(ridge(d,.018)*span+floorWake*.51);
    col+=vec3f(1.41,.43,.72)*wing+vec3f(1.03,.016,.009)*bash*eruption*rev(.06,.34,y)*(.23+.67*shave);
    col+=vec3f(.22,.001,.46)*ridge(d-.018,.009)*span;
    var sliver: f32 = ridge(channel-.051-.19*v-.021*m.g,.007)*taper*(.27+.73*shave);
    col+=vec3f(1.8,.024,.32)*sliver*(.15+.85*smoothstep(.09,.58,bite+m.r));
    // Hard, leaning blade facets catch the light in strips behind the advancing edge.
    var rake: f32 = lum(textureSample(_Stroke,samp,vec2f(.86*v-1.84*t,channel*5.8+.17*n.a)));
    var blaze: f32 = rev(.073,.21,channel-.04*v)*rake*smoothstep(.19,.41,v);
    col+=vec3f(1.34,.001,.068)*blaze;
    col+=vec3f(.71,.001,.044)*ridge(d+.04,.024)*smoothstep(.2,.67,shave)*span;
    col*=.87+.13*burn;
    var wide: f32 = ridge(d-.013,.048)*shear;
    var striae: f32 = saturate(silk*1.71+whisker*.54+edgeNoise*.19);
    var streak: f32 = smoothstep(.32,.74,striae)*wide;
    var sail: f32 = ridge(d-.031-.045*edgeNoise,.007)*shear*striae;
    col+=vec3f(2.39,.024,.11)*streak+vec3f(2.21,.27,.96)*sail;
    col+=vec3f(.94,.006,.21)*wide*silk;
    col+=vec3f(1.19,.018,.021)*ridge(channel-w,.043)*(.23+.82*bite);
    var wingOuter: f32 = rev(.010,.0115,abs(d+.004))*span;
    var wingBody: f32 = rev(.008,.0092,abs(d+.004))*span;
    col=mix(col,vec3f(.049,.0004,.024),wingOuter);
    col=mix(col,vec3f(.91,.004,.048)+vec3f(.33,.07,.081)*shave,wingBody);
    col=mix(col,vec3f(2.62,1.16,1.01)*(.9+.43*striae),wing);
    var rail: f32 = rev(w+.0039-aa,w+.0039+aa,channel)*taper;
    var facet: f32 = channel/w;
    var rim: f32 = smoothstep(.87-aa/w,.89+aa/w,facet);
    var chip: f32 = rev(.022,.076,abs(facet-.48-.035*n.a))*smoothstep(.28,.78,bite+splinter*.65);
    var face: vec3f = mix(vec3f(.96,.001,.053),vec3f(1.38,.026,.096),step(0.,p.x));
    face*=.8+.33*rake+.12*shave;
    face=mix(face,vec3f(.25,.0002,.037),smoothstep(.55,.84,facet)*.93);
    face+=vec3f(.98,.02,.072)*chip;
    face=mix(face,vec3f(1.34,.055,.19),rim);
    var relay: f32 = smoothstep(-.53,.72,sin(31.*v-15.6*t+1.98*m.b+facet*1.62));
    face=mix(face,mix(vec3f(.68,.003,.066),vec3f(3.27,1.57,1.23),relay)*(.79+.31*shave),core);
    col=mix(col,vec3f(.066,.0004,.017),rail);
    col=mix(col,face,hull*taper);
    var needle: f32 = ridge(abs(channel-w-.009-.012*v+.002*m.g),.0011)*rev(.36,.82,v);
    col+=vec3f(1.15,.033,.1)*needle*shave;
    var seat: f32 = ridge(x,.039)*ridge(v-.017,.018)+.61*ridge(v-.021,.003)*rev(.047,.247,x);
    col+=vec3f(3.24,.84,.201)*seat;
    // A hot narrow secondary thread outside the dark outline; leave the original outline readable.
    col+=vec3f(2.22,.19,.094)*ridge(channel-w-.007,.0042)*taper*(.35+.81*rake);
    col+=vec3f(1.06,.033,.078)*ridge(d,.023)*(.26+.89*striae)*span;
    var edge: f32 = rev(.78,.997,x)*rev(.85,.996,y)*smoothstep(-.007,.026,y);
    var field: f32 = .19+.74*v+.74*x+.26*bite+.22*m.r+.21*edgeNoise;
    var torn: f32 = 1.-smoothstep(1.19,1.34,field*.51+1.27*peel);
    col+=vec3f(1.86,.28,.09)*ridge(field*.51+1.27*peel-1.20,.042)*saturate(rail+wingOuter+streak)*peel;
    var fan: f32 = smoothstep(.01,.19,x)*rev(.61,.98,x);
    var glass: f32 = lum(textureSample(_Stroke,samp,vec2f(x*1.18-t*2.45,d*3.37+.5+.19*m.a)));
    var gash: f32 = ridge(d-.063-.069*glass-.019*n.a,.012+.009*silk)*fan;
    var fold: f32 = ridge(d+.018-.041*silk,.019)*fan;
    col+=vec3f(1.63,.03,.086)*gash*(.36+glass+shave)+vec3f(1.46,.24,.16)*fold*glass;
    col+=vec3f(.84,.006,.066)*ridge(d,.081)*fan*(.46+.51*silk);
    var bodyAlpha: f32 = saturate(rail+.34*aura+wingOuter+.36*fill+.22*spray*eruption+.37*streak);
    var slot: f32 = smoothstep(.0,.057,channel);
    return vec4f(col*vec3f(.93,.78,.68),bodyAlpha)*edge*torn*mix(.32,1.,slot)*control.z;
}

${common}
`

export const score = `fn exscore(texcoord: vec2f, chart: vec3f, control: vec4f, _Field: texture_2d<f32>, _Lava: texture_2d<f32>, samp: sampler) -> vec4f {
    let uv=texcoord;
    let t=control.y; let k=control.w; let alpha=control.z;
    var p=2.*uv-1.;
    // A world-aligned scar and spreading banks of flame, looking along +V.
    var s: f32 = abs(p.x); var z: f32 = uv.y;
    var n: vec4f = exFlow(_Field,samp,vec2f(p.x*.61,z*3.8-t*1.82));
    var g: f32 = textureSample(_Lava,samp,vec2f(s*1.27-.74*t,z*4.1+n.r*.084)).a;
    var r: f32 = abs(s-.197-.021*n.r);
    var l: f32 = ridge(s,.043); var b: f32 = ridge(r,.025);
    var smoke: f32 = rev(.17,.82,s+.28*n.a-.15*g)*smoothstep(.06,.34,s);
    var spray: f32 = ridge(r-.114-.077*n.a,.018)*g;
    var c: vec3f = vec3f(.44,.046,.022)*l+vec3f(2.35,.081,.024)*b*(.52+.83*g)+vec3f(.74,.001,.039)*smoke*(.41+g)+vec3f(1.8,.031,.069)*spray;
    var unzip: f32 = smoothstep(6.78,7.98,t);
    var kEdge: f32 = 1.-smoothstep(.86,1.,1.24*unzip+.41*(1.-z)+n.r*.15);
    return vec4f(c,.21*smoke)*smoothstep(0.,.03,z)*rev(.88,.998,z)*rev(.73,.97,s)*alpha*kEdge;
}

${common}
`

export const pool = `fn expool(texcoord: vec2f, chart: vec3f, control: vec4f, _Field: texture_2d<f32>, samp: sampler) -> vec4f {
    let uv=texcoord;
    let t=control.y; let k=control.w; let alpha=control.z;
    var p=2.*uv-1.;
    var r: f32 = length(p);var n: vec4f = exFlow(_Field,samp,.45*p+.06*t);
    var d: f32 = abs(r-.64+.04*n.r);
    return vec4f(vec3f(1.42,.004,.027)*(ridge(r,.26)+k*ridge(d,.018))*rev(.65,.99,r),0)*alpha;
}

${common}
`

export const gather = `fn exgather(texcoord: vec2f, chart: vec3f, control: vec4f, _Field: texture_2d<f32>, _Stroke: texture_2d<f32>, _Star: texture_2d<f32>, samp: sampler) -> vec4f {
    let t=control.y; let k=control.w; let p=texcoord*2.-1.;
    var r: f32 = length(p); var frame: f32 = t*30.;
    var n: vec4f = exFlow(_Field,samp,.45*p+vec2f(.032*t,-t*.27));
    // Left hook, right answer, short final scoop. No repeated lanes after frame 24.
    var current: vec4f = vec4f(0.);
    if(frame<24.){
        current=intakeStroke(_Field,_Stroke,samp,p,r,n,frame/11.,2.36,1.31,.17);
        current+=intakeStroke(_Field,_Stroke,samp,p,r,n,(frame-7.)/11.,-.72,1.09,.46);
        current+=intakeStroke(_Field,_Stroke,samp,p,r,n,(frame-16.)/8.,2.78,.89,.79)*.91;
        // The last intake splits briefly into a counter-curl on the two frames before lock.
        current+=intakeStroke(_Field,_Stroke,samp,p,r,n,(frame-19.)/5.,-.23,.94,.38)*.91;
        current+=intakeStroke(_Field,_Stroke,samp,p,r,n,(frame-20.)/4.,-1.86,.57,.53)*.78;
    }
    var contact: f32 = .44*bell(frame,7.8,1.19)+.68*bell(frame,14.7,1.36)+bell(frame,21.9,1.22);
    var surge: f32 = bell(t,.72,.15)+.8*bell(t,1.28,.11)+contact;
    var star: f32 = lum(textureSample(_Star,samp,safeUV(vec2f(p.x,p.y*3.9)*.5+.5)))*rev(.21,.26,abs(p.y));
    var lineGlow: f32 = ridge(p.y,.0021)*rev(.0,.87,abs(p.x));
    var fog: f32 = ridge(r,.35)*rev(.57,.994,r)*(.42+.65*(n.a+.5));
    var c: vec3f = vec3f(.61,.0006,.011)*fog;
    c+=vec3f(1.38,.09,.216)*(star+lineGlow)*(.55+k+.51*contact)+vec3f(2.58,.47,1.01)*ridge(r,.036)*(1.+surge);
    var shell: f32 = r-3.9*(t-.966)+n.r*.134+.04*n.a;
    var radial: vec2f = p/max(.002,r);
    var fold: vec4f = exFlow(_Field,samp,radial*2.9+.094*t);
    shell+=.16*fold.r+.17*fold.a+.061*fold.b;
    var fan: f32 = rev(.0,.26,abs(shell))*(.5+.58*fold.r+.57*fold.g);
    c+=vec3f(3.12,.19,.41)*(ridge(shell,.029)+.41*ridge(shell+.052,.071)+fan*.91)*bell(t,1.126,.089)*rev(.67,.98,r);
    var diagonal: f32 = abs(p.x)*1.25-abs(p.y);
    c+=vec3f(2.89,.42,.84)*ridge(diagonal,.007+.031*r)*bell(frame,23.84,1.19)*rev(.28,.84,r);
    c+=vec3f(3.89,1.43,.83)*ridge(r,.066)*contact;
    var intake: f32 = rev(.81,1.15,t);
    var bloom: f32 = ridge(r,.48)*intake*rev(.73,.994,r);
    c+=vec3f(.53,.002,.043)*bloom*(.29+.73*contact+.41*n.g);
    c+=vec3f(2.93,.11,.48)*ridge(p.x,.0049)*rev(.11,.45,abs(p.y))*intake*(.41+contact);
    return vec4f(c*(.36+.64*smoothstep(.13,.72,t))+current.rgb,saturate(current.a))*control.z;
}
fn intakeStroke(_Field:texture_2d<f32>,_Stroke:texture_2d<f32>,samp:sampler,p:vec2f,r:f32,n:vec4f,u:f32,angle:f32,curl:f32,seed:f32) -> vec4f {
if (u<=0. || u>=1.) { return vec4f(0.); }
var inner: f32 = .93*rev(.0,.69,u);
var outer: f32 = .99*rev(.32,1.,u);
var along: f32 = saturate((r-inner)/max(.01,outer-inner));
var sn: f32; var cs: f32;
// The long lip bends under the returning tip, then flattens into the grip.
var leaf: f32 = sin(3.14159*along);
var turn: f32 = curl*(.84*r*r+.54*r)+.48*(u-.5)+.084*leaf*(1.-2.*along)+.034*n.r;
sn=sin(angle+turn); cs=cos(angle+turn);
var axial: f32 = dot(p,vec2f(cs,sn));
var perp: f32 = dot(p,vec2f(-sn,cs));
var fade: f32 = smoothstep(0.,.17,u)*rev(.74,1.,u);
var ends: f32 = smoothstep(inner-.028,inner+.10,r)*rev(outer-.23,outer,r);
var live: f32 = fade*ends*smoothstep(.0,.094,axial)*rev(.79,.985,r);
var width: f32 = (.029+.18*r)*(.15+.89*pow(saturate(leaf),.68))*(.64+.46*smoothstep(.0,.49,along));
var d: f32 = perp/max(.008,width)+.14*n.a;
var sweep: f32 = r*.86+u*1.28+seed;
var ink: f32 = lum(textureSample(_Stroke,samp,vec2f(sweep,.46+.31*d+.07*n.g)));
var curlN: vec4f = exFlow(_Field,samp,vec2f(sweep*.62,.18*d-.24*u));
var sheet: f32 = rev(.14,1.23,abs(d+.27*curlN.r));
var tip: f32 = ridge(along-.2,.18);
var filament: f32 = ridge(d+.24+.23*curlN.a,.066)+.49*ridge(d-.38-.32*curlN.r,.045);
var twist: f32 = smoothstep(.05,.74,ink+.24+.32*curlN.g);
var heat: f32 = (.27+.73*rev(.25,.95,along))*(.24+.76*rev(.60,.89,u));
var contour: f32 = d-.21*curlN.b-.06*sin(sweep*19.);
var kink: f32 = sin(5.38*(along-.213*u+.12*seed));
var lip: f32 = contour+.38-.37*kink;
var wing: f32 = contour-.46-.38*leaf-.26*kink;
var spread: f32 = rev(.014,.63,abs(lip-.18));
var seam: f32 = rev(.011,.081,abs(lip));
var fork: f32 = ridge(wing,.045)+.47*ridge(wing-.26,.021);
var threads: f32 = lum(textureSample(_Stroke,samp,vec2f(sweep*1.63,d*.54+.13*kink+.18*curlN.g)));
var black: f32 = rev(.04,.19,abs(contour-.19+.42*kink));
var flights: f32 = rev(.008,.041,abs(fract(4.*along+.38*d-.17*u+.12*curlN.a)-.5));
var ember: f32 = pow(saturate(.51+.49*cos(32.*along-11.*u+seed*84.)),9.);
var body: f32 = rev(.031,.25,abs(wing+.014))*(.34+.66*twist);
var col: vec3f = vec3f(.079,.001,.031)*sheet+vec3f(.17,.007,.41)*body;
col+=vec3f(1.69,.003,.074)*spread*(.24+threads+twist*.31)*(.28+.76*heat);
col+=vec3f(.79,.014,.53)*filament*(.2+.8*twist);
col*=1.-.88*black;
col+=vec3f(3.56,.79,.36)*seam*(.41+.68*tip+.61*threads);
col+=vec3f(1.38,.115,1.27)*fork*(.54+ink+.92*ember);
col+=vec3f(2.64,.42,.18)*(flights*spread*.38+ember*seam+tip*spread*.47)*heat;
var pennant: f32 = ridge(wing-.86*leaf,.046)*(.34+.66*twist);
var wing2: f32 = contour+1.46+.74*leaf-.65*kink;
var crease: f32 = ridge(wing2,.048+.024*leaf)*smoothstep(.04,.32,along);
var dust: f32 = pow(saturate(.5+.5*cos(61.*along+1.88*contour+2.12*u)),13.);
var launch: f32 = saturate((.63+.43*kink)*leaf);
col+=vec3f(2.41,.045,.26)*pennant+vec3f(2.54,.43,.24)*crease*(.34+ember);
col+=vec3f(2.84,.74,.52)*ridge(wing2+.53*leaf,.14)*dust*launch;
col+=vec3f(.38,.009,.21)*ridge(wing+.31,.41)*leaf*threads;
return vec4f(col*live,saturate((.74*sheet+.51*body+.51*black+.65*spread)*live));
}

${common}
`

export const shroud = `fn exshroud(texcoord: vec2f, chart: vec3f, control: vec4f, _Field: texture_2d<f32>, _Burst: texture_2d<f32>, samp: sampler) -> vec4f {
    let uv=texcoord;
    let t=control.y; let k=control.w; let alpha=control.z;
    var p=2.*uv-1.;
    // A dark wine backing lets the painted silhouettes and chips read against bright levels.
    var n: vec4f = exFlow(_Field,samp,p*.35+vec2f(t*.076,-.21*t));var r: f32 = length(p);
    var ray: f32 = lum(textureSample(_Burst,samp,safeUV(uv)))*smoothstep(.38,.98,r);
    var edge: f32 = exp2(-4.37*r*r)*rev(.71,1.,r);
    var c: vec3f = vec3f(.022,.0009,.016)+vec3f(.34,.0005,.016)*ridge(r,.32)*(.66+.88*n.r);
    c+=vec3f(.55,.015,.06)*ray*k;
    var hush: f32 = bell(t,3.817,.18);
    var compress: f32 = bell(t,4.34,.28)+bell(t,1.3,.34);
    var darken: f32 = rev(1.41,1.61,t)+.63*bell(t,3.79,.34);
    var cloak: f32 = mix(edge,rev(.42,.996,r),.44*darken);
    return vec4f(c*(1.-.24*hush)*.38,saturate(.57+.11*hush+.25*compress+.23*darken))*cloak*max(alpha,hush);
}

${common}
`

export const pillar = `fn expillar(texcoord: vec2f, chart: vec3f, control: vec4f, _Field: texture_2d<f32>, _Lava: texture_2d<f32>, _Ink: texture_2d<f32>, _Stroke: texture_2d<f32>, samp: sampler) -> vec4f {
    let uv=texcoord;
    let t=control.y; let k=control.w; let alpha=control.z;
    var p=2.*uv-1.;
    // Compressed uprush, tracking the tilted blade during the wind-up.
    var y: f32 = uv.y;
    var waist: f32 = mix(.16,1.,smoothstep(.0,.27,y));
    p.x/=mix(1.,waist,smoothstep(3.76,4.02,t));
    var x: f32 = abs(p.x);var n: vec4f = exFlow(_Field,samp,vec2f(p.x*.84,y*1.39-t*3.78));
    var w: f32 = .006+.017*y;
    var a: f32 = ridge(x,w); var b: f32 = ridge(x-.15*y-.047*n.r,.013);
    var d: f32 = textureSample(_Ink,samp,vec2f(p.x*1.91,y*1.54-t*3.54)).a;
    var torn: f32 = lum(textureSample(_Stroke,samp,vec2f(2.58*y-3.36*t,p.x*2.86+.47+.27*n.a)));
    var c: vec3f = vec3f(1.79,.001,.062)*ridge(x,w*3.1)+vec3f(2.77,.79,1.58)*a+vec3f(1.6,.002,.13)*b;
    var tip: f32 = textureSample(_Lava,samp,vec2f(p.x*1.64+.12*n.a,y*1.4-2.94*t)).a;
    c+=vec3f(.48,.001,.84)*d*ridge(x,.122)+vec3f(2.32,.001,.033)*torn*ridge(x,.17)*(.19+1.13*tip);
    c+=vec3f(1.53,.002,.046)*ridge(x-.084-.167*y-.065*n.r,.009)*smoothstep(.28,.74,tip);
    var hard: f32 = rev(w+.026,w+.029,x);
    var enamel: f32 = rev(w+.013,w+.016,x);
    var light: f32 = rev(.003,.005,x);
    c=mix(c,vec3f(.086,.0006,.021),hard);
    c=mix(c,vec3f(1.09,.008,.098),enamel);
    c=mix(c,vec3f(1.49,.81,1.26),light);
    a=max(a,hard);
    var filigree: f32 = ridge(x-.051-.014*n.r,.004)*smoothstep(.24,.88,d+.25*tip);
    c*=vec3f(.96,.87,.61);
    c+=vec3f(2.91,1.57,.92)*ridge(x,.009+.005*y)*(.69+.58*torn)+vec3f(1.62,.17,.14)*filigree;
    var rearm: f32 = smoothstep(3.81,4.09,t);
    var vent: f32 = 1.-smoothstep(1.64,1.86,t)+rearm;
    var silk: vec4f = exFlow(_Field,samp,vec2f(.83*p.x+.14*n.a,1.31*y-2.61*t));
    var phase: f32 = 1.17*y-t*3.01+.26*silk.b;
    var slab: f32 = lum(textureSample(_Stroke,samp,vec2f(phase,x*2.1+.18*n.r+.23*step(0.,p.x))));
    var lay: f32 = abs(x-(.13+.21*y+.094*n.a+.044*silk.r));
    var arch: f32 = rev(.017,.228,lay)*smoothstep(.05,.81,.24+slab+.49*silk.a+.24*tip);
    var ink: f32 = rev(.028,.27,lay)*(.69+.31*tip);
    var under: f32 = rev(.13,.43+.28*y,x+.12*n.g+.19*silk.b);
    var lip: f32 = ridge(lay-.03,.015)*smoothstep(.02,.58,tip+.44*silk.a)*(.41+.73*slab);
    var seam: f32 = ridge(x-.32-.26*y-.113*n.b,.007)*smoothstep(.12,.7,slab+.29*tip);
    var foil: f32 = rev(.024,.034,x-.059*n.a*y)*(.68+.49*slab);
    c*=1.-.37*vent*smoothstep(.026,.089,x);
    var streaks: f32 = smoothstep(.14,.69,.67*slab+.15*tip+.79*silk.g+.3*d);
    c*=1.-vent*smoothstep(.065,.16,x)*.41;
    c+=vent*(vec3f(.036,.0004,.009)*under+vec3f(1.88,.008,.043)*arch*arch*(.21+streaks)+vec3f(2.73,.23,.19)*(lip+seam)+vec3f(.83,.032,.058)*slab*arch);
    c+=rearm*(vec3f(3.08,1.23,.61)*foil+vec3f(2.61,.071,.039)*ridge(x,.103)*(.37+.62*torn));
    // Negative space INSIDE the bright keel. A succession of ruby packets rises
    // between two unequal white-hot rims, with finer filaments peeling away.
    var flood: vec4f = exFlow(_Field,samp,vec2f(.21+y*.42-t*.16,y*2.6-t*1.42));
    var shift: f32 = sin(22.*y-9.1*t+2.4*flood.g);
    var keel: f32 = (.016+.018*y)*(.94+.086*shift+.16*flood.a);
    var local: f32 = p.x/max(.006,keel);
    var u: f32 = local-.155*shift-.22*flood.b;
    var phaseA: f32 = 31.*y-13.6*t+2.17*flood.a+.89*sin(local*4.7+y*15.-t*8.6);
    var live: f32 = smoothstep(-.68,.86,sin(phaseA));
    var ember: f32 = .5+.5*cos(phaseA*1.78+local*1.9+t*1.1);
    var width: f32 = .113+.46*live+.18*ember;
    var aa: f32 = min(.31,max(.025,fwidth(local)));
    var lane: f32 = rev(width-aa*.49,width+aa,abs(u));
    var hair: f32 = ridge(u+.28*shift+.21,.047+aa*.27);
    var edgeLine: f32 = ridge(abs(u)-width-.10,.087+.04*ember);
    var hotSheet: f32 = rev(.57,.97,abs(local));
    var river: vec3f = mix(vec3f(.064,.0004,.009),vec3f(1.09,.008,.103),.12+.78*ember);
    river+=vec3f(1.47,.17,.064)*hair*(.24+.89*live);
    var molten: vec3f = mix(vec3f(1.87,.052,.13),vec3f(3.27,1.61,1.03),hotSheet*(.54+.46*live));
    molten=mix(molten,river,lane)+vec3f(2.96,1.48,.86)*edgeLine*(.66+ember);
    var sheath: f32 = rev(1.01,1.39,abs(local));
    var splines: f32 = ridge(abs(u)-1.61-.21*shift,.07+.07*ember);
    c=mix(c,molten,sheath);
    c+=vec3f(2.44,.38,.11)*splines*(.19+live);
    var cover: f32 = saturate(a+.36*b+vent*(.62*under+.62*ink)+sheath);
    return vec4f(c,cover)*smoothstep(0.,.052,y)*rev(.79,1.,y)*rev(.58,.93,x)*alpha;
}

${common}
`

export const shale = `fn exshale(texcoord: vec2f, chart: vec3f, control: vec4f, _Chips: texture_2d<f32>, samp: sampler) -> vec4f {
    let uv=texcoord;
    let t=control.y; let k=control.w; let alpha=control.z;
    var p=2.*uv-1.;
    var h: f32 = chart.x; var life: f32 = chart.y; var front: f32 = chart.z;
    var cell: vec2f = vec2f(step(.5,h),step(.5,fract(h*2.)));
    var q: vec2f = cell*.5+uv*.494+.003;
    var chip: vec4f = textureSample(_Chips,samp,q);
    var rim: f32 = saturate(chip.a-textureSample(_Chips,samp,q-vec2f(.015,.007)).a);
    var c: vec3f = vec3f(.021,.003,.012)+chip.rgb*vec3f(.083,.024,.087)+vec3f(.92,.005,.038)*rim*(.35+.65*h);
    var a: f32 = chip.a*smoothstep(.01,.21,life)*(select(select(rev(.78,1.,life),smoothstep(3.14,3.31,t),front>1.),smoothstep(3.45,3.66,t)*rev(3.96,4.19,t),front>3.))*alpha;
    c+=vec3f(.56,.001,.052)*bell(t,3.46,.097)*step(1.,front)*(.15+uv.y*.79);
    return vec4f(c*a,a);
}

${common}
`

export const wake = `fn exwake(texcoord: vec2f, chart: vec3f, control: vec4f, _Field: texture_2d<f32>, _Ink: texture_2d<f32>, _Stroke: texture_2d<f32>, _Rake: texture_2d<f32>, samp: sampler) -> vec4f {
    let uv=texcoord;
    let t=control.y; let k=control.w; let alpha=control.z;
    var p=2.*uv-1.;
    // Twin curved wakes. Their height dies away behind the moving tip, not as screen-aligned bands.
    var side: f32 = select(0.,1.,chart.x>0.);
    var n: vec4f = exFlow(_Field,samp,vec2f(1.74*uv.x-t*2.61,uv.y*.71+.33*side));
    var st: vec2f = vec2f(uv.x*1.6-2.01*t,uv.y+n.r*.11+side*.23);
    var ink: f32 = lum(textureSample(_Stroke,samp,st));
    var tear: f32 = textureSample(_Rake,samp,safeUV(vec2f(uv.x,uv.y-.104*n.r))).a;
    var e: f32 = rev(.79,.999,uv.y)*smoothstep(.0,.12,uv.x)*rev(.84,1.,uv.x)*smoothstep(.0,.137,uv.y);
    var low: f32 = ridge(uv.y-.12-n.r*.06,.109);
    var slash: f32 = ridge(uv.y-.36-.23*uv.x-.14*n.a,.017)*ink;
    var broke: f32 = smoothstep(.09,.8,ink+.28*n.r)*(.24+.76*tear);
    var c: vec3f = vec3f(1.31,.0007,.033)*(broke+low)+vec3f(.83,.003,.19)*tear*(.11+.91*ink);
    c+=vec3f(2.77,.57,1.32)*slash;
    var dry: f32 = textureSample(_Ink,samp,vec2f(uv.y*2.9+.16*n.g,uv.x*2.12-3.94*t)).a;
    var slip: f32 = lum(textureSample(_Stroke,samp,vec2f(3.02*uv.x-3.4*t,uv.y*1.89+.18*n.r)));
    var fronts: f32 = rev(.052,.219,abs(uv.y-.39-.15*n.a))*smoothstep(.04,.67,slip+.38*dry);
    c+=vec3f(1.6,.047,.26)*fronts+vec3f(1.66,.19,.24)*slip*slash;
    var pull: f32 = smoothstep(5.02,5.46,t);
    var retreat: f32 = smoothstep(-.20,.05,uv.x+.14*n.r+.07*dry-1.32*pull);
    return vec4f(c,saturate(broke+low+slash+.49*fronts))*alpha*e*retreat;
}

${common}
`

export const ink = `fn exink(texcoord: vec2f, origin: vec3f, control: vec4f, _Field: texture_2d<f32>, _Ink: texture_2d<f32>, _Burst: texture_2d<f32>, samp: sampler) -> vec4f {
    let frame=control.y; let aspect=control.w; let uv=texcoord;
    var p: vec2f = (uv-origin.xy)*vec2f(aspect,1.);
    var x: f32 = abs(p.x); var y: f32 = p.y; var r: f32 = length(p);
    var a: f32 = atan2(p.y,p.x+.00001)*.159155;
    var n: vec4f = exFlow(_Field,samp,vec2f(a*7.,r*.54+frame*.038));
    var comb: f32 = lum(textureSample(_Burst,samp,safeUV(.5+p*.44)));
    var dry: f32 = textureSample(_Ink,samp,vec2f(a*5.,r*.61-.037*frame)).a;
    var rag: f32 = .12*n.r+.15*dry+.17*comb;
    var star: f32 = ridge(min(x,abs(y)),.002+.006*rev(.01,.24,r))*rev(.22,.88,r);
    var black: vec3f = vec3f(.006,.002,.004); var milk: vec3f = vec3f(.97,.83,.81);
    var rgb: vec3f = black;
    if(frame<40.)
    {
        var spike: f32 = saturate(rag+.091*abs(sin(a*51.))+n.g*.14);
        var halo: f32 = rev(.13,.36,r-spike)*(.43+.57*smoothstep(.03,.38,rag));
        var ink: f32 = rev(.0009,.005,min(x,abs(y))-.0011/(.019+r));
        var high: f32 = rev(.007,.041,x-y*(.08+.16*rag))*step(0.,y);
        var diagonal: f32 = rev(.079,.116,abs(x-.62*y)-rag*.47)*step(.0,y);
        var cut: f32 = saturate(high+diagonal+ink+rev(.005,.093,r-rag));
        var v: f32 = saturate(ink+ridge(x-abs(y),.013)*rev(.11,.65,r)+high);
        v=mix(v,halo*(1.-ink),smoothstep(24.7,27.,frame));
        v=mix(v,1.-saturate(ink+.88*mix(cut,high,smoothstep(29.,32.,frame))+.39*halo*comb),smoothstep(27.6,30.9,frame));
        rgb=mix(black,milk*vec3f(1.,.69,.75),v);
        rgb=mix(rgb,vec3f(.93,.52,.51),star);
    }
    else if(frame<100.)
    {
        var spread: f32 = .18+.30*smoothstep(77.4,83.6,frame);
        var branch: f32 = abs(x-y*(2.46+.41*r));
        var stem: f32 = abs(x-y*spread);
        var tear: f32 = rag*(.031+.267*r);
        var nib: f32 = saturate(1.-abs(y-.31));
        var shoot: f32 = rev(.002,.014,stem-(.009+.084*r+tear))*rev(.54,.89,y-.78*rag);
        var side: f32 = rev(.002,.021,branch-(.018+.121*r+tear))*rev(.41,.81,r-rag);
        shoot+=.83*ridge(stem-.12*r-.39*tear,.007)*nib;
        side+=.73*ridge(branch-.093-.33*tear,.009)*rev(.44,.94,r);
        var ink: f32 = saturate((shoot+side*smoothstep(77.,81.,frame)+.39*comb*rev(.03,.43,r))*smoothstep(-.018,.02,y)+star);
        var red: vec3f = mix(black,vec3f(.74,.034,.062),ink);
        var paper: vec3f = mix(vec3f(.79,.73,.72),black,ink);
        rgb=mix(red,paper,smoothstep(78.25,80.73,frame)*rev(81.8,84.59,frame));
    }
    else
    {
        var vign: f32 = rev(.34,1.2,length((uv-.5)*vec2f(1.34,1.)));
        var q: vec2f = uv-vec2f(.52,.39);
        var streak: f32 = ridge(q.y,.013)+ridge(q.x,.009);
        var sweep: f32 = (.15+.85*rev(.02,.32,abs(q.y+.033*n.r)))*(.63+.37*vign);
        rgb=(select(vec3f(1.47,1.04,.78),vec3f(1.21,.53,.63),frame<190.))*(sweep+.49*streak);
    }
    // Keep detail near the actor and the edges: the impact grows from the real point of release.
    var zone: f32 = rev(.19,.82,r-.52*rag);
    if (frame>55. && frame<120.) { zone=rev(.23,.91,abs(x)-.32*y-.37*rag)*smoothstep(-.12,.02,y); }
    if (frame>150.) { zone=rev(.10,.85,length((uv-vec2f(.5,.38))*vec2f(1.27,1.))); }
    var mask: f32 = mix(.03,.92,zone);
    if(frame<50.){
        var inkDrop: f32 = bell(frame,28.65,.88);
        var split: f32 = abs(x-.11*abs(y)*n.r);
        var pillar: f32 = rev(.002,.011,split-.033*max(0.,y))*smoothstep(-.09,.0,y);
        var burst: f32 = rev(.021,.28,r-.39*rag-.042*sin(a*155.));
        var hit: f32 = bell(frame,26.46,.96)+bell(frame,30.97,.93);
        rgb=mix(rgb,milk*(1.28+.71*burst),saturate(hit*1.25)*saturate(burst+pillar+star));
        rgb=mix(rgb,black+vec3f(1.75,.62,.74)*saturate(star+pillar+.63*ridge(split,.022)),inkDrop);
        mask=mix(mask,.978,rev(.54,1.15,r)*.91);
    }
    if (frame>150.) { mask*=.94; }
    // Fit the two-tone drawings to the stage's HDR shoulder before bloom.
    let peak=max(rgb.r,max(rgb.g,rgb.b));
    var opacity=mask*control.z;
    if(frame<50.){
        rgb*=mix(vec3f(.87,.93,.86),vec3f(1.24,1.28,1.21),smoothstep(.29,1.76,peak));
    }else if(frame<100.){
        let plate=smoothstep(78.25,80.73,frame)*rev(81.8,84.59,frame);
        let dark=1.-smoothstep(.04,.38,peak);
        opacity*=1.+.123*plate*dark;
        rgb*=mix(vec3f(.56,.64,.56),vec3f(1.15,1.13,1.07),smoothstep(.54,.89,mask))*(.79+.21*plate);
    }else{
        let shoulder=select(.74,.92,frame>190.);
        rgb*=(.87+.44*smoothstep(.45,1.53,peak))*mix(shoulder,1.,smoothstep(.13,.51,control.z));
    }
    return vec4f(rgb*mask*control.z,opacity);
}

${common}
`

export const eruption = `fn exeruption(texcoord: vec2f, chart: vec3f, control: vec4f, _Field: texture_2d<f32>, _Lava: texture_2d<f32>, _Stroke: texture_2d<f32>, _Spray: texture_2d<f32>, samp: sampler) -> vec4f {
    let uv=texcoord; let age=control.y;
    var x: f32 = uv.x*2.-1.; var y: f32 = uv.y;var f: vec2f = vec2f(x*1.62,y*.68-age*.88);
    var n: vec4f = exFlow(_Field,samp,f);
    var lava: f32 = textureSample(_Lava,samp,vec2f(f.x*.67+n.r*.19,f.y*.91)).a;
    var q: vec2f = vec2f(uv.x,uv.y*.88-.06*n.g);
    var tongue: f32 = textureSample(_Spray,samp,safeUV(q)).a;
    var torn: f32 = lum(textureSample(_Stroke,samp,vec2f(y*1.48-age*1.9,x*2.14+n.a*.25)));
    var wall: f32 = .32+.32*tongue+.16*n.g+.13*lava+.092*torn-.12*abs(x);
    var edge: f32 = rev(.65,.98,abs(x))*smoothstep(.017,.13,y)*rev(.76,.99,y);
    var breaks: f32 = rev(wall-.12,wall+.12,y);
    var v: f32 = ridge(y-.129,.16)*(.53+.65*lava+.58*torn);
    var foot: f32 = ridge(y-.112,.016);
    var c: vec3f = vec3f(1.57,.145,.015)*breaks*(.38+lava+.44*torn);
    c+=vec3f(2.08,.72,.056)*v+vec3f(1.76,1.2,.63)*foot;
    c+=vec3f(1.01,.23,.018)*ridge(y-wall,.041)*torn;
    // The two banks break outwards in lobes; leave a chimney along the score.
    var side: f32 = abs(x);
    var dir: f32 = side-.33*y;
    var bank: vec4f = exFlow(_Field,samp,vec2f(dir*3.5+.21*n.r,1.31*y-age*.92));
    var smoke: f32 = textureSample(_Lava,samp,vec2f(1.8*x+.31*bank.b,1.16*y-age*.71)).a;
    var flame: f32 = smoothstep(.24,.85,.36*tongue+.59*lava+.27*torn+.65*bank.g);
    var split: f32 = smoothstep(.019,.144,side-.19*max(0.,y-.13)+.048*n.a);
    var roof: f32 = rev(.29,.63,y-.13*bank.g-.173*flame-.08*torn);
    var fuel: f32 = roof*(.065+.96*flame*flame+.37*smoke*smoke)*(.24+.76*split);
    var column: f32 = rev(.075,.29,y)*(.66+lava)*(.43+.57*split);
    var ash: f32 = smoothstep(.17,.66,smoke+.43*bank.g+.41*n.a)*rev(.36,.89,y+.16*n.b)*split;
    var cool: f32 = smoothstep(.27,1.18,age);
    var coal: vec3f = vec3f(.052,.013,.022)*ash*(.21+.9*smoke);
    c=c*vec3f(.64,.34,.39)*(fuel+.26*column)*(1.-.72*cool);
    c+=vec3f(.82,.063,.018)*ash*fuel+vec3f(1.52,.52,.19)*foot;
    c+=vec3f(1.93,.26,.081)*flame*flame*column;
    c+=vec3f(2.31,.96,.28)*column*split*(.46+flame)*(.34+.96*exp2(-3.06*age));
    return vec4f(c+coal,saturate(.82*ash+.44*fuel+.6*column))*edge*control.z;
}

${common}
`

export const cross = `fn excross(texcoord: vec2f, chart: vec3f, control: vec4f) -> vec4f {
    let uv=texcoord;
    let t=control.y; let k=control.w; let alpha=control.z;
    var p=2.*uv-1.;
    // EX Breaklight only. Horizontal / vertical blades narrow from a shared cusp.
    var q: vec2f = abs(p); var across: vec2f = q.yx;
    var taper: vec2f = saturate(1.-q/vec2f(.89,.78));
    var radius: vec2f = taper*(vec2f(.011,.009)+.042*exp2(-20.*q));
    // Integrate both edges over one pixel, including tips thinner than a pixel.
    // Differentiate the signed UV: abs would lose the footprint across the axis.
    var pixel: vec2f = max(fwidth(p.yx),vec2f(.00001));
    var coverage: vec2f = saturate(.5+(radius-across)/pixel)-saturate(.5-(radius+across)/pixel);
    var rays: vec2f = coverage*(.34+.66*taper);
    var streak: f32 = max(rays.x,.85*rays.y);
    var r: f32 = length(p);
    var core: f32 = rev(.013,.032,q.x+q.y)+.74*ridge(r,.015);
    var halo: f32 = (.36*ridge(r,.067)+.065*ridge(r,.17))*rev(.48,.84,r);
    halo+=.25*ridge(q.y,.015)*taper.x+.16*ridge(q.x,.012)*taper.y;
    var hot: vec3f = mix(vec3f(2.19,.024,.06),vec3f(.65,.04,2.14),k);
    var c: vec3f = hot*(streak+halo)+vec3f(2.11,1.62,1.81)*(core+.47*streak);
    return vec4f(c,0.)*alpha;
}

${common}
`

export const debris = `fn exdebris(texcoord: vec2f, chart: vec3f, control: vec4f, contact:f32, _Field: texture_2d<f32>, _Chips: texture_2d<f32>, samp: sampler) -> vec4f {
    var t: f32 = control.y; var seed: f32 = chart.x; var kind: f32 = chart.z;
    var cover: f32 = chart.y*control.z;
    var uv: vec2f = texcoord; var p: vec2f = 2.*uv-1.;var d: f32 = saturate(1.-dot(p,p));
    var result: vec4f = vec4f(0.);
    var plume: vec4f = ExAshColor(_Field,samp,p,.01+seed,saturate(t),cover*contact,.145);
    if(kind<.5){
        result=plume;
    }
    else if(kind<1.5){
        var cell: vec2f = vec2f(step(.5,seed),step(.5,fract(seed*2.)));
        var q: vec2f = cell*.5+uv*.49+.005;
        let rock = textureSampleLevel(_Chips,samp,q,0.); let lip = saturate(rock.a-textureSampleLevel(_Chips,samp,q-vec2f(.019,.009),0.).a);
        var c: vec3f = vec3f(.014,.005,.011)+rock.rgb*vec3f(.14,.042,.024)+vec3f(1.7,.24,.036)*lip*exp2(-3.2*t);
        result=vec4f(c,1)*rock.a*cover;
    }else{
        var fleck: vec3f = mix(vec3f(2.53,.083,.069),vec3f(5.13,2.47,.68),seed*seed);
        result=vec4f(fleck*d*d*cover,0.);
    }
    return result;
}
${ashColor}
`

export const forge = `fn exforge(texcoord: vec2f, chart: vec3f, control: vec4f) -> vec4f {
    var p: vec2f = texcoord*2.-1.;var d: f32 = dot(p,p);
    var hot: f32 = chart.y;
    var core: vec3f = mix(vec3f(3.3,.083,.032),vec3f(7.2,4.8,1.91),hot*hot);
    if (control.x>14.5) { core*=vec3f(.53,.15,.21); }
    var v: f32 = exp2(-d*15.)+.18*exp2(-4.4*d);
    return vec4f(core*v*chart.x*control.z,0.);
}
`

export const recall = `fn exrecall(texcoord: vec2f, chart: vec3f, control: vec4f, _Field: texture_2d<f32>, _Stroke: texture_2d<f32>, samp: sampler) -> vec4f {
    var p=texcoord*2.-1.; let t=control.y;
    p*=1.+3.1*smoothstep(3.58,3.97,t);
    var r: f32 = length(p); var a: f32 = atan2(p.y,p.x+.00001);
    var u: f32 = saturate((t-3.41)/.55);
    var n: vec4f = exFlow(_Field,samp,vec2f(p.x*.8,p.y*.69+t*1.41));
    var turn: f32 = a-.72*r+.26*n.r;
    var phase: f32 = turn*1.91;
    var ink: f32 = lum(textureSample(_Stroke,samp,vec2f(.74*r+u*1.46,phase*.5+.09*n.g)));
    var arcs: f32 = abs(fract(phase+.13*n.a)-.5);
    var jet: f32 = ridge(arcs,.052)*(.25+ink);
    var rail: f32 = ridge(arcs-.097,.013)*smoothstep(.06,.64,ink+.21*n.g);
    var crest: f32 = abs(r-(.90-.87*u)+.132*n.a+.034*sin(8.*turn));
    var ring: f32 = ridge(crest,.067)*(.13+.87*ink);
    var gate: f32 = rev(.72,.99,r)*rev(.04,.29,r-.96+u*.78)*smoothstep(-.16,.11,p.y);
    var glow: f32 = ridge(r,.25)*(.57+1.7*u);
    var rgb: vec3f = vec3f(1.65,.003,.045)*(glow+jet+ring)+vec3f(3.3,.65,.26)*(jet*jet+rail+.49*ring);
    rgb+=vec3f(4.31,2.33,.76)*ridge(r,.074)*(.53+u);
    return vec4f(rgb*vec3f(.74,.39,.43),saturate(.45*jet+.32*ring))*gate*control.z;
}

${common}
`

export const fissure = `fn exfissure(texcoord: vec2f, chart: vec3f, control: vec4f, _Field: texture_2d<f32>, _Stroke: texture_2d<f32>, samp: sampler) -> vec4f {
    let uv=texcoord;let t=control.y;let reach=control.w;
    var z: f32 = uv.y;var x: f32 = uv.x;
    var open: f32 = smoothstep(6.74,7.18,t);
    var f: vec4f = exFlow(_Field,samp,vec2f(.09*z,.41));
    var n: vec4f = exFlow(_Field,samp,vec2f(z*.048-2.45*t,x*.83+.19*f.a));
    var ex_thread: f32 = lum(textureSample(_Stroke,samp,vec2f(z*.065-1.89*t,x*1.25+.47+.21*n.a)));
    var chip: vec4f = exFlow(_Field,samp,vec2f(.57*z+.25*f.a,.13*x));
    var wriggle: f32 = (.39*f.r+.16*chip.g+.06*sin(2.69*z)+.038*sin(z*6.04))*smoothstep(.0,3.,z);
    var d: f32 = abs(x-wriggle);
    var front: f32 = reach-z;
    var surge: f32 = .72*bell(t,5.645,.127)+1.12*bell(t,6.75,.16)+.56*exp2(-abs(front)/7.);
    var w: f32 = .031+.041*ex_thread+.032*n.a+.024*surge+.01*chip.r;
    var wire: f32 = rev(w*.42,w+.028,d);
    var scar: f32 = ridge(d,.136+.063*surge)*(.66+.46*n.r+.56*ex_thread);
    var fold: f32 = ridge(d-.18-.13*f.a-.061*n.g,.017)*ex_thread;
    var col: vec3f = vec3f(5.11,2.26,.98)*wire+vec3f(2.17,.041,.017)*scar+vec3f(2.82,.38,.083)*fold;
    var spur: f32 = ridge(abs(x)-.11-.21*abs(chip.b)-.13*f.a,.012)*smoothstep(.07,.49,chip.r+.29*ex_thread);
    col+=vec3f(2.63,.57,.101)*spur;
    col*=.74+.64*surge;
    var lift: f32 = smoothstep(.04,1.2,z)*smoothstep(0.,min(2.,reach*.14),front)*rev(.72,.99,abs(x));
    return vec4f(col,0)*control.z*lift*(1.-.94*open);
}

${common}
`

export const ash = `fn exash(texcoord: vec2f, chart: vec3f, control: vec4f, contact:f32, _Field: texture_2d<f32>, samp: sampler) -> vec4f {
    var u: f32 = chart.y;
    var fade: f32 = smoothstep(.0,.093,u)*(1.-smoothstep(.38,1.,u));
    var cover: f32 = fade*control.z*contact;
    return ExAshColor(_Field,samp,texcoord*2.-1.,chart.x,u,cover,.255);
}
${ashColor}
`

export const meridian = `fn exmeridian(texcoord: vec2f, chart: vec3f, control: vec4f, eye:f32, clipW:f32, _Field: texture_2d<f32>, samp: sampler) -> vec4f {
    var x: f32 = texcoord.x*2.-1.; var y: f32 = texcoord.y; var ax: f32 = abs(x);
    var t: f32 = control.y; var age: f32 = max(0.,t-4.73333); var travel: f32 = control.w;
    var strike: f32 = exp2(-3.8*age);
    var eruption: f32 = exp2(-6.*abs(t-6.86));
    var late: f32 = smoothstep(7.1,9.3,t);
    var px: f32 = max(fwidth(x),.0002);
    var reach: f32 = saturate(y*1.38);
    var n: vec4f = textureSample(_Field,samp,vec2f(.78*x+.26,y*.87-2.23*t));
    var plume: vec4f = textureSample(_Field,samp,vec2f(x*2.65+n.g*.18,y*1.55-3.01*t));
    var edge: f32 = 1.-smoothstep(.62,1.,ax);
    var tip: f32 = 1.-smoothstep(.67,1.,y);
    var throat: f32 = smoothstep(.0,.084,y);
    // Perspective compresses the ruby bevel and the white edge separately.
    // The width floor is measured in screen pixels, never an opacity fade.
    var shape: f32 = (.39+.82*throat)*(.51+.49*tip)*(1.-.56*reach);
    var w: f32 = (.004+.079*travel+.002*eruption)*shape;
    var cool: f32 = smoothstep(9.36,9.99,t);
    var halfCore: f32 = max(w,px*mix(1.85,1.12,late))*(1.-.82*cool);
    var core: f32 = 1.-smoothstep(halfCore-.62*px,halfCore+.62*px,ax);
    var facet: f32 = step(.0,x);
    var bevelW: f32 = halfCore*(1.41+.96*facet)+px*(.86+.67*facet);
    var bevel: f32 = 1.-smoothstep(bevelW-px,bevelW+px,ax);
    var bed: f32 = 1.-smoothstep(bevelW+.25*px,bevelW+px*(2.7+1.15*strike),ax);
    var s: f32 = (.54+.46*travel)*(.91-.42*reach);
    var halo: f32 = lobe(ax,.044*s+.086*travel)*(.67+.34*n.r);
    var shear: f32 = abs(x-(n.a-.5)*.12*s)-bevelW;
    var ribs: f32 = lobe(shear-.046*s,.009*s)*smoothstep(.38,.78,plume.g);
    var strands: f32 = lobe(ax-.07*s-.22*s*n.r,.046*s)*smoothstep(.38,.72,plume.b+.24*n.a);
    var glow: vec3f = vec3f(1.36,.019,.051)*(halo*.86+strands*.37*s)+vec3f(1.12,.024,.23)*ribs*(.34+travel);
    // Retain the white edge; coloured streams race along the facets, not over it.
    var silk: vec4f = textureSample(_Field,samp,vec2f(x*1.46+.18*plume.b,1.59*y-1.77*t));
    var grit: vec4f = textureSample(_Field,samp,vec2f(x*5.82+.17*silk.r,2.35*y-3.18*t));
    var vx: f32 = abs(x+.38*(n.g-.5)*s+.064*(grit.b-.5));
    var fold: f32 = lobe(vx-bevelW-s*(.037+.19*silk.a),.026*s);
    var crossing: f32 = smoothstep(.28,.68,.66*grit.g+.61*silk.b);
    var flashes: f32 = lobe(ax-bevelW-(.08+.32*plume.r)*s,.014*s)*smoothstep(.35,.72,grit.b);
    var trail: f32 = lobe(ax-bevelW,.16*s)*crossing*throat;
    glow+=vec3f(1.81,.022,.061)*trail*(.44+plume.a)+vec3f(2.97,.37,.19)*(fold*crossing+flashes);
    var outer: f32 = lobe(ax-bevelW-s*(.21+.23*silk.g+.41*grit.g),.065*s)*smoothstep(.26,.69,plume.b+.41*silk.g);
    var flicker: f32 = smoothstep(.36,.68,grit.a+.21*n.b);
    glow+=vec3f(2.02,.048,.065)*outer*(.29+flicker);
    glow*=1.-.81*late;
    var scorch: f32 = lobe(ax,.24*s)*lobe(y-.018,.091)*(.36+strike+eruption);
    var gliss: f32 = lobe(ax-bevelW-.076*s-.038*s*plume.g,.009*s)*smoothstep(.34,.76,n.r+.34*plume.b);
    glow+=vec3f(2.1,.184,.083)*gliss*(.29+travel)*throat;
    glow*=smoothstep(.0,.055+.038*n.a,y);
    var col: vec3f = vec3f(.055,.0005,.012)*bed+glow*(1.-.84*bed);
    col+=vec3f(1.53,.037,.079)*bevel*(.22+.69*flicker+.23*facet)+vec3f(.86,.09,.038)*scorch;
    // A receding razor remains legible even at 3 px. Resolve the travelling gaps
    // along its length rather than relying on subpixel details across the width.
    var veinX: f32 = x/max(halfCore,px);
    var stream: vec4f = textureSample(_Field,samp,vec2f(.43+y*.29-.09*t,2.11*y-1.26*t));
    var arc: f32 = 34.*y-15.7*t+2.85*stream.a+1.6*sin(16.*y-6.9*t);
    var dart: f32 = smoothstep(-.34,.79,cos(arc+.82*veinX));
    var peak: f32 = pow(saturate(.5+.5*cos(2.13*arc+1.61*veinX)),6.);
    var groove: f32 = 1.-smoothstep(.17,.69,abs(veinX-.21*sin(arc*.74)));
    var rolling: f32 = mix(.97,.16+.84*dart,groove);
    var liveCore: vec3f = mix(vec3f(.72,.008,.071),vec3f(4.34,2.46,1.43),rolling);
    liveCore*=.51+.49*dart+.23*peak+.28*eruption;
    col+=liveCore*core;
    col+=vec3f(2.31,.22,.075)*bevel*(1.-core)*peak;
    col+=vec3f(1.21,.06,.017)*lobe(ax-bevelW-1.3*px,1.12*px)*dart*(1.-late);
    var root: f32 = lobe(ax,.23)*lobe(y-.012,.009)+lobe(ax,.049)*lobe(y-.014,.058);
    col+=vec3f(2.83,.97,.36)*root*(.46+1.26*strike+1.4*eruption)*(.24+.76*exp2(-1.42*age));

    var cover: f32 = smoothstep(1.,4.,clipW-eye);
    var nearActor: f32 = cover*(1.-smoothstep(5.,14.,eye))*(1.-smoothstep(.035,.17,y));
    var visibility: f32 = (1.-nearActor*.97)*(1.-cover*(.24+.47*(1.-bed)));
    var fade: f32 = edge*smoothstep(.0,.005+.15*ax*ax,y)*(1.-smoothstep(.925,1.,y))*control.z;
    var alpha: f32 = saturate(.88*bed+.31*halo+.26*scorch+.47*trail*(1.-late));
    var ash: f32 = (1.-y)*.58+.32*grit.r+.23*silk.g-.14*ax;
    var front: f32 = ash-1.37*cool+.079;
    var burn: f32 = 1.-smoothstep(.01,.116,abs(front));
    col+=vec3f(2.26,.21,.016)*burn*(bevel+.4*halo);
    fade*=smoothstep(-.05,.09,front)*(1.-smoothstep(.63,1.,cool));
    return vec4f(col,alpha)*fade*visibility;
}
fn lobe(d:f32,w:f32)->f32 {return exp2(-abs(d)/max(.0001,w));}`

export const sword = `fn exsword(point:vec3f,norm:vec3f,tint:vec4f,eye:vec3f,face:bool,control:vec4f) -> vec4f {
    var p: vec3f = point;
    var t: f32 = control.y; var y: f32 = p.y; var x: f32 = p.x/section(y); var u: f32 = abs(x);
    var aa: f32 = clamp(fwidth(x),.013,.46);
    var v: vec3f = normalize((eye-p)*vec3f(1.36,1.,1.));
    var grazing: f32 = 1.-saturate(abs(dot(normalize(norm/vec3f(1.36,1.,1.)),v)));
    var fres: f32 = grazing*grazing;
    var eyeOS: vec3f = normalize(eye-p);
    var q: vec3f = vec3f(36.*p.x,y*4.2-t*5.4,12.*p.z);
    var flow: f32 = Noise3(q);
    var streak: f32 = Noise3(vec3f(p.x*145.+.45*flow,y*8.13-t*9.81,p.z*19.+flow));
    var front: f32 = Front(p,control.z)+.036*(flow-.5);
    if(front < 0.) { discard; }
    var blade: f32 = smoothstep(.15,.197,y);
    var hot: f32 = saturate(control.w); var detail: f32 = 1.-smoothstep(.09,.33,aa);
    var glyph: f32 = smoothstep(.64,.84,tint.a);
    var burn: f32 = 1.-smoothstep(.001,.087,front);
    var forging: f32 = exp2(-front*31.);
    var tip: f32 = smoothstep(1.39,1.5,y);
    // Reflect the actual six-sided section and a steeper inner cut. The latter is
    // seen through the polished bevel: its colour changes even on a frontal shot.
    var shoulder: f32 = smoothstep(.419-aa,.421+aa,u);
    var side: f32 = sign(x);
    var slope: f32 = mix(-.27,1.16,shoulder)+.48*smoothstep(.71,.95,u);
    var facetOS: vec3f = normalize(vec3f(side*slope,.16*(flow-.5),select(1.,-1.,eyeOS.z<0.)));
    var ndv: f32 = saturate(abs(dot(eyeOS,facetOS)));
    var rFacet: f32 = (1.-ndv)*(1.-ndv);
    var reflectance: f32 = saturate(.052+1.47*fres+1.64*rFacet);
    var reflected: vec3f = reflect(-eyeOS,facetOS);
    var chroma: f32 = saturate(.48+.56*reflected.x+.13*reflected.y+.24*hot);
    var film: vec3f = mix(vec3f(.21,.19,2.34),vec3f(2.64,.084,.31),chroma);
    var sheenPhase: f32 = y*1.33-t*.82+.18*reflected.x+.24*reflected.y+.113*x+.054*flow;
    var sheen: f32 = pow(saturate(.5+.5*cos(6.283185*sheenPhase)),9.);
    var glint: f32 = edgeLine(fract(sheenPhase+.029)-.5,.035+.21*aa);
    // Two offset planes of ruby / violet refraction behind a clear dark fuller.
    var depthX: f32 = x+.38*eyeOS.x*(1.-u)+.061*(flow-.5);
    var shard: f32 = abs(fract(y*2.37+.069*flow-.057*t+.113*eyeOS.y)-.5);
    var cut: f32 = shard-.293*abs(depthX);
    var fold: f32 = smoothstep(-.012-.31*aa,.012+.31*aa,cut);
    var facet: f32 = mix(.16,.73,step(0.,depthX));
    facet=mix(facet,1.-facet,fold);
    var core: vec3f = mix(vec3f(.011,.004,.054),vec3f(.16,.013,.245),facet*(.43+.57*flow));
    core+=vec3f(.36,.008,.035)*facet*hot*(.25+.75*streak);
    var bevel: vec3f = mix(vec3f(.021,.011,.086),vec3f(.55,.027,.126),.13+.67*facet);
    var crystal: vec3f = mix(core,bevel,shoulder);
    crystal+=film*reflectance*(.51+.67*sheen+.43*glint);
    crystal+=vec3f(.66,.48,1.11)*sheen*(.29+.68*shoulder)*(.19+.64*streak);
    var caustic: f32 = edgeLine(cut,.013+.245*aa)*(.27+.73*streak);
    var vein: f32 = edgeLine(u-.421,.023+.64*aa);
    var spine: f32 = edgeLine(x,.024+.57*aa);
    var energy: f32 = pow(saturate(.5+.5*cos(19.*y-13.*t+.74*flow)),5.);
    crystal+=detail*(film*.53*caustic+vec3f(1.84,.22,.53)*vein*(.43+.84*energy));
    crystal+=vec3f(1.27,.047,.16)*(.06+.23*hot)*edgeLine(u-.19,.192)*(.45+flow);
    crystal+=vec3f(1.11,.26,.62)*spine*(.31+.68*hot+.41*energy)*detail;
    // The raised diamonds, unlike the lower solid inlay, carry their own highlights.
    var rune: f32 = glyph*smoothstep(.0142,.0151,abs(p.z));
    crystal+=rune*(vec3f(1.74,.34,.86)+vec3f(2.43,1.32,.95)*(.15+.66*energy));
    var edge: f32 = edgeLine(u-.962,.065+.61*aa);
    var lip: f32 = smoothstep(.745-.21*aa,.916+.11*aa,u);
    crystal+=lip*mix(vec3f(.97,.073,.23),vec3f(1.48,.53,.24),hot);
    crystal+=vec3f(2.43,1.32,.95)*(edge+.39*tip)*(.81+.34*hot+.48*sheen);
    // Keep the fittings distinct from the refracting blade and make the boss catch light.
    var gold: f32 = smoothstep(.48,.74,tint.r);
    var fitting: vec3f = mix(vec3f(.018,.011,.096),vec3f(.48,.11,.031),gold)*(.62+.89*flow);
    fitting+=vec3f(.94,.057,.61)*(.08+.54*fres)+vec3f(2.43,1.32,.95)*(.31*gold*sheen+.54*fres);
    fitting+=glyph*(vec3f(1.12,.043,.51)+vec3f(.56,.26,1.31)*energy);
    var c: vec3f = mix(fitting,crystal,blade);
    c+=vec3f(2.94,.61,.56)*burn*(.4+.8*burn);
    c+=vec3f(7.2,4.36,1.91)*forging+vec3f(2.85,.26,.021)*exp2(-front*11.4);
    var density: f32 = mix(.73+.22*glyph,.889+.064*shoulder+.042*hot,blade);
    var layer: f32 = select(.79,.96,face);
    return vec4f(c*layer,saturate((density+.25*burn)*layer));
}
fn Hash3(point:vec3f)->f32 { var p=point; p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
fn Noise3(x:vec3f)->f32 { var i: vec3f = floor(x); var f: vec3f = fract(x); f = f * f * (3.0 - 2.0 * f);
return mix(mix(mix(Hash3(i), Hash3(i + vec3f(1, 0, 0)), f.x), mix(Hash3(i + vec3f(0, 1, 0)), Hash3(i + vec3f(1, 1, 0)), f.x), f.y),
            mix(mix(Hash3(i + vec3f(0, 0, 1)), Hash3(i + vec3f(1, 0, 1)), f.x), mix(Hash3(i + vec3f(0, 1, 1)), Hash3(i + vec3f(1, 1, 1)), f.x), f.y), f.z); }
fn Front(p:vec3f,_Reveal:f32)->f32 { var n: f32 = Noise3(p * vec3f(38.0, 16.0, 38.0)) * 0.7 + Noise3(p * 110.0) * 0.3;
// the grip and pommel (below 0) come out of the palm together with the first of the blade
var y: f32 = select(p.y,-p.y*.6,p.y<0.);
return _Reveal - y - (n - 0.5) * .192 + .025*sin(73.*p.x+14.*p.y); }
fn edgeLine(x:f32,w:f32)->f32 { return 1.-smoothstep(.12*w,w,abs(x)); }
fn section(y:f32)->f32 { var w: f32 = mix(.050,.062,saturate((y-.125)/.075));
w=mix(w,.056,saturate((y-.20)/.10));
w=mix(w,.050,saturate((y-.30)/.65));
w=mix(w,.046,saturate((y-.95)/.35));
w=mix(w,.034,saturate((y-1.30)/.11));
return mix(w,.0015,saturate((y-1.41)/.09)); }`

export const flare = `fn exflare(texcoord: vec2f, chart: vec3f, control: vec4f) -> vec4f {
    var p: vec2f = (texcoord - 0.5) * 2.0; var q: vec2f = abs(p);
    var r: f32 = length(p);
    var core: f32 = exp(-r * r * 9.);
    var sx: f32 = exp(-q.y * 26.) * pow(saturate(1.0 - q.x), 2.0);
    var sy: f32 = exp(-q.x * 26. * 1.5) * pow(saturate(1.0 - q.y), 2.0) * .48;
    // the hard star: an astroid with long arms; white all through
    var s: f32 = max(.1, 1e-3);
    var star: f32 = pow(q.x / s, .22 * 2.0 + 0.3) + pow(q.y / (s * max(.48, 0.15)), .22 * 2.0 + 0.3);
    var aw: f32 = fwidth(star) + 1e-4;
    var hard: f32 = (1.-smoothstep(1.0-aw,1.0+aw,star)) * step(1e-3, .1);
    let ring = 0.;
    var edge: f32 = (1.-smoothstep(.8,1.,max(q.x,q.y)));
    var solo: f32 = 1.;
    var c: vec3f = vec3f(1.9,.012,.15) * ((core * 0.9 + sx + sy) * solo + ring) + (hard + core * core * 2.0) * solo * vec3f(1.0, 1.0, 1.0);
    return vec4f(c * (control.z * edge), 0.0);
}
`

export const programs = {
  fan,
  front,
  score,
  pool,
  gather,
  shroud,
  pillar,
  shale,
  wake,
  ink,
  eruption,
  cross,
  debris,
  forge,
  recall,
  fissure,
  ash,
  meridian,
  sword,
  flare,
}

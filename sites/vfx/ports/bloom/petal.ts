export const petalShader = `
fn bloomPetal(uv: vec4f, prm: vec4f, col: vec4f,
  worldPos: vec3f, worldN: vec3f, eye: vec3f, centre: vec4f, powerTime: vec2f,
  streak: texture_2d<f32>, vein: texture_2d<f32>, tipTex: texture_2d<f32>, rep: sampler, lipSampler: sampler) -> vec4f {
  var x: f32 = uv.x; var u: f32 = saturate(uv.y); var seed: f32 = uv.z; var heat: f32 = uv.w;
  var fill: f32 = prm.x; var gone: f32 = prm.y; var tier: f32 = prm.z; var mode: f32 = prm.w;
  var tip: f32 = saturate(-mode); var lily: f32 = step(.99,mode); var bud: f32 = saturate(mode-1.);
  var flower: f32 = tip+lily; var crystal: f32 = 1.-flower; var t: f32 = powerTime.y;
  var a: f32 = saturate(abs(x)); var px: f32 = max(fwidth(x),.0001);
  var edge: f32 = exp2(-10.*(1.-a)); var root: f32 = exp2(-7.8*u);
  var phase: f32 = t*(3.4+.65*fract(seed*.379))-7.3*u+2.4*seed;
  var warp: f32 = x*(.98-.18*u)+.038*sin(phase)*u+.026*sin(seed+9.*u);
  var fiber: f32 = bloomValue(textureSampleLevel(streak, rep, vec2f(.38*warp+.618*seed,.47*u+seed*.37-t*.035), 0.));
  var stream: f32 = bloomValue(textureSampleLevel(vein, rep, vec2f(1.16*u+.53*seed-.30*t,warp*.32+.5+seed*.7), 0.));
  var lipTex: f32 = sqrt(saturate(textureSampleLevel(tipTex, lipSampler, vec2f(.28*x+seed*.71,min(u*.95,.98)), 0.).r));

  var fine: f32 = 1.-smoothstep(.042,.19,px);
  fiber=mix(.5,fiber,fine); stream=mix(.14,stream,.22+.78*fine);
  var sweep: f32 = .5+.5*sin(phase+stream*1.42+fiber*.28);
  var pearl: f32 = smoothstep(.69,.98,sweep);

  var view: vec3f = normalize(eye - worldPos);
  var n: vec3f = normalize(worldN);
  n *= select(1., -1., dot(n,view) < 0.);
  var face: f32 = saturate(dot(n,view));
  var grazing: f32 = pow(1.-face,2.6);
  var delta: vec3f = centre.xyz-worldPos;
  var dist2: f32 = max(1e-5,dot(delta,delta)); var rr: f32 = max(.001,centre.w*centre.w);
  var lightDir: vec3f = delta*inverseSqrt(dist2);
  var flux: f32 = powerTime.x*rr/(rr+dist2);
  var softFlux: f32 = flux/(1.+.54*flux);
  var incidence: f32 = dot(n,lightDir);
  var lit: f32 = smoothstep(-.45,.63,incidence);
  var transmission: f32 = saturate(.58-.49*incidence)*(.4+.6*edge+.25*(1.-fiber));
  var spec: f32 = saturate(dot(n,normalize(view+vec3f(-.42,.79,-.38))));
  var specular: f32 = pow(spec,18.)*(.24+.47*fiber)+pow(spec,74.)*.40;
  var sheet: f32 = abs(warp-(.33*sin(phase*.54)+.09*(fiber-.5)));
  var sheen: f32 = (1.-smoothstep(.025,.26+px,sheet))*(.34+.66*sweep);


  var rib: f32 = bloomTrace(x,.019*(1.-.65*u),px);
  var branch: f32 = (u-.23*a-.115*a*a+.014*sin(9.*u+seed+2.9*x))*(6.7-2.2*lily)+seed*.76;
  var fork: f32 = 2.*branch+.58*a+.067*sin(19.*u+4.*x+seed);
  var cover: f32 = smoothstep(.02,.19,a)*(1.-smoothstep(.68,.98,a));
  var veins: f32 = bloomTrace(fract(branch)-.5,.024,fwidth(branch))*cover;
  var splits: f32 = bloomTrace(fract(fork)-.5,.016,fwidth(fork))*cover*smoothstep(.19,.61,a);
  var rim: f32 = 1.-smoothstep(.13,1.,(1.-a)/(px*max(.25,2.)*(.64+.29*tip)));
  rim*=1.-.65*smoothstep(.17,.8,px);
  var seam: f32 = bloomTrace(.896-a+.022*sin(13.*u+seed),.007,px);
  var luminous: f32 = stream*(.39+.61*pearl)*fine;
  var pulse: f32 = .56+.44*sweep;
  var nacre: vec3f = mix(vec3f(1., .66, .84)*vec3f(.84,.73,1.16),vec3f(1., .88, .94)*vec3f(1.18,.91,.82),saturate(.21+.52*sweep+.29*tier));
  var ruby: vec3f = vec3f(1., .12, .44)*mix(vec3f(1.,.84,.89),vec3f(1.,.88,.63),lily);
  var wine: vec3f = mix(vec3f(.15, 0., .075),vec3f(.56, .025, .25),.11+.31*lit+.18*fiber)*vec3f(.95,.92,.87);
  var pigment: vec3f = mix(ruby,vec3f(.56, .025, .25),smoothstep(.29,1.,u)*(.55+.26*lily));
  var tierLight: f32 = mix(1.,.79+.52*tier,lily);
  var day: f32 = saturate(.25+.41*lit+.28*softFlux+.57*heat+.14*tip-.12*bud);
  var variation: f32 = .75+.24*fiber+.16*stream+.09*sweep;
  var body: vec3f = mix(wine*.69,pigment*tierLight*variation,day);
  body*=1.-.28*exp2(-130.*(a-.76)*(a-.76));
  body+=ruby*(.21*edge+.27*grazing+.17*sheen+.17*stream+.32*softFlux*transmission);
  body+=mix(ruby,vec3f(2.1, 1.62, 1.3),.34+.28*root)*softFlux*root*(.79+.26*tier);
  body+=mix(ruby,vec3f(2.1, 1.62, 1.3),.27)*heat*(.36+.48*edge);
  body+=nacre*specular*(.18+.22*lit)*(.44+.56*pulse);
  var veinsColor: vec3f = mix(nacre,ruby*1.4,lily*.56);
  var lines: f32 = (rib*.71+veins*.57+splits*.26+seam*.44)*(.38+.62*fine);
  lines*=mix(.29+.23*lit,.97,tip)+.19*crystal;
  var rimGain: f32 = mix(.16+.26*lit+.13*tier,1.24,tip)+crystal*.44;
  var light: vec3f = veinsColor*(lines*(.47+.77*pulse)+luminous*(.31+.29*tip));
  light+=nacre*rim*rimGain*(.51+.62*pulse+.22*heat);
  light+=ruby*(.22*sheen+.12*edge+.16*grazing)*(.36+.64*softFlux);
  light*=1.-.35*bud;

  var g: vec2f = vec2f(x*10.,u*29.)+seed;
  var tag: f32 = bloomGrain(floor(g)); var q: vec2f = fract(g)-.5;
  var spark: f32 = exp2(-dot(q,q)*145.)*smoothstep(.89,1.,tag)*(1.-smoothstep(.34,.94,length(fwidth(g))));
  light+=vec3f(2.1, 1.62, 1.3)*spark*flower*(.54+.46*sin(6.*t+tag*180.));
  var alpha: f32 = mix(.52+.16*fiber+.12*grazing,.82+.09*lit+.05*fiber-.1*bud,lily);
  alpha=mix(alpha,.39+.16*fiber+.17*grazing+.19*edge,tip);
  alpha=saturate(fill*(alpha+.19*root+.1*heat+.14*rim));


  var breakup: f32 = bloomGrain(floor(vec2f(x*6.+seed,u*14.+seed*.78)));
  var order: f32 = .05+.49*(1.-u)+.21*lipTex+.14*fiber+.11*breakup;
  var d: f32 = order-1.13*gone;
  var keep: f32 = smoothstep(-.06,.042,d);
  var burn: f32 = (1.-smoothstep(.0,.087,abs(d)))*smoothstep(.01,.22,gone);
  var rgb: vec3f = body*alpha+light*saturate(1.65*fill)+burn*veinsColor*.63;
  var peak: f32 = max(rgb.r,max(rgb.g,rgb.b));
  rgb/=1.+.39*max(0.,peak-1.21);
  var visibility: f32 = keep*col.a;
  let shoulder = smoothstep(.45,1.00,rgb.r);
  let lift = mix(vec3f(.66,1.51,1.22),vec3f(1.02,1.29,1.04),col.g);
  rgb *= lift + vec3f(.62,.29,.19)*shoulder;
  rgb.g += rgb.r*.016;
  return vec4f(rgb*col.rgb*visibility,alpha*visibility);

}
fn bloomGrain(id: vec2f) -> f32 {
  var h = fract(id.xyx * vec3f(.1031,.1030,.0973));
  h += dot(h, h.yzx + 33.33);
  return fract((h.x+h.y)*h.z);
}
`

// WGSL translations of SC/FX/BlackHoleCore and SC/FX/BlackHoleDisc, with prefab material values.
import { code } from '../../shared/cosmic/common.ts'

export const core = code(`
fn quasarCore(coord:vec2f, axis:vec3f, eye:vec3f, _BH:vec4f, contraction:f32, exposedWater:f32, Streak:texture_2d<f32>, Vein:texture_2d<f32>, smp:sampler) -> vec4f {
  let _BandFreq=26.;
  let _Bands=0.6;
  let _GlowFall=4.;
  let _GlowGain=0.3;
  let _HaloFall=3.6;
  let _HaloGain=1.;
  let _HaloSize=0.42;
  let _Horizon=0.2;
  let _InnerArc=1.3;
  let _InnerSwirl=0.4;
  let _Lopsided=0.35;
  let _RingGain=3.2;
  let _RingWidth=0.013;
  let _Speed=0.35;
  let _Twist=0.55;
  let _VeinGain=0.1;
  let _WarmSide=0.75;
  let _Color=vec3f(2.,2.4,3.);
  let _ColorDark=vec3f(0.12,0.08,0.7);
  let _ColorMid=vec3f(0.75,0.42,2.4);
  let _ColorWarm=vec3f(2.6,0.95,0.7);
  let _InnerColor=vec3f(0.04,0.07,0.2);
  let _InnerRim=vec3f(0.3,0.6,1.5);
  var open:f32= _BH.x;var energy:f32= _BH.y;var t:f32= _BH.w;
  var p:vec2f= coord;
  var r:f32= length(p);
  var R:f32= _Horizon * open * max(1.,_BH.z);
  var aa:f32= max(length(vec2f(dpdx(r),dpdy(r))) * .73, 1e-4);
  var hole:f32= 1. - smoothstep(R - aa, R + aa, r);
  var x:f32= max(r - R, 0.);
  var ang:f32= atan2(p.y, p.x) / 6.2831853;
  var lr:f32= log(max(r, 1e-3));
  var s1:f32= textureSample(Streak,smp,vec2f(ang * 2. + lr * _Twist + t * _Speed, lr * 0.9 - t * _Speed * 0.3)).r;
  var s2:f32= textureSample(Streak,smp,vec2f(ang * 3. - lr * _Twist * 0.5 + t * _Speed * 1.7 + 0.37, lr * 1.7 + t * _Speed * 0.2)).r;
  var streak:f32= s1 * 0.65 + s2 * 0.55;
  var lop:f32= 1. - _Lopsided * (0.5 + 0.5 * cos((ang - 0.08) * 6.2831853));
  var rd:f32= (r - R - _RingWidth*.39) / max(_RingWidth * (.237 + .026 * energy), aa);
  var ring:f32= .75 * exp2(-rd*rd*1.33) + .027 * exp(-x / max(_RingWidth * 1.21, 1e-4));
  var band:f32= saturate(x / max(_HaloSize, 1e-3));
  var halo:f32= pow(1. - band, _HaloFall) * (0.22 + 1.6 * streak * streak) * lop;
  var glow:f32= exp(-x * _GlowFall);
  var hot:f32= ring * _RingGain * (0.7 + 0.3 * lop);
  var bands:f32= 1. + _Bands * (pow(0.5 + 0.5 * sin(log(x + 0.015) * _BandFreq - t * 0.5), 3.) * 1.6 - 0.5);
  var caustic:f32= textureSample(Streak,smp,vec2f(ang * 7. + lr * _Twist * 1.8 + t * _Speed * 1.55, lr * 4. + s2 * .25)).r;
  var mid:f32= halo * _HaloGain * bands * (.25 + .77 * smoothstep(.16,.83,caustic));
  var outer:f32= glow * _GlowGain;
  var sideW:f32= 0.5 + 0.5 * cos((ang - 0.08) * 6.2831853);
  var ramp:vec3f= mix(_ColorWarm, _ColorMid, smoothstep(0.18, 0.62, band));
  ramp = mix(ramp, _ColorDark * 3., smoothstep(0.55, 1., band));
  ramp *= mix(vec3f(1., 1., 1.), mix(vec3f(0.7, 0.95, 1.4), vec3f(1.35, 0.85, 0.7), sideW), _WarmSide);
  var violet:vec3f=mix(vec3f(.75,.3,1.27),vec3f(.31,.066,.72),smoothstep(.04,.65,band));
  var col:vec3f= _Color * hot * vec3f(1.15,.91,1.12) + (ramp*.11+violet*.54)*mid + _ColorDark*outer*.29;
  var lace:f32=exp2(-abs(x-.029-.002*caustic)*245.)*(.075+.32*streak);
  col+=vec3f(.75,.47,1.42)*lace+violet*exp2(-x*33.)*(.135+.21*streak);

  var sky:vec2f=vec2f(dot(p,vec2f(axis.y,-axis.x)),dot(p,axis.xy))/max(.015,R);
  var wing:f32=abs(sky.x);

  var crown:f32=length(sky)-1.194;
  var plane:f32=abs(sky.y)-(.161+.039*wing);
  var merger:f32=saturate(.5+.5*(plane-crown)/.67);
  var bend:f32=mix(plane,crown,merger)-.67*merger*(1.-merger);
  var uvx:f32=atan2(sky.x,abs(sky.y)+.001)*.159155;
  var grain:f32=textureSample(Streak,smp,vec2f(uvx*4.-.48*t,bend*2.7+.029*sin(t*2.4+sky.x*4.))).r;
  var arcGate:f32=axis.z*smoothstep(.042,.21,abs(sky.y))*(1.-smoothstep(1.09,1.92,wing));
  var lower:f32=smoothstep(-.35,.18,sky.y);
  var flare:f32=.45+.55*lower;
  var stepR:f32=clamp(length(vec2f(dpdx(bend),dpdy(bend))),.001,.08);
  var v:f32=(bend+.009*(grain-.5)+.004*cos(8.*sky.x+t*2.6))/(1.+.74*smoothstep(.3,1.16,wing));
  var widths:vec4f=vec4f(.013,.006,.008,.0045);
  var offsets:vec4f=v-vec4f(-.019,-.066,.032,.089);
  var invw:vec4f=inverseSqrt(widths*widths+.29*stepR*stepR);
  var fils:vec4f=exp2(-offsets*offsets*invw*invw)*widths*invw;
  var pin:f32=fract(v*30.+.14*grain+.056*sin(uvx*31.-t*2.31))-.5;
  var feather:f32=exp2(-pin*pin*39.)*(1.-smoothstep(.012,.03,stepR));
  var mist:f32=exp2(-v*v*157.);
  var echo:vec3f=vec3f(1.27,.96,.88)*(fils.x*2.22+fils.y*.94+mist*(.31+.78*feather));
  echo+=vec3f(.94,.61,1.41)*(fils.z+fils.w*.73+exp2(-v*v*45.)*(.14+.26*feather));
  col*=1.-.49*exp2(-abs(bend+.097)*54.)*arcGate;
  col+=echo*flare*(.54+.72*grain)*arcGate*(1.-smoothstep(.2,.82,contraction));
  col *= sqrt(max(energy,0.)) * open * (1. - hole) * (1. - smoothstep(0.72, 1., r));

  var q:f32= saturate(r / max(R, 1e-3));
  var n:vec2f= p / max(r, 1e-4);
  var inner:vec3f= _InnerColor * (0.3 + 1.4 * q * q) * (0.75 + 0.45 * n.y * q);
  inner += _InnerRim * pow(q, 6.) * (0.45 + 0.55 * (1. - sideW));
  var sIn:f32= textureSample(Streak,smp,vec2f(ang * 2. + q * 0.9 - t * _Speed * 0.5, q * 0.6 + t * 0.03)).r;
  inner += mix(_ColorMid, _InnerRim, sIn) * sIn * sIn * q * q * _InnerSwirl;
  var arcMask:f32=pow(saturate(dot(n,vec2f(.507,-.862))),5.5);
  var bow:f32=(q-.866-.034*n.x)/max(.0023+.0041*arcMask,aa*.83/max(R,.001));
  var arc:f32=exp2(-bow*bow)*arcMask;
  var vuv:vec2f= p / max(R, 1e-3) * 0.5;
  var cs:f32= cos(t * 0.25);var sn:f32= sin(t * 0.25);
  vuv = vec2f(vuv.x * cs - vuv.y * sn, vuv.x * sn + vuv.y * cs) * 0.5 + 0.5;
  var vein:f32= textureSample(Vein,smp,vuv).r;
  inner += _ColorMid * vein * _VeinGain * smoothstep(0.2, 1., q);
  var umbra:vec3f=inner*vec3f(.12,.065,.088)*(.12+.46*q*q*q);
  umbra+=vec3f(.032,.016,.076)*pow(q,13.);
  umbra+=_ColorWarm*vec3f(.31,.53,1.06)*arc*_InnerArc;
  col += umbra * hole * .09 * saturate(energy) * saturate(open * 2.);
  let wet=mix(mix(.24,1.,exposedWater),1.,smoothstep(-.1,.01,eye.y));
  return vec4f(col * vec3f(1.42,1.34,1.27)*wet, hole * saturate(open * 4.));
}
`)

export const disc = code(`
fn quasarDisc(coord:vec2f, world:vec3f, eye:vec3f, _BH:vec4f, _BHSphere:vec4f, exposedWater:f32, gain:f32, Streak:texture_2d<f32>, Dot:texture_2d<f32>, smp:sampler) -> vec4f {
  let _ArmSharp=2.2;
  let _ArmTwist=0.55;
  let _Arms=0.75;
  let _Doppler=0.8;
  let _DopplerAngle=0.25;
  let _DotGain=1.2;
  let _EdgeGain=4.5;
  let _Falloff=2.4;
  let _Gain=0.7;
  let _Inner=0.135;
  let _RingFreq=46.;
  let _RingGain=1.5;
  let _SaucerGain=3.6;
  let _SaucerR=0.3;
  let _Speed=0.5;
  let _Twist=0.9;
  let _Color=vec3f(2.2,2.,2.8);
  let _ColorCool=vec3f(0.25,0.7,1.6);
  let _ColorDark=vec3f(0.1,0.07,0.75);
  let _ColorMid=vec3f(0.6,0.32,1.7);
  let _ColorWarm=vec3f(2.4,0.85,0.65);
  let _Tiling=vec3f(2.,1.1,0.);
  var open:f32= _BH.x;var energy:f32= _BH.y;var t:f32= _BH.w;
  var r:f32= length(coord);
  var radius:f32=max(.003,min(1.08,open));
  var inner:f32= _Inner*1.245*radius;
  var ang:f32= atan2(coord.y, coord.x) / 6.2831853;
  var lr:f32= log(max(r/radius, 1e-3));

  var reach:f32= min(.994,radius*.795);
  var span:f32= saturate((reach - r) / max(reach - inner, 1e-3));
  var body:f32= pow(span, _Falloff) * smoothstep(inner * 0.92, inner * 1.2, r);
  var u:f32= ang * _Tiling.x + lr * _Twist - t * _Speed;
  var s1:f32= textureSample(Streak,smp,vec2f(u, lr * _Tiling.y)).r;
  var s2:f32= textureSample(Streak,smp,vec2f(ang * (_Tiling.x + 1.) + lr * _Twist * 1.4 - t * _Speed * 1.8 + 0.31, lr * _Tiling.y * 1.9 + 0.5)).r;
  var shear:f32= ang * 5. + lr * (_Twist * 2.2) - t * _Speed * 1.73 + span*.62*sin(t*2.63);
  var filament:f32= textureSample(Streak,smp,vec2f(shear + s2*.13, lr * _Tiling.y * 3.7 + s1*.31)).r;
  var stream:f32= smoothstep(.22,.81,filament*.69+s2*.31);
  var streak:f32= (0.15 + 1.25 * s1 * (0.45 + s2)) * (.63 + .86 * stream);

  var armPhase:f32= ang * 2. + lr * _ArmTwist - t * _Speed * 0.6;
  var arm:f32= pow(0.5 + 0.5 * cos(armPhase * 6.2831853), _ArmSharp);
  var arms:f32= mix(1., arm * 1.7, _Arms * smoothstep(inner * 1.6, inner * 4., r));
  var dots:f32= textureSample(Dot,smp,vec2f(u * 2., lr * 3.1)).r;
  dots = smoothstep(0.55, 0.95, dots) * _DotGain * sqrt(span) * (0.35 + arm);
  var I:f32= (body * streak * arms + dots * smoothstep(inner, inner * 2., r)) * _Gain * energy;
  var heat:f32= pow(span, 3.);
  var dop:f32= cos((ang - _DopplerAngle) * 6.2831853);
  var tint:vec3f= mix(vec3f(1., 1., 1.), mix(vec3f(1.4, 0.8, 0.65), vec3f(0.7, 0.95, 1.45), 0.5 + 0.5 * dop), _Doppler);
  var dopI:f32= 1. + 0.35 * _Doppler * dop;
  var grade:vec3f= mix(_ColorDark, _ColorMid, saturate(span * 2.2));
  grade = mix(grade, _ColorWarm, smoothstep(0.35, 0.75, span));
  var col:vec3f= mix(grade, _Color, heat) * tint * I * dopI;

  var rr:f32=r/radius;var seed:f32=ang*6.2831853;
  var px:f32=clamp(length(vec2f(dpdx(rr),dpdy(rr))),.0003,.16);
  var phase:f32=seed*3.-t*1.94+lr*8.3;
  var wave:f32=sin(phase)+.46*sin(seed*7.+lr*11.-t*3.17);
  var rip:f32=rr+.0027*wave+.002*(s1-.5);
  var veil:f32=.23+.48*s1+.22*s2+.31*stream;
  var sr:f32=_SaucerR*1.93;
  var belt:f32=Yarn(rip-.293,.065,px);
  var peach:f32=Yarn(rip-.361,.043,px);
  var selvedge:f32=Yarn(rip-.454,.061,px);
  var comb:f32=fract(rip*33.+.065*wave+.164*s1)-.5;
  var silk:f32=Yarn(comb/33.,.0031,px);
  var satin:f32=Yarn((fract(rip*53.1+.18*s2-.09*sin(phase))-.5)/53.1,.0015,px);
  var breakUp:f32=.60+.25*cos(phase+rr*69.)+.22*stream;
  var warp:f32=sin(seed*2.-t*1.31+rr*24.)*.0045;
  var hot:f32=Yarn(rip-.252,.0052,px)+.49*Yarn(rip-.279+warp,.0029,px);
  var cool:f32=Yarn(rip-.314-warp,.0029,px)+.72*Yarn(rip-.332,.0041,px);
  var pearl:vec3f=vec3f(1.45,1.12,1.02);var lilac:vec3f=vec3f(.74,.47,1.24);
  var colour:vec3f=mix(pearl,lilac,smoothstep(.277,.43,rip));
  var field:f32=(.151*belt+.052*peach+.034*selvedge)*(.41+.84*veil);
  var drift:f32=.5+.5*sin(seed*4.-t*2.56+lr*21.+filament*4.);
  var fil:f32=(.79*belt+.29*peach+.19*selvedge)*(silk*.75+satin*(.46+drift))*breakUp;
  var spun:vec3f=colour*((field+fil)*_SaucerGain)+_EdgeGain*(pearl*hot*.83+lilac*cool*.49)*(.48+.48*veil);
  var radial:f32=rip+smoothstep(.33,.64,rip)*(.0053*wave+.0067*(s2-.5));
  var shell:f32=.5+.5*cos(seed*2.-t*.85+radial*41.+s1*5.);
  var wisp:f32=.18+.65*shell*shell+.47*drift;
  var edge:f32=Yarn(radial-sr*.953,.00179,px)+.77*Yarn(radial-.476+warp,.00195,px)+.49*Yarn(rip-.408,.00193,px);
  var fade:f32=1.-smoothstep(.55,.768,rr);

  var winding:f32=(radial-.4)*(1.68-radial)*_RingFreq;
  var hf:f32=Yarn((fract(winding+.17*wave+.26*filament)-.5)/max(10.,(2.08-2.*radial)*_RingFreq),.00136,px);
  var twin:f32=Yarn((fract(radial*68.+.51*s1+.14*cos(phase))-.5)/68.,.00097,px);
  var fringe:f32=Yarn(radial-.624+warp,.00194,px)+.58*Yarn(radial-.692,.00117,px);
  var dust:f32=smoothstep(.357,.54,rr)*fade*(.036+(.47*hf+.38*twin+.88*fringe)*wisp);
  var mote:f32=pow(saturate(dots*.81),2.)*smoothstep(.36,.45,rr)*fade;
  spun+=vec3f(1.15,.95,1.62)*mote*(.37+drift);
  var outer:vec3f=mix(lilac,_ColorCool,smoothstep(.56,.9,rip)*.51);
  spun+=outer*(dust+.74*wisp*edge)*_RingGain*(.18+.87*veil)*(.72+.35*cos(phase+rr*23.));
  col=col*.19+spun*mix(vec3f(1.,1.,1.),tint,.23)*(.95+.09*dop)*sqrt(energy);

  var ro:vec3f= eye;var to:vec3f= world - ro;
  var dist:f32= length(to);
  var rd:vec3f= to / max(dist, 1e-4);
  var oc:vec3f= _BHSphere.xyz - ro;
  var along:f32= dot(oc, rd);
  var miss:f32= sqrt(max(dot(oc, oc) - along * along, 0.));
  var behind:f32= step(along, dist);
  col *= mix(1., smoothstep(_BHSphere.w * 0.97, _BHSphere.w * 1.08, miss), behind);

  var inFront:f32=(1.-behind)*(1.-smoothstep(.77,1.23,miss/max(_BHSphere.w,.0001)));
  col*=1.-inFront*smoothstep(.265,.395,rr)*.972;
  var peak:f32= max(col.x,max(col.y,col.z));
  col *= (.79 + .19 * stream)/(1. + .148 * peak);
  var gate:f32=smoothstep(.24,2.7,dist)*(1.-smoothstep(.693,.806,rr));
  let wet=mix(mix(.42,1.,exposedWater),1.,smoothstep(-.1,.01,eye.y));
  return vec4f(col * gate * saturate(open * 3.) * vec3f(1.48,1.40,1.28)*wet*gain, 1.);
}
fn Yarn(offset:f32,width:f32,px:f32)->f32{
  var w2:f32=width*width+.26*px*px;
  return exp2(-offset*offset/w2)*width*inverseSqrt(w2);
}
`)

// SC/FX/StarfallCrust and SC/FX/StarfallMantle. Texture UVs retain the original atlas layout.
import { code } from '../../shared/cosmic/common.ts'

export const crust = code(`
fn bolideCrust(rgb:vec3f,n:vec3f,N:vec3f,v:vec3f,local:vec3f,localView:vec3f,axis:vec3f,time:vec4f,gain:f32)->vec3f{
  let z=local.z/1.62; let forward=saturate(-dot(N,axis));
  var rim:f32=pow(1.-saturate(dot(n,v)),3.4);
  var pulse:f32=1.+.082*sin(time.x*29.+time.y*5.);

  var heat:f32=saturate(.5-.5*z);
  var falloff:f32=heat*heat*(3.-2.*heat);
  var pressure:f32=smoothstep(.60,1.055,-z+.095*(forward-.46));
  var shoulder:f32=falloff*falloff;
  var reliefLight:f32=saturate(dot(N,normalize(vec3f(.46,.74,.51))));
  var stone:vec3f=rgb*(.52+.68*forward+.91*reliefLight+.36*rim)*(1.08+.81*falloff);
  var radiance:vec3f=rgb*rgb*vec3f(6.46,7.05,7.55)*(1.04+1.16*falloff)*pulse;
  var spill:vec3f=mix(vec3f(.004,.009,.019),vec3f(.106,.304,.57),shoulder*heat);
  stone+=spill*(.42+.62*forward+.31*reliefLight+.51*rim);
  var bounce:f32=saturate(dot(N,axis))*smoothstep(-.29,.84,z);
  stone+=vec3f(.044,.106,.18)*bounce*(.34+.66*reliefLight);
  var shellN:vec3f=normalize(vec3f(local.x,local.y,local.z*.425));
  var grazing:f32=pow(saturate(1.-abs(dot(shellN,localView))),2.25);
  var glancing:vec3f=vec3f(.093,.38,.83)*rim*(.59+1.51*falloff+.39*saturate(z));
  glancing+=vec3f(.19,.59,1.19)*grazing*(.58+.57*falloff)*(.73+.35*reliefLight);
  var sear:vec3f=vec3f(.074,.41,.95)*pressure*(.46+.68*forward)+vec3f(2.57,3.26,3.88)*pow(pressure,4.1)*(.57+.67*forward);
  return (stone+radiance*gain+glancing*gain+sear*pulse*gain)*vec3f(1.48,1.11,1.);
}
`)

export const wind = code(`
fn bolideWind(q:vec4f,n:vec3f,v:vec3f,fade:f32,_FallTime:vec4f,gain:f32,jet:texture_2d<f32>,smp:sampler)->vec4f{
    var z:f32=q.y;var t:f32=_FallTime.x;var seed:f32=_FallTime.y;
    var a:f32=q.x+.067*seed;
    var swell:vec4f=scroll(jet,smp,vec2f(z*.034-t*1.69+seed,a));
    var ribbon:vec4f=scroll(jet,smp,vec2f(z*.047-t*3.13+seed*.86,a+.021*swell.b));
    var sparks:vec4f=scroll(jet,smp,vec2f(z*.065-t*3.81+seed*3.4,2.*a+.012*ribbon.r));
    var flow:f32=.52*ribbon.g+.30*swell.r+.18*sparks.b;
    var hot:f32=smoothstep(.17,.91,flow);
    var threads:f32=smoothstep(.67,.97,ribbon.a)*(.34+.66*sparks.g);
    var facing:f32=abs(dot(normalize(n),v));
    var rim:f32=pow(saturate(1.-facing),2.35);
    var ice:vec3f=vec3f(.073,.51,1.48);var white:vec3f=vec3f(.94,1.32,1.77);
    var col:vec3f;
    if(q.z>2.5){

        var dist:f32=z+1.91;
        var travel:f32=dist+.79*(1.-exp2(-3.4*dist));
        var slip:vec4f=scroll(jet,smp,vec2f(.049*travel-1.46*t+seed,2.*a+.018*swell.r));
        var wind:vec4f=scroll(jet,smp,vec2f(.106*travel-2.7*t+seed*2.16,4.*a+.031*slip.r));
        var streaks:f32=smoothstep(.44,.85,.54*slip.g+.34*wind.r+.12*ribbon.a);
        var dissolve:f32=1.-smoothstep(.26,4.82,z+2.91*(.52-slip.b)+1.6*(.5-wind.r));
        var edge:f32=pow(saturate(1.-facing),2.38)*smoothstep(.005,.17,facing);
        var crest:f32=exp2(-14.*abs(fract(.46*travel-2.56*t+.18*slip.r+seed)-.5));
        var opening:f32=smoothstep(.02,.24,dist);
        var arcLight:f32=(.17+.36*hot+.53*streaks)*(.54+.46*exp2(-1.26*dist));
        var skirt:vec3f=vec3f(.18,.68,1.59)*edge*arcLight;
        var striae:vec3f=vec3f(.38,.84,1.52)*(streaks*streaks+.14*threads)*(.032+.54*edge);
        var crestLight:vec3f=vec3f(.27,.66,1.25)*crest*(.021+.32*edge)*(.29+.71*hot);
        col=(skirt+striae+crestLight)*dissolve*opening*smoothstep(.035,.17,t);
    }else if(q.z<.5){
        var nose:f32=1.-smoothstep(-1.54,-.44,z);
        var sheath:f32=1.-smoothstep(.18,3.28,z+1.26*(.54-swell.r));
        var seam:f32=(.16+.84*hot)*rim*smoothstep(.0,.11,facing);
        var wave:f32=exp2(-11.*abs(z-1.29+.51*ribbon.b));
        var plasmaLip:f32=(1.-smoothstep(-1.66,-1.39,z))*(.36+.43*swell.b);
        col=sheath*(ice*(seam*(.075+.67*nose)+.054*threads+.035*wave)+white*(.054*seam+.36*seam*nose));
        col+=vec3f(1.16,2.19,3.07)*plasmaLip*(.19+1.03*rim);
        var wrap:f32=smoothstep(-1.64,-1.01,z)*(1.-smoothstep(.6,3.21,z+1.39*(.5-swell.b)));
        var stream:f32=smoothstep(.32,.81,.55*ribbon.g+.45*swell.r);
        col+=wrap*rim*vec3f(.37,.85,1.61)*(.22+.86*stream+.61*threads);
    }else if(q.z<1.5){
        var lengthGate:f32=1.-smoothstep(3.35,10.8,z+3.8*(.52-swell.b)+1.32*(.5-ribbon.r));
        var feed:f32=smoothstep(.35,1.16,z)*lengthGate*exp2(-.245*max(0.,z-1.48));
        var river:f32=smoothstep(.28,.8,.60*swell.b+.40*ribbon.r);
        var plasma:f32=.086+.73*hot*hot+1.17*river*river+.68*threads;
        var racing:f32=smoothstep(.38,.82,ribbon.r*.48+.52*swell.g);
        col=feed*(ice*(.098+.21*hot)+white*plasma)*(.11+.78*facing)*(.19+.98*racing);
        col+=feed*pow(facing,6.)*vec3f(.74,1.12,1.69)*(.25+1.63*hot*hot);
        var rush:f32=fract(1.84*t-.032*z+seed);
        var streak:f32=exp2(-12.*abs(rush-.5));
        col=col*(.72+.49*streak)+feed*vec3f(.42,.72,1.16)*(.18+.46*streak);
        col*=smoothstep(.056,.59+.29*swell.r,facing)*(1.-.31*rim);
        col*=mix(vec3f(.96,1.02,1.07),vec3f(.32,.61,1.02),smoothstep(1.6,6.,z));
    }else{
        var envelope:f32=smoothstep(-.56,1.18,z)*(1.-smoothstep(2.15,9.6,z+4.9*(.5-swell.g)));
        var tear:f32=smoothstep(.27+.34*q.w,.82,flow);
        col=envelope*(ice*(.085*tear+.39*threads)+white*(.24*tear*hot+.032*sparks.a))*(1.-.76*rim)*smoothstep(.21,.61,swell.b);
        col+=vec3f(.24,.49,.86)*envelope*(.028+.83*tear)*smoothstep(.06,.73,facing);
        col*=.48+.71*smoothstep(.27,.71,ribbon.g);
        var ember:f32=smoothstep(.94,.995,sparks.g)*smoothstep(.73,.96,ribbon.b);
        col+=envelope*ember*vec3f(.96,.39,.11);
    }
    var touch:f32=_FallTime.w;
    var gate:f32=select(smoothstep(-1.1,.8,z+.66-17.*touch)*exp(-5.*touch),1.,touch<0.);
  return vec4f(col*gate*_FallTime.z*fade*vec3f(1.4,1.08,.98)*gain,0.);
}
fn scroll(jet:texture_2d<f32>,smp:sampler,p:vec2f)->vec4f{return textureSampleBias(jet,smp,p,.36);}
`)

import type * as T from 'three/webgpu'
import { wgslFn } from 'three/tsl'

// Integrate coverage over a pixel so subpixel forks remain visible.
export const discharge = wgslFn<T.Node[]>(`
fn arc(q:vec2f, energy:vec3f, clock:f32, gain:f32, tint:vec3f) -> vec3f {
  let x = q.x;
  let y = q.y;
  let r = abs(y);
  let aa = clamp(.51*fwidth(y),.012,.65);
  let fringe = (1.-r)*(1.-r);
  let pulse = floor(clock*21.);
  let variation = arcTooth(x*3.21+pulse*3.7);
  let heat = .76+variation*.38;
  let core = vec3f(3.162,3.456,4.);
  let ice = vec3f(.1722,.6555,2.214);
  let edge = vec3f(.112,.1392,.869);
  var rgb = vec3f(0.);
  if (energy.y<.5) {
    let main = arcWire(y,.14*heat,max(.04,aa));
    let halo = exp2(-r*r*43.)*heat;
    let spread = exp2(-r*r*5.5)*fringe;
    rgb = core*(main*energy.x*.91) + (ice*(.58*halo+.42*spread)+edge*spread*.48)*gain;
  } else if (energy.y<1.5) {
    let fiber = arcTooth(x*8.9+pulse);
    let main = arcWire(y,.14*(.45+.16*variation+.085*fiber),max(.0276,aa));
    let sheath = exp2(-r*r*77.)*(.83+.28*fiber);
    let scatter = exp2(-r*r*7.2)*(1.-r);
    rgb = core*(main*energy.x) + (ice*(.83*sheath+.22*scatter)+edge*.78*scatter)*gain;
  } else {
    let n = arcTooth(x*.9+7.2*y);
    let threads = arcTooth((x+clock*60.)*.44+y*9.);
    let main = arcWire(y,.26*(1.+.22*(2.*n-1.)),max(.032,aa));
    let fog = exp2(-r*r*(4.1+1.6*n))*fringe;
    let body = exp2(-r*r*18.)*(1.-r);
    rgb = core*(main*energy.x*mix(1.,threads,.6)) + (ice*.48*body+edge*.87*fog)*((.76+.32*threads)*gain);
  }
  return rgb*energy.z*tint;
}
fn arcTooth(x:f32) -> f32 {
  let k = floor(x);
  return mix(fract(sin(k*127.1)*43758.545),fract(sin((k+1.)*127.1)*43758.545),fract(x));
}
fn arcWire(y:f32,radius:f32,pixel:f32) -> f32 {
  return saturate((min(y+pixel,radius)-max(y-pixel,-radius))/(2.*pixel));
}`)

export const glyph = wgslFn<T.Node[]>(`
fn targetMark(p:vec2f, t:f32, focus:f32, alpha:f32, tint:vec3f) -> vec3f {
  let r = length(p);
  let a = atan2(p.y,p.x)*.15915494+.5;
  let q = abs(p);
  let aa = clamp(.5*fwidth(r),.001,.08);
  let seg = fract(a*3.+t*.07);
  let outer = markLine(r-.93,.013,aa)*step(seg,.80)+markLine(r-.93,.035,aa)*step(abs(seg-.80),.012);
  let saw = abs(fract(a*28.-t*.15)*2.-1.);
  let teeth = markLine(r-.8-.055*saw,.01,aa)*step(fract(a*4.-t*.05),.78);
  let inner = markLine(r-.5,.008,aa)*step(fract(a*20.-t*.35),.55);
  let diamond = markLine(q.x+q.y-.13,.011,aa);
  let crosshair = markLine(min(q.x,q.y),.007,aa)*step(.20,r)*step(r,.40);
  let chevron = markLine(max(q.x,q.y)-.64+min(q.x,q.y),.01,aa)*step(min(q.x,q.y),.07)*step(.55,max(q.x,q.y));
  let spin = pow(saturate(sin((a*3.-t*.9)*6.283185)*.5+.5),14.);
  let strokes = saturate(outer*(1.+spin)+teeth*.85+inner*.7+diamond+crosshair*.8+chevron*.9);
  let fill = .11*(1.-smoothstep(.96,1.,r))*(.35+.65*r*r);
  let line = strokes*(.85+.15*sin(t*5.));
  return (vec3f(.35,.8,2.4)*(line+fill)*(1.+1.8*focus)+vec3f(2.2,2.6,3.2)*(line*focus*.8+spin*outer))*alpha*tint;
}
fn markLine(d:f32, r:f32, a:f32) -> f32 {
  return 1.-smoothstep(max(0.,r-a),r+a,abs(d));
}`)

export const scar = wgslFn<T.Node[]>(`
fn groundMark(q:vec2f, seed:vec2f, age:f32, clock:f32, tint:vec3f) -> vec4f {
  let heat = saturate(1.-age/5.6);
  let white = saturate(1.-age/.25);
  let flicker = fract(sin(dot(floor(vec2f(q.x*61.,seed.y*23.+clock*8.)),vec2f(31.15,157.18)))*13453.73);
  let along = q.x;
  let edge = abs(q.y);
  let head = step(along,age/.12+.02);
  let heart = (1.-smoothstep(.08,.42,edge))*head;
  let fire = vec3f(2.6,.62,.08);
  var glow = fire*heart*heat*saturate((heat-along*.6)*3.)*(.30+1.2*smoothstep(.4,.8,flicker));
  let pulse = 1.-smoothstep(.024,.115,abs(fract(along*.69-age*1.41+seed.y*.08)-.5));
  glow += vec3f(.30,.90,2.6)*pulse*heat*heart*smoothstep(.16,.88,along)*.74;
  glow += vec3f(3.,3.3,3.8)*heart*white*(1.-along*.5);
  var alpha = head*(1.-smoothstep(.32,.9,edge))*.8;
  if (seed.x>.5) {
    let d = q*2.-1.;
    let r = length(d)+sin(d.x*29.+sin(d.y*37.))*.04;
    let s = 1.-smoothstep(0.,.42,r);
    glow = s*(fire*heat*heat*(.72+.28*sin(clock*17.))+vec3f(3.,3.3,3.8)*white);
    alpha = .95*(1.-smoothstep(.34,.52,r));
  }
  return vec4f(glow*tint+vec3f(.008,.008,.012)*alpha,alpha);
}`)

export const silk = wgslFn<T.Node[]>(`
fn silkCut(q:vec2f, e:vec3f, p:vec3f, tint:vec3f) -> vec3f {
  let u=q.x;
  let y=q.y;
  let w=max(.006,min(.18,.6*fwidth(y)));
  let k=e.z;
  let flutter=.033*sin(19.*u+2.*k)+.019*cos(44.*u-5.*k);
  let ridge=y-.33+flutter;
  let rim=1.-smoothstep(.016,.042+w,abs(ridge));
  let shell=exp2(-13.*ridge*ridge);
  let wake=pow(max(0.,1.-abs(y+.07)),1.36);
  let strands=.38+.62*pow(.5+.5*sin(17.*y-12.*u+2.4*k+flutter*19.),3.);
  let streak=1.-smoothstep(.001,.017+w,abs(y+.17+.46*cos(6.*u-1.2*k)));
  let threads=pow(.5+.5*sin(y*77.+31.*u+6.*cos(9.*u)+k*7.),12.);
  let cyan=vec3f(.063,.58,1.6);
  let violet=vec3f(.27,.044,1.2);
  let white=vec3f(1.7,2.62,3.1);
  var color=white*(rim*.94+streak*.34)+cyan*(shell*.76+streak*.53)
    +mix(violet,cyan,u)*(strands+threads*.25)*wake*.95+violet*exp2(-7.*(y+.5)*(y+.5))*.2;
  if(e.y>.5) {
    let line=1.-smoothstep(.013,.11+w,abs(y));
    color=(white*(line*.61)+mix(violet,cyan,u)*exp2(-y*y*5.)*.88);
  }
  if(e.y>1.5) {
    color=(white*rim*.83+mix(violet,cyan,u)*(.48*shell+.54*wake*strands))*(.32+u);
  }
  if(e.y>2.5) {
    color=(vec3f(1.8,1.2,2.7)*exp2(-17.*y*y)+vec3f(.54,.23,1.8)*exp2(-3.*y*y));
  }
  let taper=pow(max(0.,sin(clamp(u,0.,1.)*3.141593)),.5);
  return color*(e.x*taper*smoothstep(0.,.095,p.y))*tint;
}`)

export { streakProfile, rippleProfile } from './profiles.ts'

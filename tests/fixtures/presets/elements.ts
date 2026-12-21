import { quad } from './quad.ts'

// Hermite interpolation of hashed lattice values. The same lattice drives
// the curling flame, reflections in the ice, and the moving water filaments.
const lattice = `
fn cell(p: vec2f) -> f32 {
  var h = fract(p.xyx * vec3f(0.1031, 0.1030, 0.0973));
  h += dot(h, h.yzx + 33.33);
  return fract((h.x + h.y) * h.z);
}
fn field(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f*f*(3.0 - 2.0*f);
  let lower = mix(cell(i), cell(i+vec2f(1,0)), u.x);
  let upper = mix(cell(i+vec2f(0,1)), cell(i+vec2f(1,1)), u.x);
  return mix(lower, upper, u.y) * 2.0 - 1.0;
}
// Stagger columns so small details drift without falling into rows.
fn mote(p: vec2f) -> vec3f {
  let q = p + vec2f(0.0,cell(vec2f(floor(p.x),2.71)));
  let tile = floor(q);
  let jitter = vec2f(cell(tile+8.0),cell(tile+37.0));
  return vec3f(fract(q) - 0.22 - 0.56*jitter,cell(tile+17.0));
}
fn border(p: vec2f) -> f32 {
  return 1.0 - smoothstep(0.83, 0.985, max(abs(p.x),abs(p.y)));
}
`

export const elements = [
  quad({
    id: 'burning',
    tags: ['fire', 'sustained', 'embers', 'wind', 'flame', 'continuous'],
    duration: 4,
    params: { rate: 1, wind: 0.13, heat: 1 },
    shader: `fn paint(uv: vec2f, time: f32, seed: f32, controls: vec4f) -> vec4f {
  let p = uv*2.0 - 1.0;
  let t = time*controls.x + seed*11.0;
  let h = (uv.y - 0.14)*1.34;
  let y = max(h, 0.0);
  let wind = controls.y*y*(0.36+y);
  let x = p.x - wind;
  let drift = vec2f(x*3.1 + 17.0*seed, h*4.7 - t*2.65);
  // Advect thin filaments through a slower, wider moving field.
  let roll = vec2f(field(drift), field(drift.yx + 4.31));
  let q = vec2f(x, h) + roll*vec2f(0.075 + y*0.19, 0.054);
  let flow = q*vec2f(7.8,4.7) - vec2f(0,t*3.9);
  let plume = field(flow);
  let filament = field(flow*2.28 + 0.73*roll + plume);
  let fuel = 0.85 - y*(1.0+0.12*y) - 1.48*abs(q.x) + 0.24*plume + 0.112*filament;
  let base = smoothstep(-0.07,0.055,h-0.46*x*x + 0.024*roll.y);
  let aa = 0.02 + 1.25*fwidth(p.x);
  let body = smoothstep(-aa,aa,fuel)*base;
  let gold = smoothstep(0.13,0.29,fuel);
  let white = smoothstep(0.35,0.59,fuel)*controls.z;
  var color = (vec3f(1.58,0.108,0.005) + gold*vec3f(0.97,0.59,0.016)
             + vec3f(1.65,1.57,0.47)*white)*body;
  let hearth = length(vec2f(x*1.6, (h-0.06)*4.5));
  color += vec3f(2.1,0.43,0.03)*exp(-hearth*hearth*2.9);
  color += vec3f(0.49,0.063,0.007)*exp(-abs(fuel)*6.0)*base*(1.0-smoothstep(0.66,1.01,y));
  // Ash rises on slower paths and cools as it climbs.
  let emberUV = vec2f((x+0.085*sin(6.0*h-3.6*t))*9.0, h*5.0-t*2.42);
  let ash = mote(emberUV);
  let delta = ash.xy*vec2f(1.42,0.88);
  let ember = exp(-dot(delta,delta)*86.0)*smoothstep(0.49,0.96,ash.z);
  color += vec3f(3.7,1.15,0.13)*ember*smoothstep(0.0,0.24,h)*(1.0-0.58*y);
  let falloff = 1.0-smoothstep(0.76,1.02,length(vec2f(p.x,p.y*0.9)));
  return vec4f(color,body*0.91)*border(p)*falloff;
}
${lattice}`,
  }),
  quad({
    id: 'frostCrown',
    tags: ['ice', 'crystal', 'frost', 'shards'],
    duration: 4,
    params: { spread: 1, glint: 1, rate: 1 },
    shader: `fn paint(uv: vec2f, time: f32, seed: f32, controls: vec4f) -> vec4f {
  let p = uv*2.0 - 1.0;
  let t = time*controls.z + seed*8.0;
  let aa = max(0.002, fwidth(p.x)*0.76);
  let light = field(p*4.6 + vec2f(t*0.23,-t));
  let dust = p*vec2f(5.0,4.0) + vec2f(0.18*sin(3.0*p.y+t), t*0.58);
  let ice = mote(dust);
  let d = abs(ice.xy);
  let flake = pow(ice.z,3.0)*exp(-18.0*(d.x + d.y));
  let glow = exp(-5.5*dot(p,p));
  var color = vec3f(0.03,0.19,0.55)*glow + vec3f(2.1,3.1,3.4)*flake*(1.0-smoothstep(0.81,1.1,length(p)));
  var alpha = 0.0;
  // Draw the outer pair first, ending with the tall front crystal.
  for (var i = 0; i < 7; i++) {
    let k = f32(3 - i/2) * select(1.0,-1.0,i%2==0);
    let phase = cell(vec2f(k,seed*11.0));
    let angle = k*0.31*controls.x + 0.108*(phase-0.5);
    let axis = vec2f(sin(angle),cos(angle));
    let q = p - vec2f(0.052*k,-0.64);
    let u = dot(q,vec2f(axis.y,-axis.x));
    let v = dot(q,axis);
    let height = (1.43 - 0.215*abs(k))*(0.89+0.16*phase+0.031*sin(t*2.3+9.0*phase));
    let halfWidth = 0.17 - 0.023*abs(k);
    let x = u/halfWidth;
    let y = v/height;
    let side = min(1.0-abs(x-0.06*y), (1.0-y)*3.2-abs(x));
    let dist = min(side*halfWidth, (y+0.13-0.12*abs(x))*height);
    let mask = smoothstep(-aa,aa,dist);
    let facet = smoothstep(-aa,aa,u+halfWidth*(0.15-0.31*y));
    let cut = smoothstep(-aa,aa,v-height*(0.63+abs(x)*0.065));
    let shine = exp(-abs(y+0.06*x-fract(t*0.43+phase*0.37)*1.4+0.24)*32.0);
    var tint = mix(vec3f(0.031,0.095,0.42),vec3f(0.034,0.56,1.08),facet);
    tint += cut*mix(vec3f(0.33,1.1,1.48),vec3f(0.23,0.31,0.35),facet);
    tint *= 0.7+0.31*sin(11.0*y-8.0*x+light+t+phase)+0.24*light;
    let edge = exp(-max(dist,0.0)*98.0) + 0.32*exp(-abs(x+0.15-0.31*y)*33.0);
    tint += vec3f(0.67,1.58,1.82)*(edge + shine*controls.y);
    color = mix(color, tint + color*0.12,mask);
    alpha = max(alpha,mask*0.91);
  }
  let ridge = length((p+vec2f(0.0,0.655))*vec2f(1.32,7.8));
  color += vec3f(0.1,0.79,1.87)*exp(-ridge*ridge*2.6);
  return vec4f(color,alpha)*border(p);
}
${lattice}`,
  }),
  quad({
    id: 'stormTether',
    tags: ['lightning', 'arc', 'electric', 'link', 'beam', 'continuous', 'electricity'],
    duration: 3,
    params: { rate: 1, arcHeight: 0.23, power: 1 },
    shader: `fn paint(uv: vec2f, time: f32, seed: f32, controls: vec4f) -> vec4f {
  let p = uv*2.0 - 1.0;
  let t = time*controls.x + seed*19.6;
  let aa = max(fwidth(p.x),0.002);
  let u = clamp((p.x+0.73)/1.46,0.0,1.0);
  let arc = sin(3.14159*u);
  let phase = t*7.0;
  let j = floor(phase);
  // Interpolate between two fractal discharge paths. Both ends stay fixed.
  let k = smoothstep(0.59,0.985,fract(phase));
  let center = arc*(controls.y*0.38 + mix(fork(u,j),fork(u,j+1.0),k)*controls.y);
  let mask = 1.0-smoothstep(0.72,0.735,abs(p.x));
  let hit = exp(-fract(t*2.52)*6.0);
  let power = (0.8 + 1.1*hit + 0.2*cell(vec2f(j,7.0)))*controls.z;
  let d = abs(p.y-center);
  let slope = min(2.2,fwidth(center)/aa);
  let bolt = exp(-d/(0.004+0.38*aa+0.003*slope))*power;
  let halo = length(vec2f(p.x*1.33, 2.35*(p.y-arc*controls.y*0.38)));
  let mist = exp(-halo*halo*2.1);
  var color = vec3f(0.104,0.022,0.37)*mist + vec3f(0.12,0.021,0.41)*exp(-d*23.0);
  color += vec3f(0.34,0.66,1.78)*exp(-d*64.0);
  color += vec3f(2.69,3.4,4.81)*bolt;
  for(var i=0; i<4; i++){
    let id = f32(i);
    let start = 0.085 + 0.18*id;
    let f = clamp((u-start)/0.30,0.0,1.0);
    let direction = select(1.0,-1.0,i%2==0);
    let split = f*(1.0-f)*4.0;
    let branch = center + direction*split*(0.14+0.18*cell(vec2f(id,j))
      +0.065*field(vec2f(13.0*f,t*3.0+id)));
    let amp = exp(-abs(p.y-branch)/(0.002+aa*0.42))*split*power;
    color += vec3f(0.71,0.45,2.35)*amp;
  }
  color = mix(vec3f(0.104,0.022,0.37)*mist,color,mask);
  let q = vec2f(abs(p.x)-0.73,p.y);
  let r = length(q);
  let angle = atan2(q.y,q.x+0.00001);
  let ring = abs(r-0.115-0.018*sin(t*3.0));
  let marks = smoothstep(-0.3,0.04,cos(angle*3.0-t*5.0));
  let fringe = marks*exp(-ring/(0.003+0.47*aa));
  let flare = 0.32*exp(-abs(q.x*q.y)*542.0-11.0*r);
  let nib = 0.158 - r + 0.013*sin(angle*12.0+t*3.0);
  let crown = exp(-abs(nib)/(0.002+0.27*aa))*max(cos(angle*12.0+t*3.0),0.0);
  color += power*(vec3f(0.41,0.13,1.8)*exp(-9.0*r)
    + vec3f(0.4,1.58,2.68)*(fringe+0.66*crown) + vec3f(2.3,3.8,6.1)*(exp(-47.0*r)+flare));
  return vec4f(color,min(0.82,bolt*mask))*border(p);
}
fn fork(x:f32, phase:f32) -> f32 {
  let a = vec2f(x*5.0,phase*17.31);
  return field(a)+0.53*field(a*2.19)+0.27*field(a*4.3)+0.136*field(a*9.6)+0.062*field(a*21.4);
}
${lattice}`,
  }),
  quad({
    id: 'tidalCrest',
    tags: ['water', 'wave', 'surf', 'foam'],
    duration: 4,
    params: { rate: 1, foam: 1, swell: 1 },
    shader: `fn paint(uv: vec2f, time: f32, seed: f32, controls: vec4f) -> vec4f {
  let p = uv*2.0-1.0;
  let t = time*controls.x+seed*11.3;
  let aa = max(0.004,fwidth(p.x));
  let q = p-vec2f(0.085+0.055*controls.z*sin(t*1.7),-0.025+0.05*controls.z*sin(2.3*t));
  let theta = atan2(q.y,q.x+0.00001);
  let turn = fract((3.89-theta)/6.283185);
  let r = length(q);
  let veil = field(p*4.8 - vec2f(1.1*t,0.61*t));
  let foam = field(p*18.0 + 0.9*veil - vec2f(2.3*t,0.71*t));
  let breaker = 0.5 + 0.5*sin(3.1*t+1.5*veil);
  var color = vec3f(0.008,0.085,0.16)*exp(-dot(p,p)*3.1);
  var alpha = 0.0;
  // The sheet narrows as it rolls toward its centre. Adjacent turns
  // overlap near the root of the breaker.
  for(var i=0; i<2; i++){
    let a = turn + f32(i);
    let width = max(0.01,0.635 - 0.51*a);
    let outer = 0.992 - 0.702*a + (0.055*veil + 0.036*foam)*smoothstep(0.17,0.52,a);
    let depth = outer-r;
    let dist = min(depth,width-depth);
    let envelope = smoothstep(0.012,0.14,a) * (1.0-smoothstep(1.12,1.34,a));
    let body = smoothstep(-aa,aa,dist)*envelope;
    let across = depth/width;
    let ripple = sin(37.0*across + 1.5*foam + 14.0*a - t*4.2);
    let streak = pow(max(0.0,0.5+0.5*ripple),7.0);
    let spray = 0.044 + 0.037*foam + 0.023*breaker;
    let crest = 1.0-smoothstep(spray-aa,spray+aa,depth);
    let reflection = 0.18*streak+0.12*veil+0.1*foam;
    let aqua = vec3f(0.022,0.72,0.89);
    var tint = mix(aqua,vec3f(0.009,0.082,0.37),smoothstep(0.04,0.94,across));
    tint += reflection*vec3f(0.061,0.65,0.88);
    tint += vec3f(0.71,1.54,1.93)*(controls.y*crest + 0.65*exp(-abs(dist)*89.0));
    color = mix(color,max(tint,vec3f(0.0)),body);
    alpha = max(alpha,body*0.86);
  }
  let sprayUV = p*vec2f(13,9) + vec2f(-1.8*t,1.7*t);
  let drop = mote(sprayUV);
  let dots = exp(-dot(drop.xy,drop.xy)*65.0)*smoothstep(0.48,0.91,drop.z);
  let air = smoothstep(-0.57,0.08,p.y)*(1.0-smoothstep(0.5,0.95,r));
  color += vec3f(0.52,1.43,2.05)*air*dots*controls.y;
  return vec4f(color,alpha)*border(p);
}
${lattice}`,
  }),
]

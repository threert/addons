import { quad } from './quad.ts'

// All four skies are procedural. The apparent lensing only warps these local
// coordinates. The host's color and depth attachments are never sampled.
const sky = `
fn rotate2(p: vec2f, a: f32) -> vec2f {
  let cs = vec2f(cos(a), sin(a));
  return vec2f(dot(p, cs * vec2f(1,-1)), dot(p, cs.yx));
}
fn hash21(p: vec2f) -> f32 {
  var q = fract(p.xyx * vec3f(0.1031, 0.1030, 0.0973));
  q += vec3f(dot(q, q.yzx + 33.33));
  return fract((q.x + q.y) * q.z);
}
fn noise2(p: vec2f) -> f32 {
  let i = floor(p);
  let f = smoothstep(vec2f(0), vec2f(1), fract(p));
  return mix(mix(hash21(i), hash21(i+vec2f(1,0)), f.x),
             mix(hash21(i+vec2f(0,1)), hash21(i+vec2f(1,1)), f.x), f.y);
}
fn stars(p: vec2f, t: f32) -> f32 {
  let i = floor(p);
  let h = hash21(i);
  let q = fract(p) - 0.23 - 0.54*vec2f(hash21(i+3.0), hash21(i+6.1));
  let k = smoothstep(0.77, 1.0, h);
  return k * exp(-dot(q,q) * (140.0 - 96.0*k)) * (0.7 + 0.3*cos(70.0*h + t*3.0));
}
fn gauss(distance: f32, radius: f32) -> f32 {
  let u = distance / radius;
  return exp(-u*u);
}
`

export const vortices = [
  quad({
    id: 'blackHole',
    tags: ['gravity', 'space', 'accretion disk', 'lensing', 'spiral', 'vortex'],
    duration: 5,
    params: { spin: 1, tilt: 0.27, heat: 1 },
    shader: `
fn paint(uv: vec2f, time: f32, seed: f32, controls: vec4f) -> vec4f {
  let t = time * controls.x + seed*6.28;
  let p = rotate2(uv*2.0-1.0, -controls.y);
  let r = max(0.0001, length(p));
  let n = p/r;
  let px = fwidth(uv.x)*1.6;
  let rim = 0.239 + 0.002*sin(t*2.2);
  let lens = 1.0 - 0.105/(r*r+0.008);
  let backdrop = p*lens;
  let horizon = 1.0-smoothstep(rim-0.006, rim+0.003, r);
  var color = vec3f(0.3,0.48,0.89) * stars(19.0*backdrop + seed*17.0, time);
  color += vec3f(0.038,0.017,0.079) * noise2(backdrop*7.0+t*0.12);
  color *= (1.0-horizon) * (1.0-smoothstep(0.63,0.96,r));

  // Inverse projection stretches the far side of the disk over the shadow.
  let far = smoothstep(-0.06,0.08,p.y);
  let curvature = mix(0.069, 0.103, far);
  let plane = p * vec2f(1.0, 4.8) * (1.0 - curvature/(r*r));
  let radius = length(plane);
  let density = smoothstep(0.03,0.105,radius) * (1.0-smoothstep(0.23,0.84,radius));
  let inner = exp(-6.0*abs(radius-0.1));
  let azimuth = atan2(plane.y,plane.x+0.00001) - 1.4*t/(0.55+radius) + radius*3.0;
  let shear = vec2f(cos(azimuth), sin(azimuth));
  let eddies = noise2(shear*3.0+vec2f(radius*25.0,seed*30.0));
  let fine = filaments(radius, eddies, shear.x*4.0+shear.y);
  let plume = density * (0.36+1.7*inner) * (0.28 + fine*fine*1.8 + eddies);
  let approaching = 0.86 + 0.62*n.x;
  let hot = vec3f(1.0,0.092,0.009) + vec3f(0.23,0.50,0.20)*inner;
  let light = hot*plume + vec3f(0.88,0.16,0.034)*gauss(radius,0.55)*0.15;
  let photon = gauss(r-rim,max(0.004,px)) + 0.13*gauss(r-rim,0.036);
  let corona = 0.19 * exp(-abs(r-rim)*9.0) * vec3f(1.0,0.26,0.11);
  color += controls.z*approaching * (light * mix(0.23, 0.57, far)*(1.0-horizon) + photon*vec3f(2.3,1.24,0.6) + corona);

  // The foreground sheet can occlude the lower rim, even inside the shadow.
  let nearPlane = vec2f(p.x, (p.y + 0.015 + 0.05*gauss(p.x,0.45))*6.7);
  let orbit = length(nearPlane);
  let az = atan2(nearPlane.y,nearPlane.x+0.00001) - t*1.5/(0.32+orbit);
  let turbulence = noise2(vec2f(cos(az),sin(az))*3.0+orbit*10.0);
  let streak = filaments(orbit,turbulence,2.0*sin(az));
  let band = (1.0-smoothstep(0.14,0.85,orbit)) * (1.0-smoothstep(-0.08,0.13,nearPlane.y));
  let heat = (0.6+p.x*0.47)*(0.2+pow(0.4+streak,2.5))*(0.56+turbulence);
  color += controls.z*band*heat*vec3f(2.3,0.72,0.18);
  let a = max(horizon, clamp(plume + band,0.0,0.93));
  return vec4f(color, a) * (1.0-smoothstep(0.84,0.98,r));
}
// Dampen the narrowest filaments under minification to keep motion stable.
fn filaments(r: f32, wobble: f32, phase: f32) -> f32 {
  let broad = noise2(vec2f(r*18.0 + wobble, phase));
  let fine = noise2(vec2f(r*52.0 + wobble, phase));
  return mix(broad,fine,1.0-smoothstep(0.5,1.7,52.0*fwidth(r)));
}
${sky}`,
  }),
  quad({
    id: 'binaryPulsar',
    tags: ['orbit', 'stars', 'plasma', 'binary'],
    duration: 4,
    params: { orbit: 1, separation: 0.36, radiance: 1 },
    shader: `
fn paint(uv: vec2f, time: f32, seed: f32, controls: vec4f) -> vec4f {
  let t = time * controls.x;
  let p = uv*2.0 - 1.0;
  let r = length(p);
  let v = rotate2(p, -t*2.3-0.43-seed*0.6);
  let s = clamp(controls.y,0.21,0.51);
  let px = fwidth(uv.x)*1.3;
  let cold = vec3f(0.08, 0.53, 1.6);
  let warm = vec3f(1.75, 0.14, 0.28);
  let pair = pulsar(v,s,t,px,cold) + pulsar(-v,s,t+3.1,px,warm);
  let gravity = v/(dot(v,v)+0.15);
  let dust = stars(15.0*rotate2(gravity,0.5*r+0.09*t)+seed*4.0, time);
  let field = mix(warm,cold,smoothstep(-s,s,v.x)) * 0.17*dust;
  let fade = 1.0-smoothstep(0.68,0.96,r);
  return vec4f((field+pair)*controls.z,0.0)*fade;
}

fn pulsar(p: vec2f, s: f32, t: f32, px: f32, hue: vec3f) -> vec3f {
  let q = p-vec2f(s,0);
  let d = length(q);
  let a = atan2(q.y, q.x+0.00001);
  let fringe = 0.006*sin(11.0*a-9.0*t)*sin(7.0*a+3.0*t);
  let surface = 1.0-smoothstep(0.066,0.083,d+fringe);
  let core = 0.032/(0.004+d*d) + 2.0*surface;
  let ray = abs(rotate2(q, -0.8 - t*1.9));
  let beam = exp(-ray.x*11.0) * gauss(ray.y, 0.004+0.03*ray.x) * 1.2;

  // Analytic swept trails. Two arcs shed in opposite directions around each star.
  let theta = atan2(p.y,p.x+0.00001);
  let turn = fract(-theta/6.2831853);
  let wake = smoothstep(0.0,0.06,turn)*(1.0-smoothstep(0.08,0.8,turn));
  let outward = turn*(0.64 + 0.13*sin(8.0*turn + 1.6*t));
  let orbit = length(p)-s-outward;
  let filaments = noise2(vec2f(orbit*60.0, turn*22.0-3.8*t));
  let streak = gauss(orbit + 0.06*turn*filaments, 0.012 + 0.1*turn) * (0.15+filaments*1.6);
  let silk = gauss(orbit - 0.05 - 0.02*sin(turn*16.0+t), 0.003+px);
  let tail = gauss(orbit+0.09*turn, 0.14) * 0.19;
  let stream = (streak + 0.62*silk + tail)*wake;
  let tether = q.y - 0.23*sin((q.x/s+1.0)*3.14) * (1.0+0.07*sin(t*8.0));
  let arc = gauss(tether,0.009+px)*gauss(q.x+s,s*0.66);
  return hue*(core+beam+stream+arc*0.43) + vec3f(surface*3.0+beam*0.35);
}
${sky}`,
  }),
  quad({
    id: 'prismRift',
    tags: ['fissure', 'portal', 'shards', 'lightning'],
    duration: 3,
    params: { opening: 1, drift: 1, tilt: 0.38 },
    shader: `
fn paint(uv: vec2f, time: f32, seed: f32, controls: vec4f) -> vec4f {
  let p = uv*2.0 - 1.0;
  let t = time*controls.y + seed*8.0;
  let q = rotate2(p,controls.z);
  let px = 1.6*fwidth(uv.x);
  let pinch = max(0.0,1.0 - abs(q.y)*1.12);
  let bend = 0.14*sin(q.y*5.9+t*1.6) + 0.044*cos(q.y*16.0-t*1.8);
  let x = q.x + bend*pinch;
  let y = q.y*6.8 + seed*11.0;
  // Linear interpolation leaves sharp corners on the fractured edges.
  let edge = crack(y, t) + 0.21*crack(y*3.6, t*2.7);
  let width = (0.19 + 0.038*sin(t*2.2) + 0.15*edge)*pinch*controls.x;
  let cut = abs(x + 0.074*crack(-y-1.3,t)) - max(width,0.0);
  let mask = 1.0 - smoothstep(-px,px,cut);

  let a = vec2f(x*7.2, q.y*1.4 - t*0.37);
  let n = noise2(a+noise2(a*2.4)+vec2f(0,t*0.13));
  let cloud = smoothstep(0.22,1.0,noise2(a*2.5+n)*n*1.9);
  let starscape = stars(a*5.0+vec2f(2.1,1.4)*n,t);
  let interior = mix(vec3f(0.033,0.008,0.15),vec3f(0.24,0.08,1.6), cloud)
                  + vec3f(0.32,1.8,1.35)*starscape;
  let tint = mix(vec3f(0.35,0.12,1.6),vec3f(0.014,1.2,0.83),smoothstep(-0.075,0.18,x));
  let lip = gauss(cut,0.006+px) + 0.39*gauss(cut,0.037);
  let flare = 1.8*gauss(cut,px+0.002)*vec3f(0.66,1.0,1.0);
  let halo = 0.29*exp(-abs(cut)*8.5) * (0.62+edge);
  let glint = stars((q-vec2f(0, t*0.16))*18.0,t)*gauss(cut-0.12, 0.13);
  var shards = 0.0;
  for (var i = 0; i < 12; i++) {
    let id = f32(i);
    let h = hash21(vec2f(id,seed));
    let side = select(-1.0,1.0,i%2==0);
    let flight = fract(h + t*(0.17 + 0.12*h));
    let pos = vec2f(side*(0.24+0.35*flight), (h-0.5)*1.26 + 0.22*flight);
    let facet = rotate2(q-pos, side*flight*4.0 + id);
    let size = (0.034 + 0.082*h) * sin(flight*3.14159);
    let dist = (abs(facet.x*3.3) + abs(facet.y) - size);
    let face = 1.0-smoothstep(-px,px,dist);
    shards += face * (0.22 + 0.58*step(0.0,facet.x)) + gauss(dist,px+0.002)*size*5.0;
  }
  let alpha = max(mask,clamp(shards,0.0,0.6));
  let color = interior*mask + tint*(lip+halo+shards+glint) + flare;
  return vec4f(color,alpha)*smoothstep(0.0,0.12,pinch)*(1.0-smoothstep(0.83,0.98,length(p)));
}

fn crack(y: f32, t: f32) -> f32 {
  let i = floor(y);
  return mix(sin(i*7.92+t),sin((i+1.0)*7.92+t),fract(y))*0.7;
}
${sky}`,
  }),
  quad({
    id: 'astralGate',
    tags: ['portal', 'astrolabe', 'celestial', 'sigil'],
    duration: 6,
    params: { orbit: 1, aperture: 1, gold: 1 },
    shader: `
fn paint(uv: vec2f, time: f32, seed: f32, controls: vec4f) -> vec4f {
  let p = uv*2.0 - 1.0;
  let t = time*controls.x + seed*2.0;
  let r = length(p);
  let px = fwidth(uv.x)*1.3;
  let a = atan2(p.y,p.x+0.00001);
  let door = 0.47*clamp(controls.y,0.5,1.08);
  let window = 1.0-smoothstep(door-px,door+px,r);
  let warp = rotate2(p,0.4*t + 4.6*r) / max(0.025,0.02+door-0.63*r);
  let fog = noise2(warp + noise2(warp*1.7 + t*0.47));
  let skyColor = mix(vec3f(0.003,0.009,0.037),vec3f(0.014,0.40,0.66),fog*fog);
  let depth = skyColor + vec3f(0.36,1.3,1.9) * stars(warp*4.0,t);

  // Fine rotation scale, nested hexagons and eight articulated lancets.
  let dial = rotate2(p,0.25*t);
  let d = sector(dial,8.0);
  let dialLine = abs(d.x-0.71) + abs(d.y)*3.7;
  let needle = gauss(dialLine-0.156,0.006+px) + 0.5*gauss(dialLine,0.09);
  let marks = sector(rotate2(p,-0.52*t),72.0);
  let tick = gauss(marks.y,0.003+px) * gauss(r-0.585,0.026);
  let octant = smoothstep(-0.45,-0.36,cos(a*8.0+t*2.0));
  let rail = 0.75*gauss(r-0.55,px+0.004) + gauss(r-0.628,px+0.004);
  let outer = gauss(r-0.76,px+0.002) * (1.0-smoothstep(0.35,0.6,cos(a*4.0-t)));
  let hexA = sector(rotate2(p,t*0.17),6.0);
  let hexB = sector(rotate2(p,t*0.17+0.5236),6.0);
  let seal = gauss(hexA.x-0.55,px+0.002)+gauss(hexB.x-0.55,px+0.002);
  let rim = gauss(r-door,0.008+px) + 0.12*gauss(r-door,0.1);
  let spark = length(d-vec2f(0.71,0.0));
  let jewel = gauss(spark,0.016+px) + 0.15*gauss(spark,0.05);
  let metal = tick + rail*octant + 0.7*needle + 0.52*outer + seal*0.38 + rim;
  let gleam = pow(max(0.0,cos(3.0*a + t*2.0)),12.0);
  let color = depth*window + vec3f(0.15,1.24,2.85)*jewel +
    controls.z * vec3f(1.52,0.72,0.16) * metal * (0.65+gleam*0.95);
  return vec4f(color,window)*(1.0-smoothstep(0.9,0.98,r));
}

fn sector(p: vec2f, count: f32) -> vec2f {
  let a = atan2(p.y,p.x+0.00001);
  let period = 6.2831853/count;
  return rotate2(p, -round(a/period)*period);
}
${sky}`,
  }),
]

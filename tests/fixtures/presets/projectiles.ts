import { quad } from './quad.ts'

export const projectiles = [
  quad({
    id: 'fireball',
    tags: ['fire', 'comet', 'embers', 'projectile'],
    duration: 3.2,
    params: { speed: 1, turbulence: 1, heat: 1 },
    shader: /* wgsl */ `
fn paint(uv: vec2f, time: f32, seed: f32, controls: vec4f) -> vec4f {
  let t = time * controls.x + 9.0 * seed;
  let xy = uv * 2.0 - 1.0;
  let p = vec2f(dot(xy, vec2f(.953, .303)), dot(xy, vec2f(-.303, .953))) - vec2f(.39, 0);
  let r = length(p);
  let wake = clamp(-p.x, 0., 1.5);
  let tip = smoothstep(-1.5, -.13, p.x);
  let wind = vec2f(p.x * 3.9 + t * 2.7, p.y * 7.5 + .53 * sin(9. * p.x + t * 6.));
  let flicker = turbulence(wind, t);
  let ripple = turbulence(wind * 2.9 + vec2f(flicker, t), t);
  let curl = (flicker + .38 * ripple) * controls.y;
  let y = p.y + wake * (.077 * sin(6. * p.x + 5. * t) + .19 * curl);
  let radius = .294 + .011 * sin(12. * t);
  let contour = length(vec2f(max(p.x, 0.), y)) - radius * sqrt(tip);
  let d = contour + (.057 + .158 * wake) * curl;
  let fire = (1. - smoothstep(-.04, .03, d)) * smoothstep(-1.43, -1.05, p.x);
  let plasma = max(0., -d * 3.4) * tip;
  let tongue = exp(-76. * abs(d + .058 + .032 * ripple));
  var rgb = vec3f(.48, .024, .001) * fire * (.38 + tip);
  rgb += vec3f(1.1, .35, .008) * (smoothstep(.09, .65, plasma) + .7 * tongue);
  rgb += vec3f(1.72, 1.31, .19) * smoothstep(.48, 1.0, plasma);
  // A bright rotating seam around the denser, cooler center.
  let angle = atan2(p.y, p.x + .00001);
  let vortex = sin(3. * angle + 35. * r + 8. * t + 1.65 * curl);
  let band = exp(-58. * abs(r - .202 - vortex * .032));
  rgb = mix(rgb, vec3f(.93, .068, .001), .91 * smoothstep(.32, .94, vortex) * (1. - smoothstep(.13, .234, r)));
  rgb += vec3f(1.94, 1.63, .63) * (band + 1.8 * exp(-r * r * 68.));
  rgb += vec3f(.96, .17, .01) * (.55 * exp(-10.3 * r * r) + exp(-21. * abs(d)) * tip);
  // Advect elongated cinders on several independent streamlines.
  let lane = vec2f(p.x * 4.2 + 5.7 * t, p.y * 21. + sin(5. * p.x + t * 8.));
  let cell = floor(lane);
  let q = fract(lane) - vec2f(.5, .21 + .58 * cinder(cell));
  let spark = max(0., cinder(cell.yx + 17.03) - .77) * exp(-dot(q * q, vec2f(67., 130.)));
  let fan = (1. - smoothstep(.31, .67, abs(p.y))) * (1. - smoothstep(-.27, .22, p.x));
  rgb += vec3f(14., 5., .42) * spark * fan;
  let fade = 1. - smoothstep(.69, .995, length(xy));
  return vec4f(rgb * controls.z, .86 * fire) * fade;
}
fn cinder(p: vec2f) -> f32 {
  let a = fract(p.xyx * vec3f(.1031, .103, .0973));
  let b = a + dot(a, a.yzx + 33.33);
  return fract((b.x + b.y) * b.z);
}
fn turbulence(q: vec2f, t: f32) -> f32 {
  let i = floor(q);
  let f = fract(q);
  let u = f * f * (3. - 2. * f);
  let a = mix(cinder(i), cinder(i + vec2f(1, 0)), u.x);
  let b = mix(cinder(i + vec2f(0, 1)), cinder(i + 1.), u.x);
  return 2. * mix(a, b, u.y) - 1. + .17 * sin(q.y * 3. + t);
}`,
  }),
  quad({
    id: 'frostLance',
    tags: ['ice', 'crystal', 'spear', 'projectile'],
    duration: 3.4,
    params: { speed: 1, spread: 1, sparkle: 1 },
    shader: /* wgsl */ `
fn paint(uv: vec2f, time: f32, seed: f32, controls: vec4f) -> vec4f {
  let t = time * controls.x + 5. * seed;
  let xy = uv * 2. - 1.;
  let p = vec2f(dot(xy, vec2f(.933, .36)), dot(xy, vec2f(-.36, .933)));
  let trail = exp(-abs(p.y) * 10.) * smoothstep(-1., -.35, p.x) * (1. - smoothstep(-.28, .86, p.x));
  var rgb = vec3f(.016, .23, .69) * (trail + .51 * exp(-6. * dot(p, p)));
  var mask = 0.;
  // Small shards spiral out from the shaft and sublimate.
  for (var i = 0; i < 12; i++) {
    let n = f32(i);
    let f = fract(t * .69 + n * .618);
    let a = n * 2.4 + t * 2.;
    let size = .65 + .35 * cos(9.7 * n);
    let lift = (.17 + .59 * f) * sin(a) * controls.y;
    let q = p - vec2f(.22 - 1.2 * f, lift);
    let dart = abs(q.x) + 4.1 * abs(q.y + .34 * q.x * lift);
    let wake = smoothstep(.01, .17, f) * (1. - smoothstep(.6, 1., f));
    let hit = 1. - smoothstep(.084 * size, .084 * size + .012, dart);
    rgb += vec3f(.26, .8, 1.9) * wake * (hit + .34 * exp(-abs(q.y) * 93. - abs(q.x) * 7.));
  }
  // Two banks of prismatic fins sit behind a longer central shard.
  for (var i = -1; i <= 1; i += 2) {
    let h = f32(i);
    let offset = (.18 + .036 * sin(4. * t + h)) * controls.y;
    let q = vec2f(p.x + .21, p.y - h * offset);
    let blade = facet(vec2f(q.x, q.y + .31 * h * q.x) / vec2f(.69, .56), t + h);
    mask = max(mask, blade.a);
    rgb = rgb * (1. - blade.a) + blade.rgb;
  }
  let core = facet(vec2f(p.x - .074, p.y), t);
  rgb = rgb * (1. - core.a) + core.rgb;
  mask = max(mask, core.a);
  let tip = p - vec2f(.824, 0.);
  let fan = abs(tip.y) * 42. + abs(tip.x) * 12.;
  let flare = exp(-fan) + exp(-abs(tip.x) * 131. - abs(tip.y) * 7.);
  rgb += vec3f(.71, 2.5, 3.5) * controls.z * (flare + exp(-dot(tip, tip) * 152.));
  // Moving cross highlights pick up the hard edges.
  let q = p - vec2f(-.196, .167);
  let star = exp(-abs(q.x * q.y) * 917. - 7. * length(q));
  rgb += vec3f(3.2, 3.8, 4.8) * controls.z * star * pow(.5 + .5 * sin(6. * t), 4.);
  return vec4f(rgb, mask) * (1. - smoothstep(.83, .995, length(xy)));
}
fn facet(p: vec2f, t: f32) -> vec4f {
  let x = p.x + .27;
  let w = .17 - max(.166 * x, -.43 * x);
  let d = abs(p.y) - w;
  let mask = 1. - smoothstep(-.005, .004, d);
  let spine = p.y + .032 * sin(4. * t) * clamp(w / .17, 0., 1.);
  let split = x + .013 - abs(p.y) * .68;
  let field = mix(.1, .76, smoothstep(-.006, .006, spine)) + mix(.31, .035, smoothstep(-.006, .006, split));
  let reflection = .5 + .5 * sin(33. * (p.x + .68 * p.y) - 6. * t);
  let cut = sin(10. * x + 67. * abs(p.y) + 1.2 * smoothstep(.15, .18, x));
  let k = field * (.49 + .15 * reflection + .24 * smoothstep(-.18, .18, cut));
  let body = mix(vec3f(.024, .068, .31), vec3f(.33, 1.15, 1.7), k);
  let ridge = min(abs(d), min(abs(spine), abs(split)));
  let rim = exp(-240. * ridge) + .32 * exp(-68. * abs(d));
  let shine = .24 + .76 * pow(reflection, 3.);
  return vec4f(mask * (body + vec3f(1.2, 2.5, 3.) * (rim + .47 * shine * k)),
               mask) + vec4f(.066, .59, 1.4, 0) * exp(-abs(d) * 35.) * smoothstep(-.008, .031, w);
}`,
  }),
  quad({
    id: 'stormNeedle',
    tags: ['lightning', 'portal', 'arcane', 'projectile'],
    duration: 3,
    params: { speed: 1, branching: 1, voltage: 1 },
    shader: /* wgsl */ `
fn paint(uv: vec2f, time: f32, seed: f32, controls: vec4f) -> vec4f {
  let t = time * controls.x + 3. * seed;
  let xy = uv * 2. - 1.;
  let p = vec2f(dot(xy, vec2f(.984, -.178)), dot(xy, vec2f(.178, .984)));
  let a = p + vec2f(.5, 0.);
  let x = a.x / 1.09;
  let tip = p - vec2f(.59, 0.);
  let charge = .76 + .24 * cos(t * 33.);
  let violet = vec3f(.51, .058, 1.63);
  let blue = vec3f(.22, .72, 2.1);
  var rgb = violet * exp(-dot(a * a, vec2f(22., 7.))) * .45;
  // Concentric rings of the emitter. Orbiting segments trace the two faces.
  for (var i = 0; i < 2; i++) {
    let h = f32(i);
    let q = (a - vec2f(h * .21, 0)) / vec2f(.174, .608) * (1. + h * .64);
    let r = length(q);
    let theta = atan2(q.y, q.x + .00001);
    let phase = theta + t * (1. - 2. * h);
    let ticks = smoothstep(.55, .85, cos(32. * phase));
    let ring = exp(-65. * abs(r - .84)) + .31 * exp(-28. * abs(r - .84));
    let sweep = smoothstep(-.4, .76, cos(3. * phase)) * exp(-52. * abs(r - 1.03));
    let gate = max(0., 1. - abs(r - .92) * 21.) * ticks;
    rgb += mix(violet, blue, h) * (ring + (gate + sweep) * 1.5);
  }
  let envelope = smoothstep(-.034, .01, x) * (1. - smoothstep(.97, 1.06, x));
  let wave = sqrt(max(0., x * (1. - x)));
  let path = bolt(x, t) * wave * .39;
  let gap = abs(p.y - path);
  let halo = exp(-abs(p.y) * 7.);
  rgb += envelope * (violet * (.44 * halo + .87 * exp(-gap * 21.)) + charge * vec3f(2., 3.4, 5.) * exp(-gap * 106.));
  for (var i = 0; i < 6; i++) {
    let n = f32(i);
    let phase = t * 8. + n * 2.4;
    let start = sin(phase) * (.53 - n * .06);
    let y = start * pow(clamp(1. - x, 0., 1.), 2.) + wave * .44 * bolt(x, t + .61 * n);
    let dist = abs(p.y - y);
    let crackle = .34 + .66 * pow(.5 + .5 * cos(phase * 2.), 2.);
    let thread = exp(-dist * 139.) + .13 * exp(-dist * 42.);
    rgb += envelope * mix(violet, blue, n * .2) * controls.y * crackle * thread;
  }
  let needle = abs(tip.y) - .063 * max(0., 1. - max(tip.x * 3.6, -tip.x * 4.2));
  let core = (1. - smoothstep(-.001, .005, needle)) * (1. - smoothstep(.24, .29, abs(tip.x)));
  let streak = exp(-abs(tip.x) * 4. - abs(tip.y) * 195.);
  let ray = exp(-abs(tip.x) * 134. - abs(tip.y) * 5.);
  rgb += blue * exp(-dot(tip, tip) * 44.) * 1.4;
  rgb += vec3f(1.46, 2.7, 3.5) * charge * (core + streak + ray);
  return vec4f(rgb * controls.z, .61 * core) * (1. - smoothstep(.73, .995, length(xy)));
}
fn bolt(x: f32, t: f32) -> f32 {
  // Triangular waves maintain angular corners as the discharge changes.
  let frequencies = vec4f(3.7, 8.1, 18., 37.);
  let jump = sin(t * vec4f(13., 18., 22., 27.)) * .42;
  let z = abs(fract(x * frequencies + jump + 1.88 * t) * 4. - 2.) - 1.;
  return dot(z, vec4f(.53, .23, .137, .06));
}`,
  }),
  quad({
    id: 'mothSwarm',
    tags: ['moths', 'nature', 'spirit', 'projectile'],
    duration: 3.6,
    params: { wingbeat: 1, spread: 1, glow: 1 },
    shader: /* wgsl */ `
fn paint(uv: vec2f, time: f32, seed: f32, controls: vec4f) -> vec4f {
  let t = time * controls.x + 4. * seed;
  let xy = uv * 2. - 1.;
  let p = vec2f(dot(xy, vec2f(.94, .34)), dot(xy, vec2f(-.34, .94)));
  var rgb = vec3f(0.);
  var opacity = 0.;
  let gold = vec3f(1.52, .77, .19);
  let jade = vec3f(.012, .78, .64);
  // Draw the two smaller moths first and the leader last.
  for (var i = 0; i < 3; i++) {
    let h = select(2. * f32(i) - 1., 0., i == 2);
    let phase = t * 3. + h * 2.;
    let start = select(-.186 + .102 * h, .34, i == 2);
    let d = start - p.x;
    let y = .374 * h * controls.y + .085 * sin(phase - 6. * d);
    let filament = abs(p.y - y);
    let weight = smoothstep(-.08, .2, d) * (1. - smoothstep(.24, 1.18, d));
    let field = vec2f(p.x * 8. + 4.1 * t, (p.y - y) * 12.);
    let jitter = fract(sin(dot(floor(field), vec2f(82.41, 12.13)) + h) * 2658.);
    let id = jitter * 12. + h;
    let z = fract(field) - .5 + .31 * sin(vec2f(id, 2.9 * id));
    let dust = pow(.5 + .5 * sin(id * 12.127 + 4. * t), 3.) * exp(-81. * dot(z, z));
    rgb += weight * (jade * .39 * exp(-filament * 18.) + gold * .72 * exp(-filament * 211.) + gold * 2.3 * dust * exp(-filament * 5.));

    let center = vec2f(start, .374 * h * controls.y + .085 * sin(phase));
    let delta = p - center;
    let a = .31 * cos(phase) - h * .18;
    let q = vec2f(delta.x * cos(a) + delta.y * sin(a), delta.y * cos(a) - delta.x * sin(a));
    let b = wings(q * select(4.5, 2.08, i == 2), t * 12. + h * 2.7);
    rgb = rgb * (1. - b.a) + b.rgb;
    opacity += (1. - opacity) * b.a;
  }
  return vec4f(rgb * controls.z, opacity) * (1. - smoothstep(.78, .994, length(xy)));
}
fn wings(p: vec2f, t: f32) -> vec4f {
  let flap = .75 + .234 * sin(t);
  let y = abs(p.y) / flap;
  let x = p.x - y * sin(.5 * t) * .1;
  let v = vec2f(x, y);
  let upper = length(vec2f((x - y * .42 - .065) * 1.48, y - .49)) - .455;
  let lower = length(vec2f((x + y * .48 + .02) * 1.32, y - .339)) - .306;
  let tail = max(abs(x + .41 * y + .09) - .087 * (1. - y), y - .87);
  let theta = atan2(x, y + .001);
  let ribs = cos(32. * theta + 3. * y);
  let d = min(upper, min(lower, tail)) + .012 * ribs;
  let wing = 1. - smoothstep(-.007, .007, d);
  let antenna = max(abs(x - 1.45 * y - .21) - .006, x - .47);
  let body = min(antenna, length(vec2f(x * .18, y)) - .048);
  let eye = min(length(v - vec2f(.426, .648)), length(v - vec2f(-.282, .467)) + .033);
  let vein = smoothstep(.77, 1., ribs);
  let teal = mix(vec3f(.003, .058, .149), vec3f(.085, 1.46, .934), smoothstep(.12, .91, y));
  let gold = vec3f(2.13, 1.24, .33);
  let border = exp(-abs(d) * 66.) + .7 * exp(-abs(d + .066) * 116.);
  let spots = exp(-abs(eye - .093) * 94.) + .74 * exp(-eye * 23.);
  let center = exp(-abs(body) * 89.) + .76 * (1. - smoothstep(-.02, .013, body));
  let col = teal * (1. - .71 * vein) * smoothstep(.075, .096, eye) + gold * spots;
  let bloom = vec3f(.04, .5, .292) * exp(-dot(v, v) * 3.);
  let lit = col * wing + gold * (border + center) + bloom;
  return vec4f(lit, .86 * max(wing, 1. - smoothstep(-.012, .012, body)));
}`,
  }),
]

import type { Node } from 'three/webgpu'
import { normalMap, wgsl, wgslFn } from 'three/tsl'

// The footprint is measured before wrapping the coordinates. As a yarn becomes
// subpixel, blend towards its average instead of sampling a disappearing ridge.
export const yarn = wgsl(`
fn trrt_fabric_hash(q: vec2f) -> f32 {
  let d = fract(vec3f(q.xyx) * vec3f(0.1387, 0.1641, 0.1191));
  let s = d + dot(d, d.zyx + 17.83);
  return fract((s.x + s.z) * s.y);
}

fn trrt_visible(pixel: vec2f) -> f32 {
  return 1.0 - smoothstep(0.24, 0.68, max(pixel.x, pixel.y));
}

fn trrt_fabric_noise(q: vec2f, pixel: vec2f) -> f32 {
  let cell = floor(q);
  let t = smoothstep(vec2f(0), vec2f(1), fract(q));
  let bottom = mix(trrt_fabric_hash(cell), trrt_fabric_hash(cell + vec2f(1, 0)), t.x);
  let top = mix(trrt_fabric_hash(cell + vec2f(0, 1)), trrt_fabric_hash(cell + vec2f(1)), t.x);
  return mix(0.5, mix(bottom, top, t.y), trrt_visible(pixel * 0.62));
}

fn trrt_line(distance: f32, halfWidth: f32, pixel: f32) -> f32 {
  let halfPixel = max(0.00001, pixel * 0.5);
  let lo = max(-halfWidth, distance - halfPixel);
  let hi = min(halfWidth, distance + halfPixel);
  return saturate((hi - lo) / (halfPixel * 2.0));
}

fn trrt_yarn(x: f32, pixel: f32) -> f32 {
  let d = (fract(x) - 0.5) * 2.0;
  let roll = sqrt(saturate(1.0 - d*d));
  return mix(0.7854, roll, trrt_visible(vec2f(pixel)));
}
`)

// Plain, twill and satin are different threading drafts of the same loom.
// At each crossing, only the yarn passing on top contributes its rounded profile.
export const loom = wgsl(
  `
fn trrt_loom_step(x: f32, pixel: f32) -> f32 {
  let c = floor(x + 0.5);
  let w = clamp(0.57 * pixel, 0.055, 0.5);
  return c + smoothstep(-w, w, x - c) - 0.5;
}

fn trrt_loom(q: vec2f, px: vec2f, period: f32, advance: f32) -> vec4f {
  let warp = trrt_yarn(q.x, px.x);
  let weft = trrt_yarn(q.y, px.y);
  let draft = (trrt_loom_step(q.x, px.x) - 0.5) - advance * (trrt_loom_step(q.y, px.y) - 0.5);
  let tieDistance = abs(fract(draft / period + 0.5) - 0.5) * period;
  let tie = 1.0 - smoothstep(0.25, 0.75, tieDistance);
  let over = mix(1.0 / period, tie, trrt_visible(px * 0.76));
  let yarn = mix(warp, weft, over);
  let crossing = mix(weft, warp, over);
  let twist = mix(q.x * 3.0 + q.y, q.y * 3.0 - q.x, over);
  let ply = cos(twist * 6.2831853) * trrt_visible(px * 3.2);
  return vec4f(yarn, crossing, over, ply);
}
`,
  [yarn],
)

// A pair of sloping legs joins the previous course at the crown of its loop.
// Return the two legs, the tucked underpass and the twist of the ply.
export const knit = wgsl(
  `
fn trrt_knit_leg(p: vec2f, radius: f32) -> vec2f {
  let a = vec2f(0.068, -0.389);
  let b = vec2f(0.39, 0.424);
  let v = b - a;
  let start = vec2f(p.x + 0.031 * cos(p.y * 6.2831853), p.y) - a;
  let s = saturate(dot(start, v) / dot(v, v));
  let d = length(start - v * s) / radius;
  let ends = 1.0 - smoothstep(0.26, 0.62, abs(p.y));
  let leg = sqrt(saturate(1.0 - d * d)) * ends;
  let phase = s * 3.35 + dot(start, vec2f(4.16, -1.65));
  return vec2f(leg, cos(phase * 6.2831853) * leg);
}

fn trrt_knit(q: vec2f, px: vec2f, radius: f32) -> vec3f {
  // At the boundary of a course the neighbouring stitches exchange roles.
  let p = fract(q + 0.5) - 0.5;
  let x = abs(p.x);
  let a = trrt_knit_leg(vec2f(x, p.y), radius);
  let b = trrt_knit_leg(vec2f(x, p.y + select(1.0, -1.0, p.y > 0.0)), radius);
  let leg = max(a.x, b.x);
  let arc = length(vec2f(0.5 - x, (0.5 - abs(p.y)) * 1.48));
  let underpass = 1.0 - smoothstep(0.035, radius * 0.94, abs(arc - 0.215));
  let twist = (a.y + b.y) * trrt_visible(px * 5.2);
  let visible = trrt_visible(px * 1.52);
  return vec3f(mix(0.52, leg, visible), mix(0.21, underpass, visible), twist);
}
`,
  [yarn],
)

// Fine, curved flyaway fibres are integrated over their projected widths.
export const fleece = wgsl(
  `
fn trrt_fabric_fibre(q: vec2f, px: vec2f) -> f32 {
  let cell = floor(q);
  let orientation = trrt_fabric_hash(cell) * 6.2831853;
  let axis = vec2f(cos(orientation), sin(orientation));
  let f = fract(q) - 0.5;
  let s = dot(f, axis);
  let shift = trrt_fabric_hash(cell + 3.23) - 0.5;
  let d = dot(f, vec2f(-axis.y, axis.x)) + (s*s - 0.063) * 0.84 + shift * 0.235;
  let taper = 1.0 - smoothstep(0.14, 0.438, abs(s));
  return trrt_line(d, 0.052, max(px.x, px.y)) * taper * trrt_visible(px);
}
`,
  [knit],
)

const slopes = wgslFn<Node[]>(`
fn trrt_fabric_normal(q: vec2f, h: f32, depth: f32) -> vec3f {
  let dx = dpdx(q);
  let dy = dpdy(q);
  let hx = dpdx(h);
  let hy = dpdy(h);
  let det = dx.x * dy.y - dy.x * dx.y;
  if (abs(det) < 1e-12) { return vec3f(0.5, 0.5, 1.0); }
  let slope = vec2f(hx * dy.y - hy * dx.y, hy * dx.x - hx * dy.x) / det;
  let limited = slope * inverseSqrt(1.0 + dot(slope, slope));
  return 0.5 + 0.5 * normalize(vec3f(-depth * limited, 1.0));
}
`)

/** Convert a height measured in stitch periods to a view normal without requiring a tangent attribute. */
export function fabricNormal(q: Node<'vec2'>, height: Node<'float'>, depth: Node<'float'>) {
  return normalMap(slopes(q, height, depth) as Node<'vec3'>)
}

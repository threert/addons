import type { Node } from 'three/webgpu'
import {
  float,
  negateOnBackSide,
  normalLocal,
  positionLocal,
  transformNormalToView,
  wgsl,
  wgslFn,
} from 'three/tsl'
import { lavaDescriptor } from './descriptors/lava.ts'
import { checked } from './parameters.ts'

const hash = wgsl(`
fn trrt_geo_hash(p: vec3f) -> vec3f {
  var k = fract(p * vec3f(0.1031, 0.1030, 0.0973));
  k = k + dot(k, k.yxz + 33.33);
  return fract((k.xxy + k.yxx) * k.zyx);
}
`)

const noise = wgsl(
  `
fn trrt_geo_noise(p: vec3f) -> f32 {
  let f = fract(p);
  let w = f * f * (3.0 - 2.0 * f);
  let c = floor(p);
  let x = vec3f(1.0, 0.0, 0.0);
  let y = x.yxz;
  let z = x.yzx;
  let b = mix(
    mix(trrt_geo_hash(c).x, trrt_geo_hash(c+x).x, w.x),
    mix(trrt_geo_hash(c+y).x, trrt_geo_hash(c+x+y).x, w.x), w.y);
  let t = mix(
    mix(trrt_geo_hash(c+z).x, trrt_geo_hash(c+z+x).x, w.x),
    mix(trrt_geo_hash(c+z+y).x, trrt_geo_hash(c+x+y+z).x, w.x), w.y);
  return mix(b, t, w.z);
}
`,
  [hash],
)

const cells = wgsl(
  `
// The gap between the two nearest sites vanishes along each cell boundary.
fn trrt_geo_cells(p: vec3f) -> vec3f {
  let c = floor(p);
  let f = fract(p);
  var near = 5.0;
  var next = 5.0;
  var id = 0.0;
  for (var z = -1; z <= 1; z++) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let offset = vec3f(f32(x), f32(y), f32(z));
        let h = trrt_geo_hash(c + offset);
        let v = offset - f + 0.12 + 0.76 * h;
        let d = dot(v, v);
        if (d < near) {
          next = near;
          near = d;
          id = h.z;
        } else {
          next = min(d, next);
        }
      }
    }
  }
  return vec3f(sqrt(next) - sqrt(near), sqrt(near), id);
}
`,
  [hash],
)

// One sample serves the mask, albedo, relief and (for lava) heat. The local
// coordinate and the noise octaves are retained for each material's finish.
export const geologicalField = wgsl(
  `
struct TrrtCrust {
  p: vec3f,
  stone: f32,
  vein: f32,
  grain: f32,
  grit: f32,
  tone: f32,
  height: f32,
  cracks: f32,
  center: f32,
  rim: f32,
}

fn trrt_crust(local: vec3f, scale: f32, width: f32, seed: f32) -> TrrtCrust {
  let start = trrt_geo_hash(vec3f(seed, 2.1, 81.3)) * 40.0;
  let p = local * scale + start;
  let stone = trrt_geo_noise(p * 1.41);
  let cloud = trrt_geo_noise(p * 0.62 - 1.19);
  let vein = trrt_geo_noise(p * 3.33 - 8.0);
  let grain = trrt_geo_noise(p * 12.72);
  let grit = trrt_geo_noise(p * 35.53 + 2.5);
  let fleck = trrt_geo_noise(p * 65.12 + 3.1);
  let edge = vec3f(trrt_geo_noise(p * 1.22), trrt_geo_noise(p * 1.53 + 4.21), trrt_geo_noise(p * 1.39 + 8.1));
  let warp = p + (edge - 0.5) * 0.565 + (vein - 0.5) * 0.122 + (grain - 0.5) * 0.061 + (grit - 0.5) * 0.016;
  let big = trrt_geo_cells(warp);
  let small = trrt_geo_cells(warp * 2.83);
  let swath = saturate(0.35 + (cloud - 0.5) * 1.9 + (stone - 0.5) * 0.94 + (vein - 0.5) * 0.35);
  let thickness = width * (0.098 + swath * 1.16);
  let distance = big.x - (grain - 0.52) * 0.055 - (grit - 0.3) * 0.029;
  let narrow = abs(small.x - 0.015);
  let split = 1.0 - smoothstep(thickness * 0.02, thickness * 1.16, distance);
  let sub = (1.0 - smoothstep(0.003, width * 0.42, narrow))
          * smoothstep(0.32, 0.68, swath + 0.36 * (grain - 0.45));
  let cracks = max(split * (0.48 + swath * 0.52), sub * 0.76);
  let central = 1.0 - smoothstep(0.0, thickness * 0.38, distance);
  let rim = 1.0 - smoothstep(thickness, thickness + 0.135, distance);
  let tone = (0.55 * big.z + grain * 0.26 + grit * 0.075 + vein * 0.14)
           * (0.45 + 0.55 * smoothstep(0.02, 0.19, distance));
  let high = 0.45 * smoothstep(-0.03, 0.18, distance) + 0.12 * small.x
           + 0.135 * grain + 0.064 * grit + 0.041 * fleck + stone * 0.3 + big.z * 0.08;
  return TrrtCrust(p, stone, vein, grain, grit, tone, high, cracks, central * swath * 0.26, rim * 0.058);
}
`,
  [noise, cells],
)

const mask = wgslFn<Node[]>(
  `
fn trrt_crack_mask(local: vec3f, scale: f32, width: f32, seed: f32) -> f32 {
  return trrt_crust(local, scale, width, seed).cracks;
}
`,
  [geologicalField],
)

type Scalar = number | Node<'float'>

export interface CrackMaskOptions {
  /** Number of cells per local unit, 0.5 to 12. */
  readonly scale: Scalar
  /** Width relative to one cell, 0.02 to 0.28. */
  readonly width: Scalar
  /** Integer pattern seed, 0 to 65535. */
  readonly seed: Scalar
}

const maskInputs = {
  scale: lavaDescriptor.parameters.rockScale,
  width: lavaDescriptor.parameters.crackWidth,
  seed: lavaDescriptor.parameters.seed,
}

function scalar(key: keyof typeof maskInputs, value: Scalar): Node<'float'> {
  if (typeof value !== 'number' && value?.isNode) return value
  return float(checked(maskInputs, key, value, '/options'))
}

/**
 * Fracture coverage in [0, 1], with 1 inside the strongest fissures.
 * Pass object-local coordinates such as positionLocal (position attribute).
 * No UVs, normals, clocks or derivatives. Works in vertex and fragment stages.
 * Numeric literals are checked here. Callers maintain the ranges of TSL inputs.
 */
export function crackMask(position: Node<'vec3'>, options: CrackMaskOptions): Node<'float'> {
  if (!position?.isNode) throw new TypeError('crackMask expects a local vec3 node')
  return mask(
    position,
    scalar('scale', options.scale),
    scalar('width', options.width),
    scalar('seed', options.seed),
  ) as Node<'float'>
}

const perturb = wgslFn<Node[]>(`
fn trrt_geo_normal(p: vec3f, n: vec3f, h: f32) -> vec3f {
  let a = dpdx(p);
  let b = dpdy(p);
  let u = cross(b, n);
  let v = cross(n, a);
  let d = dot(a, u);
  let gradient = u * dpdx(h) + v * dpdy(h);
  if (d == 0.0) { return n; }
  return normalize(abs(d) * n - sign(d) * gradient);
}
`)

/** Fragment-only view-space normal. Compute slopes in local units so scaling a mesh preserves its relief. */
export function normalFromHeight(height: Node<'float'>): Node<'vec3'> {
  const local = perturb(positionLocal, normalLocal.normalize(), height) as Node<'vec3'>
  return negateOnBackSide(transformNormalToView(local).normalize())
}

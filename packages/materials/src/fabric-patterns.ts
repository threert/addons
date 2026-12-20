import type { Node } from 'three/webgpu'
import { wgslFn } from 'three/tsl'
import type { fabricDescriptor } from './descriptors/fabric.ts'
import { fleece, knit, loom, yarn } from './fabric-yarn.ts'

export type FabricPreset = keyof typeof fabricDescriptor.parameters.preset.variants

// Compile only the selected surface. Each sample packs diffuse value, height
// in repeat units, pale fibre coverage and openwork opacity, respectively.
function pattern(name: FabricPreset, library: typeof yarn, body: string) {
  const sample = wgslFn<Node[]>(
    `
fn trrt_fabric_${name}(p: vec2f) -> vec4f {
  let px = max(fwidth(p), vec2f(0.00001));
  ${body}
}
`,
    [library],
  )
  return (p: Node<'vec2'>) => (sample(p) as Node<'vec4'>).toVar()
}

const woven = pattern(
  'woven',
  loom,
  `
  let wx = trrt_fabric_noise(p * vec2f(0.77, 0.084), px * vec2f(0.77, 0.084));
  let wy = trrt_fabric_noise(p * vec2f(0.084, 0.77), px * vec2f(0.084, 0.77));
  let q = p + (vec2f(wx, wy) - 0.5) * 0.31;
  let t = trrt_loom(q, px, 2.0, 1.0);
  let fuzz = trrt_fabric_noise(q * 3.7, px * 3.7) - 0.5;
  let strands = mix(wx, wy, t.z) - 0.5;
  let value = 0.24 + t.x * 0.78 + t.y * 0.14 + t.w * 0.073 + strands * 0.31 + fuzz * 0.15;
  let height = t.x * 0.13 + t.y * 0.034 + t.w * 0.007 + fuzz * 0.012;
  return vec4f(value, height, 0.14 * t.z, 1.0);
`,
)

const denim = pattern(
  'denim',
  loom,
  `
  let slub = trrt_fabric_noise(p * vec2f(0.9, 0.104), px * vec2f(0.9, 0.104));
  let dye = trrt_fabric_noise(p * vec2f(0.34, 0.029), px * vec2f(0.34, 0.029));
  let wear = trrt_fabric_noise(p * 2.35, px * 2.35);
  let q = p + vec2f(slub, dye) * 0.18;
  let t = trrt_loom(q, px, 4.0, 1.0);
  let twill = cos((q.x - q.y) * 1.5707963) * trrt_visible(px * 0.43);
  let fade = smoothstep(0.59, 0.92, slub * 0.58 + wear * 0.42);
  let value = 0.41 + t.x * 0.47 + t.y * 0.19 + t.w * 0.082 + (dye - 0.5) * 0.53 + twill * 0.146;
  let height = t.x * 0.105 + t.y * 0.024 - twill * 0.042 + t.w * 0.006 + (wear - 0.5) * 0.021;
  let pale = mix(t.z, pow(twill * 0.5 + 0.5, 3.0), 0.44) * (0.025 + 0.092 * wear) * t.x + fade * 0.044;
  return vec4f(value, height, pale, 1.0);
`,
)

const satin = pattern(
  'satin',
  loom,
  `
  let draw = trrt_fabric_noise(p * vec2f(1.27, 0.061), px * vec2f(1.27, 0.061));
  let t = trrt_loom(p, px, 5.0, 2.0);
  let tie = t.z * (1.0 - t.y * 0.46);
  let value = 0.883 + t.x * 0.108 - tie * 0.097 + (draw - 0.5) * 0.054;
  let height = 0.016 * t.x - 0.023 * tie + draw * 0.012;
  return vec4f(value, height, t.z * 0.025, 1.0);
`,
)

const silk = pattern(
  'silk',
  loom,
  `
  let lay = trrt_fabric_noise(p * vec2f(0.026, 0.42), px * vec2f(0.026, 0.42));
  let strand = trrt_fabric_noise(p * vec2f(0.13, 1.48), px * vec2f(0.13, 1.48));
  let filament = trrt_fabric_noise(p * vec2f(1.23, 0.05), px * vec2f(1.23, 0.05));
  let q = p + vec2f(lay * 0.21, filament * 0.075);
  let t = trrt_loom(q, px, 2.0, 1.0);
  let slub = smoothstep(0.56, 0.91, strand * 0.72 + lay * 0.28);
  let value = 0.69 + t.x * 0.25 + lay * 0.18 + (filament - 0.5) * 0.14 + t.w * 0.024;
  let height = t.x * 0.031 + t.y * 0.015 + slub * 0.049 + filament * 0.022;
  return vec4f(value, height, slub * 0.13, 1.0);
`,
)

const jersey = pattern(
  'jersey',
  knit,
  `
  let dye = trrt_fabric_noise(p * vec2f(0.57, 0.33), px * vec2f(0.57, 0.33));
  let warp = trrt_fabric_noise(p * vec2f(0.19, 0.82), px * vec2f(0.19, 0.82));
  let q = p * vec2f(1.0, 1.19) + 0.12 * vec2f(dye, warp);
  let t = trrt_knit(q, px * vec2f(1.0, 1.19), 0.212);
  let stitch = t.x + 0.34 * t.y * (1.0 - t.x);
  let value = 0.53 + 0.76 * stitch + t.z * 0.09 + 0.15 * (dye - 0.5);
  let height = stitch * 0.104 + t.z * 0.006;
  return vec4f(value, height, t.y * 0.045, 1.0);
`,
)

const rib = pattern(
  'rib',
  knit,
  `
  let pull = trrt_fabric_noise(p * vec2f(0.28, 0.062), px * vec2f(0.28, 0.062));
  let q = p * vec2f(1, 1.16) + vec2f((pull - 0.5) * 0.21, pull * 0.085);
  let ridge = cos((q.x - 0.5) * 1.5707963) * trrt_visible(px * 0.39);
  let face = step(0.0, ridge);
  let t = trrt_knit(vec2f(q.x, mix(-q.y, q.y, face)), px * vec2f(1.0, 1.16), 0.23);
  let stitch = 0.78 * t.x + 0.22 * t.y;
  let value = 0.51 + 0.71 * stitch + 0.26 * ridge + t.z * 0.046 + pull * 0.086;
  let height = ridge * 0.237 + stitch * 0.115 + t.z * 0.006;
  return vec4f(value, height, max(ridge, 0.0) * 0.028, 1.0);
`,
)

const wool = pattern(
  'wool',
  fleece,
  `
  let fleece = trrt_fabric_noise(p * 2.3, px * 2.3);
  let tint = trrt_fabric_noise(p.yx * 0.72, px.yx * 0.72);
  let q = p * vec2f(1.0, 1.09) + vec2f(fleece, tint) * 0.124;
  let t = trrt_knit(q, px, 0.214);
  let fibre = trrt_fabric_noise((p + 0.15 * t.x) * vec2f(9.5, 4.4), px * vec2f(10, 4.6));
  let fleck = trrt_fabric_noise((p.yx + 0.061 * fleece) * vec2f(12.2, 7.1), px.yx * vec2f(12.5, 7.3));
  let pale = trrt_fabric_fibre(p * 3.4, px * 3.4);
  let dark = trrt_fabric_fibre(p.yx * 5.3 + 1.2, px.yx * 5.3);
  let twist = t.z * 0.059;
  let stitch = t.x + 0.39 * t.y * (1.0 - t.x);
  let value = 0.48 + stitch * 0.54 + twist + (tint - 0.5) * 0.27 + (fleck - 0.5) * 0.37 + fleece * 0.11 - dark * 0.32;
  let height = stitch * 0.089 + twist * 0.11 + (fibre + fleck - 1.0) * 0.012 + fleece * 0.016;
  let marl = smoothstep(0.40, 0.86, fibre * 0.68 + fleck * 0.32) + pale;
  return vec4f(value, height, marl * 0.34, 1.0);
`,
)

const velvet = pattern(
  'velvet',
  yarn,
  `
  let nap = trrt_fabric_noise(p * vec2f(0.093, 0.047), px * vec2f(0.093, 0.047));
  let sweep = vec2f(p.x + (nap - 0.5) * 2.35, p.y);
  let brushed = trrt_fabric_noise(sweep * vec2f(0.39, 0.062), px * vec2f(0.42, 0.076));
  let pile = trrt_fabric_noise(sweep * vec2f(4.12, 1.39), px * vec2f(4.77, 1.53));
  let tips = trrt_fabric_noise(p.yx * 5.2, px.yx * 5.2);
  let velvet = 0.64 + 0.33 * nap + 0.28 * (brushed - 0.5) + 0.42 * (pile - 0.5);
  let height = (pile - 0.5) * 0.032 + (tips - 0.5) * 0.019 + brushed * 0.055;
  return vec4f(velvet, height, smoothstep(0.5, 0.94, tips) * 0.024, 1.0);
`,
)

const leather = pattern(
  'leather',
  yarn,
  `
  let fold = trrt_fabric_noise(p * vec2f(0.206, 0.076), px * vec2f(0.206, 0.076));
  let grit = trrt_fabric_noise(p * 3.4, px * 3.4);
  let q = p + vec2f(fold * 1.92 + grit * 0.075, trrt_fabric_noise(p * 0.57, px * 0.57) * 0.52);
  let cell = floor(q);
  var a = 6.0;
  var b = 6.0;
  for (var i = -1; i <= 1; i++) {
    for (var j = -1; j <= 1; j++) {
      let offset = vec2f(f32(i), f32(j));
      let h = vec2f(trrt_fabric_hash(cell + offset), trrt_fabric_hash(cell + offset + 19.7));
      let v = offset - fract(q) + 0.096 + 0.808 * h;
      let d = dot(v, v);
      b = min(b, max(a, d));
      a = min(a, d);
    }
  }
  let pebble = mix(0.69, smoothstep(0.01, 0.32, sqrt(b) - sqrt(a)), trrt_visible(px * 1.66));
  let pores = smoothstep(0.73, 0.93, grit);
  let wrinkle = (1.0 - smoothstep(0.001, 0.044, abs(fold - 0.46))) * trrt_visible(px * 0.87);
  let value = 0.78 + 0.27 * pebble + (grit - 0.5) * 0.19 + (fold - 0.5) * 0.15 - wrinkle * 0.12 - pores * 0.19;
  let height = 0.03 * pebble - 0.027 * wrinkle + (grit - 0.5) * 0.024 - pores * 0.021;
  return vec4f(value, height, 0.0, 1.0);
`,
)

const lace = pattern(
  'lace',
  yarn,
  `
  // Eight petals around a ring, joined to neighbouring rosettes by a diamond net.
  let q = fract(p + 0.5) - 0.5;
  let pixel = max(px.x, px.y);
  let r = length(q);
  let sector = fract(atan2(q.y, q.x + 1e-7) * 1.273239545 + 0.5) - 0.5;
  let theta = sector * 0.78539816;
  let petal = vec2f((cos(theta) * r - 0.236) * 0.515, sin(theta) * r);
  let edge = length(petal);
  let cord = trrt_line(edge - 0.066, 0.011, pixel);
  let bud = trrt_line(r - 0.074, 0.018, pixel);
  let heart = trrt_line(r, 0.033, pixel);
  let scallop = trrt_line(r - 0.356 - 0.032 * cos(theta * 8.0), 0.012, pixel);
  let dotRing = trrt_line(length(0.5 - abs(q)) - 0.101, 0.011, pixel);
  let fan = trrt_line(edge, 0.054, pixel) * trrt_line(petal.y, 0.025, pixel);
  let petalThread = max(max(cord, fan), max(max(bud, heart), max(scallop, dotRing)));
  let net = abs(fract(vec2f(p.x + p.y, p.x - p.y) * 8.0 + 0.5) - 0.5);
  let nx = trrt_line(net.x, 0.08, (px.x + px.y) * 6.0);
  let ny = trrt_line(net.y, 0.08, (px.x + px.y) * 6.0);
  let grid = mix(0.29, max(nx, ny), trrt_visible(px * 10.0));
  let mesh = grid * smoothstep(0.27, 0.34, r);
  let visible = trrt_visible(px * 5.0);
  let stitch = cos((petal.x + petal.y) * 328.0) * trrt_visible(px * 52.0);
  let value = 0.64 + 0.36 * petalThread + stitch * 0.13;
  let height = (0.012 * petalThread + 0.004 * grid + stitch * 0.0011) * visible;
  let coverage = mix(0.48, max(petalThread, mesh), visible);
  return vec4f(value, height, petalThread * 0.11, coverage);
`,
)

const hosiery = pattern(
  'hosiery',
  yarn,
  `
  let q = p * vec2f(1.0, 1.32);
  let pixel = px * vec2f(1.0, 1.32);
  let x = abs(fract(q.x + 0.5) - 0.5);
  let phase = q.y * 6.2831853;
  let wave = 0.25 + 0.198 * cos(phase);
  let offset = x - wave;
  let aa = pixel.x + pixel.y * abs(1.244 * sin(phase));
  let filament = trrt_line(offset, 0.103, aa);
  let highlight = trrt_line(offset, 0.043, aa);
  let visible = trrt_visible(pixel * 1.7);
  let opacity = mix(0.41, filament, visible);
  let height = (filament * 0.031 + highlight * 0.019) * visible;
  return vec4f(0.68 + 0.46 * highlight, height, 0.036 * highlight, opacity);
`,
)

type Finish = {
  sample: (p: Node<'vec2'>) => Node<'vec4'>
  repeats: number
  anisotropy: number
  direction: number
  sheenRoughness: number
  specular: number
}

// Direction is the anisotropy axis in radians relative to the U axis.
export const fabricFinishes = {
  woven: { sample: woven, repeats: 65, anisotropy: 0, direction: 0, sheenRoughness: 0.68, specular: 0.58 },
  jersey: { sample: jersey, repeats: 42, anisotropy: 0, direction: 0, sheenRoughness: 0.64, specular: 0.54 },
  rib: { sample: rib, repeats: 50, anisotropy: 0, direction: 0, sheenRoughness: 0.68, specular: 0.55 },
  satin: {
    sample: satin,
    repeats: 143,
    anisotropy: 0.67,
    direction: Math.PI / 2,
    sheenRoughness: 0.34,
    specular: 0.91,
  },
  denim: { sample: denim, repeats: 116, anisotropy: 0, direction: 0, sheenRoughness: 0.74, specular: 0.59 },
  velvet: {
    sample: velvet,
    repeats: 49,
    anisotropy: 0.35,
    direction: Math.PI / 2,
    sheenRoughness: 0.48,
    specular: 0.25,
  },
  leather: {
    sample: leather,
    repeats: 72,
    anisotropy: 0,
    direction: 0,
    sheenRoughness: 0.47,
    specular: 0.86,
  },
  lace: { sample: lace, repeats: 6, anisotropy: 0, direction: 0, sheenRoughness: 0.54, specular: 0.59 },
  wool: { sample: wool, repeats: 20, anisotropy: 0, direction: 0, sheenRoughness: 0.82, specular: 0.31 },
  hosiery: {
    sample: hosiery,
    repeats: 48,
    anisotropy: 0.4,
    direction: Math.PI / 2,
    sheenRoughness: 0.38,
    specular: 0.74,
  },
  silk: { sample: silk, repeats: 98, anisotropy: 0.59, direction: 0, sheenRoughness: 0.43, specular: 0.85 },
} as const satisfies Record<FabricPreset, Finish>

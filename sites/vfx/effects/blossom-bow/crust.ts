import type { C, V } from './math.ts'
import { add, cos, frac, hash, max, mix, right, rotate, sat, sin, smooth, vec, up } from './math.ts'
import { hitRadius } from './strike.ts'

// ImpactCrust stamps the greater of the overlapping Damage and Blast radii.
// The source field lives for 16 s and starts healing after 14 s, beyond this cast.
const radius = 0.87 * hitRadius
const power = 0.128 + 0.022 * 16 + 0.015 * radius
const depthScale = 1.48
const half = Math.ceil(1.19 * radius) + 1
const size = half * 2 + 1

export interface Surface {
  cells: number
  positions: V[]
  ground?: C[]
}

function gradient(x: number, z: number) {
  const ix = Math.floor(x),
    iz = Math.floor(z),
    u = frac(x),
    v = frac(z)
  const sample = (a: number, b: number) => {
    const angle = hash(a + ix, b + iz) * 2 * Math.PI
    return cos(angle) * (u - a) + sin(angle) * (v - b)
  }
  const curve = (x: number) => x ** 3 * (x * (x * 6 - 15) + 10)
  return (
    0.65 * mix(mix(sample(0, 0), sample(1, 0), curve(u)), mix(sample(0, 1), sample(1, 1), curve(u)), curve(v))
  )
}

export class Crust {
  readonly basin: Surface = { cells: size - 1, positions: [], ground: [] }
  readonly first: Surface
  readonly second: Surface

  constructor(at: V) {
    const x0 = Math.floor(at.x) - half,
      z0 = Math.floor(at.z) - half
    const pixels = new Float32Array(size * size)
    const points = this.basin.positions
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const x = i + x0,
          z = j + z0
        const f = Math.hypot(x - at.x, z - at.z) / radius
        const chip = gradient((768 + x) * 0.38, (768 - z) * 0.38)
        const value = power * smooth(0, 1, (1.02 - f + chip * 0.31) * 1.82) * (1 - 0.21 * f + 0.21 * chip)
        const depth = Math.round(sat(value) * 255) / 255
        pixels[j * size + i] = depth
        points.push(vec(x, at.y - depthScale * depth, z))
      }
    }
    const field = (x: number, z: number) => {
      const i = Math.floor(x),
        j = Math.floor(z)
      if (i < x0 || j < z0 || i + 1 >= x0 + size || j + 1 >= z0 + size) return 0
      const a = i - x0 + (j - z0) * size,
        b = a + size,
        u = x - i,
        v = z - j
      return mix(mix(pixels[a], pixels[a + 1], u), mix(pixels[b], pixels[b + 1], u), v)
    }
    for (const p of points) {
      const gx = (field(p.x + 0.72, p.z) - field(p.x - 0.72, p.z)) * depthScale
      const gz = (field(p.x, p.z + 0.72) - field(p.x, p.z - 0.72)) * depthScale
      const light = max(
        0,
        vec(gx, 1.44, gz)
          .normalize()
          .dot(vec(-0.42, 0.79, -0.38)),
      )
      this.basin.ground!.push([p.x, -p.z, 0.74 + 0.61 * light, field(p.x, p.z)])
    }
    function scar(r: number, seed: number): Surface {
      const x = rotate(right, up, 360 * seed),
        z = rotate(vec(0, 0, -1), up, 360 * seed)
      const cells = 2 * Math.ceil(r * 1.4),
        positions = []
      for (let j = 0; j <= cells; j++) {
        for (let i = 0; i <= cells; i++) {
          const p = add(at, x, r * ((2 * i) / cells - 1)).addScaledVector(z, r * ((2 * j) / cells - 1))
          p.y += 0.03 - depthScale * field(p.x, p.z)
          positions.push(p)
        }
      }
      return { cells, positions }
    }
    this.first = scar(3.2, 0.728)
    this.second = scar(7.7, 0.173)
  }
}

// Only bias the projected depth test against the unchanged shared arena plane.
// The mesh retains the displaced world coordinates, silhouette and perspective.
export const crustVertex = `
fn bloomCrustPosition(p: vec3f, eye: vec3f, view: mat4x4f, proj: mat4x4f) -> vec4f {
  var clip = proj * (view * vec4f(p,1.));
  if (p.y < .015 && eye.y > .02 && clip.w > .0001) {
    let cover = mix(eye,p,(eye.y-.015)/(eye.y-p.y));
    let ground = proj * (view * vec4f(cover,1.));
    clip.z = ground.z * clip.w / max(ground.w,.0001);
  }
  return clip;
}
`
export const crustShade = `
fn bloomSoilHash(st: vec2f) -> f32 {
  let p = fract(vec3f(st,7.3)*.3183099+.1)*17.;
  return fract(p.x*p.y*p.z*(p.x+p.y+p.z));
}
fn bloomSoilNoise(p: vec2f) -> f32 {
  let i = floor(p); var f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(bloomSoilHash(i),bloomSoilHash(i+vec2f(1.,0.)),f.x),
             mix(bloomSoilHash(i+vec2f(0.,1.)),bloomSoilHash(i+1.),f.x),f.y);
}
fn bloomSoil(prm: vec4f, raw: vec3f) -> vec4f {
  let p = prm.xy; let depth = prm.w;
  let d = depth*1.35;
  let uv = vec2f(dot(p,vec2f(.813,.582)),dot(p,vec2f(-.582,.813)));
  let strata = bloomSoilNoise(uv*.83+vec2f(.43,2.13));
  let grit = bloomSoilNoise(uv*4.23+strata*2.4);
  let dust = bloomSoilNoise(p*13.47+grit*.53);
  let crack = 1.56*(strata-.5) + 1.17*(grit-.5) + .67*(dust-.5);
  let lip = (1.-smoothstep(.013,.108,abs(d-.144+.082*crack)))*smoothstep(-.43,.57,crack);
  let wall = vec3f(.009,.012,.022)*(.73+.28*crack)*(.66+.34*saturate(1.-d));
  let gate = smoothstep(.012,.091,depth);
  let alpha = .89*smoothstep(.012,.32,d)*gate;
  var shade = wall*alpha + vec3f(.165,.039,.014)*lip*gate;
  shade *= prm.z*(.51+raw*vec3f(1.95,2.75,4.61));
  shade += raw*vec3f(.21,.07,.026)*smoothstep(.018,.19,depth)*(.53+.52*grit)*gate;
  return vec4f(shade,alpha);
}`

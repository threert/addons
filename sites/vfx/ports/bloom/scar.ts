import type { Stage } from './stage.ts'
import type { V } from './math.ts'
import {
  add,
  burst,
  cos,
  cross,
  exp,
  hash,
  land,
  light,
  max,
  mix,
  orbit,
  rad,
  release,
  right,
  rose,
  rotate,
  sat,
  scale,
  sin,
  tau,
  up,
  vec,
} from './math.ts'

// FX_GroundScar uses the red channel for the opening gash, green for the impact craters,
// and the alpha channel as a second tiled erosion mask. Burn-in and erosion are continuous.
export const scarShader = `
fn bloomScar(data: vec4f, prm: vec4f, col: vec4f, atlas: texture_2d<f32>, stone: texture_2d<f32>, rep: sampler) -> vec4f {
  let uv = .5 * (data.xy + 1.);
  let age = prm.x; let life = prm.y; let seed = data.w; let line = data.z < .5;
  let a = saturate(age / life);
  let texel = textureSampleBias(atlas, rep, uv, -.72);
  let nuv = uv * 1.7 + seed * vec2f(3.71,1.93);
  let n = textureSample(atlas, rep, nuv).a;
  let n2 = textureSample(atlas, rep, nuv * 2.3 + .37).a;
  if (data.z > 1.5) {
    let dustUV = prm.xy*.188 - vec2f(.054,-.09) * (prm.w * 1.48);
    let rock = textureSampleLevel(stone, rep, dustUV, 0.).rgb;
    return bloomSoil(prm,rock);
  }
  let r = length(uv - .5) * 2.;
  let along = select(r, uv.x, line);
  let depth = select(texel.g, texel.r, line) * smoothstep(0., .2, age / .09 * 1.2 - along);
  let flash = exp(-age * 9.);
  let shrink = smoothstep(.3,.95,a);
  let th = mix(.2,.3,saturate(age/.25)) + shrink * .56;
  let e = smoothstep(th, th+.1, depth + (n-.5)*(.1+.5*shrink)) * (1.-smoothstep(.86,.97,a));
  let core = smoothstep(th+.16,th+.34,depth) * .85 * mix(1.,.35,shrink);
  let breathe = 1. - .3 * (.5 + .5*sin(prm.z*(7.+seed*5.) + seed*40. + n2*9.)) * saturate(age*3.);
  let energy = mix(col.rgb, vec3f(1.15), core);
  var light = energy * e * (3.2 * 1.7 * mix(1., .6, shrink) + 5. * flash) * breathe;
  let warm = depth * (1.-smoothstep(.35,.92,a)) * (.5+.5*n) * 3.;
  light += col.rgb * warm * .5 * (1.+3.*flash);
  let bloom = select(saturate(1.-r),saturate(1.-abs(uv.y-.5)*2.6)*sin(saturate(uv.x)*3.14159),line);
  light += col.rgb * bloom * bloom * flash * .9;
  let gone = smoothstep(.8,1.,a)*1.05;
  let eat = n * .72 + depth * .28;
  let left = smoothstep(gone - .06,gone + .02,eat) * step(1e-4,1.05-gone);
  let dark = smoothstep(.03,.22,depth+(n2-.5)*.1) * .86 * left;
  let ember = saturate(1.-abs(eat-gone-.03)/.05) * step(.02,gone) * smoothstep(.08,.3,depth);
  light += col.rgb * ember * .7 * (1.-smoothstep(.9,1.,a));
  return vec4f(vec3f(.012,.012,.016)*dark + light*left*.74, dark);
}
`

export function drawScars(s: Stage, time: number) {
  const { t, front, base, target, side, scars } = s
  if (s.height < 3.5 && t >= release && t < release + 3) {
    const centre = add(base, front, 6.5).addScaledVector(up, 0.03)
    sparks(s, centre, t - release, 5, 140, true)
    scars.quad(centre, scale(front, 5), scale(side, 0.75), 0, 0.39, [t - release, 3, time, 0], rose)
  }
  if (t >= burst) scars.surface(s.crust.basin, 2, 0, [0, 0, 0, 0], rose)
  function crater(start: number, life: number, radius: number, seed: number) {
    if (t < start || t >= start + life) return
    sparks(s, target, t - start, radius, start === land ? 146 : 152)
    if (t >= burst) {
      scars.surface(
        start === land ? s.crust.first : s.crust.second,
        1,
        seed,
        [t - start, life, time, 0],
        rose,
      )
      return
    }
    const r = rotate(right, up, 360 * seed).multiplyScalar(radius)
    const f = rotate(vec(0, 0, -1), up, 360 * seed).multiplyScalar(radius)
    scars.quad(add(target, up, 0.03), r, f, 1, seed, [t - start, life, time, 0], rose)
  }
  crater(land, 6, 3.2, 0.728)
  crater(burst, 7, 7.7, 0.173)
}

function sparks(s: Stage, at: V, age: number, size: number, seed: number, gash = false) {
  if (age < 0 || age >= 0.6) return
  const k = size * 0.45,
    drag = 1.5,
    travel = (1 - exp(-drag * age)) / drag
  const axis = gash ? add(s.front, up, 1.2).normalize() : up
  const tangent = cross(axis, s.side).normalize()
  const tint = [1, 0.415, 0.67, 1] as const
  const origin = add(at, up, 0.05)
  if (age < 0.2) {
    const u = age / 0.2
    const width = u < 0.3 ? mix(0.4, 1, u / 0.3) : mix(1, 1.2, (u - 0.3) / 0.7)
    s.floor(origin, 1.6 * width * k, 10, 0, [0, 0.1, 1, 0], light(tint, 0.55 * (1 - u)))
  }
  for (let i = 0; i < 9; i++) {
    const u = age / mix(0.25, 0.6, hash(i, seed))
    if (u >= 1) continue
    const radial = orbit(s.side, tangent, tau * hash(i, seed + 1))
    const f = Math.sqrt(max(0, hash(i, seed + 2))),
      theta = 38 * rad * f
    const speed = k * mix(4, 11, hash(i, seed + 3)),
      gravity = (9.81 * 1.3) / drag
    const velocity = scale(axis, speed * cos(theta)).addScaledVector(radial, speed * sin(theta))
    const p = add(origin, radial, f * 0.35 * k).addScaledVector(velocity, travel)
    p.y -= gravity * (age - travel)
    velocity.multiplyScalar(1 - drag * travel)
    velocity.y -= gravity * drag * travel
    const width = k * mix(0.02, 0.045, hash(i, seed + 4))
    const reach = 2.2 * width + velocity.length() * 0.02
    const side = cross(velocity, s.view).normalize().multiplyScalar(width)
    s.glow.quad(p, velocity.setLength(reach), side, 0, 0, [2, 0.4, 1.4, 0], light(tint, sat(2 - 2 * u)))
  }
}

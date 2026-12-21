import type { Stage } from './stage.ts'
import type { V } from './math.ts'
import { add, max, min, rad, right, scale, smooth, sub, up, vec } from './math.ts'

export const washShader = `
fn bloomWash(data: vec4f) -> vec4f {
  let p = data.xy;
  let r = length(p);
  let t = 1.2 * data.z;
  let drift = vec2f(.13,-.21) * t;
  let n = washNoise(p*4.6+drift)*.66 + washNoise(p*12.5-drift)*.34 - .5;
  let angle = atan2(p.y, p.x+.00001);
  let phase = angle*6. - 2.*r + t;
  let lobe = .5 + .5*cos(phase + n*1.4);
  let d = r*(1.19-.39*lobe*lobe)+.032*sin(phase*2.-r*8.) - n*.24;
  let vein = .5+.5*cos(phase*2.+r*16.+n*5.);
  let pool = 1.-smoothstep(.34,.75,d);
  let lip = smoothstep(.43,.56,d)*(1.-smoothstep(.58,.86,d));
  let wisp = smoothstep(.4,.8,vein+n)*smoothstep(.55,.68,d)*(1.-smoothstep(.7,.97,d));
  let haze = max(0.,mix(r,d,.27));
  let falloff = exp2(-5.74*haze*haze)*(1.-smoothstep(.67,1.,r));
  let mask = falloff*(.84+.10*pool+.045*wisp+.057*lobe+.08*n);
  let c = mix(vec3f(.061,.003,.055),vec3f(.29,.017,.123),saturate(.24+.21*lip+.12*vein+.13*n));
  let a = mask*data.w*.385*.34;
  return vec4f(c*a,a);
}
fn washHash(p: vec2f) -> f32 {
  var a = fract(p.xyx * vec3f(.1031,.11369,.13787));
  a += dot(a,a.yzx+19.19);
  return fract((a.x+a.y)*a.z);
}
fn washNoise(p: vec2f) -> f32 {
  let i = floor(p);
  var f = fract(p);
  f = f*f*(3.-2.*f);
  return mix(mix(washHash(i),washHash(i+vec2f(1.,0.)),f.x),
             mix(washHash(i+vec2f(0.,1.)),washHash(i+1.),f.x),f.y);
}
`

export function drawWash(s: Stage) {
  const { t, eye, view, fov, wash, target } = s
  const window = (a: number, b: number, c: number, d: number) => smooth(a, b, t) * (1 - smooth(c, d, t))
  function air(p: V, w: number, h: number, strength: number) {
    const depth = sub(p, eye).dot(view)
    if (depth < 0.08 || strength < 0.005) return
    w *= 1.12
    h *= 0.99
    const k = min(1, (depth * Math.tan(0.5 * rad * fov) * 1.16) / max(0.001, w * 0.62, h))
    s.billboard(
      wash,
      add(p, view, 0.08 * h * k),
      w * k,
      h * k,
      t,
      strength * smooth(0.09, 0.48, k),
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    )
  }
  const open = smooth(0.82, 3.1, t)
  air(s.point, 0.54 + 0.74 * open, 0.61 + 0.65 * open, 0.79 * window(0.4, 1.3, 3.45, 3.64))
  air(s.projectile, 1.25, 0.91, 0.8 * window(3.5, 3.62, 4.96, 5.1))
  const gather = smooth(5.1, 5.52, t) * (1 - 0.43 * smooth(6.34, 7.97, t))
  const bloom = smooth(8.35, 8.81, t),
    fade = 1 - smooth(10.12, 11.47, t)
  const size = 14 * (0.32 + gather + 0.78 * bloom),
    strength = fade * 0.86 * smooth(5.02, 5.32, t)
  if (strength >= 0.005)
    wash.quad(
      add(target, up, 0.1),
      scale(right, size),
      vec(0, 0, -size),
      t,
      strength,
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    )
  air(add(target, up, 3.6), 11.4, 8.8, 0.67 * bloom * fade)
}

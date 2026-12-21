import * as T from 'three/webgpu'
import { attribute, texture, uniform, vec2, vec3, wgslFn } from 'three/tsl'
import type { Frame, Host } from '../../stage/cast.ts'
import { Stream, V3, Y, map, radians, surface } from './stream.ts'
import type { Cut } from './wake.ts'

const bladeArc = wgslFn(/* wgsl */ `
fn bladeArc(tc:vec4f,data:vec3f,clock:f32)->vec4f{
  let uv=tc.xy;
  let age=max(0.,tc.z);
  let seed=tc.w;
  let a=saturate(age/2.91);
  let n=data.y;
  let n2=data.z;
  let depth=data.x*smoothstep(0.,.2,age/.09*1.2-uv.x);
  let flash=exp(-age*9.);
  let shrink=smoothstep(.3,.95,a);
  let th=mix(.2,.3,saturate(age/.25))+shrink*.56;
  let e=smoothstep(th,th+.10,depth+(n-.5)*(.10+.5*shrink))*(1.-smoothstep(.86,.97,a));
  let core=smoothstep(th+.16,th+.34,depth)*.85*mix(1.,.35,shrink);
  let breathe=1.-.3*(.5+.5*sin(clock*(7.+seed*5.)+seed*40.+n2*9.))*saturate(age*3.);
  let tint=vec3f(.62*.49,.36*.53,1.6*.59);
  let energy=mix(tint,vec3f(1.15*tint.b),core);
  var light=energy*e*(3.2*1.7*mix(1.,.6,shrink)+5.*flash)*breathe;
  let warm=depth*(1.-smoothstep(.35,.92,a))*(.5+.5*n)*3.;
  light+=tint*warm*.5*(1.+3.*flash);
  let bloom=saturate(1.-abs(uv.y-.5)*2.6)*sin(uv.x*3.14159);
  light+=tint*bloom*bloom*flash*.9;
  let gone=smoothstep(.8,1.,a)*1.05;
  let eat=n*.72+depth*.28;
  let left=smoothstep(gone-.06,gone+.02,eat)*step(1e-4,1.05-gone);
  let dark=smoothstep(.03,.22,depth+(n2-.5)*.10)*.86*left;
  let ember=saturate(1.-abs(eat-gone-.03)/.05)*step(.02,gone)*smoothstep(.08,.3,depth);
  light+=tint*ember*.7*(1.-smoothstep(.9,1.,a));
  return vec4f(vec3f(.000929,.000929,.001238)*dark+light*left,dark)*.68;
}
`)

export async function scars(h: Host, cuts: Cut[]) {
  const reach = h.params.cutReach ?? 1
  const sweepScale = h.params.sweepAngle ?? 1
  const widthScale = h.params.scarWidth ?? 1
  const atlas = await map('Scar.png', false)
  atlas.wrapS = atlas.wrapT = T.RepeatWrapping
  const mat = surface('GroundScar | BladeArc')
  const tc = attribute('sUV', 'vec4'),
    uv = tc.xy
  const nuv = uv.mul(1.7).add(vec2(3.71, 1.93).mul(tc.w))
  const clock = uniform(0)
  mat.fragmentNode = bladeArc(
    tc,
    vec3(texture(atlas, uv).r, texture(atlas, nuv).a, texture(atlas, nuv.mul(2.3).add(0.37)).a),
    clock,
  )
  mat.polygonOffset = true
  mat.polygonOffsetFactor = -1
  mat.polygonOffsetUnits = -1
  const list = cuts
    .filter(c => c.scar)
    .map(c => {
      // The captured sweep identifies the type of strike before any art adjustments.
      const angle = Math.round(Math.abs(c.sweep) / radians)
      const spin = angle === 316,
        finish = angle === 207,
        echo = angle === 320
      const ult = c.kind === 2,
        lunar = c.kind === 3
      const sweep = ult ? 178 : lunar ? 146 : echo ? 216 : spin ? 208 : finish ? 134 : 88
      const radius = (lunar ? 4.75 : c.radius * (ult ? 0.89 : echo ? 1 : 0.9)) * reach
      const width = (ult ? 0.29 : lunar ? 0.4 : echo ? 0.26 : spin ? 0.21 : 0.145) * widthScale
      const m = h.at(c.t).marks
      const pivot = lunar ? m.chest : c.origin
      const mid = (lunar ? m.dir : c.z).clone().setY(0).normalize()
      const right = new V3().crossVectors(mid, Y)
      const half = sweep * radians * 0.5 * sweepScale
      const n = 2 * T.MathUtils.clamp(Math.ceil(half * radius * 3.3), 9, 44)
      return { pivot, right, mid, radius, width, half, n, t: c.t, seed: c.phase }
    })
  const capacity = Math.max(
    4,
    ...list.map(c =>
      list.reduce((count, d) => count + (d.t <= c.t && c.t - d.t <= 2.91 ? 2 * (d.n + 1) : 0), 0),
    ),
  )
  const stream = new Stream(mat, 71, capacity)
  stream.mesh.layers.set(2)
  h.root.add(stream.mesh)
  const p = new V3()
  function draw(f: Frame) {
    clock.value = f.marks.game.x
    for (const c of list) {
      const t = f.t - c.t + 1 / 60
      if (t < 1e-5 || t > 2.91) continue
      const start = stream.count
      for (let i = 0; i <= c.n; i++) {
        const u = i / c.n,
          angle = (2 * u - 1) * c.half
        for (let j = 0; j < 2; j++) {
          const r = c.radius - c.width * (j - 0.5)
          p.copy(c.pivot)
            .addScaledVector(c.right, Math.sin(angle) * r)
            .addScaledVector(c.mid, Math.cos(angle) * r)
          p.y = 0.03
          stream.add(p, u, j, t, c.seed, 1, 1, 1, 1)
        }
      }
      stream.grid(start, c.n, 1)
    }
    stream.flush()
  }
  function dispose() {
    stream.dispose()
    atlas.dispose()
  }
  return { draw, dispose }
}

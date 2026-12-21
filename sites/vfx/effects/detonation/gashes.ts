import * as T from 'three/webgpu'
import { attribute, cameraPosition, positionWorld, texture, uniform, uv, wgslFn } from 'three/tsl'
import { curve, mesh, RAD, random, surface, TAU, type Draw, type Maps, type Timeline } from './core.ts'
import type { Stamp } from './crust.ts'

// GroundScar's radial impression and the seven narrower strokes from Strike.
// The red and green channels carry separate masks. Alpha erodes their edges.
const scarProgram = wgslFn(`
fn blastGashes(sc:vec2f, age:vec2f, mark:vec3f, distance:f32, atlas:texture_2d<f32>, rep:sampler)->vec4f {
  let line=mark.x<.5;
  let seed=mark.z;
  let a=saturate(age.x/mark.y);
  let t=textureSample(atlas,rep,sc);
  let nuv=sc*1.7+seed*vec2f(3.71,1.93);
  let n=textureSample(atlas,rep,nuv).a;
  let n2=textureSample(atlas,rep,nuv*2.3+.37).a;
  let r=length(sc-.5)*2.;
  let along=select(r,sc.x,line);
  let depth=select(t.g,t.r,line)*smoothstep(0.,.2,age.x/.09*1.2-along);
  let flash=exp(-age.x*9.);
  let shrink=smoothstep(.3,.95,a);
  let th=mix(.2,.3,saturate(age.x/.25))+.56*shrink;
  let e=smoothstep(th,th+.1,depth+(n-.5)*(.1+.5*shrink))*(1.-smoothstep(.86,.97,a));
  let core=smoothstep(th+.16,th+.34,depth)*.85*mix(1.,.35,shrink);
  let flicker=1.-.3*(.5+.5*sin(age.y*(7.+5.*seed)+40.*seed+n2*9.))*saturate(age.x*3.);
  let ash=vec3f(.32,.024,.003);
  let energy=mix(ash,vec3f(.32*1.15),core);
  var light=energy*e*(3.2*1.7*mix(1.,.6,shrink)+5.*flash)*flicker;
  let warm=depth*(1.-smoothstep(.35,.92,a))*(.5+.5*n)*3.;
  light+=ash*warm*.5*(1.+3.*flash);
  let glow=select(saturate(1.-r),saturate(1.-abs(sc.y-.5)*2.6)*sin(saturate(sc.x)*3.14159),line);
  light+=ash*glow*glow*flash*.9;
  let gone=smoothstep(.8,1.,a)*1.05;
  let eat=n*.72+depth*.28;
  let left=smoothstep(gone-.06,gone+.02,eat)*step(.0001,1.05-gone);
  let dark=smoothstep(.03,.22,depth+(n2-.5)*.10)*.86*left;
  let ember=saturate(1.-abs(eat-gone-.03)/.05)*step(.02,gone)*smoothstep(.08,.3,depth);
  light+=ash*ember*.7*(1.-smoothstep(.9,1.,a));
  return vec4f(vec3f(.012,.012,.016)*dark+light*left,dark)*saturate((1.-distance/320.)*4.);
}`)

export function gashes(focus: T.Object3D, timing: Timeline, maps: Maps, bed: Stamp): Draw {
  const pos: number[] = [],
    coords: number[] = [],
    marks: number[] = [],
    indices: number[] = []
  const rng = random(6013)
  function patch(kind: number, r: number, w: number, angle: number, offset: number, life: number) {
    const seed = rng(),
      start = pos.length / 3
    const cells = (n: number) => 2 * Math.min(9, Math.max(1, Math.ceil(n / 1.2)))
    const nx = cells(r),
      nz = cells(w),
      side = nx + 1
    const x = Math.cos(angle),
      z = Math.sin(angle)
    for (let j = 0; j <= nz; j++)
      for (let i = 0; i <= nx; i++) {
        const u = i / nx,
          v = j / nz,
          a = offset + r * (2 * u - 1),
          b = w * (2 * v - 1)
        const dx = x * a - z * b,
          dz = z * a + x * b
        pos.push(dx, 0.03 + bed.height(dx, dz) - timing.target.y, -dz)
        coords.push(u, v)
        marks.push(kind, life, seed)
        const k = start + i + j * side
        if (i < nx && j < nz) indices.push(k, k + 1, k + side, k + 1, k + side + 1, k + side)
      }
  }
  patch(1, 0.95 * 24, 0.95 * 24, TAU * rng(), 0, 6.2)
  const spin = rng() * TAU
  for (let i = 0; i < 7; i++) {
    const angle = spin + (i * TAU) / 7 + (rng() - 0.5) * 28 * RAD
    const length = 24 * (0.7 + 0.45 * rng())
    patch(0, length * 0.31, (0.38 + 0.39 * rng()) * 0.5, angle, 24 * 0.35 + 0.5 * length, 2.4 + 2 * rng())
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(coords, 2))
  geo.setAttribute('mark', new T.Float32BufferAttribute(marks, 3))
  geo.setIndex(indices)
  const age = uniform(new T.Vector2())
  const atlas = texture(maps.GroundScar)
  const mat = surface(
    scarProgram(
      uv(),
      age,
      attribute('mark', 'vec3'),
      cameraPosition.sub(positionWorld).length(),
      atlas,
      atlas,
    ),
  )
  mat.polygonOffset = true
  mat.polygonOffsetFactor = mat.polygonOffsetUnits = -1
  const scars = mesh(focus, 'GroundScar', 2910, geo, mat)
  scars.layers.set(2)
  // SparkInterval suppresses the simultaneous flashes on the seven cuts.
  const power = uniform(0)
  const pulse = curve(0, 0.4, 0.3, 1, 1, 1.2)
  const tint = wgslFn(`
fn blastHeat(w:f32)->vec4f {
  return vec4f(vec3f(.49,.268,.25225)*w,0.);
}`)
  const heat = mesh(
    focus,
    'ScarSpark heat',
    3002,
    new T.PlaneGeometry(12.8, 12.8),
    surface(tint(texture(maps.GlowSoft).r.mul(power))),
  )
  heat.rotation.x = -Math.PI / 2
  heat.position.y = 0.08 - timing.target.y
  return (_, { pit, game }) => {
    scars.visible = pit >= 0 && pit < 6.2
    age.value.set(pit, game)
    heat.visible = pit >= 0 && pit < 0.2
    if (heat.visible) {
      power.value = 0.825 * (1 - pit / 0.2)
      heat.scale.setScalar(pulse(pit / 0.2))
    }
  }
}

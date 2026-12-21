import { LinearMipmapNearestFilter } from 'three/webgpu'
import {
  attribute,
  cameraFar,
  cameraNear,
  perspectiveDepthToViewZ,
  texture,
  viewportDepthTexture,
  wgslFn,
} from 'three/tsl'
import type { Frame, Host } from '../../stage/cast.ts'
import { Stream, V3, brake, frame, map, radians, sat, surface } from './stream.ts'

// The lunar plane is occulted by nearby meshes. Far buildings remain behind
// the apparent disc, just as in SC/FX/SwordMoon. The two halves have full UVs.
const lunar = wgslFn(/* wgsl */ `
fn swordMoon(uv:vec4f,scene:f32,v:f32,halo:f32)->vec4f{
  let fade=smoothstep(7.,8.5,scene)*uv.w;
  if(uv.z<-.5){
    let rgb=mix(vec3f(.3,.1,.7),vec3f(.55,.36,1.),smoothstep(.25,.95,halo))*.5;
    return vec4f(rgb*fade*halo,0.);
  }
  let p=(uv.xy-vec2f(.5))*2.;
  let r=saturate(length(p));
  let light=smoothstep(.024,.815,v);
  let lunar=mix(vec3f(.055,.051,.164),vec3f(.842,.819,1.052),light);
  let rgb=lunar*(.97-.42*pow(r,13.)+.076*(p.y-p.x))+vec3f(.21,.24,.56)*pow(r,81.);
  let a=fade*(1.-smoothstep(.993,1.,r));
  return vec4f(rgb*a,a);
}
`)
const slitLight = wgslFn(/* wgsl */ `
fn swordSeam(v:f32)->vec4f{
  let rgb=mix(vec3f(1.,.72,.96),vec3f(1.),smoothstep(.6,.85,v));
  return vec4f(rgb*9.*v*saturate(v*5.),0.);
}
`)

export async function moon(h: Host) {
  const moonSize = h.params.moonSize ?? 1
  const [disc, glow, slit] = await Promise.all([
    map('Lunar.png'),
    map('Glow.png', false),
    map('Slit.png', false),
  ])
  disc.minFilter = LinearMipmapNearestFilter
  disc.anisotropy = 1
  const depth = viewportDepthTexture()
  const eyeDepth = perspectiveDepthToViewZ(depth, cameraNear, cameraFar).negate()
  const mat = surface('Lunar relief')
  mat.depthTest = false
  const uv = attribute('sUV', 'vec4')
  mat.fragmentNode = lunar(uv, eyeDepth, texture(disc, uv.xy).r, texture(glow, uv.xy).r)
  const line = surface('Lunar seam')
  line.fragmentNode = slitLight(texture(slit, uv.xy).r)
  const plate = new Stream(mat, 91, 12),
    seam = new Stream(line, 124, 4)
  h.root.add(plate.mesh, seam.mesh)
  const x = new V3(),
    y = new V3(),
    z = new V3(),
    d = new V3(),
    u = new V3(),
    p = new V3(),
    center = new V3()
  // DropMoon clears the skill's transform immediately. The FxUnit lives for
  // another .4 scaled seconds. Only its lunar bodies fade on the unscaled clock.
  const remnant = new Map<number, { marks: Frame['marks']; vanish: number }>()
  let retained: Frame['marks'] | undefined,
    age = 0,
    vanish = 0
  for (const { marks: m } of h.samples) {
    if (m.moon) {
      retained = m
      age = vanish = 0
    } else if (retained) {
      age += m.clock.x
      vanish += m.clock.y / 0.25
      if (age < 0.4) remnant.set(m.game.z, { marks: retained, vanish: sat(vanish) })
      else retained = undefined
    }
  }
  function draw(f: Frame) {
    const tail = remnant.get(f.marks.game.z)
    const m = tail?.marks ?? f.marks
    if (m.moon) {
      const size = m.moonS.x * moonSize
      const split = brake(m.split.x)
      const alpha =
        sat((1 - Math.cbrt(sat((m.lunar.y - m.moon.y) / (9.2 * 0.9)))) * 2.5) *
        (1 - (tail?.vanish ?? sat(m.split.y)))
      if (f.source && !tail) {
        x.copy(m.moonR)
        y.copy(m.moonU)
        z.copy(m.moonF)
      } else {
        frame(
          x,
          y,
          z,
          d.copy(m.lunar).sub(f.camera.position),
          u.set(0, 1, 0).applyQuaternion(f.camera.quaternion),
        )
        x.applyAxisAngle(z, -m.shade.z * radians)
        y.applyAxisAngle(z, -m.shade.z * radians)
      }
      x.multiplyScalar(size)
      y.multiplyScalar(size)
      z.multiplyScalar(size)
      function quad(stream: Stream, part: number, width: number, y0: number, y1: number, dz: number) {
        const n = stream.count
        center.copy(m.moon).addScaledVector(z, dz)
        if (Math.abs(part) === 1)
          center.addScaledVector(x, part * 0.22 * split * m.split.z).addScaledVector(y, part * 0.07 * split)
        for (let j = 0; j < 4; j++) {
          const tx = j & 1,
            ty = j >> 1,
            py = ty ? y1 : y0
          p.copy(center)
            .addScaledVector(x, (tx * 2 - 1) * width)
            .addScaledVector(y, py)
          stream.add(
            p,
            tx,
            Math.abs(part) === 1 ? py * 0.5 + 0.5 : ty,
            part === -2 ? -1 : 0,
            alpha,
            1,
            1,
            1,
            1,
          )
        }
        stream.grid(n, 1, 1)
      }
      if (alpha > 0) {
        quad(plate, -2, 2.3, -2.3, 2.3, 0.3)
        quad(plate, 1, 1, 0, 1, 0)
        quad(plate, -1, 1, -1, 0, 0)
      }
      if (m.split.x >= 0) quad(seam, 0, 2.3, -0.025, 0.025, -0.05)
    }
    plate.flush()
    seam.flush()
  }
  function dispose() {
    plate.dispose()
    seam.dispose()
    disc.dispose()
    glow.dispose()
    slit.dispose()
    remnant.clear()
    depth.value.dispose()
  }
  return { draw, dispose }
}

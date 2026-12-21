import * as T from 'three/webgpu'
import {
  attribute,
  cameraFar,
  cameraNear,
  perspectiveDepthToViewZ,
  positionGeometry,
  screenCoordinate,
  screenSize,
  screenUV,
  vec4,
  viewportDepthTexture,
  wgslFn,
} from 'three/tsl'
import type { Frame, Host } from '../../stage/cast.ts'
import { Batch } from './geometry.ts'
import { surface } from './shaders.ts'
import type { Clock } from './shaders.ts'

const veilFrag = wgslFn(/* wgsl */ `
fn courtVeil(uv:vec2f, pixel:vec2f, size:vec2f, dep:f32, t:f32) -> vec4f {
  let p=(uv-vec2f(.5))*vec2f(size.x/size.y,1.);
  let distant=smoothstep(2.,17.,dep);
  let rim=smoothstep(.19,1.03,length(p));
  let k=.65+.18*smoothstep(1.,2.,t)-.37*smoothstep(6.4,7.4,t);
  let a=saturate(k*(.37+.58*distant)+.25*rim)*smoothstep(0.,.35,t)*(1.-smoothstep(8.66,9.485,t));
  let q=fract(pixel.xyx*vec3f(.1031,.103,.0973));
  let u=q+vec3f(dot(q,q.yzx+vec3f(33.33)));
  let grain=fract((u.x+u.y)*u.z);
  let tint=vec3f(.004,.011,.037)*(1.08-rim)+vec3f(grain*.001);
  return vec4f(tint*a,a);
}
`)

// ChromaWash's Frost dye, profile 1.
const frostWash = wgslFn(/* wgsl */ `
fn courtWash(p:vec2f, strength:f32, clock:f32) -> vec4f {
  let r=length(p);
  let t= -.9*clock;
  let drift=vec2f(.13,-.21)*t;
  let n=cwGrain(p*4.6+drift)*.66+cwGrain(p*12.5-drift)*.34-.5;
  let phi=atan2(p.y,p.x+.00001);
  let phase=phi*8.+r*.2+t;
  let lobe=.5+.5*cos(phase+n*1.4);
  let d=r*(1.13-.23*lobe)+.04*abs(sin(phase*1.5))-n*.24;
  let vein=.5+.5*cos(phase*2.+r*16.+n*5.);
  let pool=1.-smoothstep(.34,.75,d);
  let lip=smoothstep(.43,.56,d)*(1.-smoothstep(.58,.86,d));
  let wisp=smoothstep(.4,.8,vein+n)*smoothstep(.55,.68,d)*(1.-smoothstep(.7,.97,d));
  let haze=max(0.,mix(r,d,.27));
  let falloff=exp2(-5.74*haze*haze)*(1.-smoothstep(.67,1.,r));
  let alpha=falloff*(.84+.10*pool+.045*wisp+.057*lobe+.08*n)*saturate(strength)*.385;
  let c=mix(vec3f(.004,.021,.085),vec3f(.009,.134,.29),saturate(.24+.21*lip+.12*vein+.13*n));
  return vec4f(c*alpha,alpha);
}
fn cwHash(p:vec2f) -> f32 {
  let a=fract(p.xyx*vec3f(.1031,.11369,.13787));
  let b=a+vec3f(dot(a,a.yzx+vec3f(19.19)));
  return fract((b.x+b.y)*b.z);
}
fn cwGrain(p:vec2f) -> f32 {
  let a=floor(p); let f=fract(p); let u=f*f*(vec2f(3.)-2.*f);
  return mix(mix(cwHash(a),cwHash(a+vec2f(1.,0.)),u.x),
             mix(cwHash(a+vec2f(0.,1.)),cwHash(a+vec2f(1.)),u.x),u.y);
}
`)

export function underpaint(h: Host, cue: Clock) {
  const backdrop = surface('Night veil')
  const depth = viewportDepthTexture()
  const eyeDepth = perspectiveDepthToViewZ(depth, cameraNear, cameraFar).negate()
  backdrop.vertexNode = vec4(positionGeometry.xy, 0, 1)
  backdrop.fragmentNode = veilFrag(screenUV, screenCoordinate, screenSize, eyeDepth, cue)
  backdrop.depthTest = false
  const veil = new T.Mesh(new T.PlaneGeometry(2, 2), backdrop)
  veil.name = 'Court | night'
  veil.renderOrder = 10
  veil.layers.set(2)
  veil.frustumCulled = false

  const shader = surface('Frost wash')
  shader.fragmentNode = frostWash(attribute('courtUv', 'vec4').xy, attribute('courtFx', 'vec4').w, cue)
  const wash = new Batch('Frost wash', 65, 16, shader)
  const x = new T.Vector3(),
    y = new T.Vector3(),
    p = new T.Vector3(),
    dir = new T.Vector3()
  wash.mesh.layers.set(2)
  h.root.add(veil, wash.mesh)
  const S = T.MathUtils.smoothstep

  function draw(f: Frame, center: T.Vector3) {
    const t = cue.value
    veil.visible = t > 0 && t < 9.485
    const cast = 0.75 * S(t, 0.06, 0.54) * (1 - S(t, 1.94, 2.64))
    const impact = S(t, 6.48, 6.74)
    const rain = S(t, 4.56, 5.04) * (1 - S(t, 7.56, 9.16))
    if (cast >= 0.005) {
      p.copy(f.hero).setY(center.y + 0.1)
      wash.quad(p, x.set(4.6, 0, 0), y.set(0, 0, -4.6), 0, dir, cast)
    }
    if (rain > 0.005) {
      const r = 16 * (1.26 + 0.41 * impact)
      p.copy(center)
      p.y += 0.1
      wash.quad(p, x.set(r, 0, 0), y.set(0, 0, -r), 0, dir, rain * (0.72 + 0.18 * impact))
    }
    if (impact * rain > 0.005) {
      const cam = f.camera
      dir.set(0, 0, -1).applyQuaternion(cam.quaternion)
      p.copy(center)
      p.y += 4.1
      const distance = dir.dot(p) - dir.dot(cam.position)
      if (distance > cam.near) {
        const width = 6.1 * 1.12,
          height = 10.2 * 0.99
        const limit = distance * Math.tan((cam.fov * Math.PI) / 360)
        const k = Math.min(1, (limit * 1.16) / Math.max(width * 0.62, height))
        x.set(width * k, 0, 0).applyQuaternion(cam.quaternion)
        y.set(0, height * k, 0).applyQuaternion(cam.quaternion)
        p.addScaledVector(dir, 0.08 * height * k)
        wash.quad(p, x, y, 0, dir, 0.7 * impact * rain * S(k, 0.09, 0.48))
      }
    }
    wash.upload()
  }
  function dispose() {
    depth.value.dispose()
    veil.geometry.dispose()
    veil.material.dispose()
    veil.removeFromParent()
    wash.dispose()
  }
  return { draw, dispose, eyeDepth }
}

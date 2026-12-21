import * as T from 'three/webgpu'
import { attribute, uniform, wgslFn } from 'three/tsl'
import type { Frame } from '../../stage/cast.ts'
import { smooth, transparent } from './data.ts'
import type { Motion, Rotor } from './motion.ts'

const wash = wgslFn<T.Node[]>(`
fn bladeWash(uv:vec2f,brush:vec2f)->vec4f{
  let p=uv*2.-1.;
  let r=length(p);
  let t=brush.x;
  let drift=vec2f(.13,-.21)*t;
  let n=bladeGrain(p*4.6+drift)*.66+bladeGrain(p*12.5-drift)*.34-.5;
  let phase=atan2(p.y,p.x+.00001)*4.+r*13.+t;
  let lobe=.5+.5*cos(phase+n*1.4);
  let d=r*(1.1-.3*lobe)+.045*sin(phase*2.+r*6.+n*3.)-n*.24;
  let vein=.5+.5*cos(phase*2.+r*16.+n*5.);
  let pool=1.-smoothstep(.34,.75,d);
  let lip=smoothstep(.43,.56,d)*(1.-smoothstep(.58,.86,d));
  let wisp=smoothstep(.4,.8,vein+n)*smoothstep(.55,.68,d)*(1.-smoothstep(.7,.97,d));
  let haze=max(0.,mix(r,d,.27));
  let falloff=exp2(-5.74*haze*haze)*(1.-smoothstep(.67,1.,r));
  let alpha=brush.y*falloff*(.84+.10*pool+.045*wisp+.057*lobe+.08*n);
  let c=mix(vec3f(.003,.027,.065),vec3f(.005,.18,.23),saturate(.24+.21*lip+.12*vein+.13*n));
  return vec4f(c*alpha,alpha);
}
fn bladeGrain(p:vec2f)->f32{
  let i=floor(p);
  let q=fract(p);
  let f=q*q*(3.-2.*q);
  return mix(mix(bladeTintHash(i),bladeTintHash(i+vec2f(1.,0.)),f.x),
    mix(bladeTintHash(i+vec2f(0.,1.)),bladeTintHash(i+1.),f.x),f.y);
}
fn bladeTintHash(p:vec2f)->f32{
  var a=fract(p.xyx*vec3f(.1031,.11369,.13787));
  a+=dot(a,a.yzx+19.19);
  return fract((a.x+a.y)*a.z);
}`)

export function washLayer(root: T.Group, anchor: T.Group, m: Motion) {
  const plane = new T.PlaneGeometry(2, 2)
  function layer(name: string, parent: T.Group) {
    const mat = transparent(name)
    const brush = uniform(new T.Vector2())
    mat.fragmentNode = wash(attribute('uv', 'vec2'), brush)
    const mesh = new T.Mesh(plane, mat)
    mesh.name = mat.name
    mesh.renderOrder = 2905
    mesh.layers.set(2)
    parent.add(mesh)
    return { mesh, brush }
  }
  const blade = layer('ChromaWash / rotor', anchor)
  const air = layer('ChromaWash / air', root)
  blade.mesh.rotation.x = Math.PI * 0.5
  blade.mesh.scale.setScalar(1.58)
  const view = new T.Vector3()
  return {
    draw(f: Frame, s: Rotor) {
      const t = f.t + 1 / 60
      const alpha = 0.385 * smooth(0.02, 0.35, t) * (1 - smooth(0, 0.28, t - m.burst))
      blade.mesh.visible = air.mesh.visible = alpha > 0.001
      if (!air.mesh.visible) return
      const age = t < m.launch ? t : t - m.launch
      blade.brush.value.set(-8 * age, alpha * 0.87)
      const cam = f.camera
      const depth = -view.copy(s.p).applyMatrix4(cam.matrixWorldInverse).z
      if (depth <= cam.near) {
        air.mesh.visible = false
        return
      }
      const w = s.r * 1.43 * 1.12,
        h = s.r * 0.4 * 0.99
      const k = Math.min(
        1,
        (depth * 1.16) / (cam.projectionMatrix.elements[5] * Math.max(0.001, w * 0.62, h)),
      )
      cam.getWorldDirection(view)
      air.mesh.position.copy(s.p).addScaledVector(view, 0.08 * h * k)
      air.mesh.quaternion.copy(cam.quaternion)
      air.mesh.scale.set(w * k, h * k, 1)
      air.brush.value.set(-8 * age, 0.5 * alpha * smooth(0.09, 0.48, k))
    },
    dispose() {
      blade.mesh.material.dispose()
      air.mesh.material.dispose()
      plane.dispose()
    },
  }
}

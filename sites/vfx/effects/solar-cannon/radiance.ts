import * as T from 'three/webgpu'
import * as K from 'three/tsl'
import { layer } from './mesh.ts'
import { distanceAlong, life, smooth, up, V } from './state.ts'
import type { SolarState } from './state.ts'
import type { Host, Frame } from '../../stage/cast.ts'

const amber = /* wgsl */ `
fn amberWash(p:vec2f,params:vec2f) -> vec4f {
    let r=length(p);
    let t=params.x*3.8;
    let drift=vec2f(.13,-.21)*t;
    let n=washGrain(p*4.6+drift)*.66+washGrain(p*12.5-drift)*.34-.5;
    let phi=atan2(p.y,p.x+.00001);
    let phase=phi*3.-r*10.+t;
    let lobe=.5+.5*cos(phase+n*1.4);
    let d=r*(1.10-.30*lobe)+.045*sin(phase*2.+r*6.+n*3.)-n*.24;
    let vein=.5+.5*cos(phase*2.+r*16.+n*5.);
    let pool=1.-smoothstep(.34,.75,d);
    let lip=smoothstep(.43,.56,d)*(1.-smoothstep(.58,.86,d));
    let wisp=smoothstep(.4,.8,vein+n)*smoothstep(.55,.68,d)*(1.-smoothstep(.7,.97,d));
    let haze=max(0.,mix(r,d,.27));
    let falloff=exp2(-5.74*haze*haze)*(1.-smoothstep(.67,1.,r));
    let mask=falloff*(.84+.10*pool+.045*wisp+.057*lobe+.08*n);
    let c=mix(vec3f(.072,.008,.018),vec3f(.30,.045,.009),saturate(.24+.21*lip+.12*vein+.13*n));
    let alpha=mask*params.y*.385;
    return vec4f(c*alpha,alpha);
}
fn washHash(p:vec2f) -> f32 {
    var a=fract(p.xyx*vec3f(.1031,.11369,.13787));
    a+=vec3f(dot(a,a.yzx+vec3f(19.19)));
    return fract((a.x+a.y)*a.z);
}
fn washGrain(p:vec2f) -> f32 {
    let i=floor(p);
    var f=fract(p);
    f=f*f*(vec2f(3.)-2.*f);
    return mix(mix(washHash(i),washHash(i+vec2f(1.,0.)),f.x),
        mix(washHash(i+vec2f(0.,1.)),washHash(i+vec2f(1.)),f.x),f.y);
}
`

const contact = /* wgsl */ `
fn contactFrag(p:vec2f,beatParam:vec3f) -> vec4f {
    let t=beatParam.x;
    let gate=beatParam.y;
    let r=length(p);
    let n=p/max(.0001,r);
    let a=atan2(n.y,n.x+.00001);
    let lobe=.013*sin(5.*a+t*16.)+.009*sin(11.*a-t*25.)+.006*sin(17.*a+18.*t);
    let beat=.92+.058*sin(28.*t)+.032*sin(56.3*t);
    let d=r+lobe*smoothstep(.03,.17,r);
    let pin=1.-smoothstep(.042,.135,d);
    let amber=1.-smoothstep(.099,.165,d);
    let filament=exp2(-pow(abs(d-.147+.009*sin(a*9.-24.*t))*88.,2.));
    let rim=exp2(-pow(abs(d-.202-lobe*.72)*49.,2.));
    let heat=exp2(-r*r*23.);
    let eclipse=(1.-smoothstep(.227,.39,d))*.985;
    var rays=streak(p,.019,1.)*7.8+streak(vec2f(dot(p,vec2f(.36,.933)),dot(p,vec2f(-.933,.36))),.021,.77)*3.35;
    rays+=streak(vec2f(dot(p,vec2f(.72,-.694)),dot(p,vec2f(.694,.72))),.012,.54)*1.3;
    let splinter=pow(saturate(.5+.5*sin(19.*a+2.6*sin(7.*a)+t*4.8)),12.);
    let reach=.39+.15*sin(13.*a+t*13.)+.12*cos(8.*a-t*21.);
    rays+=splinter*4.3*saturate(1.-r/max(.22,reach*1.21));
    let u=fract(t*4.7);
    let front=.21+.53*u*(2.-u);
    let corona=exp2(-pow(abs(d-front)*34.,2.))*u*(1.-u)*(1.2+.88*sin(6.*a+t*21.));
    let gold=vec3f(1.,.325,.028);
    var energy=vec3f(5.8,3.1,.99)*pin+vec3f(2.26,.54,.025)*amber;
    energy+=gold*.88*(rim*(.42+.29*sin(a*3.+t*12.))+.12*heat+corona+.85*filament);
    let spark=.58+.42*smoothstep(.12,.36,r);
    energy+=mix(vec3f(.68,.265,.048),vec3f(.62,.135,.026),smoothstep(.19,.76,r))*spark*rays;
    energy+=vec3f(.104,.017,.001)*exp2(-r*r*5.3);
    return vec4f(energy*gate*(beat+.34*beatParam.z)*(1.-smoothstep(.83,1.,r)),eclipse*gate);
}
fn streak(p:vec2f,width:f32,span:f32) -> f32 {
    let d=abs(p.y)/max(.001,width*(1.-.72*saturate(abs(p.x)/span)));
    return exp2(-d*d)*pow(saturate(1.-abs(p.x)/span),1.55);
}
`

export function radiance(h: Host) {
  const chargeSize = h.params.chargeSize ?? 1
  const beamWidth = h.params.beamWidth ?? 1
  const impactSize = h.params.impactSize ?? 1
  const quad = new T.PlaneGeometry(2, 2)
  const local = K.varying(K.positionGeometry.xy)
  function panel(name: string, order: number, frag: T.Node) {
    const m = layer(name)
    m.fragmentNode = frag
    const mesh = new T.Mesh(quad, m)
    mesh.name = name
    mesh.renderOrder = order
    mesh.visible = false
    h.root.add(mesh)
    return mesh
  }
  const wash = K.wgslFn<T.Node[]>(amber)
  const low = K.uniform(new T.Vector2()),
    high = K.uniform(new T.Vector2()),
    beat = K.uniform(new V())
  const inlet = panel('Amber | palm', 2905, wash(local, low))
  const outlet = panel('Amber | beam', 2905, wash(local, high))
  const spot = panel('Solar | impact nucleus', 3086, K.wgslFn<T.Node[]>(contact)(local, beat))
  const key = new T.PointLight(new T.Color(1, 0.645, 0.324).convertSRGBToLinear(), 0, 5.5)
  const spill = new T.PointLight(new T.Color(1, 0.68, 0.38).convertSRGBToLinear(), 0, 11)
  key.name = 'Qigong | palm'
  spill.name = 'Qigong | throw'
  h.root.add(key, spill)
  const look = new V(),
    v = new V()
  const onset = h.samples.find(s => s.marks.contact)?.t ?? 0

  function air(
    f: Frame,
    mesh: T.Mesh,
    params: T.Vector2,
    pos: T.Vector3,
    width: number,
    height: number,
    strength: number,
    age: number,
  ) {
    const c = f.camera
    const depth = distanceAlong(pos, c.position, look)
    if (depth <= c.near) return
    width *= 1.12
    height *= 0.99
    const limit = depth / c.projectionMatrix.elements[5]
    const k = Math.min(1, (limit * 1.16) / Math.max(0.001, width * 0.62, height))
    strength *= smooth(0.09, 0.48, k)
    if (strength < 0.005) return
    mesh.visible = true
    mesh.position.copy(pos).addScaledVector(look, 0.08 * height * k)
    mesh.quaternion.copy(c.quaternion)
    mesh.scale.set(width * k, height * k, 1)
    params.set(age, strength)
  }

  function lamp(i: number, light: T.PointLight) {
    const offset = 4 * i
    light.position.toArray(h.state.lamps.value.elements, offset)
    h.state.lamps.value.elements[offset + 3] = 1 / (light.distance * light.distance)
    const c = h.state.colors.value.elements
    c[offset] = light.intensity * light.color.r
    c[offset + 1] = light.intensity * light.color.g
    c[offset + 2] = light.intensity * light.color.b
  }
  return {
    draw(f: Frame, q: SolarState) {
      // Nyx uses charge to enable the four physical lamps. The arena's
      // default blue aura also scales with this channel, so keep it dim.
      h.state.charge.value = q.active ? Math.min(0.0001, q.energy) : 0
      if (q.active) h.state.target.value.copy(q.emitter)
      h.state.lamps.value.elements.fill(0)
      h.state.colors.value.elements.fill(0)
      inlet.visible = outlet.visible = spot.visible = false
      if (!q.active) {
        key.intensity = spill.intensity = 0
        return
      }
      const { camera: c, marks: m } = f
      const { x: age, y: charge, z: shot } = q.clock
      c.getWorldDirection(look)
      const flicker = 1 + 0.056 * Math.sin(age * 12) + 0.043 * Math.sin(age * 19.3)
      key.position.copy(q.emitter).addScaledVector(q.cameraRight, 0.105).addScaledVector(up, 0.07)
      key.intensity = (q.fire ? 2.87 : 1.66) * q.energy * flicker
      spill.position.copy(q.emitter)
      if (q.fire) spill.position.addScaledVector(q.axis, 4.3)
      else spill.position.addScaledVector(q.cameraRight, -0.82).addScaledVector(q.cameraDir, 1.35)
      spill.intensity = (q.fire ? 26.5 + 7 * q.pulse : 6.2) * q.energy
      lamp(0, key)
      lamp(1, spill)

      const pushed = smooth(0, 0.12, shot)
      const scale = q.fire
        ? (1 + 0.45 * pushed) * beamWidth
        : (0.55 + 0.7 * smooth(0, 1, charge)) * T.MathUtils.lerp(chargeSize, 1, q.clock.w)
      const tail = 1 - smooth(life * 0.6, life, shot)
      air(f, inlet, low.value, q.anchor, scale * 1.42, scale * 1.09, 0.87 * smooth(0, 0.19, age) * tail, age)
      if (pushed > 0)
        air(
          f,
          outlet,
          high.value,
          v.copy(q.anchor).addScaledVector(q.axis, 3.4),
          2.15 * beamWidth,
          1.45 * beamWidth,
          0.56 * pushed * tail,
          age,
        )

      if (!q.fire || !m.contact) return
      const z = distanceAlong(m.contact, c.position, look)
      if (z < 1.05) return
      const offset = Math.min(1.42, 0.044 * z)
      const elapsed = Math.max(0, f.t - onset)
      if (m.beat) beat.value.copy(m.beat)
      else beat.value.set(elapsed, 1 - smooth(0.79, 1, shot / life), Math.exp(-elapsed * 13))
      const size = T.MathUtils.lerp(0.365, 0.305, T.MathUtils.clamp((z - 10) / 175, 0, 1))
      const radius =
        m.spot && f.source
          ? m.spot.x * 0.5
          : ((size * (z - offset)) / c.projectionMatrix.elements[5]) * (1 + 0.105 * beat.value.z)
      spot.position.copy(m.contact).lerp(c.position, offset / z)
      spot.quaternion.copy(c.quaternion)
      spot.scale.set(radius * impactSize, radius * impactSize, 1)
      spot.visible = true
    },
    dispose() {
      h.state.charge.value = 0
      h.state.lamps.value.elements.fill(0)
      h.state.colors.value.elements.fill(0)
      for (const mesh of [inlet, outlet, spot]) {
        mesh.removeFromParent()
        mesh.material.dispose()
      }
      quad.dispose()
      for (const light of [key, spill]) {
        light.removeFromParent()
        light.dispose()
      }
    },
  }
}

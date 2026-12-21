import * as T from 'three/webgpu'
import {
  attribute,
  cameraViewMatrix,
  cameraProjectionMatrix,
  Fn,
  texture,
  uniform,
  varyingProperty,
  vec4,
  wgslFn,
} from 'three/tsl'
import { bindings, transparent } from './data.ts'
import type { Bank } from './data.ts'
import type { Motion, Rotor } from './motion.ts'

function seeds(count: number) {
  const max = 2147483647
  const state = new Float64Array(56)
  let prev = 161803398 - 12345,
    next = 1
  state[55] = prev
  for (let i = 1; i < 55; i++) {
    const j = (21 * i) % 55
    state[j] = next
    next = prev - next
    if (next < 0) next += max
    prev = state[j]
  }
  for (let i = 0; i < 4; i++)
    for (let j = 1; j <= 55; j++) {
      state[j] -= state[1 + ((j + 30) % 55)]
      if (state[j] < 0) state[j] += max
    }
  const result = new Float32Array(count * 4)
  let a = 0,
    b = 21
  for (let i = 0; i < result.length; i++) {
    a = (a % 55) + 1
    b = (b % 55) + 1
    let value = state[a] - state[b]
    if (value === max) value--
    if (value < 0) value += max
    state[a] = value
    result[i] = value / max
  }
  return result
}
const vertex = wgslFn<T.Node[]>(`
fn bladeMotes(corner:vec3f,seed:vec4f,clock:vec4f,emitter:vec3f,view:mat4x4f,
              projection:mat4x4f,hist:texture_2d<f32>)->mat4x4f{
  let trail=clock.w>.5;
  let limits=select(vec4f(.6,1.2,.008,.024),vec4f(.3,.8,.02,.06),trail);
  let life=mix(limits.x,limits.y,seed.w);
  let age=fract((clock.x+seed.z*life*7.+seed.x*life)/life);
  let born=clock.x-age*life;
  if(born<clock.y || born>clock.z){return mat4x4f(vec4f(0.,0.,-1.,1.),vec4f(0.),vec4f(0.),vec4f(0.));}
  let position=windMote(seed,age,life,emitter,trail,hist);
  let prev=windMote(seed,max(0.,age-.03),life,emitter,trail,hist);
  let size=mix(limits.z,limits.w,fract(seed.y*7.31+seed.z))
    *saturate(age/select(.1,.05,trail))*saturate((1.-age)/select(.4,.7,trail));
  var eye=(view*vec4f(position,1.)).xyz;
  let vel=(view*vec4f(position-prev,0.)).xy;
  let speed=length(vel);
  let len=size+select(.4,.25,trail)*speed;
  let axis=select(vec2f(1.,0.),vel/max(speed,1e-5),speed>1e-5);
  eye+=vec3f(axis*corner.x*len+vec2f(-axis.y,axis.x)*corner.y*size,0.);
  let fade=saturate(age/select(.25,.05,trail))*saturate((1.-age)/select(.15,.6,trail));
  let flicker=.75-.25*sin(clock.x*(20.+seed.x*30.)+seed.y*50.);
  let col=mix(vec3f(.22,.86,1.),vec3f(.86,.98,1.),seed.x)*select(2.6,2.4,trail)*flicker;
  return mat4x4f(projection*vec4f(eye,1.),vec4f(col,fade),vec4f(0.),vec4f(0.));
}
fn windMote(seed:vec4f,age:f32,life:f32,emitter:vec3f,trail:bool,hist:texture_2d<f32>)->vec3f{
  let h=seed.x*2.-1.;
  let a=seed.y*6.28318530718;
  let r=sqrt(saturate(1.-h*h));
  let dir=vec3f(r*cos(a),h,r*sin(a));
  let t=age*life;
  let wobble=sin(t*(vec3f(3.1,2.3,2.7)+seed.xzy*4.)+seed.ywx*40.);
  let flip=vec3f(1.,1.,-1.);
  if(!trail){
    let theta=1.3*6.28318530718*age*age*(seed.w*.8+.6);
    let k=mix(2.,6.5,seed.z)*pow(1.-age,2.2);
    let cs=cos(theta);
    let sn=sin(theta);
    let point=vec3f(dir.x*cs+dir.z*sn,dir.y,-dir.x*sn+dir.z*cs);
    return emitter+flip*(k*point+wobble*.25*age);
  }
  let f=clamp(t*30.,0.,30.999);
  let i=i32(f);
  let p=mix(textureLoad(hist,vec2i(i,0),0).xyz,textureLoad(hist,vec2i(i+1,0),0).xyz,fract(f));
  let radius=mix(.4,4.2,seed.z)*(.25+.75*age)+.8*t;
  return p+flip*(dir*radius+wobble*.5*age)-vec3f(0.,.30*t*t,0.);
}`)
const fragment = wgslFn<T.Node[]>(`
fn dotShade(u:vec2f,c:vec4f,tex:texture_2d<f32>,s:sampler)->vec4f{
  let alpha=saturate(textureSample(tex,s,u).x*c.a);
  return vec4f(c.rgb*alpha,alpha);
}`)

export function motes(root: T.Group, bank: Bank, m: Motion, density: number) {
  if (density <= 0) return { draw() {}, dispose() {} }
  const path = new Float32Array(32 * 4)
  const history = new T.DataTexture(path, 32, 1, T.RGBAFormat, T.FloatType)
  history.needsUpdate = true
  const points = Array.from({ length: 32 }, (_, i) => m.sample(Math.min(m.cut, m.launch + i / 30)).p)
  const from = m.sample(m.launch - 1 / 60).p
  const centre = uniform(new T.Vector3())
  const base = m.first.marks.game?.x ?? m.first.marks.bladeClock?.x ?? 0
  function field(count: number, start: number, stop: number, isTrail: boolean) {
    const geometry = new T.InstancedBufferGeometry()
    geometry.setAttribute('position', bank.meshes.Quad.getAttribute('position'))
    geometry.setAttribute('uv', bank.meshes.Quad.getAttribute('uv'))
    geometry.setIndex(bank.meshes.Quad.getIndex())
    geometry.setAttribute('spawn', new T.InstancedBufferAttribute(seeds(count), 4))
    geometry.instanceCount = count
    const material = transparent(isTrail ? 'fly trail' : 'convergence', true)
    const clock = uniform(new T.Vector4(0, base + start, base + stop, +isTrail))
    const colour = varyingProperty('vec4')
    const tex = texture(history)
    material.vertexNode = Fn(() => {
      const out = (
        vertex(
          attribute('position', 'vec3'),
          attribute('spawn', 'vec4'),
          clock,
          centre,
          cameraViewMatrix,
          cameraProjectionMatrix,
          tex,
        ) as T.Node<'mat4'>
      ).toVar()
      colour.assign(out.mul(vec4(0, 1, 0, 0)))
      return out.mul(vec4(1, 0, 0, 0))
    })()
    material.fragmentNode = fragment(attribute('uv', 'vec2'), colour, ...bindings(bank.maps.Glow))
    const mesh = new T.Mesh(geometry, material)
    mesh.name = material.name
    mesh.frustumCulled = false
    mesh.renderOrder = 3110
    root.add(mesh)
    return { mesh, clock: clock.value }
  }
  const charge = field(Math.round(1800 * density), m.convergeStart, m.launch, false)
  const trail = field(Math.round(2200 * density), m.launch, m.cut, true)
  return {
    draw(t: number, rotor: Rotor) {
      charge.mesh.visible = t >= m.convergeStart && t < m.launch + 1.2
      trail.mesh.visible = t >= m.launch && t < m.cut + 0.8
      if (charge.mesh.visible) {
        centre.value.copy(t < m.launch ? rotor.p : from)
        charge.clock.x = rotor.time
      }
      if (trail.mesh.visible) {
        trail.clock.x = rotor.time
        const k = Math.max(0, Math.floor((t - m.launch - 1 / 60) * 30 + 0.00001))
        rotor.p.toArray(path, 0)
        for (let i = 1; i < 32; i++) points[Math.min(31, Math.max(0, k - i + 1))].toArray(path, i * 4)
        history.needsUpdate = true
      }
    },
    dispose() {
      history.dispose()
      for (const f of [charge, trail]) {
        f.mesh.geometry.dispose()
        f.mesh.material.dispose()
      }
    },
  }
}

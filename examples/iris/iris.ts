import * as T from 'three/webgpu'
import {
  Fn,
  float,
  instanceIndex,
  normalView,
  positionLocal,
  positionView,
  screenUV,
  storage,
  uniform,
  uv,
  vec3,
  vec4,
  wgslFn,
} from 'three/tsl'
import { defineEffect } from '@threert/vfx/webgpu'

// The preview host supplies the same opaque snapshot a game would provide.
export const previewPipeline = true
export const previewExtent = 1.18
const count = 2048
const tau = Math.PI * 2

// Three-dimensional tapered strips with an independently shaded cutting edge.
function petals(n: number, radius: number, span: number, width: number, depth: number) {
  const positions: number[] = [],
    coords: number[] = [],
    indices: number[] = []
  const segments = 96
  for (let petal = 0; petal < n; petal++) {
    for (let step = 0; step <= segments; step++) {
      const u = step / segments,
        tip = Math.sin(Math.PI * u) ** 0.7
      const a = (tau * petal) / n + span * u
      const r = radius * (0.74 + 0.32 * Math.sin(Math.PI * u * 0.82))
      const k = positions.length / 3
      for (const edge of [-1, 1]) {
        const w = width * tip * edge
        positions.push(
          (r + w) * Math.cos(a),
          (r + w) * Math.sin(a),
          depth * Math.sin(tau * u - 0.5) + w * 0.8,
        )
        coords.push(u, (edge + 1) / 2)
      }
      if (step) indices.push(k - 2, k - 1, k, k, k - 1, k + 1)
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(coords, 2))
  g.setIndex(indices)
  return g
}

const filament = wgslFn<T.Node[]>(`
fn filament(p:vec2f,t:f32,ink:vec3f)->vec4f{
  let v=p.y;
  let edge=exp(-1250.*(v-0.91)*(v-0.91));
  let glint=pow(max(0.,cos(p.x*9.-t*5.)),14.);
  let lines=pow(0.5+0.5*sin(74.*v+3.*sin(p.x*9.-t)),5.);
  let f=pow(sin(3.14159*clamp(p.x,0.,1.)),0.55);
  let power=f*(0.028+0.18*lines+0.18*v*v+edge*(1.3+3.*glint)+0.6*exp(-1260.*(v-.16)*(v-.16)));
  return vec4f(ink*power+vec3f(glint*edge),1.);
}`)

const iris = wgslFn<T.Node[]>(`
fn iris(n:vec2f,t:f32)->vec3f{
 let r=length(n);
 let a=atan2(n.y,n.x+.00001);
 let spiral=a+2.2*r-t*.53;
 let ray=pow(.5+.5*cos(23.*spiral+sin(11.*a+t)),6.);
 let ring=exp(-500.*(r-.39)*(r-.39));
 let spokes=pow(.5+.5*cos(7.*a-t),16.)*exp(-15.*r);
 let pupil=exp(-370.*r*r);
 let glow=.27*exp(-16.*r*r)+.25*exp(-40.*(r-.42)*(r-.42));
 return vec3f(.12,.53,1.9)*(.52*ring+glow+ray*.27*exp(-9.*(r-.58)*(r-.58)))
     +vec3f(4.,2.3,.81)*(pupil+spokes+ring*.24);
}`)

const orbit = wgslFn<T.Node[]>(`
fn orbit(i:f32, t:f32, seed:f32)->vec4f{
  let a=fract(i*.61803399+seed*.007);
  let b=fract(i*.75487766);
  let phase=fract(a+t*(.14+b*.26));
  let arm=floor(b*7.)*.8975979;
  let r=.28+phase*(.44+.32*fract(i*.193));
  let theta=arm+t*.65+phase*2.2+.075*sin(i*125.);
  let p=vec3f(cos(theta)*r,sin(theta)*r,.24*sin(phase*6.28+arm)+.15*cos(i*81.));
  return vec4f(p,(.002+.004*fract(i*.723))*sin(phase*3.14159));
}`)

export default defineEffect({
  id: 'TidalIris',
  duration: 3,
  params: { speed: 1 },
  prepare({ renderer, pipeline }) {
    if (!renderer || !pipeline) throw Error('TidalIris requires a renderer and a scene pipeline')
    const shell = new T.SphereGeometry(0.327, 64, 40)
    const blue = petals(7, 0.82, 1.76, 0.083, 0.19)
    const gold = petals(5, 0.6, 2.2, 0.044, 0.24)
    const rim = petals(3, 0.376, 3.6, 0.021, 0.067)
    const dust = new T.InstancedBufferGeometry()
    dust.setAttribute('position', new T.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 0, 1.8, 0], 3))
    dust.instanceCount = count
    return {
      renderer,
      pipeline,
      shell,
      blue,
      gold,
      rim,
      dust,
      dispose() {
        for (const geometry of [shell, blue, gold, rim, dust]) geometry.dispose()
      },
    }
  },
  create({ resources, seed }) {
    const { renderer, pipeline } = resources
    const object = new T.Group()
    const clock = uniform(0)
    const ice = vec3(0.12, 1.45, 2.9),
      amber = vec3(3.7, 1.36, 0.27)
    function arc(g: T.BufferGeometry, ink: T.Node<'vec3'>) {
      const m = new T.MeshBasicNodeMaterial({
        side: T.DoubleSide,
        depthWrite: false,
        transparent: true,
        blending: T.AdditiveBlending,
      })
      m.forceSinglePass = true
      m.fragmentNode = filament(uv(), clock, ink)
      const mesh = new T.Mesh(g, m)
      object.add(mesh)
      return mesh
    }
    const blue = arc(resources.blue, ice),
      gold = arc(resources.gold, amber),
      rim = arc(resources.rim, vec3(1.6, 3, 4))
    const glass = new T.MeshBasicNodeMaterial()
    const q = screenUV.add(normalView.xy.mul(0.027)).clamp(0.001, 0.999)
    const color = pipeline.inputs.sceneColor(q)
    const depth = pipeline.inputs.sampleSceneDepth(q)
    const gap = depth.add(positionView.z).max(0).mul(0.35).min(1)
    const fresnel = normalView.z.abs().oneMinus().pow(2)
    glass.fragmentNode = vec4(
      color.rgb
        .mul(0.28)
        .add(ice.mul(fresnel).mul(0.4))
        .add(amber.mul(gap).mul(0.029))
        .add(iris(normalView.xy, clock) as T.Node<'vec3'>),
      1,
    )
    const pearl = new T.Mesh(resources.shell, glass)
    object.add(pearl)

    // Dispatch once per simulation step. All views read the same storage.
    const field = new T.StorageBufferAttribute(count, 4)
    const writer = storage(field, 'vec4', count)
    const phase = uniform(seed % 997)
    const compute = Fn(() => {
      writer.element(instanceIndex).assign(orbit(float(instanceIndex), clock, phase))
    })().compute(count)
    const point = storage(field, 'vec4', count).toReadOnly().element(instanceIndex)
    const sparks = new T.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
    })
    sparks.positionNode = positionLocal.mul(point.w).add(point.xyz)
    sparks.fragmentNode = vec4(2.7, 1.5, 0.51, 1)
    const dust = new T.Mesh(resources.dust, sparks)
    dust.frustumCulled = false
    object.add(dust)
    const unroute = pipeline.route(object, 'effects')
    return {
      object,
      update({ time, release, params }) {
        const t = time * params.speed
        const rise = T.MathUtils.smoothstep(time, 0, 0.52)
        const fall = 1 - T.MathUtils.smoothstep(time, 2.35, 3)
        const pulse = 1 + 0.17 * Math.exp(-(((time - 0.54) / 0.15) ** 2))
        object.scale.setScalar(Math.max(0.001, rise * fall * pulse * (1 - release)))
        clock.value = t
        blue.rotation.set(0.42 * Math.sin(t), 0.45, t * 0.73)
        gold.rotation.set(-0.54, 0.34 * Math.sin(t), -t * 1.23)
        rim.rotation.z = t * 2.11
        renderer.compute(compute)
      },
      dispose() {
        unroute()
        for (const m of [blue.material, gold.material, rim.material, glass, sparks]) m.dispose()
        compute.dispose()
        field.dispose()
      },
    }
  },
})

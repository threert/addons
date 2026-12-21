import * as T from 'three/webgpu'
import * as K from 'three/tsl'
import { layer } from './mesh.ts'
import type { Host, Frame } from '../../stage/cast.ts'

export const incision = /* wgsl */ `
fn incision(data:vec3f,params:vec4f,dist:f32,tex:texture_2d<f32>,rep:sampler) -> vec4f {
    let age=params.x;
    let wrapped=params.y<0.;
    let a=saturate(age/select(2.6,2.4,wrapped));
    let seed=params.z;
    let angle=atan2(data.y,data.x);
    let uv=vec2f(.5+angle*abs(params.y),data.z);
    let depth=textureSample(tex,rep,select(vec2f(.5,data.z),uv,wrapped)).r;
    let nuv=1.7*uv+seed*vec2f(3.71,1.93);
    let n=textureSample(tex,rep,nuv).a;
    let n2=textureSample(tex,rep,nuv*2.3+vec2f(.37)).a;
    let flash=exp(-age*9.);
    let shrink=smoothstep(.30,.95,a);
    let th=mix(.2,.3,saturate(age/.25))+.56*shrink;
    let e=smoothstep(th,th+.10,depth+(n-.5)*(.10+.5*shrink))*(1.-smoothstep(.86,.97,a));
    let core=smoothstep(th+.16,th+.34,depth)*.85*mix(1.,.35,shrink);
    let breathe=1.-.3*(.5+.5*sin(params.w*(7.+5.*seed)+seed*40.+n2*9.))*saturate(age*3.);
    let hue=select(vec3f(1.,.52,.12),vec3f(1.,.58,.21),wrapped);
    let energy=mix(hue,vec3f(1.15),core);
    var light=energy*e*(5.44*mix(1.,.6,shrink)+5.*flash)*breathe;
    light+=hue*depth*(1.-smoothstep(.35,.92,a))*(.5+.5*n)*1.5*(1.+3.*flash);
    let bloom=saturate(1.-abs(uv.y-.5)*2.6)*.35*select(1.,sin(3.14159*saturate(uv.x)),wrapped);
    light+=hue*bloom*bloom*flash*.9;
    let gone=smoothstep(.8,1.,a)*1.05;
    let eat=.72*n+.28*depth;
    let left=smoothstep(gone-.06,gone+.02,eat)*step(.0001,1.05-gone);
    let inside=step(max(abs(uv.x-.5),abs(uv.y-.5)),.5);
    let fade=saturate((1.-dist/320.)*4.)*select(.69-.59*smoothstep(.33,.68,a),.98*inside,wrapped);
    let dark=.86*smoothstep(.03,.22,depth+(n2-.5)*.1)*left*fade;
    let ember=saturate(1.-abs(eat-gone-.03)/.05)*step(.02,gone)*smoothstep(.08,.30,depth);
    light+=hue*ember*.7*(1.-smoothstep(.9,1.,a));
    return vec4f(vec3f(.00093,.00093,.00124)*dark+light*fade*left,dark);
}
`

export async function seams(h: Host, source: T.Texture) {
  const response = await fetch('fx/qi/Seam.bin')
  if (!response.ok) throw Error('Missing incision geometry')
  const data = new Float32Array(await response.arrayBuffer())
  const tex = K.texture(source)
  const fragmentNode = K.wgslFn<T.Node[]>(incision)
  const flip = new T.Matrix4().makeScale(1, 1, -1)
  let at = 1
  const items = Array.from({ length: data[0] }, () => {
    const start = data[at++],
      end = data[at++],
      scale = data[at++],
      seed = data[at++]
    const frames = data[at++],
      vertices = data[at++]
    const point = new T.Vector3().fromArray(data, at)
    at += 3
    const site = { birth: start + 1 / 60, point, size: data[at++], seed }
    const poses = Array.from({ length: frames }, () => {
      const t = data[at++]
      const matrix = new T.Matrix4().fromArray(data, at).premultiply(flip)
      at += 16
      return { t, matrix }
    })
    const g = new T.BufferGeometry()
    const buffer = new T.InterleavedBuffer(data.subarray(at, at + vertices * 6), 6)
    at += vertices * 6
    g.setAttribute('position', new T.InterleavedBufferAttribute(buffer, 3, 0))
    g.setAttribute('seamData', new T.InterleavedBufferAttribute(buffer, 3, 3))
    const mat = layer('Qigong | stone incision')
    const clock = K.uniform(new T.Vector4(0, scale, seed, 0))
    mat.polygonOffset = true
    mat.polygonOffsetFactor = -1
    mat.polygonOffsetUnits = -1
    mat.fragmentNode = fragmentNode(
      K.attribute('seamData', 'vec3'),
      clock,
      K.positionWorld.distance(K.cameraPosition),
      tex,
      K.sampler(tex),
    )
    const mesh = new T.Mesh(g, mat)
    mesh.name = 'Solar | cut lip'
    mesh.visible = false
    mesh.renderOrder = 2910
    mesh.matrixAutoUpdate = false
    h.root.add(mesh)
    return { mesh, start, end, poses, clock: clock.value, site }
  })
  return {
    sites: items.map(item => item.site),
    draw(f: Frame) {
      for (const { mesh, start, end, poses, clock } of items) {
        mesh.visible = f.t >= start - 0.00001 && f.t < end
        if (!mesh.visible) continue
        let i = 0
        while (i + 1 < poses.length && poses[i + 1].t <= f.t + 0.00001) i++
        mesh.matrix.copy(poses[i].matrix)
        mesh.matrixWorldNeedsUpdate = true
        clock.x = f.t - start + 1 / 60
        clock.w = f.marks.game?.x ?? f.t
      }
    },
    dispose() {
      for (const { mesh } of items) {
        mesh.removeFromParent()
        mesh.geometry.dispose()
        mesh.material.dispose()
      }
    },
  }
}

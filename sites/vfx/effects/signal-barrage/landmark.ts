import * as T from 'three/webgpu'
import { attribute, cameraPosition, normalWorld, positionWorld, screenUV, wgslFn } from 'three/tsl'
import type { Host } from '../../stage/cast.ts'

function edgeDistances(g: T.BufferGeometry) {
  const vertices = g.getAttribute('position'),
    tris = g.index
  if (!tris) return false
  const data = new Float32Array(vertices.count * 8).fill(1000)
  const a = new T.Vector3(),
    b = new T.Vector3(),
    r = new T.Vector3()
  const faces: number[] = []
  for (let i = 0; i < tris.count; ) {
    const first = tris.getX(i)
    faces.length = 0
    faces.push(first, tris.getX(i + 2))
    while (i < tris.count && tris.getX(i) === first) {
      faces.push(tris.getX(i + 1))
      i += 3
    }
    for (let e = 0; e < Math.min(faces.length, 8); e++) {
      a.fromBufferAttribute(vertices, faces[e])
      b.fromBufferAttribute(vertices, faces[(e + 1) % faces.length])
        .sub(a)
        .normalize()
      for (const v of faces) {
        const d = r.fromBufferAttribute(vertices, v).sub(a).cross(b).length()
        data[4 * v + (e % 4) + (e < 4 ? 0 : vertices.count * 4)] = d
      }
    }
  }
  g.setAttribute('scPlaneA', new T.BufferAttribute(data.subarray(0, vertices.count * 4), 4))
  g.setAttribute('scPlaneB', new T.BufferAttribute(data.subarray(vertices.count * 4), 4))
  return true
}

const landmark = wgslFn(`
fn scLandmark(p:vec3f,n:vec3f,eye:vec3f,e0:vec4f,e1:vec4f,st:vec2f,params:vec4f,sweep:f32,original:vec3f)->vec4f {
    let dl=st.y-sweep;
    let pulse=saturate(1.+dl/.28)*step(dl,0.);
    let e=min(e0/max(fwidth(e0),vec4f(.0001)),e1/max(fwidth(e1),vec4f(.0001)));
    let rim=min(min(e.x,e.y),min(e.z,e.w));
    let edge=1.-smoothstep(.12,1.33,rim)+.29*exp2(-rim*.56);
    let grid=p*vec3f(.1,.1,-.1);
    let footprint=max(fwidth(grid),vec3f(.0001));
    let d=abs(fract(grid+vec3f(.5))-vec3f(.5))/footprint;
    let wire=(vec3f(1.)-smoothstep(vec3f(.07),vec3f(.78),d))*
              smoothstep(vec3f(.004),vec3f(.027),footprint)*
              (vec3f(1.)-smoothstep(vec3f(.15),vec3f(.45),footprint))*(vec3f(1.)-n*n);
    let cell=max(wire.x,max(wire.y,wire.z));
    let pin=dot(wire,wire.yzx);
    let t=dot(grid,vec3f(.12,.065,.09))-params.y*.77;
    let signal=exp2(-fract(t)*24.);
    let toCore=vec3f(0.,185.,-834.4)-p;
    let lit=saturate(dot(n,normalize(toCore)))/(1.+dot(toCore,toCore)*.00002);
    let steel=vec3f(.003,.013,.035)+vec3f(.025,.093,.15)*(.18+lit+abs(dot(n,normalize(p-eye)))*.16);
    let data=vec3f(.33,1.,1.65)*(edge*(.53+.82*signal)+cell*(.135+.43*signal)+pin*.86);
    let beam=vec3f(.64,1.,1.54)*(exp(-abs(dl)*298.)+.136*exp(-abs(dl)*36.));
    return vec4f(mix(original,steel+data*(1.+2.3*pulse*pulse)+beam,params.x),1.);
}
`)

export function makeLandmark(
  h: Host,
  params: T.Node<'vec4'>,
  sweep: T.Node<'float'>,
  original: T.Node<'vec3'>,
) {
  const base = h.scene.children.find(o => o instanceof T.Mesh && o.material.name === 'Landmark')
  if (!(base instanceof T.Mesh)) return
  const geo = base.geometry.clone()
  if (!edgeDistances(geo)) {
    geo.dispose()
    return
  }
  const m = new T.NodeMaterial()
  m.name = 'Scan • landmark'
  m.transparent = true
  m.blending = T.NoBlending
  m.depthWrite = false
  m.fog = false
  m.fragmentNode = landmark(
    positionWorld,
    normalWorld,
    cameraPosition,
    attribute('scPlaneA', 'vec4'),
    attribute('scPlaneB', 'vec4'),
    screenUV,
    params,
    sweep,
    original,
  )
  const mesh = new T.Mesh(geo, m)
  mesh.name = 'Scan | Landmark'
  mesh.renderOrder = -80
  mesh.matrixAutoUpdate = false
  mesh.matrix.copy(base.matrixWorld)
  mesh.layers.set(2)
  mesh.frustumCulled = false
  h.root.add(mesh)
  return {
    setVisible(active: boolean) {
      mesh.visible = active && base.visible
      if (mesh.visible) mesh.matrix.copy(base.matrixWorld)
    },
    dispose() {
      mesh.removeFromParent()
      geo.dispose()
      m.dispose()
    },
  }
}

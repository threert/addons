import * as T from 'three/webgpu'
import { ImprovedNoise } from 'three/addons/math/ImprovedNoise.js'
import { cameraPosition, positionView, positionWorld, wgslFn } from 'three/tsl'
import type { Host } from '../../stage/cast.ts'
import { surface } from './shaders.ts'

const { abs, sqrt, floor, ceil, fround, min, max, round, sin, cos } = Math
const side = 43,
  offset = (side - 1) / 2
const drop = 1.48 / 255
const stride = side * side

export const strataNoise = /* wgsl */ `
fn bedHash(p:vec2f) -> f32 {
  let q=17.*fract(vec3f(p,7.3)*.3183099+vec3f(.1));
  return fract(q.x*q.y*q.z*(q.x+q.y+q.z));
}
fn bedNoise(p:vec2f) -> f32 {
  let a=floor(p); let f=fract(p); let u=f*f*(vec2f(3.)-2.*f);
  return mix(mix(bedHash(a),bedHash(a+vec2f(1.,0.)),u.x),
             mix(bedHash(a+vec2f(0.,1.)),bedHash(a+vec2f(1.)),u.x),u.y);
}
`

const excavation = wgslFn(
  /* wgsl */ `
fn courtBed(p:vec3f,eye:vec3f,viewDepth:f32,sceneDepth:f32) -> vec4f {
  let depth=max(0.,(-p.y-.004)/1.48);
  let flat=viewDepth*eye.y/max(.00001,eye.y-p.y);
  let n=normalize(cross(dpdy(p),dpdx(p)));
  if(eye.y<=.01 || depth<.011 || sceneDepth<flat-.035) { discard; }
  let xz=vec2f(p.x,-p.z);
  let d=depth*1.35;
  let q=vec2f(dot(xz,vec2f(.813,.582)),dot(xz,vec2f(-.582,.813)));
  let strata=bedNoise(q*.83+vec2f(.43,2.13));
  let grit=bedNoise(q*4.23+vec2f(strata*2.4));
  let dust=bedNoise(xz*13.47+vec2f(grit*.53));
  let crack=1.56*(strata-.5)+1.17*(grit-.5)+.67*(dust-.5);
  let lip=(1.-smoothstep(.013,.108,abs(d-.144+.082*crack)))*smoothstep(-.43,.57,crack);
  let ash=vec3f(.009,.012,.022);
  let wall=ash*(.73+.28*crack)*(.66+.34*saturate(1.-d));
  let raw=vec3f(.24,.13,.081)*(.26+.53*grit+.32*dust);
  var soil=wall+vec3f(.067,.018,.009)*lip;
  soil*=.74+.61*saturate(dot(n,normalize(vec3f(-.41,.72,.62))));
  soil*=vec3f(.51)+raw*vec3f(1.95,2.75,4.61);
  soil+=raw*vec3f(.143,.058,.027)*smoothstep(.018,.19,depth)*(.53+.52*strata);
  let a=smoothstep(.011,.091,depth);
  return vec4f(soil*a,a);
}
` + strataNoise,
)

export function arenaBed(h: Host, eyeDepth: T.Node) {
  const perlin = new ImprovedNoise()
  const position = new T.BufferAttribute(new Float32Array(3 * stride), 3)
  position.setUsage(T.DynamicDrawUsage)
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', position)
  const indices: number[] = []
  for (let z = 0; z < side - 1; z++) {
    for (let x = 0; x < side - 1; x++) {
      const a = z * side + x
      indices.push(a, a + 1, a + side, a + side, a + 1, a + side + 1)
    }
  }
  geometry.setIndex(indices)
  const mat = surface('Exposed strata', T.FrontSide, true)
  mat.fragmentNode = excavation(positionWorld, cameraPosition, positionView.z.negate(), eyeDepth)
  mat.depthFunc = T.AlwaysDepth
  const mesh = new T.Mesh(geometry, mat)
  mesh.name = 'Court | scored bed'
  mesh.renderOrder = 55
  mesh.layers.set(2)
  mesh.frustumCulled = false
  mesh.visible = false
  h.root.add(mesh)
  const snapshots = new Uint8Array(stride * 14)
  let startX = 0,
    startZ = 0
  let current = 0
  let targetX = NaN,
    targetZ = NaN

  // Bake only the local 43 x 43 m square. Each snapshot retains the max of
  // all earlier imprints, so arbitrary seeks don't depend on prior draws.
  function add(slot: number, cx: number, cz: number, radius: number, force: number) {
    const r = radius * 0.87
    const power = 0.128 + 0.022 * force + 0.015 * r
    const base = slot * stride
    snapshots.copyWithin(base, base - stride, base)
    for (let z = floor(cz - r * 1.19); z <= ceil(cz + r * 1.19); z++) {
      for (let x = floor(cx - r * 1.19); x <= ceil(cx + r * 1.19); x++) {
        const f = sqrt((x - cx) ** 2 + (z - cz) ** 2) / r
        const n = perlin.noise(fround((x + 768) * 0.38), fround((z + 768) * 0.38), 0)
        const chip = (n + 0.69) / 1.483 - 0.5
        const u = max(0, min(1, (1.02 - f + chip * 0.31) * 1.82))
        const shape = power * u * u * (3 - 2 * u) * (1 - 0.21 * f + 0.21 * chip)
        const i = base + (z - startZ) * side + (x - startX)
        snapshots[i] = max(snapshots[i], round(shape * 255))
      }
    }
  }
  function bake(center: T.Vector3, front: T.Vector3, right: T.Vector3) {
    targetX = center.x
    targetZ = -center.z
    startX = floor(targetX) - offset
    startZ = floor(targetZ) - offset
    for (let i = 0; i < 12; i++) {
      const r = 16 * 0.84 * sqrt((i + 0.45) / 12),
        a = i * 2.39996
      const x = targetX + (cos(a) * right.x + sin(a) * front.x) * r
      const z = targetZ - (cos(a) * right.z + sin(a) * front.z) * r
      add(i + 1, x, z, 3.4, 5)
    }
    add(13, targetX, targetZ, 16, 15)
    current = -1
  }

  function draw(t: number, center: T.Vector3, front: T.Vector3, right: T.Vector3) {
    if (t < 5) {
      current = 0
      mesh.visible = false
      return
    }
    if (!(abs(targetX - center.x) < 0.00001 && abs(targetZ + center.z) < 0.00001)) bake(center, front, right)
    const at = 5 + floor((t - 5 + 0.0001) * 6) / 6
    const slot = at >= 6.55 ? 13 : min(12, 1 + floor((at - 4.99) / 0.101))
    if (current === slot) return
    current = slot
    for (let z = 0; z < side; z++) {
      for (let x = 0; x < side; x++) {
        const i = z * side + x
        position.setXYZ(i, startX + x, -snapshots[slot * stride + i] * drop - 0.004, -startZ - z)
      }
    }
    position.needsUpdate = true
    mesh.visible = true
  }

  function height(x: number, z: number, visual = false) {
    if (current <= 0) return 0
    const ix = floor(x),
      iz = floor(-z)
    if (ix < startX || ix >= startX + side - 1 || iz < startZ || iz >= startZ + side - 1) return 0
    const i = current * stride + (iz - startZ) * side + (ix - startX)
    const u = x - ix,
      v = -z - iz
    const px = snapshots
    const d =
      u + v <= 1
        ? px[i] * (1 - u - v) + px[i + 1] * u + px[i + side] * v
        : px[i + side + 1] * (u + v - 1) + px[i + 1] * (1 - v) + px[i + side] * (1 - u)
    return -d * drop - (visual ? 0 : 0.004)
  }
  function dispose() {
    mesh.removeFromParent()
    geometry.dispose()
    mat.dispose()
  }
  return { draw, height, dispose }
}

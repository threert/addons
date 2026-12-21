import * as T from 'three/webgpu'
import {
  attribute,
  cameraFar,
  cameraNear,
  cameraPosition,
  float,
  perspectiveDepthToViewZ,
  positionView,
  positionWorld,
  screenCoordinate,
  texture,
  viewportDepthTexture,
  wgslFn,
} from 'three/tsl'
import { mesh, sat, smooth, surface, type Draw, type Maps } from './core.ts'
import type { Host } from '../../stage/cast.ts'

// ImpactCrust stores one byte per square metre, indexed in absolute source X/Z.
// Local callers use (dx,dz) with positive dz pointing towards Three's -Z.
function chip(x: number, z: number) {
  const ix = Math.floor(x),
    iz = Math.floor(z),
    u = x - ix,
    v = z - iz
  function corner(i: number, j: number) {
    const h = Math.sin((ix + i) * 127.1 + (iz + j) * 311.7) * 43758.5453
    const a = (h - Math.floor(h)) * Math.PI * 2
    return (u - i) * Math.cos(a) + (v - j) * Math.sin(a)
  }
  const fade = (x: number) => x * x * x * (x * (6 * x - 15) + 10)
  const a = fade(u),
    b = fade(v)
  return (
    0.67 *
    ((1 - b) * ((1 - a) * corner(0, 0) + a * corner(1, 0)) + b * ((1 - a) * corner(0, 1) + a * corner(1, 1)))
  )
}

export function stamp(at: T.Vector3) {
  const elevation = Math.max(0, Math.abs(at.y + 1) - 1.1)
  const radius = Math.max(1.65, 0.87 * Math.sqrt(Math.max(0, 24 * 24 - elevation * elevation)))
  const strength = sat(0.128 + 0.022 * 22 + 0.015 * radius)
  const half = Math.ceil(1.19 * radius) + 2
  const side = 2 * half + 1,
    x0 = Math.floor(at.x) - half,
    z0 = Math.floor(-at.z) - half
  const map = new Uint8Array(side * side)
  const geo = new T.BufferGeometry(),
    idx: number[] = []
  const position = new T.BufferAttribute(new Float32Array(side * side * 3), 3)
  const soil = new T.BufferAttribute(new Float32Array(side * side * 4), 4)
  for (let j = 0; j < side; j++)
    for (let i = 0; i < side; i++) {
      const x = x0 + i,
        z = z0 + j,
        k = j * side + i
      const f = Math.hypot(x - at.x, z + at.z) / radius
      const d = chip((768 + x) * 0.38, (768 + z) * 0.38)
      map[k] = Math.round(
        255 * sat(strength * smooth(0, 1, (1.02 - f + 0.31 * d) * 1.82) * (1 - 0.21 * f + 0.21 * d)),
      )
      position.setXYZ(k, x, -0.004 - map[k] * (1.48 / 255), -z)
      if (i + 1 < side && j + 1 < side) idx.push(k, k + 1, k + side, k + 1, k + side + 1, k + side)
    }
  function height(dx: number, dz: number) {
    const x = dx + at.x - x0,
      z = dz - at.z - z0
    const i = Math.floor(x),
      j = Math.floor(z)
    if (i < 0 || j < 0 || i + 1 >= side || j + 1 >= side) return 0
    const a = i + j * side,
      b = a + side,
      u = x - i,
      v = z - j
    const q =
      u + v <= 1
        ? map[a] * (1 - u - v) + map[a + 1] * u + map[b] * v
        : map[b + 1] * (u + v - 1) + map[a + 1] * (1 - v) + map[b] * (1 - u)
    return (-1.48 / 255) * q
  }
  for (let j = 0; j < side; j++)
    for (let i = 0; i < side; i++) {
      const k = j * side + i
      const gx = i > 0 && i + 1 < side ? (map[k + 1] - map[k - 1]) * ((1.48 * 0.72) / 255) : 0
      const gz = j > 0 && j + 1 < side ? (map[k + side] - map[k - side]) * ((1.48 * 0.72) / 255) : 0
      const lit = sat((gx * 0.089136 + 1.44 * 0.235573 + gz * 0.96776) / Math.hypot(gx, 1.44, gz))
      soil.setXYZW(k, x0 + i, z0 + j, 0.74 + 0.61 * lit, map[k] / 255)
    }
  geo.setIndex(idx)
  geo.setAttribute('position', position)
  geo.setAttribute('earth', soil)
  return { geo, half, x: x0 + half, z: -(z0 + half), height }
}
export type Stamp = ReturnType<typeof stamp>

// The shared floor already contains this frame's mirror and point lights.
// Open only its depth under the bed. A foreground actor or a piece of flying
// stone keeps its original depth, including at oblique viewing angles.
const clearFloor = wgslFn(`
fn blastFloorMask(sampled:f32, ground:f32)->vec4f {
  if(sampled+.005+.000075*ground<ground){discard;}
  return vec4f(0.);
}`)

const soilProgram = wgslFn(`
fn blastSoil(prm:vec4f, rawStone:texture_2d<f32>, rep:sampler, eye:vec3f, p:vec3f, screen:vec2f,
             win:vec4f, slice:f32, cloud:texture_2d<f32>, distant:texture_2d<f32>, fog:sampler)->vec4f {
  let xz=prm.xy;
  let depth=prm.w;
  let d=depth*1.35;
  let uv=vec2f(dot(xz,vec2f(.813,.582)),dot(xz,vec2f(-.582,.813)));
  let strata=blastDirt(uv*.83+vec2f(.43,2.13));
  let grit=blastDirt(uv*4.23+strata*2.4);
  let dust=blastDirt(xz*13.47+grit*.53);
  let crack=1.56*(strata-.5)+1.17*(grit-.5)+.67*(dust-.5);
  let lip=(1.-smoothstep(.013,.108,abs(d-.144+.082*crack)))*smoothstep(-.43,.57,crack);
  let wall=vec3f(.009,.012,.022)*(.73+.28*crack)*(.66+.34*saturate(1.-d));
  let exposed=smoothstep(.012,.091,depth);
  let alpha=.89*smoothstep(.012,.32,d)*exposed;
  let raw=textureSample(rawStone,rep,xz*.188-vec2f(.054,-.09)*(.004+depth*1.48)).rgb;
  var c=(wall*alpha+vec3f(.165,.039,.014)*lip*exposed)*prm.z*(.51+raw*vec3f(1.95,2.75,4.61));
  c+=raw*vec3f(.21,.07,.026)*smoothstep(.018,.19,depth)*(.53+.52*grit)*exposed;
  if(exposed<.00001){return vec4f(0.);}
  // The ambient fog in the original floor lies above both exposed rock and
  // water. Integrate just the rock contribution through its local density.
  let ray=p-eye;
  let dist=length(ray);
  let dir=ray/max(.0001,dist);
  let lo=max(0.,(eye.y-1.4)/max(.0001,-dir.y));
  let hi=min(dist,eye.y/max(.0001,-dir.y));
  let stepSize=max(hi-lo,0.)*.25;
  let jitter=fract(52.9829189*fract(dot(screen,vec2f(.06711056,.00583715))));
  let tile=vec2f(5.,2.);
  let i=floor(slice);
  let j=min(i+1.,9.);
  let lod=min(3.,log2(max(1.,stepSize*length(dir.xz)/max(.001,win.w))));
  var density=0.;
  for(var k=0;k<4;k++){
    let q=eye+dir*(lo+stepSize*(f32(k)+jitter));
    let at=vec2f(q.x,-q.z);
    let st=(at-win.xy)*win.z;
    let coords=clamp(st,vec2f(.019),vec2f(.981));
    let s=textureSampleLevel(cloud,fog,(coords+vec2f(i%5.,floor(i/5.)))/tile,lod);
    let e=textureSampleLevel(cloud,fog,(coords+vec2f(j%5.,floor(j/5.)))/tile,lod);
    let local=mix(s,e,fract(slice));
    let remote=textureSampleLevel(distant,fog,clamp((at+vec2f(192.,195.2))/409.6,vec2f(.005),vec2f(.995)),0.);
    let w=local.b*saturate((.5-max(abs(st.x-.5),abs(st.y-.5)))*12.);
    let d=mix(remote.r*remote.b,local.r,w);
    let h=.15+1.25*d;
    density+=stepSize*d*saturate((h-q.y)/(.4*h));
  }
  let cover=min(.75,1.-exp(-density*saturate(abs(dir.y)*6.+.12)*.7));
  let f=saturate(dot(normalize(vec3f(dir.x,.001,dir.z)),normalize(vec3f(0.,185.,-834.4))));
  let sky=vec3f(.0134,.0196,.0245);
  let horizon=sky+vec3f(.470,.594,.684)*(.04+.10*pow(f,3.)+.18*pow(f,14.));
  let amount=.55*(1.-exp(-(.009*exp(-.035*eye.y)*dist+.0032*.0032*dist*dist)));
  c=mix(mix(c,sky*2.8*alpha,cover),horizon*alpha,amount);
  return vec4f(c,alpha);
}
fn blastGrain(st:vec2f)->f32 {
  let p=fract(vec3f(st,7.3)*.3183099+.1)*17.;
  return fract(p.x*p.y*p.z*(p.x+p.y+p.z));
}
fn blastDirt(p:vec2f)->f32 {
  let i=floor(p);
  let k=fract(p);
  let f=k*k*(3.-2.*k);
  return mix(mix(blastGrain(i),blastGrain(i+vec2f(1.,0.)),f.x),
             mix(blastGrain(i+vec2f(0.,1.)),blastGrain(i+1.),f.x),f.y);
}`)

export function crust(root: T.Object3D, h: Host, bed: Stamp, maps: Maps): Draw {
  const env: Record<string, T.Texture> = {}
  h.scene.traverse(obj => {
    if (!(obj instanceof T.Mesh) || obj.material?.name !== 'ArenaFloor') return
    const node: T.Node | undefined = obj.material.colorNode
    node?.traverse(n => {
      if ('value' in n && n.value instanceof T.Texture) env[n.value.name] = n.value
    })
  })
  // An independent snapshot is required here. PressureFire and CoalFront use
  // their normal sceneDepth taken *after* the inset has written its own depth.
  const before = viewportDepthTexture()
  const sampled = perspectiveDepthToViewZ(before, cameraNear, cameraFar).negate()
  const open = surface(clearFloor(sampled, positionView.z.negate()), T.FrontSide)
  open.depthWrite = true
  open.depthFunc = T.AlwaysDepth
  open.depthNode = float(1)
  open.colorWrite = false
  const size = 2 * (bed.half - 1)
  const cut = mesh(root, 'Crust opening', 1800, new T.PlaneGeometry(size, size), open)
  cut.rotation.x = -Math.PI / 2
  cut.position.set(bed.x, 0.001, bed.z)
  cut.layers.set(2)
  const targets = new Set<T.Texture>()
  cut.onBeforeRender = renderer => {
    const gpu = renderer as unknown as T.WebGPURenderer
    targets.add(before.getTextureForReference(gpu.getRenderTarget() ?? gpu.getCanvasTarget()))
  }
  open.addEventListener('dispose', () => {
    for (const target of targets) target.dispose()
    targets.clear()
  })
  const rock = texture(env.T_RawStone ?? maps.NoiseRidge)
  const fog = texture(env.fog ?? maps.NoiseRidge),
    far = texture(env.fogFar ?? maps.NoiseRidge)
  const mat = surface(
    soilProgram(
      attribute('earth', 'vec4'),
      rock,
      rock,
      cameraPosition,
      positionWorld,
      screenCoordinate,
      h.state.window,
      h.state.slice,
      fog,
      far,
      fog,
    ),
    T.FrontSide,
  )
  mat.depthWrite = true
  const floor = mesh(root, 'ImpactCrust', 1801, bed.geo, mat)
  floor.layers.set(2)
  return (f, { pit }) => {
    // The take ends before the original 16 s imprint starts healing at 14 s.
    floor.visible = cut.visible = pit >= 0 && pit < 16 && f.camera.position.y > 0.001
  }
}

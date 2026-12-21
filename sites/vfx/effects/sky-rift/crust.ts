import * as T from 'three/webgpu'
import * as N from 'three/tsl'
import type { Host } from '../../stage/cast.ts'
import { Layer, shade } from './shared.ts'
import { clamp, smooth, random } from './timeline.ts'

import type { Cards } from './batch.ts'

// ImpactCrust uses a 1 m byte field. Keep only the portion covering this
// shower, with a one-cell zero border and the original outer apron.
const elevation = `
fn skyBed(p:vec3f,field:texture_2d<f32>,smp:sampler,grid:vec4f,on:f32)->vec3f {
  let uv=(vec2f(p.x,-p.z)-grid.xy+vec2f(.5))*grid.zw;
  let amount=textureSampleLevel(field,smp,uv,0.).r;
  return p-vec3f(0.,(1.48*amount+.004*step(.011,amount))*on,0.);
}`

const crustColor = `
fn skyBedLight(base:vec3f,p:vec3f,field:texture_2d<f32>,smp:sampler,grid:vec4f,on:f32,rock:texture_2d<f32>,rep:sampler)->vec3f {
  let xz=vec2f(p.x,-p.z);
  let m=(xz-grid.xy+vec2f(.5))*grid.zw;
  let depth=textureSampleLevel(field,smp,m,0.).r*on;
  let rockUV=xz*.188+vec2f(.054,-.09)*p.y;
  let dx=dpdx(rockUV); let dy=dpdy(rockUV);
  if(depth<=.011){return base;}
  let d=depth*1.35;
  let uv=vec2f(dot(xz,vec2f(.813,.582)),dot(xz,vec2f(-.582,.813)));
  let strata=erosionNoise(uv*.83+vec2f(.43,2.13));
  let grit=erosionNoise(uv*4.23+vec2f(strata*2.4));
  let dust=erosionNoise(xz*13.47+vec2f(grit*.53));
  let chip=1.56*(strata-.5)+1.17*(grit-.5)+.67*(dust-.5);
  let lip=(1.-smoothstep(.013,.108,abs(d-.144+.082*chip)))*smoothstep(-.43,.57,chip);
  let wall=vec3f(.009,.012,.022)*(.73+.28*chip)*(.66+.34*saturate(1.-d));
  let ground=mix(base,wall,smoothstep(.012,.32,d)*.89)+vec3f(.165,.039,.014)*lip;
  let sx=vec2f(.72*grid.z,0.); let sz=vec2f(0.,.72*grid.w);
  let gx=textureSampleLevel(field,smp,m+sx,0.).r-textureSampleLevel(field,smp,m-sx,0.).r;
  let gz=textureSampleLevel(field,smp,m+sz,0.).r-textureSampleLevel(field,smp,m-sz,0.).r;
  let scarNormal=normalize(vec3f(gx*1.48,1.44,gz*1.48));
  let light=.74+.61*saturate(dot(scarNormal,vec3f(.089136,.235573,.96776)));
  let raw=textureSampleGrad(rock,rep,rockUV,dx,dy).rgb;
  var eroded=ground*light*(vec3f(.51)+raw*vec3f(1.95,2.75,4.61));
  eroded+=raw*vec3f(.21,.07,.026)*smoothstep(.018,.19,depth)*.92;
  return mix(base,eroded*vec3f(.75,.83,.86),smoothstep(.012,.091,depth));
}
fn erosionHash(p:vec2f)->f32 {
  let v=fract(vec3f(p,7.3)*.3183099+vec3f(.1))*17.;
  return fract(v.x*v.y*v.z*(v.x+v.y+v.z));
}
fn erosionNoise(p:vec2f)->f32 {
  let i=floor(p); let f0=fract(p); let f=f0*f0*(vec2f(3.)-2.*f0);
  return mix(mix(erosionHash(i),erosionHash(i+vec2f(1,0)),f.x),
             mix(erosionHash(i+vec2f(0,1)),erosionHash(i+vec2f(1.)),f.x),f.y);
}`

// The GPU samples the same 1 m grid for the opaque bed and overlaid scars.
function surface(x0: number, z0: number, width: number, height: number) {
  const nx = width + 2,
    nz = height + 2
  const geo = new T.PlaneGeometry(2, 2, nx - 1, nz - 1)
  const pos = geo.getAttribute('position'),
    uv = geo.getAttribute('uv')
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const x = i === 0 ? -2500 : i === nx - 1 ? 2500 : x0 + i - 1
      const z = j === 0 ? 2500 : j === nz - 1 ? -2500 : z0 + height - j
      const k = i + j * nx
      pos.setXYZ(k, x, 0, -z)
      uv.setXY(k, 0.5 + x / 5000, 0.5 + z / 5000)
    }
  geo.computeVertexNormals()
  geo.computeTangents()
  return geo
}

function grain(x: number, z: number) {
  const u = Math.floor(x),
    v = Math.floor(z),
    a = x - u,
    b = z - v
  function gradient(i: number, j: number) {
    const phi = random(Math.imul(i, 747796405) ^ Math.imul(j, 2246822519))() * Math.PI * 2
    return Math.cos(phi) * (x - i) + Math.sin(phi) * (z - j)
  }
  const fade = (x: number) => x * x * x * (10 + x * (-15 + x * 6))
  const mix = (a: number, b: number, x: number) => a + (b - a) * x
  return (
    mix(
      mix(gradient(u, v), gradient(u + 1, v), fade(a)),
      mix(gradient(u, v + 1), gradient(u + 1, v + 1), fade(a)),
      fade(b),
    ) * 0.71
  )
}

type Point = { x: number; z: number; r: number; power: number; at: number }
type Impact = { point: T.Vector3; big: boolean; radius: number; time: number }

function strikes(hits: Impact[]) {
  const list: Point[] = []
  for (const hit of hits) {
    const y = Math.max(0, Math.abs(hit.point.y) - 1.1)
    // Damage and Blast both stamp earth. The second can enlarge the first.
    for (const scale of hit.big ? [1, 1.2] : [1]) {
      const r0 = hit.radius * scale
      if (y >= r0) continue
      const r = clamp(Math.sqrt(r0 * r0 - y * y) * 0.87, 1.65, 34)
      const power = clamp(0.128 + 0.022 * (hit.big ? 14.4 : 9) + 0.015 * r, 0.2, 1)
      list.push({ x: hit.point.x, z: -hit.point.z, at: hit.time, r, power })
    }
  }
  return list
}

export function crust(layer: Layer, h: Host, scars: Cards, hits: Impact[]) {
  const stamps = strikes(hits)
  const empty = () => {}
  if (!stamps.length) return empty
  const floor = h.scene.children.find(o => o instanceof T.Mesh && o.material?.name === 'ArenaFloor')
  if (
    !(floor instanceof T.Mesh) ||
    !(floor.material instanceof T.MeshBasicNodeMaterial) ||
    !floor.material.colorNode
  )
    return empty
  const original = floor.geometry,
    previous = floor.material
  let raw: T.Texture | undefined
  floor.material.colorNode.traverse(n => {
    const map = (n as T.TextureNode).value
    if (map instanceof T.Texture && map.name === 'T_RawStone') raw = map
  })
  if (!raw) return empty

  const x0 = Math.floor(Math.min(...stamps.map(q => q.x - q.r * 1.19))) - 2
  const z0 = Math.floor(Math.min(...stamps.map(q => q.z - q.r * 1.19))) - 2
  const width = Math.ceil(Math.max(...stamps.map(q => q.x + q.r * 1.19))) - x0 + 3
  const height = Math.ceil(Math.max(...stamps.map(q => q.z + q.r * 1.19))) - z0 + 3
  const bytes = new Uint8Array(width * height)
  const chips = Float32Array.from(bytes, (_, i) =>
    grain((768 + x0 + (i % width)) * 0.38, (768 + z0 + Math.floor(i / width)) * 0.38),
  )
  const field = new T.DataTexture(bytes, width, height, T.RedFormat)
  field.name = 'Sky | ImpactCrust'
  field.unpackAlignment = 1
  field.minFilter = field.magFilter = T.LinearFilter
  field.needsUpdate = true
  layer.textures.add(field)

  const grid = N.uniform(new T.Vector4(x0, z0, 1 / width, 1 / height))
  const on = N.uniform(0).onRenderUpdate(() => (h.root.visible && layer.root.visible ? 1 : 0))
  const depth = N.texture(field),
    rock = N.texture(raw)
  const args = [depth, N.sampler(depth), grid, on]
  const mat = previous.clone()
  mat.positionNode = shade(elevation, N.positionGeometry, ...args)
  mat.colorNode = shade(
    crustColor,
    previous.colorNode!,
    N.positionWorld,
    ...args,
    rock,
    N.sampler(rock),
  ) as T.Node<'vec3'>
  const geo = surface(x0, z0, width, height)
  layer.materials.add(mat)
  layer.geometry.add(geo)
  floor.geometry = geo
  floor.material = mat
  layer.cleanups.push(() => {
    if (floor.geometry === geo) floor.geometry = original
    if (floor.material === mat) floor.material = previous
  })
  const patch = new T.PlaneGeometry(2, 2, 12, 12)
  scars.mesh.geometry.setAttribute('position', patch.getAttribute('position'))
  scars.mesh.geometry.setIndex(patch.getIndex())
  const decal = scars.mesh.material
  decal.positionNode = shade(elevation, decal.positionNode!, ...args)
  const prints: Point[] = []
  let cached = 0

  // Rebuild only when a new impact changes the field or a stamp is fading.
  // Rewinding to an earlier strike set follows exactly the same path.
  return (now: number) => {
    let count = 0
    while (count < stamps.length && stamps[count]!.at <= now + 0.00001) count++
    if (count === cached && now < stamps[0]!.at + 14) return
    cached = count
    prints.length = 0
    for (let i = 0; i < count; i++) {
      const hit = stamps[i]!
      if (now - hit.at >= 16) continue
      const prior = prints.find(q => (q.x - hit.x) ** 2 + (q.z - hit.z) ** 2 <= q.r * q.r * 0.13)
      if (!prior) prints.push({ ...hit })
      else if (hit.at - prior.at >= 0.45 || hit.power > prior.power + 0.01 || hit.r > prior.r + 0.14) {
        prior.at = hit.at
        prior.r = Math.max(prior.r, hit.r)
        prior.power = Math.max(prior.power, hit.power)
      }
    }
    bytes.fill(0)
    for (const q of prints) {
      const strength = q.power * (1 - smooth(14, 16, now - q.at))
      const reach = q.r * 1.19
      for (let z = Math.floor(q.z - reach); z <= Math.ceil(q.z + reach); z++) {
        for (let x = Math.floor(q.x - reach); x <= Math.ceil(q.x + reach); x++) {
          const i = x - x0 + (z - z0) * width
          const f = Math.hypot(x - q.x, z - q.z) / q.r
          const chip = chips[i]!
          const shape =
            strength * smooth(0, 1, (1.02 - f + chip * 0.31) * 1.82) * (1 - 0.21 * f + 0.21 * chip)
          bytes[i] = Math.max(bytes[i]!, Math.round(clamp(shape) * 255))
        }
      }
    }
    field.needsUpdate = true
  }
}

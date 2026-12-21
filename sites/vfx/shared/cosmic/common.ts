import * as T from 'three/webgpu'
import { cameraFar, cameraNear, perspectiveDepthToViewZ, viewportDepthTexture, wgslFn } from 'three/tsl'
import type { Frame, Host, Skill } from '../../stage/cast.ts'

export const assets = 'fx/cosmic/assets/'
export const TAU = 2 * Math.PI,
  deg = TAU / 360
export const clamp = (t: number) => Math.min(1, Math.max(t, 0))
export const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
// A float timestamp can fall a few microseconds below its exact capture tick.
export const tick = (t: number) => {
  const exact = Math.round(60 * t) / 60
  return Math.abs(t - exact) < 0.00001 ? exact : t
}
export const v3 = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z)
export const up = v3(0, 1, 0)
export function dice(key: number) {
  let s = (Math.imul(key, 2654435761) + 69069) | 1
  return (lo = 0, hi = 1) => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return lo + ((hi - lo) * (s & 0xffffff)) / 16777216
  }
}
export function dotNet(seed: number) {
  const a = new Int32Array(56),
    M = 2147483647
  let mj = 161803398 - Math.abs(seed),
    mk = 1
  a[55] = mj
  for (let i = 1; i < 55; i++) {
    const j = (i * 21) % 55
    a[j] = mk
    mk = mj - mk
    if (mk < 0) mk += M
    mj = a[j]
  }
  for (let k = 0; k < 4; k++)
    for (let j = 1; j < 56; j++) {
      a[j] -= a[1 + ((j + 30) % 55)]
      if (a[j] < 0) a[j] += M
    }
  let i = 0,
    j = 21
  return () => {
    if (++i === 56) i = 1
    if (++j === 56) j = 1
    let v = a[i] - a[j]
    if (v === M) v--
    if (v < 0) v += M
    a[i] = v
    return Math.fround(v / M)
  }
}
export async function bytes(name: string) {
  const data = await fetch(assets + name)
  if (!data.ok) throw Error('Missing ' + name)
  return new Uint8Array(await data.arrayBuffer())
}
export const code = (source: string) => wgslFn<T.Node[]>(source)
export type RGB = T.Node<'vec3'>
export type RGBA = T.Node<'vec4'>
export const mapUV = (n: number[], width: number) => new T.Float32BufferAttribute(n, width)

export class Cast implements Skill {
  readonly root = new T.Group()
  readonly layers: Array<(f: Frame) => void> = []
  private readonly held = new Set<{ dispose(): void }>()
  private disposed = false
  readonly host: Host
  // The recording begins before the throw. Frontier paths use release age.
  offset = 0
  at(age: number) {
    return this.host.at(this.offset + age)
  }
  // A single copy each for the mirror and main views, made after opaque geometry.
  readonly depth = viewportDepthTexture()
  readonly eye = perspectiveDepthToViewZ(this.depth.r, cameraNear, cameraFar).negate()
  constructor(host: Host) {
    this.host = host
    host.root.add(this.root)
    this.root.name = host.id === 'field' ? 'Celestial Downpour' : 'Singularity'
  }
  hold<S extends { dispose(): void }>(item: S) {
    // A sibling request in Promise.all can fail before this asset arrives.
    if (this.disposed) {
      item.dispose()
      throw Error('The cosmic effect has been released')
    }
    this.held.add(item)
    return item
  }
  async texture(name: string) {
    const t = this.hold(await new T.TextureLoader().loadAsync(assets + name + '.png'))
    t.name = name
    t.wrapS = t.wrapT = T.RepeatWrapping
    return t
  }
  async noise3D(name: string, rg = false) {
    const array = await bytes(name + '.bin')
    if (array.byteLength !== 112 ** 3 * (rg ? 2 : 4)) throw Error('Bad volume ' + name)
    const tex = this.hold(new T.Data3DTexture(array, 112, 112, 112))
    tex.name = name
    tex.format = rg ? T.RGFormat : T.RGBAFormat
    tex.wrapS = tex.wrapT = tex.wrapR = T.RepeatWrapping
    tex.minFilter = tex.magFilter = T.LinearFilter
    tex.needsUpdate = true
    return tex
  }
  material(name: string, fragment: T.Node, blend: 'over' | 'add' | 'solid' | 'post' = 'over') {
    const m = this.hold(new T.MeshBasicNodeMaterial())
    m.name = name
    m.toneMapped = false
    m.fog = false
    if (blend === 'solid') m.colorNode = fragment as RGB
    else {
      // All SC transparent shaders output premultiplied linear RGB. Keeping the
      // authored One / OneMinusSrcAlpha blend also preserves light at alpha zero.
      m.fragmentNode = fragment as RGBA
      m.transparent = true
      m.depthWrite = false
      m.side = T.DoubleSide
      m.forceSinglePass = true
      m.blending = T.CustomBlending
      m.blendSrc = T.OneFactor
      m.blendDst = blend === 'add' ? T.OneFactor : blend === 'post' ? T.ZeroFactor : T.OneMinusSrcAlphaFactor
      m.blendSrcAlpha = T.ZeroFactor
      m.blendDstAlpha = T.OneFactor
    }
    return m
  }
  mesh(geo: T.BufferGeometry, m: T.MeshBasicNodeMaterial, order = 0, parent: T.Object3D = this.root) {
    const mesh = new T.Mesh(this.hold(geo), m)
    mesh.name = m.name
    mesh.renderOrder = order
    mesh.frustumCulled = false
    parent.add(mesh)
    return mesh
  }
  draw(f: Frame) {
    const local = { ...f, t: tick(f.t - this.offset) }
    for (const layer of this.layers) layer(local)
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.root.removeFromParent()
    this.layers.length = 0
    for (const item of this.held) item.dispose()
    this.held.clear()
    this.root.clear()
  }
}

export interface Phases {
  open: number
  surge: number
  collapse: number
  silent: number
  blast: number
}

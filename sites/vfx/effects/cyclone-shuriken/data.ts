import * as T from 'three/webgpu'
import { mix as blend, sampler, texture, vec4 } from 'three/tsl'

export interface Contact {
  kind: 'Break_Stone' | 'Hit_Debris' | 'GiantCut' | 'Strike'
  t: number
  p: number[]
  n: number[]
  size: number
}
export interface Start {
  age: number
  birth: number
  life: number
  size: number
  position: number[]
  rotation?: number[]
  velocity?: number[]
  spin?: number[]
}
export interface Emitter {
  name: string
  material: string
  mode: number
  mesh: string
  length: number
  stretch: number
  p: number[]
  q: number[]
  delay: number
  duration: number
  rate: number
  bursts: number[][]
  world: number
  prewarm: number
  life: number[]
  speed: number[]
  gravity: number
  size: number[]
  sizeYZ: number[] | null
  colour: number[]
  rotation: number[][]
  spin: number[][] | null
  shape: number
  angle: number
  radius: number
  thickness: number
  box: number[]
  offset: number[]
  alpha: number[]
  scale: number[][] | null
  velocity: number[] | null
  noise: number[] | null
  drag: number
  tiles: number
  custom: number[][] | null
}
export interface Surface {
  Queue: number
  Alpha: number
  AlphaBoost: number
  Cull: number
  DissolveByAlpha: number
  DissolveDir: number
  DissolveSoft: number
  Distort: number
  DstBlend: number
  EdgeWidth: number
  FresnelAlpha: number
  FresnelPower: number
  Intensity: number
  MainPower: number
  MainSkew: number
  RampHigh: number
  RampLow: number
  UseDissolve: number
  UseFresnel: number
  UseDistort: number
  UseSoft: number
  SoftDistance: number
  Color: number[]
  ColorDark: number[]
  DissolveScroll: number[]
  DistortScroll: number[]
  EdgeColor: number[]
  FadeU: number[]
  FadeV: number[]
  MainScroll: number[]
  DissolveTexST: number[]
  DistortTexST: number[]
  MainTexST: number[]
  MainTex: string
  MaskTex?: string
}
interface MapSpec {
  width: number
  height: number
  channels: number
  bytes: [number, number]
  repeat: boolean
}
interface MeshSpec {
  vertices: [number, number]
  indices: [number, number]
  stride: number
}
interface Manifest {
  starts: Record<string, Start[]>
  contacts: Contact[]
  materials: Record<string, Surface>
  textures: Record<string, MapSpec>
  meshes: Record<string, MeshSpec>
  emitters: Record<string, Emitter[]>
}
export type Bank = Awaited<ReturnType<typeof load>>

export async function load() {
  const response = await fetch('fx/blade/atlas.bin')
  if (!response.ok) throw new Error('Cannot load blade atlas, HTTP ' + response.status)
  const binary = await response.arrayBuffer()
  const packed = new Uint8Array(binary)
  const data =
    packed[0] === 0x1f && packed[1] === 0x8b
      ? await new Response(
          new Blob([binary]).stream().pipeThrough(new DecompressionStream('gzip')),
        ).arrayBuffer()
      : binary
  const length = new DataView(data).getUint32(0, true)
  const start = 4 + Math.ceil(length / 4) * 4
  const info: Manifest = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, length)))
  const maps: Record<string, T.DataTexture> = {}
  const meshes: Record<string, T.BufferGeometry> = {}
  for (const [name, m] of Object.entries(info.textures)) {
    const bytes = new Uint8Array(data, start + m.bytes[0], m.bytes[1])
    const tex = new T.DataTexture(
      bytes,
      m.width,
      m.height,
      m.channels === 1 ? T.RedFormat : m.channels === 2 ? T.RGFormat : T.RGBAFormat,
    )
    tex.name = 'Blade ' + name
    if (m.repeat) tex.wrapS = tex.wrapT = T.RepeatWrapping
    tex.magFilter = T.LinearFilter
    tex.minFilter = ['Silk', 'Spark', 'GroundScar'].includes(name)
      ? T.LinearMipmapLinearFilter
      : T.LinearMipmapNearestFilter
    tex.anisotropy = name === 'Silk' ? 4 : 1
    tex.generateMipmaps = true
    tex.needsUpdate = true
    maps[name] = tex
  }
  for (const [name, m] of Object.entries(info.meshes)) {
    const verts = new Float32Array(data, start + m.vertices[0], m.vertices[1] / 4)
    const index = new Uint16Array(data, start + m.indices[0], m.indices[1] / 2)
    const mesh = new T.BufferGeometry()
    mesh.name = 'Blade ' + name
    const copy = (key: string, n: number, at: number) => {
      const out = new Float32Array((n * verts.length) / m.stride)
      for (let i = 0, j = 0; i < verts.length; i += m.stride, j += n)
        for (let k = 0; k < n; k++) out[j + k] = verts[i + at + k]
      mesh.setAttribute(key, new T.BufferAttribute(out, n))
    }
    copy('position', 3, 0)
    copy('normal', 3, 3)
    if (m.stride === 12) copy('channel', 4, 6)
    copy('uv', 2, m.stride - 2)
    mesh.setIndex(new T.BufferAttribute(index, 1))
    meshes[name] = mesh
  }
  meshes.Quad = new T.PlaneGeometry(1, 1)
  return {
    maps,
    meshes,
    starts: info.starts,
    contacts: info.contacts,
    emitters: info.emitters,
    surfaces: info.materials,
    dispose() {
      for (const value of Object.values(maps)) value.dispose()
      for (const value of Object.values(meshes)) value.dispose()
    },
  }
}

export function bindings(map: T.Texture) {
  const tex = texture(map)
  return [tex, sampler(tex)] as const
}
// Compress cyan toward the original silver-white highlights before the shared
// tone mapper. Leave coverage and the physical shape of each layer untouched.
export function bladeLight(node: T.Node, amount = 0.28, gain = 1) {
  const rgb = (node as T.Node<'vec4'>).toVar()
  return vec4(blend(rgb.rgb, rgb.ggg, amount).mul(gain), rgb.a)
}
export function transparent(name: string, additive = false) {
  const m = new T.NodeMaterial()
  m.name = 'Blade ' + name
  m.transparent = true
  m.depthWrite = false
  m.blending = T.CustomBlending
  m.blendSrc = T.OneFactor
  m.blendDst = additive ? T.OneFactor : T.OneMinusSrcAlphaFactor
  m.blendSrcAlpha = T.ZeroFactor
  m.blendDstAlpha = T.OneFactor
  m.side = T.DoubleSide
  m.forceSinglePass = true
  m.fog = false
  return m
}
export const clamp = (q: number) => Math.max(0, Math.min(1, q))
export const mix = (a: number, b: number, q: number) => a + (b - a) * q
export const smooth = (a: number, b: number, t: number) => {
  const k = clamp((t - a) / (b - a))
  return k * k * (3 - 2 * k)
}
export const TAU = 2 * Math.PI
export const DEG = Math.PI / 180

// Raw mesh, rotations and simulation data use source coordinates.
// Reflect Z only at the boundary with the host scene.
export function applyFrame(group: T.Object3D, p: T.Vector3, q: T.Quaternion, r: number) {
  group.position.copy(p)
  group.quaternion.copy(q)
  group.scale.set(r, r, -r)
}

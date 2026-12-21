import * as T from 'three/webgpu'
import type { GeometryData, Span } from '../arena/format.ts'

// Two unrelated scenes can load the same actor. Neither pack contains recorded
// particles, bolt vertices, impacts, camera paths or AI behaviour.
export type Model = GeometryData & { paint?: Span; shell?: number }
export type Clip = { name: string; start: number; end: number; strikes: number[] }
export type Cast = {
  maps: Record<string, string>
  body: Model
  katana: Model
  saya: Model
  posts: Model[]
  drone: Model
  weights: Span
  joints: Span
  bind: Span
  bones: string[]
  tip: number[]
  // Packed TRS in actor space, plus two attachment nodes for the weapons.
  pose: Span
  time: number[]
  clips: Clip[]
  hover: Span
  flightYaw: number
}
export type Stage = {
  maps: Record<string, string>
  fog: number[]
  parts: { mat: number; model: Model; placements: Span }[]
  stones: { model: Model; matrix: number[] }[]
}

export async function loadPack<M extends Cast | Stage>(folder: string, name: string, native: boolean) {
  async function get(file: string) {
    const res = await fetch(folder + file)
    if (!res.ok) throw Error(file + ' (' + res.status + ')')
    return res
  }
  async function dataFile() {
    const r = await get(name + (native ? '.bin' : '.pack'))
    if (native) return r.arrayBuffer()
    if (!r.body) throw Error('Empty pack')
    return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  }
  const maps: Record<string, T.Texture> = {}
  async function manifest() {
    const m: M = await (await get(name + '.json')).json()
    const loader = new T.TextureLoader()
    await Promise.all(
      Object.entries(m.maps).map(async ([k, path]) => {
        if (!k.startsWith('T_Hero_')) return
        const map = await loader.loadAsync(folder + path)
        map.name = k
        map.wrapS = map.wrapT = T.RepeatWrapping
        if (
          [
            'T_ArenaSky',
            'T_RawStone',
            'T_ArenaStone',
            'T_RockBlock_C',
            'T_DroneRing_Base',
            'T_DroneRing_Glow',
            'T_Hero_BaseColor',
            'T_Hero_Emission',
            'T_Hero_BackRune',
            'Bark',
          ].includes(k)
        )
          map.colorSpace = T.SRGBColorSpace
        maps[k] = map
      }),
    )
    return m
  }
  const [meta, data] = await Promise.all([manifest(), dataFile()])
  function floats([start, count]: Span) {
    return new Float32Array(data, start, count)
  }
  function geometry(g: Model) {
    const geo = new T.BufferGeometry()
    for (const [key, attr, size] of [
      ['position', g.position, 3],
      ['normal', g.normal, 3],
      ['uv', g.uv, 2],
      ['tangent', g.tangent, 4],
      ['paint', g.paint, 4],
    ] as const)
      if (attr) geo.setAttribute(key, new T.BufferAttribute(floats(attr), size))
    geo.setIndex(new T.BufferAttribute(new Uint32Array(data, ...g.index), 1))
    return geo
  }
  return { meta, maps, data, floats, geometry }
}
export type Pack<M extends Cast | Stage> = Awaited<ReturnType<typeof loadPack<M>>>

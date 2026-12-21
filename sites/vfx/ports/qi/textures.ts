import * as T from 'three/webgpu'

const names = [
  'GroundScar',
  'Smoke',
  'GlowSoft',
  'Glow',
  'NoiseCloud',
  'NoiseCell',
  'Spark',
  'RiftGrain',
] as const
export type Textures = Record<(typeof names)[number], T.Texture>
export async function loadTextures() {
  const textures = {} as Textures
  const loader = new T.TextureLoader()
  await Promise.all(
    names.map(async name => {
      const tex = await loader.loadAsync('fx/qi/' + name + '.png')
      tex.name = 'T_FX_' + name
      tex.wrapS = tex.wrapT = T.RepeatWrapping
      tex.minFilter = T.LinearMipmapNearestFilter
      textures[name] = tex
    }),
  )
  return textures
}

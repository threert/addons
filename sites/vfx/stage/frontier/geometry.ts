import * as T from 'three/webgpu'

export async function loadStone(folder: string, native: boolean) {
  const loader = new T.TextureLoader()
  const [r, base, relief] = await Promise.all([
    fetch(folder + 'stone.' + (native ? 'bin' : 'pack')),
    loader.loadAsync(folder + 'Basalt.png'),
    loader.loadAsync(folder + 'Bump.png'),
  ])
  if (!r.ok) throw Error('Missing stone mesh')
  const data = await (native
    ? r
    : new Response(r.body!.pipeThrough(new DecompressionStream('gzip')))
  ).arrayBuffer()
  const [n, count] = new Uint32Array(data, 0, 2)
  if (8 + n * 48 + count * 2 !== data.byteLength) throw Error('Invalid stone layout')
  const geometry = new T.BufferGeometry()
  const v = new Float32Array(data, 8, n * 12)
  for (const [name, k, len] of [
    ['position', 0, 3],
    ['normal', 3, 3],
    ['tangent', 6, 4],
    ['uv', 10, 2],
  ] as const) {
    const row = new Float32Array(n * len)
    for (let i = 0; i < n; i++) for (let j = 0; j < len; j++) row[i * len + j] = v[i * 12 + k + j]
    geometry.setAttribute(name, new T.BufferAttribute(row, len))
  }
  geometry.setIndex(new T.BufferAttribute(new Uint16Array(data, 8 + n * 48, count), 1))
  base.colorSpace = T.SRGBColorSpace
  return { geometry, base, relief }
}

function sheath(inner: boolean) {
  const data: number[] = [],
    index: number[] = [],
    uv: number[] = []
  const slices = 56,
    rings = 47
  for (let i = 0; i <= rings; i++) {
    const u = i / rings
    const z = -1.83 + u * (inner ? 8.6 : 11.35)
    const nose = Math.min(1, u / 0.145)
    const bow = Math.sqrt(Math.max(0.001, 1 - (1 - nose) ** 2))
    const width = inner ? 0.79 - 0.56 * u : 1.19 + 0.36 * u
    for (let j = 0; j <= slices; j++) {
      const angle = (j / slices) * Math.PI * 2
      const r =
        bow * width * (1 + (0.055 * Math.sin(7 * angle + u * 5) + 0.054 * Math.sin(11 * angle + u * 2)) * u)
      data.push(r * Math.cos(angle), r * Math.sin(angle), z)
      uv.push(j / slices, u)
      if (i && j) {
        const a = i * (slices + 1) + j,
          b = a - 1,
          c = b - slices - 1,
          d = c + 1
        index.push(c, d, a, c, a, b)
      }
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(data, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  g.setIndex(index)
  g.computeVertexNormals()
  return g
}

export function library(stone?: Awaited<ReturnType<typeof loadStone>>) {
  const plane = new T.PlaneGeometry(2, 2)
  const sphere = new T.SphereGeometry(1, 96, 64)
  const gas = new T.SphereGeometry(1, 40, 24)
  const disc = new T.RingGeometry(0.18, 1, 180, 12)
  const inner = sheath(true),
    outer = sheath(false)
  const rubble = new T.IcosahedronGeometry(1, 0)
  return { stone, plane, sphere, gas, disc, inner, outer, rubble }
}
export type Library = ReturnType<typeof library>

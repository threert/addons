import * as T from 'three/webgpu'

export const hit = 142 / 30
export const eruption = 203 / 30
export const stations = [16, 34, 56, 82, 114, 154, 204, 270, 360]
export function burstTime(z: number) {
  return eruption + 0.42 * (1 - Math.exp(-z / 110))
}
export const textureNames = [
  'Field',
  'Lava',
  'Ink',
  'Stroke',
  'Rake',
  'Burst',
  'Spray',
  'Chips',
  'Star',
  'Rock',
  'Glow',
  'Spark',
  'Smoke',
  'Cloud',
  'Pale',
  'Grit',
] as const
export type Atlas = Record<(typeof textureNames)[number] | 'Relief', T.Texture>

// Share the arena's original maps. The cut surfaces must track the same strata as the intact floor.
function arenaMaps(scene: T.Scene) {
  const maps = new Map<string, T.Texture>()
  for (const o of scene.children) {
    if (
      !(o instanceof T.Mesh) ||
      !(o.material instanceof T.MeshBasicNodeMaterial) ||
      o.material.name !== 'ArenaFloor'
    )
      continue
    o.material.colorNode?.traverse(n => {
      if ('value' in n && n.value instanceof T.Texture) maps.set(n.value.name, n.value)
    })
    break
  }
  return maps
}

// Vertex stream, index stream, 384² linear flow field, fourteen PNGs, stone cut planes and rigid body tracks.
// The original X/Y/Z basis is retained here. Each cast matrix includes the Z reflection.
export async function loadArt(scene: T.Scene) {
  const shared = arenaMaps(scene)
  const response = await fetch('fx/ex/atlas.bin')
  if (!response.ok) throw new Error('EX atlas load failed (' + response.status + ')')
  const bytes = await response.arrayBuffer()
  const mesh = new T.BufferGeometry()
  const verts = new T.InterleavedBuffer(new Float32Array(bytes, 0, 772 * 10), 10)
  mesh.setAttribute('position', new T.InterleavedBufferAttribute(verts, 3, 0))
  mesh.setAttribute('normal', new T.InterleavedBufferAttribute(verts, 3, 3))
  mesh.setAttribute('inlay', new T.InterleavedBufferAttribute(verts, 4, 6))
  mesh.setIndex(new T.BufferAttribute(new Uint16Array(bytes, 30880, 1092), 1))
  const field = new T.DataTexture(new Uint8Array(bytes, 33064, 384 * 384 * 4), 384, 384)
  const atlas = {} as Atlas
  atlas.Field = field
  const images: ImageBitmap[] = []
  let offset = 33064 + 384 * 384 * 4
  const view = new DataView(bytes)
  await Promise.all(
    textureNames.slice(1).map(async name => {
      const n = view.getUint32(offset, true)
      if (!n) {
        offset += 4
        return
      } // Empty slots borrow a map from the current stage.
      const source = new Blob([new Uint8Array(bytes, offset + 4, n)], { type: 'image/png' })
      offset += 4 + n
      const image = await createImageBitmap(source, {
        premultiplyAlpha: 'none',
        imageOrientation: 'flipY',
        colorSpaceConversion: 'none',
      })
      images.push(image)
      const tex = (atlas[name] = new T.Texture(image))
      tex.flipY = false
      tex.colorSpace = ['Glow', 'Spark', 'Smoke', 'Cloud', 'Pale', 'Grit'].includes(name)
        ? T.NoColorSpace
        : T.SRGBColorSpace
    }),
  )
  for (const name of textureNames) {
    const tex = atlas[name]
    if (!tex) continue
    const mips = [
      'Field',
      'Stroke',
      'Spray',
      'Rock',
      'Glow',
      'Spark',
      'Smoke',
      'Cloud',
      'Pale',
      'Grit',
    ].includes(name)
    tex.wrapS = tex.wrapT = T.RepeatWrapping
    tex.magFilter = T.LinearFilter
    tex.minFilter = mips ? T.LinearMipmapLinearFilter : T.LinearFilter
    tex.generateMipmaps = mips
    tex.name = 'EX ' + name
    tex.needsUpdate = true
  }
  const owned = Object.values(atlas)
  atlas.Rock ??= shared.get('T_ArenaStone') ?? atlas.Grit
  atlas.Relief = shared.get('T_ArenaStoneN') ?? atlas.Rock
  const animation = new Float32Array(bytes, (offset + 3) & ~3)
  return {
    mesh,
    atlas,
    animation,
    dispose() {
      for (const tex of owned) tex.dispose()
      for (const image of images) image.close()
    },
  }
}

export function seeded(seed: number) {
  const buf = new Int32Array(56)
  const big = 2147483647
  let mj = 161803398 - Math.abs(seed),
    mk = 1
  buf[55] = mj
  for (let i = 1; i < 55; i++) {
    const ii = (21 * i) % 55
    buf[ii] = mk
    mk = mj - mk
    if (mk < 0) mk += big
    mj = buf[ii]
  }
  for (let pass = 0; pass < 4; pass++)
    for (let i = 1; i <= 55; i++) {
      buf[i] -= buf[1 + ((i + 30) % 55)]
      if (buf[i] < 0) buf[i] += big
    }
  let a = 0,
    b = 21
  return () => {
    if (++a > 55) a = 1
    if (++b > 55) b = 1
    let x = buf[a] - buf[b]
    if (x === big) x--
    if (x < 0) x += big
    buf[a] = x
    return Math.fround(x / big)
  }
}

function mesh(vertex: number[], uv: number[], indices: number[]) {
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(vertex, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geo.setIndex(indices)
  return geo
}

export function foldedSail() {
  const cols = 80,
    rows = 36,
    v: number[] = [],
    uv: number[] = [],
    tri: number[] = []
  for (let j = 0; j <= rows; j++)
    for (let i = 0; i <= cols; i++) {
      const t = j / rows,
        u = i / cols,
        x = u * 2 - 1,
        a = Math.abs(x),
        k = j * (cols + 1) + i
      const lateral = x * t * (0.47 + 1.22 * t)
      const rise = T.MathUtils.lerp(1.57 * t, 0.151 * (1 - Math.exp(-5.3 * t)) + 0.137 * t, a ** 1.18)
      const curl = 0.09 * t * (a * a + 0.25 * Math.cos(x * 21 + t * 3))
      v.push(lateral, rise, curl)
      uv.push(u, t)
      if (i && j) tri.push(k - cols - 2, k - 1, k, k - cols - 2, k, k - cols - 1)
    }
  return mesh(v, uv, tri)
}

export function bowWaves() {
  const cols = 40,
    rows = 8,
    stride = cols + 1,
    v: number[] = [],
    uv: number[] = [],
    tri: number[] = []
  for (const sign of [-1, 1])
    for (let j = 0; j <= rows; j++)
      for (let i = 0; i <= cols; i++) {
        const z = i / cols,
          y = j / rows,
          k = v.length / 3,
          kick = Math.sin(z * 2.55)
        v.push(
          sign * (0.06 + (1 - z) * (0.34 + 0.83 * y) + y * 0.12),
          y * (0.23 + 0.74 * kick),
          z - 0.15 * y * kick,
        )
        uv.push(z, y)
        if (i && j) tri.push(k - stride - 1, k - stride, k, k - stride - 1, k, k - 1)
      }
  return mesh(v, uv, tri)
}

export function fissure() {
  const v: number[] = [],
    uv: number[] = [],
    tri: number[] = []
  for (let i = 0; i <= 384; i++) {
    const k = i / 384,
      z = 0.1 + 900 * k * k,
      width = 1.74 + 0.009 * z,
      a = i * 2
    v.push(-width, 0.068, z, width, 0.068, z)
    uv.push(-1, z, 1, z)
    if (i) tri.push(a - 2, a, a - 1, a, a + 1, a - 1)
  }
  return mesh(v, uv, tri)
}

// Instancing keeps a single quad per batch and one immutable sample per shard.
export function cards(kind: 'debris' | 'shale' | 'ash') {
  const v: number[] = [],
    aux: number[] = [],
    foot: number[] = []
  if (kind === 'debris') {
    const r = seeded(19741)
    for (let i = 0; i < 1380; i++) {
      v.push(r(), r(), r())
      aux.push(r(), r(), r(), i < 86 ? 0 : i < 218 ? 1 : 2)
    }
  } else if (kind === 'shale') {
    const r = seeded(243)
    for (let i = 0; i < 81; i++) {
      const z = r()
      let size = 0.009 + r() ** 4 * 0.041
      if (i < 9) size = 0.028 + 0.031 * r()
      aux.push(r(), r(), size, i === 0 ? 2 : i < 9 ? 3 + i : z)
      v.push((i % 2 === 0 ? -1 : 1) * (0.013 + r() * 0.96), 0.24 + r() * 1.11, -0.05 - z * 0.14)
    }
  } else {
    const r = seeded(8071)
    for (let s = stations.length - 1; s >= 0; s--)
      for (let j = 0; j < 12; j++) {
        const z = stations[s],
          spread = 1 + z * 0.022
        foot.push(z + (1 - (2 * (j + r())) / 12) * Math.min(5 * spread, z * 0.33))
        v.push((j % 2 === 0 ? 1 : -1) * (0.05 + 0.94 * r()), r(), r())
        aux.push(spread, burstTime(z) + 0.17 * r(), 1.19 + 0.69 * r(), r())
      }
  }
  const g = instancedQuad(v.length / 3)
  g.setAttribute('seed', new T.InstancedBufferAttribute(new Float32Array(v), 3))
  g.setAttribute('aux', new T.InstancedBufferAttribute(new Float32Array(aux), 4))
  if (foot.length) g.setAttribute('foot', new T.InstancedBufferAttribute(new Float32Array(foot), 1))
  return g
}

export function instancedQuad(n: number) {
  const g = new T.InstancedBufferGeometry()
  g.setAttribute(
    'position',
    new T.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0], 3),
  )
  g.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2))
  g.setIndex([0, 2, 1, 2, 3, 1])
  g.instanceCount = n
  return g
}

export function halfWidth(length: number, z: number) {
  const far = length - 45
  if (z <= 0 || z >= length) return 0
  if (z < 7) return ((1.5 + 7 * 0.009) * z) / 7
  if (z > far) return ((1.5 + far * 0.009) * (length - z)) / 45
  return 1.5 + z * 0.009
}

// Two fracture walls followed by free-flying chunks and the hinge slabs at the lip.
export function trenchMesh(length: number) {
  const r = seeded(9173),
    zs = [0, 7, length - 45, length]
  for (let z = 0.9, step = 0.9; z < length; z += step, step = Math.min(step * 1.045, 14)) zs.push(z)
  zs.sort((a, b) => a - b)
  for (let i = zs.length - 1; i > 0; i--) if (zs[i] - zs[i - 1] < 0.05) zs.splice(i, 1)
  const v: number[] = [],
    tag: number[] = [],
    piv: number[] = [],
    tri: number[] = []
  for (const side of [-1, 1])
    for (let j = 0; j < zs.length; j++) {
      const z = zs[j],
        w = halfWidth(length, z),
        d = w * 1.7 + (w > 0 ? 1.1 : 0)
      const start = v.length / 3,
        lip = w * (0.1 + 0.3 * r())
      const p = (x: number, y: number, heat: number) => {
        v.push(x * side, y, z)
        tag.push(heat, r(), 0, 0)
        piv.push(0, 0, 0, 0)
      }
      p(0, -d, 0.97)
      p(w * (0.26 + 0.1 * r()), -d * (0.8 + 0.08 * r()), 0.62)
      p(w * (0.55 + 0.12 * r()), -d * (0.46 + 0.1 * r()), 0.07)
      p(w * (0.84 + 0.08 * r()), -d * (0.13 + 0.06 * r()), 0.14)
      p(w, 0, 0.62)
      p(w * (1.22 + 0.22 * r()), lip, 0.36)
      p(w * (1.9 + 0.8 * r()), -0.03, 0)
      if (!j) continue
      for (let k = 1; k < 7; k++) {
        const b = start + k,
          a = b - 7
        if (r() < 0.5) tri.push(a - 1, b - 1, b, a - 1, b, a)
        else tri.push(a - 1, b - 1, a, a, b - 1, b)
      }
    }
  function stone(
    px: number,
    pz: number,
    size: number,
    kind: number,
    land: number,
    flight: number,
    heat: number,
    lean: number,
  ) {
    const seed = r(),
      turn = r() * Math.PI * 2,
      cs = Math.cos(turn),
      sn = Math.sin(turn)
    const add = (x: number, y: number, z: number, dx = 0) =>
      v.push((x * cs - z * sn + dx) * size, y * size, (x * sn + z * cs) * size)
    const at = v.length / 3,
      tall = kind === 2 ? 0.3 + 0.45 * r() : 0.5 + 0.5 * r()
    add(-0.6, 0, -0.5)
    add(0.62, 0, -0.38)
    add(0.05, 0, 0.72)
    add(lean * 0.6, tall, 0.1 * (r() - 0.5), Math.sign(px) * lean * 0.5)
    for (let i = 0; i < 4; i++) {
      tag.push(heat, seed, kind, 0)
      piv.push(px, pz, land, flight)
    }
    tri.push(at, at + 1, at + 3, at + 1, at + 2, at + 3, at + 2, at, at + 3, at, at + 2, at + 1)
  }
  for (let j = 1; j < zs.length - 1; j++) {
    const z = zs[j],
      w = halfWidth(length, z),
      gap = zs[j + 1] - z
    if (w < 0.2) continue
    for (let k = 0; k < (z < 90 ? 2 : 1); k++) {
      const s = r() < 0.5 ? -1 : 1
      stone(
        s * w * (1.15 + 0.75 * r()),
        z + gap * r(),
        w * (0.35 + 0.75 * r()),
        2,
        0,
        0,
        0.16 + 0.2 * r(),
        0.4 + 0.8 * r(),
      )
    }
    for (let k = 0; k < (z < 160 ? 3 : 1); k++) {
      const s = r() < 0.5 ? -1 : 1
      stone(
        s * w * (0.9 + 0.5 * r()),
        z + gap * r(),
        w * (0.16 + 0.42 * r()),
        1,
        s * w * (1.8 + 6.5 * r()),
        0.55 + 0.7 * r(),
        0.55,
        0.3,
      )
    }
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(v, 3))
  geo.setAttribute('tag', new T.Float32BufferAttribute(tag, 4))
  geo.setAttribute('pivot', new T.Float32BufferAttribute(piv, 4))
  geo.setIndex(tri)
  return geo
}

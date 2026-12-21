// Binary spans are byte offsets and element counts. All payloads start on 4-byte boundaries.
export type Span = [number, number]
export type GeometryData = {
  position: Span
  index: Span
  normal?: Span
  uv?: Span
  tangent?: Span
  uv1?: Span
}
export type ObjectData = { geo: number; mat: number; matrix: number[]; motion: number; fracture: boolean }
export type ParticleStyle = {
  tile: number
  mask: number
  dissolve: number
  softness: number
  scroll: number[]
  drift: number[]
  bright: number[]
  dark: number[]
  alpha: number
  intensity: number
  blend: number
  low: number
  high: number
  name: string
  power: number
  boost: number
  depth: number
}
export type Frame = {
  time: number
  stage: string
  point: number[]
  camera: number[]
  fov: number
  near: number
  far: number
  motion: Span
  bones: Span
  bolt?: Span
  clock: number
  glow: number
  indicator: number
  fade: number
  tight: number
  scar: number
  age: number
  black: boolean
  sprites: { material: number; attributes: Span; index: Span }[]
  fogWindow: number[]
  fractures: { geo: number; matrix: number[]; dissolve: number; cell: number; seed: number }[]
  lights: { pos: number[]; color: number[]; intensity: number; range: number }[]
}
export type Take = {
  objects: ObjectData[]
  meshes: GeometryData[]
  frames: Frame[]
  skin: { weights: Span; indices: Span; bind: Span }
  decals: GeometryData[]
  styles: ParticleStyle[]
  maps: Record<string, string>
}

// Convert once at import. Reflecting both bases preserves the determinant,
// camera roll, and the local -Z forward convention of Three's PerspectiveCamera.
export function reflectZ(m: number[]) {
  return m.map((v, i) => ((i % 4 === 2) !== (Math.floor(i / 4) % 4 === 2) ? -v : v))
}

export const stride = 17 // 16 column-major floats, then hit flash (-1 hides the object).
export const tileCount = 4
export const fps = 30

export function wrapFrame(frame: number, count: number) {
  return ((Math.floor(frame) % count) + count) % count
}

export function unpackRibbons(
  bytes: ArrayBuffer,
  [start, count]: Span,
  position: Float32Array,
  uv: Float32Array,
  energy: Float32Array,
  index: Uint32Array,
  half: (n: number) => number,
) {
  const data = new DataView(bytes, start, count * 32)
  let length = 0
  for (let i = 0; i < count; i++) {
    const offset = 32 * i,
      j = i * 2
    for (let c = 0; c < 6; c++) position[i * 6 + c] = data.getFloat32(offset + c * 4, true)
    const x = half(data.getUint16(offset + 24, true))
    const r = half(data.getUint16(offset + 26, true))
    const a = half(data.getUint16(offset + 28, true))
    const kind = data.getUint8(offset + 30)
    for (let k = 0; k < 2; k++) {
      uv[(j + k) * 2] = x
      uv[(j + k) * 2 + 1] = k ? 1 : -1
      energy[(j + k) * 3] = r
      energy[(j + k) * 3 + 1] = kind
      energy[(j + k) * 3 + 2] = a
    }
    // Each discharge is a collection of *disjoint* strips. Never bridge a gap.
    if (data.getUint8(offset + 31)) {
      index[length++] = j
      index[length++] = j + 1
      index[length++] = j + 3
      index[length++] = j
      index[length++] = j + 3
      index[length++] = j + 2
    }
  }
  return length
}

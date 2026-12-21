import * as T from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  normalWorld,
  positionWorld,
  texture,
  uniform,
  vec3,
  wgslFn,
} from 'three/tsl'
import type { Host } from '../../stage/cast.ts'
import { prepareStone } from '../../stage/stone.ts'
import type { Atlas } from './geometry.ts'
import { rawMaterial } from './sheets.ts'
import { molten } from './stone.ts'

interface Vertex {
  p: T.Vector3
  n: T.Vector3
  edge: number
  cap: boolean
}
interface Track {
  start: number
  end: number
  planes: T.Plane[]
  scale: T.Vector3
  cell: number
  seed: number
  energy: number
  seam: boolean
  keys: Float32Array
}
interface Source {
  first: number
  count: number
  frame: number
  home: T.Matrix4
  tracks: Track[]
  indices: number[]
}
const reflection = new T.Matrix4().makeScale(1, 1, -1)

// Only cutting planes, rigid-body keys and heat/dissolve values are recorded.
// Original triangles come from the SC_Main glacial stone meshes in the live arena.
function unpack(values: Float32Array) {
  let i = 0
  function read() {
    return values[i++]
  }
  const sources: Source[] = []
  const n = read()
  for (let j = 0; j < n; j++) {
    const first = read(),
      count = read(),
      frame = read()
    const home = new T.Matrix4().fromArray(values, i)
    i += 16
    const tracks: Track[] = []
    const m = read()
    for (let k = 0; k < m; k++) {
      const start = read(),
        end = read(),
        numPlanes = read()
      const planes = Array.from({ length: numPlanes }, () =>
        new T.Plane().setComponents(read(), read(), read(), read()),
      )
      const scale = new T.Vector3(read(), read(), read())
      const cell = read(),
        seed = read(),
        energy = read(),
        seam = read() !== 0
      const keys = values.subarray(i, i + 9 * (end - start))
      i += keys.length
      tracks.push({ start, end, planes, scale, cell, seed, energy, seam, keys })
    }
    sources.push({ first, count, frame, home: home.premultiply(reflection), tracks, indices: [] })
  }
  return sources
}

function trim(triangles: Vertex[], plane: T.Plane) {
  const output: Vertex[] = [],
    ring: T.Vector3[] = []
  for (let i = 0; i < triangles.length; i += 3) {
    const polygon: Vertex[] = []
    let a = triangles[i + 2],
      d = plane.distanceToPoint(a.p)
    for (let j = 0; j < 3; j++) {
      const b = triangles[i + j],
        e = plane.distanceToPoint(b.p)
      if (d <= 0 !== e <= 0) {
        const u = d / (d - e)
        const p = a.p.clone().lerp(b.p, u)
        const n = a.n.clone().lerp(b.n, u).normalize()
        const edge = a.edge + (b.edge - a.edge) * u
        ring.push(p)
        polygon.push({ p, n, edge, cap: a.cap })
      }
      if (e <= 0) polygon.push(b)
      a = b
      d = e
    }
    for (let j = 2; j < polygon.length; j++) output.push(polygon[0], polygon[j - 1], polygon[j])
  }
  if (ring.length < 3) return output
  const mid = ring.reduce((s, p) => s.add(p), new T.Vector3()).divideScalar(ring.length)
  const n = plane.normal
  const x = n
    .clone()
    .cross(Math.abs(n.y) < 0.9 ? new T.Vector3(0, 1, 0) : new T.Vector3(1, 0, 0))
    .normalize()
  const y = n.clone().cross(x)
  const angle = (p: T.Vector3) => Math.atan2(p.dot(y) - mid.dot(y), p.dot(x) - mid.dot(x))
  ring.sort((a, b) => angle(a) - angle(b))
  const segments: [T.Vector3, T.Vector3][] = []
  let edge = Infinity
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i],
      b = ring[(i + 1) % ring.length]
    if (a.distanceToSquared(b) < 1e-8) continue
    segments.push([a, b])
    const axis = b.clone().sub(a).normalize()
    edge = Math.min(edge, mid.clone().sub(a).cross(axis).length())
  }
  const center = { p: mid, n, edge, cap: true }
  // Mesh-local coordinates are left handed here. Reflection into Three's world
  // reverses the winding of each triangle as the rigid pose is applied.
  for (const [a, b] of segments) {
    output.push(center, { p: b, n, edge: 0, cap: true }, { p: a, n, edge: 0, cap: true })
  }
  return output
}

function sourceTriangles(source: Source, mesh: T.Mesh) {
  const pos = mesh.geometry.getAttribute('position'),
    nor = mesh.geometry.getAttribute('normal')
  const local = source.home.clone().invert().multiply(mesh.matrixWorld)
  const norm = new T.Matrix3().getNormalMatrix(local)
  const result: Vertex[] = []
  for (const i of source.indices) {
    const p = new T.Vector3().fromBufferAttribute(pos, i).applyMatrix4(local)
    const n = new T.Vector3().fromBufferAttribute(nor, i).applyNormalMatrix(norm)
    result.push({ p, n, edge: 0, cap: false })
  }
  return result
}

interface Segment {
  offset: number
  end: number
  home: T.Matrix4
  from: number
  until: number
  track?: Track
}

// Transform the surviving chunks in one dynamic batch shared by both cameras.
function batch() {
  const points: number[] = [],
    normals: number[] = [],
    labels: number[] = []
  const spans: Segment[] = []
  function append(source: Source, triangles: Vertex[], track?: Track) {
    const offset = points.length / 3
    const planes = track?.planes ?? []
    const trimmed = planes.reduce(trim, triangles)
    const seam = track?.seam ? track.start / 30 : 99
    for (const v of trimmed) {
      const distance = v.cap ? v.edge : track?.seam ? Math.abs(planes[0].distanceToPoint(v.p)) : 99
      points.push(v.p.x, v.p.y, v.p.z)
      normals.push(v.n.x, v.n.y, v.n.z)
      labels.push(distance, v.cap ? 1 : 0, seam, track?.energy ?? 0)
    }
    spans.push({
      offset,
      end: points.length / 3,
      home: source.home,
      from: track?.start ?? 0,
      until: track?.end ?? source.frame,
      track,
    })
  }
  function add(source: Source, mesh: T.Mesh) {
    mesh.updateWorldMatrix(true, false)
    const triangles = sourceTriangles(source, mesh)
    append(source, triangles)
    for (const track of source.tracks) append(source, triangles, track)
  }
  function build() {
    const geo = new T.BufferGeometry()
    const count = points.length / 3
    const pos = new T.BufferAttribute(new Float32Array(points.length), 3).setUsage(T.DynamicDrawUsage)
    const nor = new T.BufferAttribute(new Float32Array(normals.length), 3).setUsage(T.DynamicDrawUsage)
    const turn = new T.BufferAttribute(new Float32Array(count * 4), 4).setUsage(T.DynamicDrawUsage)
    const life = new T.BufferAttribute(new Float32Array(count * 4), 4).setUsage(T.DynamicDrawUsage)
    const idx = new T.BufferAttribute(new Uint16Array(count), 1).setUsage(T.DynamicDrawUsage)
    geo.setAttribute('position', pos)
    geo.setAttribute('normal', nor)
    // The shared basalt shader expects each fragment's *rest* shape in
    // Three coordinates. The clipping planes and rigid poses retain source Z.
    const local = new T.Float32BufferAttribute(points, 3)
    const slope = new T.Float32BufferAttribute(normals, 3)
    const cut = new T.BufferAttribute(new Float32Array(count), 1)
    for (let i = 0; i < count; i++) {
      local.setZ(i, -local.getZ(i))
      slope.setZ(i, -slope.getZ(i))
      cut.setX(i, labels[4 * i + 1] ? labels[4 * i] : -1)
      idx.setX(i, i)
    }
    geo.setAttribute('cutLocal', local)
    geo.setAttribute('cutNormal', slope)
    geo.setAttribute('cutEdge', cut)
    geo.setAttribute('marks', new T.Float32BufferAttribute(labels, 4))
    geo.setAttribute('life', life)
    geo.setAttribute('turn', turn)
    geo.setIndex(idx)
    // All pieces are indexed here. The live draw list is compacted later.
    prepareStone(
      geo,
      spans.map(({ offset }) => ({ first: offset })),
    )
    geo.deleteAttribute('cutEdge')
    const v = new T.Vector3(),
      p = new T.Vector3(),
      p1 = new T.Vector3()
    const q = new T.Quaternion(),
      q1 = new T.Quaternion()
    const m = new T.Matrix4(),
      normal = new T.Matrix3()
    function update(frame: number) {
      let drawn = 0
      for (const span of spans) {
        if (frame < span.from || frame >= span.until) continue
        const tr = span.track
        let fade = 0,
          glow = 0
        if (tr) {
          const a = Math.floor(frame),
            b = Math.min(tr.end - 1, a + 1),
            u = frame - a
          const i = (a - tr.start) * 9,
            j = (b - tr.start) * 9
          const k = tr.keys
          p.fromArray(k, i).lerp(p1.fromArray(k, j), u)
          q.fromArray(k, i + 3).slerp(q1.fromArray(k, j + 3), u)
          m.compose(p, q, tr.scale).premultiply(reflection)
          fade = T.MathUtils.lerp(k[i + 7], k[j + 7], u)
          glow = T.MathUtils.lerp(k[i + 8], k[j + 8], u)
        } else m.copy(span.home)
        normal.getNormalMatrix(m)
        for (let i = span.offset; i < span.end; i++) {
          v.fromArray(points, i * 3)
            .applyMatrix4(m)
            .toArray(pos.array, i * 3)
          v.fromArray(normals, i * 3)
            .applyNormalMatrix(normal)
            .toArray(nor.array, i * 3)
          if (tr) q.toArray(turn.array, i * 4)
          life.setXYZW(i, tr?.cell ?? 1, tr?.seed ?? 0, fade, glow)
          idx.setX(drawn++, i)
        }
      }
      geo.setDrawRange(0, drawn)
      pos.needsUpdate = nor.needsUpdate = life.needsUpdate = turn.needsUpdate = idx.needsUpdate = true
    }
    return { geo, update }
  }
  return { add, build }
}

export function cleave(h: Host, atlas: Atlas, animation: Float32Array) {
  const targets = h.scene.children.filter(
    (o): o is T.Mesh<T.BufferGeometry, T.MeshBasicNodeMaterial> =>
      o instanceof T.Mesh && o.material.name === 'ArenaStone',
  )
  const combined = targets.find(o => o.geometry.attributes.position?.count === 213570)
  if (!combined?.geometry.index) return { update(_t: number) {}, dispose() {} }
  const whole = combined.geometry
  const others = targets.filter(o => o !== combined)
  const sources = unpack(animation)
  const start = Math.min(...sources.map(s => s.frame))
  const elements = whole.index!.array
  const keep: number[] = []
  const statics = sources.filter(s => s.first >= 0)
  for (let i = 0; i < elements.length; i += 3) {
    const k = elements[i]
    const source = statics.find(s => k >= s.first && k < s.first + s.count)
    const indices = source?.indices ?? keep
    indices.push(k, elements[i + 1], elements[i + 2])
  }

  const grid = batch()
  const hidden: { mesh: T.Mesh; visible: boolean }[] = []
  for (const source of sources) {
    let mesh = combined
    if (source.first < 0) {
      mesh = others[-1 - source.first]
      if (!mesh?.geometry.index) continue
      source.indices = Array.from(mesh.geometry.index.array)
      hidden.push({ mesh, visible: mesh.visible })
    }
    grid.add(source, mesh)
  }
  const remaining = whole.clone()
  remaining.setIndex(keep)
  const all = grid.build()
  const time = uniform(0)
  const material = rawMaterial(true)
  material.name = 'EX magma and stone'
  material.side = T.FrontSide
  const rock = texture(atlas.Rock)
  const skin = combined.material.colorNode ?? vec3(0.025, 0.032, 0.046)
  const flipZ = vec3(1, 1, -1)
  material.fragmentNode = wgslFn<T.Node[]>(molten)(
    skin,
    positionWorld,
    attribute('cutLocal', 'vec3').mul(flipZ),
    attribute('cutNormal', 'vec3').mul(flipZ),
    attribute('marks', 'vec4'),
    attribute('life', 'vec4'),
    time,
    attribute('turn', 'vec4'),
    normalWorld,
    cameraPosition.sub(positionWorld),
    rock,
    texture(atlas.Relief),
    rock,
  )
  const shed = new T.Mesh(all.geo, material)
  shed.name = 'EX broken columns'
  shed.frustumCulled = false
  shed.visible = false
  h.root.add(shed)
  function restore() {
    if (combined!.geometry === remaining) combined!.geometry = whole
    for (const { mesh, visible } of hidden) mesh.visible = visible
  }
  function update(t: number) {
    const frame = t * 30 + 0.00001
    shed.visible = frame >= start
    if (!shed.visible) {
      restore()
      return
    }
    combined!.geometry = remaining
    for (const { mesh } of hidden) mesh.visible = false
    all.update(frame)
    time.value = t
  }
  return {
    update,
    dispose() {
      restore()
      remaining.dispose()
      shed.removeFromParent()
      all.geo.dispose()
      material.dispose()
    },
  }
}

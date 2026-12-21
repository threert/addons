import * as T from 'three/webgpu'
import type { Surface } from './crust.ts'
import type { C, V, Pose } from './math.ts'
import { bands } from './bands.ts'
import { add, cos, cross, linear, max, mix, pow, rad, sat, sin, vec } from './math.ts'

interface Patch {
  start: number
  end: number
  depth: number
}

// One upload and one draw for a whole group of petals, strips or sprites. Keep the original
// triangle order within each patch, sorting only whole petals to avoid self-blend artifacts.
export class Batch {
  readonly mesh: T.Mesh<T.BufferGeometry, T.NodeMaterial>
  private readonly pos: Float32Array
  private readonly normal?: Float32Array
  private readonly uv: Float32Array
  private readonly prm: Float32Array
  private readonly color: Float32Array
  private readonly indices: Uint16Array
  private readonly triangles: Uint16Array
  private readonly patches: Patch[] = []
  private readonly attrs: T.BufferAttribute[] = []
  private readonly sorted: boolean
  private count = 0
  private patch = 0
  private strip = 0
  vertices = 0

  constructor(
    root: T.Group,
    name: string,
    order: number,
    mat: T.NodeMaterial,
    capacity: number,
    sorted = false,
  ) {
    this.sorted = sorted
    const g = new T.BufferGeometry()
    const attr = (key: string, stride: number) => {
      const data = new Float32Array(capacity * stride)
      const a = new T.BufferAttribute(data, stride).setUsage(T.DynamicDrawUsage)
      g.setAttribute(key, a)
      this.attrs.push(a)
      return data
    }
    this.pos = attr('position', 3)
    if (sorted) this.normal = attr('bNormal', 3)
    this.uv = attr('bData', 4)
    this.prm = attr('bParams', 4)
    this.color = attr('bColor', 4)
    this.indices = new Uint16Array(capacity * 6)
    this.triangles = sorted ? new Uint16Array(this.indices.length) : this.indices
    g.setIndex(new T.BufferAttribute(this.indices, 1).setUsage(T.DynamicDrawUsage))
    this.mesh = new T.Mesh(g, mat)
    this.mesh.name = 'Bloom ' + name
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = order
    this.mesh.visible = false
    root.add(this.mesh)
  }
  begin() {
    this.count = this.vertices = this.patches.length = 0
  }
  end(eye: V) {
    const g = this.mesh.geometry
    this.mesh.visible = this.count > 0
    g.setDrawRange(0, this.count)
    if (!this.count) return
    if (this.vertices * 3 > this.pos.length || this.count > this.indices.length)
      throw Error('Bloom capacity exceeded on ' + this.mesh.name)
    if (this.sorted) {
      for (const patch of this.patches) {
        let x = 0,
          y = 0,
          z = 0
        for (let i = patch.start; i < patch.end; i += 3) {
          const k = 3 * this.triangles[i]
          x += this.pos[k]
          y += this.pos[k + 1]
          z += this.pos[k + 2]
        }
        const inv = 3 / (patch.end - patch.start)
        x = x * inv - eye.x
        y = y * inv - eye.y
        z = z * inv - eye.z
        patch.depth = x * x + y * y + z * z
      }
      this.patches.sort((a, b) => b.depth - a.depth)
      let offset = 0
      for (const p of this.patches) {
        this.indices.set(this.triangles.subarray(p.start, p.end), offset)
        offset += p.end - p.start
      }
    }
    for (const attr of this.attrs) {
      attr.clearUpdateRanges()
      attr.addUpdateRange(0, this.vertices * attr.itemSize)
      attr.needsUpdate = true
    }
    const index = g.index!
    index.clearUpdateRanges()
    index.addUpdateRange(0, this.count)
    index.needsUpdate = true
  }
  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
  private vert(p: V, n: V | null, x: number, y: number, z: number, w: number, prm: C, col: C) {
    const i = this.vertices++
    p.toArray(this.pos, i * 3)
    if (n && this.normal) n.toArray(this.normal, i * 3)
    const k = i * 4
    this.uv[k] = x
    this.uv[k + 1] = y
    this.uv[k + 2] = z
    this.uv[k + 3] = w
    this.prm.set(prm, k)
    this.color.set(col, k)
  }
  private grid(start: number, rows: number, cols: number) {
    const w = cols + 1,
      idx = this.triangles
    let k = this.count
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const a = start + j * w + i,
          b = a + 1,
          c = a + w,
          d = c + 1
        idx[k++] = a
        idx[k++] = c
        idx[k++] = b
        idx[k++] = b
        idx[k++] = c
        idx[k++] = d
      }
    }
    this.count = k
  }
  quad(c: V, r: V, u: V, kind: number, seed: number, prm: C, col: C) {
    const a = this.vertices
    const p = add(c, r, -1).sub(u)
    this.vert(p, null, -1, -1, kind, seed, prm, col)
    this.vert(p.addScaledVector(r, 2), null, 1, -1, kind, seed, prm, col)
    this.vert(p.addScaledVector(u, 2), null, 1, 1, kind, seed, prm, col)
    this.vert(p.addScaledVector(r, -2), null, -1, 1, kind, seed, prm, col)
    const idx = this.triangles,
      k = this.count
    idx[k] = a
    idx[k + 1] = a + 2
    idx[k + 2] = a + 1
    idx[k + 3] = a
    idx[k + 4] = a + 3
    idx[k + 5] = a + 2
    this.count += 6
  }
  surface(grid: Surface, kind: number, seed: number, prm: C, col: C) {
    const first = this.vertices,
      n = grid.cells
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const k = j * (n + 1) + i
        this.vert(
          grid.positions[k],
          null,
          (2 * i) / n - 1,
          (2 * j) / n - 1,
          kind,
          seed,
          grid.ground?.[k] ?? prm,
          col,
        )
      }
    }
    this.grid(first, n, n)
  }
  beginStrip() {
    this.strip = this.vertices
  }
  row(p: V, half: V, u: number, seed: number, scroll: number, prm: C, col: C) {
    this.vert(add(p, half, -1), null, u, -1, seed, scroll, prm, col)
    this.vert(p, null, u, 0, seed, scroll, prm, col)
    this.vert(add(p, half), null, u, 1, seed, scroll, prm, col)
  }
  endStrip() {
    this.grid(this.strip, (this.vertices - this.strip) / 3 - 1, 2)
  }
  private beginPatch() {
    this.patch = this.count
  }
  private endPatch() {
    this.patches.push({ start: this.patch, end: this.count, depth: 0 })
  }
  blade(centres: V[], widths: V[], normals: V[], form: number, seed: number, heat: number, color: C) {
    this.beginPatch()
    const start = this.vertices,
      rows = centres.length - 1
    for (let j = 0; j <= rows; j++) {
      const along = j / rows,
        prm: C = [mix(0.97, 0.3, along * along), 0, 0.6, 0.85]
      for (let x = -1; x <= 1; x++)
        this.vert(add(centres[j], widths[j], x), normals[j], x, form * along, seed, heat, prm, color)
    }
    this.grid(start, rows, 2)
    this.endPatch()
  }

  petal(
    origin: V,
    axis: V,
    radial: V,
    rootRadius: number,
    length: number,
    width: number,
    pose: Pose,
    strap: number,
    rows: number,
    cols: number,
    seed: number,
    heat: number,
    fill: number,
    gone: number,
    layer: number,
    silk: number,
    color: C,
    hook = 0,
    sway = 0,
    phase = 0,
    rough = 0,
    flutter = 0,
    floorLift = 0,
  ) {
    length *= pose.length
    width *= pose.width
    if (length < 0.001 || width < 0.0001) return
    const p = add(origin, radial, rootRadius),
      step = length / rows
    this.beginPatch()
    const start = this.vertices,
      cosH = cos(pose.helix),
      sinH = sin(pose.helix)
    let outward = radial
    const profile = rough ? bands[Math.floor(seed)] : undefined
    const relief = cols >= 8 ? sat(2 - silk) : 0
    const prm: C = [fill, gone, layer, silk]
    const q = vec(),
      n = vec()
    for (let j = 0; j <= rows; j++) {
      const v = j / rows
      const rel = p.clone().sub(origin)
      rel.addScaledVector(axis, -rel.dot(axis))
      const rm = rel.length()
      if (rm > 0.02) outward = rel.multiplyScalar((rel.dot(outward) < 0 ? -1 : 1) / rm)
      const round = cross(axis, outward)
      const hk = sat((v - 0.76) / 0.24),
        ang = (pose.angle(v) + hook * hk * hk) * rad
      const ca = cos(ang),
        sa = sin(ang),
        meridian = linear(axis, ca, outward, sa)
      let inner = linear(axis, sa, outward, -ca)
      let dir = linear(meridian, cosH, round, sinH),
        side = linear(round, cosH, meridian, -sinH)
      if (sway) {
        const sw = sway * sin(v * 4.2 + phase) * v
        const d = linear(dir, cos(sw), side, sin(sw))
        side = linear(side, cos(sw), dir, -sin(sw))
        dir = d
      }
      const wave = flutter * v * v
      const tw = pose.twist * v + wave * sin(phase - 8.4 * v),
        cup = pose.cup + wave * sin(phase - 8.4 * v + 1.6) * 0.55
      if (tw) {
        const s = linear(side, cos(tw), inner, sin(tw))
        inner = linear(inner, cos(tw), side, -sin(tw))
        side = s
      }
      const leaf = max(pow(max(0, sin(Math.PI * pow(v, 1.22))), 0.85), 0.16 * (1 - v) ** 2 * sat(v * 14))
      const band = pow(sat((v + 0.02) / 0.16), 0.6) * pow(max(0, 1 - v ** 4), 0.75)
      let half = width * mix(leaf, band, strap)
      if (profile) half *= 1 + rough * (profile[j] / 65536 - 0.5) * 1.5
      const flange = relief * v * (0.081 * sin(v * 17 + seed + phase * 0.38) + 0.08)
      const roll = relief * v * 0.077 * sin(v * 13 + seed * 3.2 - phase * 0.43)
      const rib = relief * (0.05 + 0.012 * sin(v * 9 + seed)),
        bias = relief * 0.082 * sin(seed * 4.88 + v * 5.8)
      for (let i = 0; i <= cols; i++) {
        const x = (2 * i) / cols - 1,
          x2 = x * x,
          ridge = 1 / (1 + x2 * 22)
        const offset = (cup + roll * x + flange * x2) * x2 + rib * ridge
        const slope = x * (2 * cup + 3 * roll * x + 4 * flange * x2 - 44 * rib * ridge * ridge)
        q.copy(p)
          .addScaledVector(side, (x + bias * x2) * half)
          .addScaledVector(inner, offset * half)
        n.copy(inner)
          .multiplyScalar(1 + 2 * bias * x)
          .addScaledVector(side, -slope)
          .normalize()
        if (floorLift && q.y < origin.y + floorLift) {
          const s = floorLift / (2 * floorLift + origin.y - q.y)
          q.y = origin.y + floorLift * s
          n.set(n.x * s * s, n.y, n.z * s * s).normalize()
        }
        this.vert(q, n, x, v, seed, heat, prm, color)
      }
      p.addScaledVector(dir, step)
    }
    this.grid(start, rows, cols)
    this.endPatch()
  }
}

import * as T from 'three/webgpu'
import type { Host } from '../../stage/cast.ts'
import type { Cast } from './cast.ts'
import { halfWidth } from './geometry.ts'

// Make an actual six-sided opening in the wet floor. The original geometry stays untouched.
export function cutFloor(h: Host, c: Cast) {
  const floor = h.scene.children.find(
    (o): o is T.Mesh =>
      o instanceof T.Mesh &&
      (o.userData.exFloor === true ||
        o.material.name === 'ArenaFloor' ||
        o.geometry.attributes.position?.count === 179 * 179),
  )
  if (!floor) return { update(_open: number, _reach: number) {}, dispose() {} }
  const whole = floor.geometry
  whole.computeBoundingBox()
  const b = whole.boundingBox!
  const outer = [
    new T.Vector2(b.min.x, -b.max.z),
    new T.Vector2(b.max.x, -b.max.z),
    new T.Vector2(b.max.x, -b.min.z),
    new T.Vector2(b.min.x, -b.min.z),
  ]
  const split = new T.BufferGeometry()
  const p = new T.BufferAttribute(new Float32Array(30), 3).setUsage(T.DynamicDrawUsage)
  const uv = new T.BufferAttribute(new Float32Array(20), 2).setUsage(T.DynamicDrawUsage)
  const idx = new T.BufferAttribute(new Uint16Array(30), 1).setUsage(T.DynamicDrawUsage)
  split.setAttribute('position', p)
  split.setAttribute('uv', uv)
  split.setAttribute('normal', new T.Float32BufferAttribute(Array(10).fill([0, 1, 0]).flat(), 3))
  split.setAttribute('tangent', new T.Float32BufferAttribute(Array(10).fill([1, 0, 0, 1]).flat(), 4))
  split.setIndex(idx)
  split.boundingBox = b.clone()
  split.boundingSphere = b.getBoundingSphere(new T.Sphere())
  let lastOpen = 0,
    lastReach = 0
  function restore() {
    if (floor!.geometry === split) floor!.geometry = whole
  }
  function update(open: number, reach: number) {
    if (reach <= 0 || open <= 0) {
      restore()
      return
    }
    if (open === lastOpen && reach === lastReach) {
      floor!.geometry = split
      return
    }
    lastOpen = open
    lastReach = reach
    const hole: T.Vector2[] = []
    const tail = c.length - 45
    for (const [z, sign] of [
      [0, 0],
      [7, -1],
      [tail, -1],
      [c.length, 0],
      [tail, 1],
      [7, 1],
    ]) {
      const pt = c.start
        .clone()
        .addScaledVector(c.side, sign * open * halfWidth(c.length, z))
        .addScaledVector(c.front, (reach * z) / c.length)
      floor!.worldToLocal(pt)
      hole.push(new T.Vector2(pt.x, -pt.z))
    }
    const tau = 2 * Math.PI
    const angle = (point: T.Vector2) => {
      const dx = point.x - c.start.x,
        dz = -point.y - c.start.z
      const x = c.side.x * dx + c.side.z * dz
      const z = ((c.front.x * dx + c.front.z * dz) * c.length) / reach
      return Math.atan2(z - c.length * 0.5, x)
    }
    const base = angle(outer[0])
    const relative = (q: T.Vector2) => (angle(q) - base + tau) % tau
    const byAngle = (a: T.Vector2, b: T.Vector2) => relative(a) - relative(b)
    const ring = outer.slice().sort(byAngle)
    hole.sort(byAngle)
    const verts = ring.concat(hole)
    for (let k = 0; k < verts.length; k++) {
      const q = verts[k]
      p.setXYZ(k, q.x, b.max.y, -q.y)
      uv.setXY(k, (q.x - b.min.x) / (b.max.x - b.min.x), (q.y + b.max.z) / (b.max.z - b.min.z))
    }
    let count = 0
    function face(i: number, j: number, k: number) {
      const a = verts[i],
        b = verts[j],
        c = verts[k]
      const y = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
      if (Math.abs(y) < 1e-5) return
      idx.setXYZ(count, i, y > 0 ? j : k, y > 0 ? k : j)
      count += 3
    }
    let i = 0,
      j = 0
    while (i < 4 || j < 6) {
      const a = i + 1 < 4 ? relative(ring[i + 1]) : tau + (i === 3 ? 0 : 1)
      const b = j + 1 < 6 ? relative(hole[j + 1]) : tau + (j === 5 ? relative(hole[0]) : 9)
      if (i < 4 && (j >= 6 || a <= b)) {
        face(i % 4, (i + 1) % 4, 4 + (j % 6))
        i++
      } else {
        face(i % 4, 4 + ((j + 1) % 6), 4 + (j % 6))
        j++
      }
    }
    p.needsUpdate = uv.needsUpdate = idx.needsUpdate = true
    split.setDrawRange(0, count)
    floor!.geometry = split
  }
  return {
    update,
    dispose() {
      restore()
      split.dispose()
    },
  }
}

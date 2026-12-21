import * as T from 'three/webgpu'
import { stamp, type Stamp } from './crust.ts'

// ExplosionIndicator probes a regular, world-fixed grid. Instead of thousands
// of downward raycasts over the combined arena mesh each frame, project only
// its nearby, upward-facing triangles to the same sample locations once.
interface Face {
  moving: boolean
  x: number
  z: number
  y: number
  ux: number
  uz: number
  uy: number
  vx: number
  vz: number
  vy: number
  loX: number
  hiX: number
  loZ: number
  hiZ: number
  determinant: number
}

function nearby(scene: T.Scene, centre: T.Vector3) {
  const faces: Face[] = []
  const limit = centre.y + 5
  const matrix = new T.Matrix4(),
    world = new T.Matrix4(),
    local = new T.Matrix4()
  const a = new T.Vector3(),
    b = new T.Vector3(),
    c = new T.Vector3()
  function collect(geo: T.BufferGeometry) {
    const pos = geo.getAttribute('position'),
      ix = geo.index
    if (!pos) return
    const moving = pos instanceof T.BufferAttribute && pos.usage === T.DynamicDrawUsage
    const count = ix ? ix.count : pos.count
    for (let i = 0; i < count; i += 3) {
      a.fromBufferAttribute(pos, ix ? ix.getX(i) : i).applyMatrix4(matrix)
      b.fromBufferAttribute(pos, ix ? ix.getX(i + 1) : i + 1).applyMatrix4(matrix)
      c.fromBufferAttribute(pos, ix ? ix.getX(i + 2) : i + 2).applyMatrix4(matrix)
      if (Math.min(a.y, b.y, c.y) > limit || Math.max(a.y, b.y, c.y) < -1.48) continue
      const loX = Math.min(a.x, b.x, c.x),
        hiX = Math.max(a.x, b.x, c.x)
      const loZ = -Math.max(a.z, b.z, c.z),
        hiZ = -Math.min(a.z, b.z, c.z)
      if (loX > centre.x + 38 || hiX < centre.x - 38 || loZ > 38 - centre.z || hiZ < -38 - centre.z) continue
      const ux = b.x - a.x,
        uz = a.z - b.z,
        vx = c.x - a.x,
        vz = a.z - c.z
      const determinant = ux * vz - uz * vx
      if (determinant <= 1e-6) continue
      faces.push({
        moving,
        x: a.x,
        z: -a.z,
        y: a.y,
        ux,
        uz,
        uy: b.y - a.y,
        vx,
        vz,
        vy: c.y - a.y,
        loX,
        hiX,
        loZ,
        hiZ,
        determinant,
      })
    }
  }
  scene.traverseVisible(obj => {
    if (!(obj instanceof T.Mesh) || !['ArenaStone', 'ArenaRock', 'Geology'].includes(obj.material?.name))
      return
    world.identity()
    for (let node: T.Object3D | null = obj; node; node = node.parent) {
      if (node.matrixAutoUpdate) local.compose(node.position, node.quaternion, node.scale)
      else local.copy(node.matrix)
      world.premultiply(local)
    }
    if (obj instanceof T.InstancedMesh) {
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, matrix)
        matrix.premultiply(world)
        collect(obj.geometry)
      }
    } else {
      matrix.copy(world)
      collect(obj.geometry)
    }
  })
  return faces
}

function grid(faces: Face[], target: T.Vector3, pit?: Stamp) {
  const cells = pit ? 40 : 44,
    radius = pit ? 33.6 : 24,
    side = cells + 1
  const step = (radius * 2.06) / cells,
    inv = 0.5 / radius
  const count = side * side
  const maxStep = pit ? 2.4 : 1.2
  const geo = new T.BufferGeometry()
  const positions = new T.BufferAttribute(new Float32Array(count * 3), 3)
  const uv = new T.BufferAttribute(new Float32Array(count * 2), 2)
  const edge = new T.BufferAttribute(new Float32Array(count), 1)
  const heights = new Float32Array(count)
  geo.setAttribute('position', positions)
  geo.setAttribute('uv', uv)
  geo.setAttribute('cliff', edge)
  const indices: number[] = []
  for (let j = 0; j < cells; j++)
    for (let i = 0; i < cells; i++) {
      const n = j * side + i
      indices.push(n, n + 1, n + side, n + 1, n + side + 1, n + side)
    }
  geo.setIndex(indices)
  let ox = NaN,
    oz = NaN,
    cx = NaN,
    cz = NaN
  function sample(centre: T.Vector3) {
    if (centre.x === cx && centre.z === cz) return
    cx = centre.x
    cz = centre.z
    const x0 = Math.round(cx / step) - cells / 2
    const z0 = Math.round(-cz / step) - cells / 2
    if (ox !== x0 || oz !== z0) {
      ox = x0
      oz = z0
      heights.fill(0)
      if (pit)
        for (let j = 0; j < side; j++)
          for (let i = 0; i < side; i++)
            heights[j * side + i] = pit.height((ox + i) * step - target.x, (oz + j) * step + target.z)
      for (const face of faces) {
        const x1 = Math.max(0, Math.ceil(face.loX / step) - ox),
          x2 = Math.min(cells, Math.floor(face.hiX / step) - ox)
        const z1 = Math.max(0, Math.ceil(face.loZ / step) - oz),
          z2 = Math.min(cells, Math.floor(face.hiZ / step) - oz)
        for (let j = z1; j <= z2; j++)
          for (let i = x1; i <= x2; i++) {
            const x = (i + ox) * step,
              z = (j + oz) * step
            const dx = x - face.x,
              dz = z - face.z
            const u = (dx * face.vz - dz * face.vx) / face.determinant
            const v = (dz * face.ux - dx * face.uz) / face.determinant
            if (u < 0 || v < 0 || u + v > 1) continue
            const y = face.y + u * face.uy + v * face.vy
            if (y <= target.y + 5 && y > heights[j * side + i]) heights[j * side + i] = y
          }
      }
      for (let j = 0; j < side; j++)
        for (let i = 0; i < side; i++) {
          const k = j * side + i,
            h = heights[k]
          const cliff =
            (i > 0 && Math.abs(h - heights[k - 1]) > maxStep) ||
            (i < cells && Math.abs(h - heights[k + 1]) > maxStep) ||
            (j > 0 && Math.abs(h - heights[k - side]) > maxStep) ||
            (j < cells && Math.abs(h - heights[k + side]) > maxStep)
          positions.setXYZ(k, (ox + i) * step - target.x, (oz + j) * step + target.z, h)
          edge.setX(k, cliff ? 0 : 1)
        }
      positions.needsUpdate = true
      edge.needsUpdate = true
      geo.computeBoundingSphere()
    }
    for (let j = 0; j < side; j++)
      for (let i = 0; i < side; i++)
        uv.setXY(j * side + i, ((ox + i) * step - cx) * inv + 0.5, ((oz + j) * step + cz) * inv + 0.5)
    uv.needsUpdate = true
  }
  sample(target)
  function height(dx: number, dz: number) {
    const x = target.x + dx,
      z = dz - target.z,
      floor = pit?.height(dx, dz) ?? 0
    let h = floor
    for (const face of faces) {
      if (x < face.loX || x > face.hiX || z < face.loZ || z > face.hiZ) continue
      const a = x - face.x,
        b = z - face.z
      const u = (a * face.vz - b * face.vx) / face.determinant,
        v = (b * face.ux - a * face.uz) / face.determinant
      if (u < 0 || v < 0 || u + v > 1) continue
      const y = face.y + u * face.uy + v * face.vy
      if (y <= target.y + 8 && y > h) h = y
    }
    return h > floor + 1.7 && target.y < floor + 1.7 ? floor : h
  }
  function tilt(dx: number, dz: number) {
    const cell = (p: number, origin: number) =>
      Math.max(1, Math.min(cells - 1, Math.round(p / step - origin)))
    const k = cell(target.x + dx, ox) + side * cell(-target.z + dz, oz)
    const x = (heights[k + 1] - heights[k - 1]) / (2 * step),
      z = (heights[k + side] - heights[k - side]) / (2 * step)
    return x * x + z * z < 0.49 ? { x, z } : { x: 0, z: 0 }
  }
  return { geo, sample, tilt, height }
}
export function terrain(scene: T.Scene, target: T.Vector3) {
  const faces = nearby(scene, target)
  const bed = stamp(target)
  // ExplosionIndicator ignores loose bodies. Keep the solid stones that
  // survive inside the blast, including their tops above the depressed bed.
  return {
    bed,
    aim: grid(faces, target),
    pit: grid(
      faces.filter(face => !face.moving),
      target,
      bed,
    ),
  }
}
export type Footprints = ReturnType<typeof terrain>

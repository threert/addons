import { Matrix3, Matrix4, Vector3, type BufferGeometry, type Mesh, type SkinnedMesh } from 'three/webgpu'
import { check } from '../error.ts'
import { record } from '../source.ts'
import type { Vec3 } from '../types.ts'
import type { SurfaceProvider } from '../surfaces/index.ts'

export interface ThreeSurfaceOptions {
  /** Optional transform applied after the mesh's matrixWorld. */
  readonly matrix?: Matrix4
  /** Seek the host animation to the requested simulation time, in seconds. */
  readonly pose?: (time: number) => void
}

function updateSkin(mesh: SkinnedMesh, geometry: BufferGeometry) {
  check(
    mesh.skeleton &&
      geometry.getAttribute('skinIndex')?.itemSize === 4 &&
      geometry.getAttribute('skinWeight')?.itemSize === 4,
    '/positions',
    'expected a bound skin with four weights',
  )
  // SkinnedMesh updates bindMatrixInverse in updateMatrixWorld. A detached
  // skeleton can be outside the mesh's own scene subtree.
  mesh.updateMatrixWorld(true)
  const bones = new Set(mesh.skeleton.bones)
  for (const bone of bones) if (!bones.has(bone.parent as typeof bone)) bone.updateWorldMatrix(true, true)
}

/** Read current CPU geometry without taking ownership of any Three resource.
 * Morph and skin deformation are evaluated by Mesh.getVertexPosition. */
export function threeSurface(
  source: BufferGeometry | Mesh,
  options: ThreeSurfaceOptions = {},
): SurfaceProvider {
  record(options as unknown, '', ['matrix', 'pose'])
  if ('matrix' in options)
    check(
      options.matrix &&
        typeof options.matrix === 'object' &&
        'isMatrix4' in options.matrix &&
        options.matrix.isMatrix4,
      '/matrix',
      'expected a Matrix4',
    )
  if ('pose' in options) check(typeof options.pose === 'function', '/pose', 'expected a pose callback')
  check(
    source && typeof source === 'object' && ('isMesh' in source || 'isBufferGeometry' in source),
    '',
    'expected a Mesh or BufferGeometry',
  )
  check(
    !('isInstancedMesh' in source && source.isInstancedMesh),
    '',
    'supply one world transform per surface',
  )
  const world = new Matrix4(),
    normalMatrix = new Matrix3(),
    vertex = new Vector3()
  return time => {
    options.pose?.(time)
    const mesh = 'isMesh' in source ? source : undefined
    const geometry = 'isMesh' in source ? source.geometry : source
    const skin = mesh && 'isSkinnedMesh' in mesh && mesh.isSkinnedMesh ? (mesh as SkinnedMesh) : undefined
    if (mesh) mesh.updateWorldMatrix(true, false)
    if (skin) updateSkin(skin, geometry)
    world.identity()
    if (mesh) world.copy(mesh.matrixWorld)
    if (options.matrix) world.premultiply(options.matrix)
    const m = world.elements
    check(
      m.every(Number.isFinite) && !m[3] && !m[7] && !m[11] && m[15] === 1,
      '/matrix',
      'expected a finite affine matrix',
    )
    const determinant = world.determinant()

    const position = geometry.getAttribute('position'),
      normal = geometry.getAttribute('normal')
    check(position?.itemSize === 3, '/positions', 'expected a vec3 position attribute')
    const index = geometry.getIndex(),
      length = index?.count ?? position.count
    const { start, count } = geometry.drawRange
    const end = Math.min(length, start + count)
    check(
      Number.isInteger(start) &&
        start >= 0 &&
        Number.isInteger(end) &&
        end > start &&
        (end - start) % 3 === 0,
      '/indices',
      'expected a draw range of complete triangles',
    )
    const indices: number[] = []
    for (let i = start; i < end; i += 3) {
      const a = index ? index.getX(i) : i,
        b = index ? index.getX(i + 1) : i + 1,
        c = index ? index.getX(i + 2) : i + 2
      if (determinant < 0) indices.push(a, c, b)
      else indices.push(a, b, c)
    }

    // Bind-pose normals are stale after deformation. The core derives a
    // geometric normal from the three deformed world positions in this case.
    const deformed = skin || mesh?.morphTargetInfluences?.some(weight => weight !== 0)
    const positions: Vec3[] = [],
      normals: Vec3[] = []
    if (normal && !deformed && determinant !== 0) {
      check(
        normal.itemSize === 3 && normal.count === position.count,
        '/normals',
        'expected one vec3 normal per vertex',
      )
      normalMatrix.getNormalMatrix(world)
      for (let i = 0; i < normal.count; i++) {
        vertex.fromBufferAttribute(normal, i).applyNormalMatrix(normalMatrix)
        normals.push([vertex.x, vertex.y, vertex.z])
      }
    }
    for (let i = 0; i < position.count; i++) {
      if (mesh) mesh.getVertexPosition(i, vertex)
      else vertex.fromBufferAttribute(position, i)
      vertex.applyMatrix4(world)
      positions.push([vertex.x, vertex.y, vertex.z])
    }
    return { kind: 'mesh', positions, indices, ...(normals.length && { normals }) }
  }
}

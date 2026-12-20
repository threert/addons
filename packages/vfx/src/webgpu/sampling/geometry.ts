import { check, child } from '../../error.ts'
import { record } from '../../source.ts'
import type { GpuSkinSource } from './types.ts'

const at = '/skin/mesh'
const finite = (v: number) => Number.isFinite(Math.fround(v))
export function skinInput(source: GpuSkinSource, limit: number) {
  record(source as unknown, '/skin', ['mesh', 'matrices'])
  const { mesh, matrices } = source
  check(mesh?.isSkinnedMesh && mesh.geometry?.isBufferGeometry, at, 'expected a Three SkinnedMesh')
  const geometry = mesh.geometry,
    skeleton = mesh.skeleton
  const bones = skeleton?.bones?.length
  check(bones > 0 && bones === skeleton.boneInverses?.length, at + '/skeleton', 'expected a bound skeleton')
  if (!matrices)
    for (let i = 0; i < bones; i++) {
      check(
        skeleton.bones[i]?.isBone && skeleton.boneInverses[i]?.elements?.length === 16,
        child(at + '/skeleton', i),
        'expected a bone and its inverse bind matrix',
      )
    }
  if ('matrices' in source)
    check(
      matrices &&
        matrices.size >= 64 * bones &&
        typeof GPUBufferUsage !== 'undefined' &&
        matrices.usage & GPUBufferUsage.STORAGE,
      '/skin/matrices',
      'expected a STORAGE buffer with one mat4 per bone',
    )
  check(
    !geometry.morphAttributes.position?.length,
    at + '/morphAttributes/position',
    'skin sampling requires unmorphed base positions',
  )
  const pos = geometry.getAttribute('position'),
    joint = geometry.getAttribute('skinIndex'),
    weight = geometry.getAttribute('skinWeight')
  const vertex = at + '/attributes/'
  check(
    pos?.itemSize === 3 && Number.isSafeInteger(pos.count) && pos.count >= 3,
    vertex + 'position',
    'expected at least three vec3 vertices',
  )
  check(
    joint?.itemSize === 4 && !joint.normalized && joint.count === pos.count,
    vertex + 'skinIndex',
    'expected four bone indices per vertex',
  )
  check(
    weight?.itemSize === 4 && weight.count === pos.count,
    vertex + 'skinWeight',
    'expected four weights per vertex',
  )
  const index = geometry.index
  check(
    !index || (index.itemSize === 1 && !index.normalized),
    at + '/index',
    'expected scalar vertex indices',
  )
  const { start, count } = geometry.drawRange
  const end = Math.min(index?.count ?? pos.count, start + count)
  check(
    Number.isSafeInteger(start) &&
      start >= 0 &&
      Number.isSafeInteger(end) &&
      end > start &&
      (end - start) % 3 === 0,
    at + '/drawRange',
    'expected a draw range of complete triangles',
  )
  const vertices = pos.count,
    triangles = (end - start) / 3
  const leaves = 2 ** Math.ceil(Math.log2(triangles))
  const texels = 3 * triangles + Math.ceil(leaves / 2)
  // Reject oversized geometry before allocating even the host-side upload.
  const minimum =
    64 * vertices + 12 * triangles + 8 * leaves + 16 * texels + 144 + (matrices ? 0 : 64 * bones)
  check(
    Number.isSafeInteger(minimum) && minimum <= limit,
    '/skin/maxBytes',
    'skin buffers exceed the storage budget',
  )
  const data = new Float32Array(12 * vertices),
    ids = new Uint32Array(data.buffer),
    indices = new Uint32Array(end - start)
  for (let i = 0; i < vertices; i++) {
    const o = 12 * i
    data[o] = pos.getX(i)
    data[o + 1] = pos.getY(i)
    data[o + 2] = pos.getZ(i)
    data[o + 3] = 1
    if (!finite(data[o]) || !finite(data[o + 1]) || !finite(data[o + 2]))
      check(false, child(vertex + 'position', i), 'expected a finite position')
    let total = 0
    for (let j = 0; j < 4; j++) {
      const k = joint.getComponent(i, j),
        w = weight.getComponent(i, j)
      if (!finite(w) || w < 0)
        check(false, child(child(vertex + 'skinWeight', i), j), 'expected a finite nonnegative weight')
      if (w !== 0 && (!Number.isSafeInteger(k) || k < 0 || k >= bones))
        check(false, child(child(vertex + 'skinIndex', i), j), 'bone is outside the palette')
      ids[o + 4 + j] = w ? k : 0
      data[o + 8 + j] = w
      total += w
    }
    if (!(total > 0 && finite(total)))
      check(false, child(vertex + 'skinWeight', i), 'expected a nonzero weight sum')
  }
  for (let i = start; i < end; i++) {
    const k = index ? index.getX(i) : i
    if (!Number.isSafeInteger(k) || k < 0 || k >= vertices)
      check(false, child(at + '/index', i), 'vertex index out of range')
    indices[i - start] = k
  }
  return { mesh, skeleton, matrices, bones, vertices, triangles, leaves, texels, minimum, data, indices }
}

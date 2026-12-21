import type { Node, StorageBufferAttribute, IndirectStorageBufferAttribute } from 'three/webgpu'
import {
  Fn,
  If,
  atomicAdd,
  atomicStore,
  float,
  instanceIndex,
  storage,
  uint,
  uniform,
  uvec3,
  vec3,
  wgslFn,
} from 'three/tsl'
import { declaredType } from '../program-inputs.ts'
import type { VolumeField } from '../volume/march.ts'
import type { IsoSurfacePlan } from './plan.ts'
import { cellShader } from './cell.ts'

export interface IsoBuffers {
  samples: StorageBufferAttribute
  position: StorageBufferAttribute
  normal: StorageBufferAttribute
  field: StorageBufferAttribute
  index: StorageBufferAttribute
  command: IndirectStorageBufferAttribute
}
const column = wgslFn<Node[]>('fn isoColumn(m:mat4x4f,i:u32)->vec4f { return m[i]; }')
const clean = wgslFn<Node[]>(`
fn isoClean(v:vec4f)->vec4f {
  return select(vec4f(0),v,abs(v)<=vec4f(1e12));
}`)

function coordinates(nx: number, ny: number) {
  return [
    instanceIndex.mod(uint(nx)),
    instanceIndex.div(uint(nx)).mod(uint(ny)),
    instanceIndex.div(uint(nx * ny)),
  ] as const
}

/** Two ordered dispatches. The first samples the field once per lattice site
 * and resets the draw command. The second writes disjoint cell vertices and
 * appends indices. Neighbor vertices need only be complete at draw time. */
export function computeSurface(source: VolumeField, plan: IsoSurfacePlan, buffers: IsoBuffers) {
  const [nx, ny] = plan.resolution
  const stride = [1, nx + 1, (nx + 1) * (ny + 1)]
  const level = uniform(plan.level)
  const command = storage(buffers.command, 'uint', 5).toAtomic()
  const sample = storage(buffers.samples, 'vec4', plan.samples)
  const [x, y, z] = coordinates(nx, ny)
  const uvw = vec3(float(x), float(y), float(z))
    .add(0.5)
    .div(vec3(...plan.resolution))
  const raw = source.sample(uvw)
  const type = declaredType(raw)
  if (!raw?.isNode || (type && type !== 'vec4'))
    throw new TypeError('VolumeField.sample must return a vec4 node')
  const gather = Fn(() => {
    sample.element(instanceIndex).assign(clean(raw) as Node<'vec4'>)
    If(instanceIndex.equal(uint(0)), () => {
      // firstIndex, baseVertex and firstInstance remain zero.
      atomicStore(command.element(0), uint(0))
      atomicStore(command.element(1), uint(1))
    })
  })()
    .compute(plan.samples)
    .setName('Isosurface | sample')

  const samples = storage(buffers.samples, 'vec4', plan.samples).toReadOnly()
  const position = storage(buffers.position, 'vec4', plan.cells)
  const normal = storage(buffers.normal, 'vec4', plan.cells)
  const field = storage(buffers.field, 'vec4', plan.cells)
  const index = storage(buffers.index, 'uint', plan.maxIndices)
  const cell = wgslFn<Node[]>(cellShader(plan))
  const build = Fn(() => {
    const c = coordinates(nx + 1, ny + 1)
    const offsets = c.map((p, k) => {
      const size = plan.resolution[k]
      const s = uint(k === 0 ? 1 : k === 1 ? nx : nx * ny)
      return [
        uint(float(p).sub(1).max(0)).mul(s).toVar(),
        uint(float(p).min(size - 1))
          .mul(s)
          .toVar(),
      ]
    })
    const values = Array.from({ length: 8 }, (_, h) => {
      const i = offsets[0][h & 1].add(offsets[1][(h >> 1) & 1]).add(offsets[2][h >> 2])
      return samples.element(i)
    })
    const result = (
      cell(
        uvec3(...c),
        uvec3(...plan.resolution),
        vec3(...plan.min),
        vec3(...plan.max),
        vec3(...plan.spacing),
        level,
        ...values,
      ) as Node<'mat4'>
    ).toVar()
    const read = (i: number) => column(result, uint(i)) as Node<'vec4'>
    const flags = read(3).toVar()
    If(flags.w.greaterThan(0), () => {
      position.element(instanceIndex).assign(read(0))
      normal.element(instanceIndex).assign(read(1))
      field.element(instanceIndex).assign(read(2))
      for (const [k, direction] of [flags.x, flags.y, flags.z].entries()) {
        If(direction.notEqual(0), () => {
          const a = instanceIndex.sub(uint(stride[(k + 1) % 3]))
          const b = instanceIndex.sub(uint(stride[(k + 2) % 3]))
          const diagonal = a.sub(uint(stride[(k + 2) % 3]))
          const forward = direction.greaterThan(0)
          const start = atomicAdd(command.element(0), uint(6)).toVar()
          const vertices = [
            instanceIndex,
            forward.select(a, b),
            diagonal,
            instanceIndex,
            diagonal,
            forward.select(b, a),
          ]
          for (const [j, id] of vertices.entries()) index.element(start.add(uint(j))).assign(id)
        })
      }
    })
  })()
    .compute(plan.cells)
    .setName('Isosurface | connect')
  return { commands: [gather, build], level }
}

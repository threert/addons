import * as T from 'three/webgpu'
import {
  float,
  instanceIndex,
  modelWorldMatrixInverse,
  storage,
  uint,
  varying,
  vec2,
  vec4,
  vertexIndex,
  wgslFn,
} from 'three/tsl'
import { check } from '../../error.ts'
import {
  ribbonCommandBytes,
  ribbonHeaderBytes,
  ribbonPoints,
  ribbonStride,
  type WeaponRibbonPlan,
} from '../../execution/weapon-ribbons.ts'
import type { IndirectBackend } from '../backend.ts'
import { ribbonMaterial, stripEdge } from '../ribbons.ts'
import { viewOf } from '../material-view.ts'
import { releaseDrawResources } from '../release.ts'
import { checked } from '../pool/device.ts'
import { weaponSource, weaponVertex } from './shader.ts'

const label = 'VFX weapon | '
const vertex = wgslFn<T.Node[]>(weaponVertex)
const column = wgslFn<T.Node[]>('fn weaponColumn(m:mat4x4f,i:u32)->vec4f{return m[i];}')
const path = '/pool/ribbons'

export async function weaponPipelines(device: GPUDevice) {
  const module = await checked(device, () =>
    device.createShaderModule({ label: label + 'history', code: weaponSource }),
  )
  const entries = Array.from(
    { length: 4 },
    (_, binding): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: GPUShaderStage.COMPUTE,
      buffer: { type: binding ? 'storage' : 'read-only-storage' },
    }),
  )
  const group = await checked(device, () =>
    device.createBindGroupLayout({ label: label + 'bindings', entries }),
  )
  const layout = await checked(device, () => device.createPipelineLayout({ bindGroupLayouts: [group] }))
  const programs = await checked(device, () =>
    Promise.all(
      ['sampleWeapon', 'ranges', 'scatter'].map(entryPoint =>
        device.createComputePipelineAsync({
          label: label + entryPoint,
          layout,
          compute: { module, entryPoint },
        }),
      ),
    ),
  )
  return { group, programs }
}
type Kernels = Awaited<ReturnType<typeof weaponPipelines>>

function drawMaterial(tracks: T.StorageBufferAttribute, segments: T.StorageBufferAttribute) {
  const rows = storage(tracks, 'vec4', tracks.count).toReadOnly()
  const entry = storage(segments, 'uvec2', segments.count).toReadOnly().element(instanceIndex).toVar()
  const start = entry.x.mul(uint(ribbonStride)).toVar()
  const style = rows.element(start)
  const info = rows.element(start.add(uint(1))).toVar()
  const end = vertexIndex.div(uint(2)),
    side = float(vertexIndex.mod(uint(2)))
  const edge = entry.y.equal(uint(ribbonPoints))
  const i = edge.select(uint(info.y).sub(uint(1)), entry.y.add(end))
  const at = start.add(uint(2)).add(i.mul(uint(2)))
  const result = (
    vertex(
      rows.element(at).xyz,
      rows.element(at.add(uint(1))),
      info.x,
      style,
      edge,
      float(end),
      side,
    ) as T.Node<'mat4'>
  ).toVar()
  const col = (i: number) => (column(result, uint(i)) as T.Node<'vec4'>).toVar()
  const center = col(0)
  const position = stripEdge(center.xyz, col(1), viewOf(center.xyz)) as T.Node<'vec3'>
  const mat = ribbonMaterial(varying(vec2(center.w, side)), varying(col(2)))
  try {
    mat.positionNode = modelWorldMatrixInverse.mul(vec4(position, 1)).xyz
    return mat
  } catch (error) {
    return releaseDrawResources([mat], error)
  }
}

/** Each top-level play has isolated cacheable storage and one indirect mesh.
 * The only changing input is one endpoint command per retained window. */
export function createWeaponSlot(backend: IndirectBackend, kernels: Kernels, plan: WeaponRibbonPlan) {
  const { device } = backend
  const [inputSize, historySize, segmentSize, drawSize] = plan.buffers
  const tracks = new T.StorageBufferAttribute(historySize / 16, 4)
  const segments = new T.StorageBufferAttribute(new Uint32Array(segmentSize / 4), 2)
  const indirect = new T.IndirectStorageBufferAttribute(new Uint32Array(drawSize / 4), 1)
  tracks.name = label + 'history'
  segments.name = label + 'segments'
  indirect.name = label + 'indirect'
  const geometry = new T.BufferGeometry()
  let mat: T.MeshBasicNodeMaterial | undefined,
    mesh: T.Mesh | undefined,
    input: GPUBuffer | undefined,
    disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    const attrs = [tracks, segments, indirect].flatMap(a => [
      () => a.dispose(),
      () => {
        if (backend.has(a) && backend.get(a).buffer) backend.destroyAttribute(a)
      },
    ])
    releaseDrawResources([() => mesh?.removeFromParent(), mat, geometry, () => input?.destroy(), ...attrs])
  }
  try {
    geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(12), 3))
    geometry.setIndex(new T.BufferAttribute(new Uint32Array([0, 1, 3, 0, 3, 2]), 1))
    geometry.setIndirect(indirect)
    mat = drawMaterial(tracks, segments)
    mesh = new T.Mesh(geometry, mat)
    mesh.name = 'Ribbon | device'
    mesh.renderOrder = 9
    mesh.visible = mesh.frustumCulled = false
    input = device.createBuffer({
      label: label + 'endpoints',
      size: inputSize,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    })
    backend.createStorageAttribute(tracks)
    backend.createStorageAttribute(segments)
    backend.createIndirectStorageAttribute(indirect)
    const history = backend.get(tracks).buffer,
      indices = backend.get(segments).buffer,
      args = backend.get(indirect).buffer
    check(history && indices && args, path, 'missing storage for weapon ribbon')
    const buffers = Object.freeze({ history, segments: indices, indirect: args })
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    for (const b of Object.values(buffers))
      check((b.usage & usage) === usage, path, 'incompatible weapon ribbon storage')
    const bind = device.createBindGroup({
      layout: kernels.group,
      label: label + 'slot',
      entries: [input, history, indices, args].map((buffer, binding) => ({ binding, resource: { buffer } })),
    })
    const u = new Uint32Array(inputSize / 4),
      f = new Float32Array(u.buffer)
    function encode(encoder: GPUCommandEncoder, count: number) {
      if (!count) {
        encoder.clearBuffer(buffers.indirect)
        return { dispatches: 0, workgroups: 0, uploadedBytes: 0 }
      }
      u[0] = count
      const n = Math.ceil(count / 64)
      const pass = encoder.beginComputePass({ label: label + 'history and draw' })
      pass.setBindGroup(0, bind)
      for (const [i, program] of kernels.programs.entries()) {
        pass.setPipeline(program)
        pass.dispatchWorkgroups(i === 1 ? 1 : n)
      }
      pass.end()
      const uploadedBytes = ribbonHeaderBytes + count * ribbonCommandBytes
      device.queue.writeBuffer(input!, 0, u, 0, uploadedBytes / 4)
      return { dispatches: 3, workgroups: 2 * n + 1, uploadedBytes }
    }
    function clear() {
      mesh!.visible = false
      if (disposed) return
      const cmd = device.createCommandEncoder({ label: label + 'reset' })
      for (const b of Object.values(buffers)) cmd.clearBuffer(b)
      device.queue.submit([cmd.finish()])
    }
    return { mesh, buffers, u, f, encode, clear, dispose }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}
export type WeaponSlot = ReturnType<typeof createWeaponSlot>

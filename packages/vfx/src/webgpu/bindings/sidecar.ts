import * as T from 'three/webgpu'
import { attribute } from 'three/tsl'
import type { MaterialRow, EffectFrame } from '../../types.ts'
import { clip, type BoundInput, type MaterialLayout } from './layout.ts'

type Scalar = T.Node<'float'>
/** One tightly packed instanced buffer, only for play parameters and data
 * reads. Views, plays and repeated outputs share the material and the pool. */
export function sidecar(geometry: T.InstancedBufferGeometry, capacity: number, components: number) {
  if (!components) return
  const data = new Float32Array(capacity * components)
  const stream = new T.InstancedInterleavedBuffer(data, components).setUsage(T.StreamDrawUsage)
  const nodes: Scalar[] = []
  for (let i = 0; i < components; i += 4) {
    const name = 'fxMaterial' + i / 4
    const n = Math.min(4, components - i)
    geometry.setAttribute(name, new T.InterleavedBufferAttribute(stream, n, i))
    if (n === 1) nodes.push(attribute(name, 'float'))
    if (n === 2) {
      const p = attribute(name, 'vec2')
      nodes.push(p.x, p.y)
    }
    if (n === 3) {
      const p = attribute(name, 'vec3')
      nodes.push(p.x, p.y, p.z)
    }
    if (n === 4) {
      const p = attribute(name, 'vec4')
      nodes.push(p.x, p.y, p.z, p.w)
    }
  }
  let start = Infinity,
    end = 0,
    written = 0,
    refresh = true,
    uploadedBytes = 0
  function store(i: number, value: number, input: BoundInput) {
    const next = clip(value, input)
    if (data[i] === next) return
    data[i] = next
    start = Math.min(start, i)
    end = Math.max(end, i + 1)
  }
  function write(
    index: number,
    layout: MaterialLayout,
    parameters: EffectFrame['parameters'],
    row: MaterialRow | undefined,
  ) {
    if (index !== written || index >= capacity) throw RangeError('Out-of-order particle material row')
    if (layout.components !== components) throw RangeError('Mismatched particle material layout')
    let at = index * components
    for (const input of layout.dynamic) {
      const v = input.param !== undefined ? parameters?.[input.param] : row?.[input.key]
      if (input.width === 1) {
        if (typeof v !== 'number') throw TypeError('Expected scalar material input ' + input.key)
        store(at++, v, input)
      } else {
        if (!Array.isArray(v) || v.length !== input.width)
          throw TypeError('Expected vector material input ' + input.key)
        for (let k = 0; k < input.width; k++) store(at++, v[k], input)
      }
    }
    if (at !== (index + 1) * components) throw RangeError('Mismatched particle material layout')
    written++
  }
  function reset() {
    start = Infinity
    end = written = 0
  }
  function abort() {
    reset()
    uploadedBytes = 0
    refresh = true
    stream.clearUpdateRanges()
  }
  function commit(count: number) {
    uploadedBytes = 0
    if (written !== count) throw RangeError('Incomplete particle material stream')
    if (!count) return
    if (refresh) {
      start = 0
      end = count * components
    }
    if (start < end) {
      // Multiple updates may run before the next device draw. Keep any
      // outstanding dirty interval until Three actually consumes the buffer.
      for (const range of stream.updateRanges) {
        start = Math.min(start, range.start)
        end = Math.max(end, range.start + range.count)
      }
      stream.clearUpdateRanges()
      stream.addUpdateRange(start, end - start)
      stream.needsUpdate = true
      uploadedBytes = (end - start) * 4
    }
    refresh = false
    reset()
  }
  // Three's initial buffer creation copies the array without clearing its
  // pending ranges. Consume those only after a draw actually used this mesh.
  function rendered() {
    if (stream.updateRanges.length) stream.clearUpdateRanges()
  }
  return {
    data,
    nodes,
    components,
    write,
    commit,
    abort,
    rendered,
    invalidate() {
      refresh = true
    },
    get uploadedBytes() {
      return uploadedBytes
    },
  }
}
export type MaterialInputs = NonNullable<ReturnType<typeof sidecar>>

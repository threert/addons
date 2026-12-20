import * as T from 'three/webgpu'
import { attribute, uv, varying } from 'three/tsl'
import { check, child, fail } from '../../error.ts'
import { materialStreamUsage, outputDiagnostics } from '../../compatibility.ts'
import type { MaterialOutput, MaterialProgramSpec, MaterialStream } from '../../material-types.ts'
import type { MaterialAtlas } from './atlas.ts'

const base = ['position', 'normal', 'uv']
const types = ['float', 'vec2', 'vec3', 'vec4'] as const
type VertexData = T.BufferAttribute | T.InterleavedBufferAttribute

/** A custom varying cannot be counted until the vertex factory runs. Check
 * the complete interface before acquiring the fragment material. */
export function finishVaryings(
  values: Record<string, T.Node>,
  bindings: MaterialAtlas,
  output: MaterialOutput,
  maxInterStageShaderVariables = 16,
  resident = false,
) {
  const { spec } = bindings.program
  const path = '/materials/' + spec.id + '/varyings'
  const entries = Object.entries(values)
  Object.freeze(values)
  if (!entries.length) return
  const nodes = new Set<T.Node>()
  for (const [name, node] of entries) {
    check(
      node?.isNode && 'isVaryingNode' in node && node.isVaryingNode,
      child(path, name),
      'expected a TSL varying',
    )
    nodes.add(node)
  }
  const [issue] = outputDiagnostics(spec, {
    output,
    resident,
    varyingComponents: bindings.fragmentComponents,
    customVaryings: nodes.size,
    limits: { maxInterStageShaderVariables },
  })
  if (issue) fail(path, issue.message)
}

/** Resolve declaration widths against actual attributes, including normalized
 * integer and interleaved mesh data. Never infer a width from an attribute name. */
export function streamTypes(src: T.BufferGeometry) {
  const result: Record<string, MaterialStream['type']> = Object.create(null)
  for (const [name, a] of Object.entries(src.attributes)) if (a) result[name] = types[a.itemSize - 1]
  return result
}
function vertexNames(spec: MaterialProgramSpec) {
  return new Set([...base, ...(spec.requirements.streams ?? []).map(s => s.attribute)])
}
export function validateVertices(
  src: T.BufferGeometry,
  spec: MaterialProgramSpec,
  mesh: boolean,
  path: string,
) {
  const position = src.getAttribute('position'),
    index = src.getIndex()
  check(
    position && Number.isSafeInteger(position.count) && position.count > 0,
    path,
    'expected particle positions',
  )
  check(
    index?.isBufferAttribute &&
      !('isInstancedBufferAttribute' in index) &&
      index.itemSize === 1 &&
      !index.normalized &&
      index.count > 0 &&
      index.count % 3 === 0 &&
      (index.array instanceof Uint16Array || index.array instanceof Uint32Array) &&
      index.array.length === index.count &&
      index.array.every(i => i < position.count),
    path,
    'expected indexed triangles within the particle vertex stream',
  )
  for (const name of vertexNames(spec)) {
    const a = src.getAttribute(name)
    if (!a) continue
    const width = a.itemSize
    const valid =
      name === 'uv'
        ? width >= 2 && width <= 4
        : name === 'position' || name === 'normal'
          ? width === 3
          : width >= 1 && width <= 4
    const interleaved = 'isInterleavedBufferAttribute' in a
    check(
      valid &&
        Number.isSafeInteger(width) &&
        a.count === position.count &&
        (!interleaved || a.data?.isInterleavedBuffer) &&
        ArrayBuffer.isView(a.array) &&
        typeof a.array[0] === 'number' &&
        typeof a.normalized === 'boolean' &&
        (!a.normalized || a.array.BYTES_PER_ELEMENT <= 4) &&
        typeof a.getX === 'function' &&
        (width < 2 || typeof a.getY === 'function') &&
        (width < 3 || typeof a.getZ === 'function') &&
        (width < 4 || typeof a.getW === 'function') &&
        (interleaved
          ? !('isInstancedInterleavedBuffer' in a.data) &&
            Number.isSafeInteger(a.data.stride) &&
            Number.isSafeInteger(a.offset) &&
            a.offset >= 0 &&
            a.offset + width <= a.data.stride &&
            a.array.length === a.count * a.data.stride
          : a.isBufferAttribute &&
            !('isInstancedBufferAttribute' in a) &&
            a.array.length === a.count * width),
      path,
      'expected readable components of ' + name + ' per particle vertex',
    )
    const unit =
      name === 'normal' &&
      mesh &&
      (spec.requirements.semantics.includes('worldNormal') || spec.requirements.attributes.includes('normal'))
    for (let i = 0; i < a.count; i++) {
      const x = Math.fround(a.getX(i)),
        y = width > 1 ? Math.fround(a.getY(i)) : 0
      const z = width > 2 ? Math.fround(a.getZ(i)) : 0,
        w = width > 3 ? Math.fround(a.getW(i)) : 0
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w))
        fail(path, 'invalid ' + name + ' at particle vertex ' + i)
      if (unit) {
        const length2 = Math.fround(x * x + y * y + z * z)
        if (!(length2 > 0 && Number.isFinite(length2))) fail(path, 'invalid normal at particle vertex ' + i)
      }
    }
  }
}

function copy(src: VertexData, dst: Float32Array, stride: number, offset: number) {
  const n = src.itemSize
  for (let i = 0, at = offset; i < src.count; i++, at += stride) {
    dst[at] = src.getX(i)
    if (n > 1) dst[at + 1] = src.getY(i)
    if (n > 2) dst[at + 2] = src.getZ(i)
    if (n > 3) dst[at + 3] = src.getW(i)
  }
}
// Keep caller-defined identifiers out of WGSL. Generated names also allow
// source attributes containing hyphens or keywords without escaping them.
function shaderName(name: string, i: number) {
  return base.includes(name) ? name : 'fxVertex' + i
}

/** Retain a complete owned snapshot for growth without borrowing source arrays.
 * All extra streams occupy one interleaved vertex buffer, regardless of count. */
export function copyVertices(src: T.BufferGeometry, geom: T.BufferGeometry, spec: MaterialProgramSpec) {
  for (const name of base) {
    const a = src.getAttribute(name)
    if (!a) continue
    const data = new Float32Array(a.count * a.itemSize)
    copy(a, data, a.itemSize, 0)
    geom.setAttribute(name, new T.BufferAttribute(data, a.itemSize))
  }
  const stride = materialStreamUsage(spec).stride / 4
  if (!stride) return
  const data = new Float32Array(src.getAttribute('position').count * stride)
  const buffer = new T.InterleavedBuffer(data, stride)
  let offset = 0
  for (const [i, { attribute: name }] of spec.requirements.streams!.entries()) {
    if (base.includes(name)) continue
    const a = src.getAttribute(name)
    copy(a, data, stride, offset)
    const view = new T.InterleavedBufferAttribute(buffer, a.itemSize, offset)
    geom.setAttribute(name, view)
    geom.setAttribute(shaderName(name, i), view)
    offset += a.itemSize
  }
}

/** Three keys attribute nodes by name. A texture sample elsewhere in the
 * graph can request uv() before the mesh program and narrow the shared node
 * to vec2. Give wide UV data an independent shader name over the same view. */
export function meshStreams(geom: T.BufferGeometry, spec: MaterialProgramSpec) {
  const vertex: Record<string, T.Node> = Object.create(null)
  const fragment: Record<string, T.Node> = Object.create(null)
  const width = geom.getAttribute('uv')?.itemSize ?? 2
  if (width > 2) geom.setAttribute('fxRawUV', geom.getAttribute('uv'))
  const raw = width === 4 ? attribute('fxRawUV', 'vec4') : width === 3 ? attribute('fxRawUV', 'vec3') : uv()
  for (const [i, s] of (spec.requirements.streams ?? []).entries()) {
    const name = s.attribute
    const node = name === 'uv' ? raw : attribute(shaderName(name, i), s.type)
    if (s.stage !== 'fragment') vertex[name] = node
    if (s.stage !== 'vertex') fragment[name] = varying(node)
  }
  return { vertex, fragment, uv: width === 2 ? (raw as T.Node<'vec2'>) : raw.xy }
}

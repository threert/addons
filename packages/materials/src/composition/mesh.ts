import type { BufferAttribute, BufferGeometry, InterleavedBufferAttribute, Node } from 'three/webgpu'
import {
  bufferAttribute,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  cameraWorldMatrix,
  float,
  modelNormalMatrix,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  normalGeometry,
  normalWorldGeometry,
  positionGeometry,
  positionLocal,
  positionView,
  positionWorld,
  screenUV,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { MaterialError, plain, pointer } from '../parameters.ts'
import type { MaterialContext } from '../program-types.ts'
import { isSceneBinding } from '../scene/inputs.ts'
import type { CompositionProgram } from './index.ts'

export type CompositionMeshOptions = Partial<
  Pick<
    MaterialContext,
    'inputs' | 'time' | 'tint' | 'screenUV' | 'sceneColor' | 'sceneDepth' | 'sampleSceneDepth'
  >
>

const widths = { float: 1, vec2: 2, vec3: 3, vec4: 4 }
const options = ['inputs', 'time', 'tint', 'screenUV', 'sceneColor', 'sceneDepth', 'sampleSceneDepth']

type Attribute = BufferAttribute | InterleavedBufferAttribute

/** WebGPU can fetch a normalized integer vector directly. For unnormalized
 * integer attributes, let Three select the signed or unsigned input type
 * before converting it to the graph's floating-point type. */
function readAttribute(source: Attribute) {
  switch (source.itemSize) {
    case 1:
      return float(bufferAttribute<'float'>(source))
    case 2:
      return vec2(bufferAttribute<'vec2'>(source))
    case 3:
      return vec3(bufferAttribute<'vec3'>(source))
    default:
      return vec4(bufferAttribute<'vec4'>(source))
  }
}

function checkLayout(source: Attribute, path: string, count: number, normal: boolean) {
  const { array, itemSize, normalized } = source
  const interleaved = 'isInterleavedBufferAttribute' in source
  const bytes = array?.BYTES_PER_ELEMENT
  const stride = interleaved ? source.data?.stride : itemSize
  const offset = interleaved ? source.offset : 0
  // Three rounds packed vector formats to a 4-byte boundary on WebGPU.
  // A view into an interleaved buffer must already have space for that read.
  const validView = interleaved
    ? source.data?.isInterleavedBuffer &&
      !('isInstancedInterleavedBuffer' in source.data) &&
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      (offset * bytes) % 4 === 0 &&
      (stride * bytes) % 4 === 0 &&
      (stride - offset) * bytes >= Math.ceil((itemSize * bytes) / 4) * 4
    : source.isBufferAttribute && !('isInstancedBufferAttribute' in source)
  if (
    !validView ||
    source.count !== count ||
    !Number.isSafeInteger(count) ||
    count <= 0 ||
    !Number.isSafeInteger(stride) ||
    !ArrayBuffer.isView(array) ||
    array.length !== count * stride
  ) {
    throw new MaterialError(
      'INVALID_ATTRIBUTE',
      path,
      source.count,
      count,
      'Provide one aligned attribute value per vertex.',
    )
  }
  if (
    typeof normalized !== 'boolean' ||
    bytes > 4 ||
    array instanceof Uint8ClampedArray ||
    (normalized && (itemSize === 1 || bytes === 4)) ||
    (interleaved && itemSize === 1 && bytes < 4)
  ) {
    throw new MaterialError(
      'INVALID_ATTRIBUTE',
      path,
      array.constructor.name,
      'WebGPU vertex format',
      'Convert this unsupported vertex buffer format to Float32Array.',
    )
  }
  for (let i = 0; i < count; i++) {
    const x = Math.fround(source.getX(i))
    const y = itemSize > 1 ? Math.fround(source.getY(i)) : 0
    const z = itemSize > 2 ? Math.fround(source.getZ(i)) : 0
    const w = itemSize > 3 ? Math.fround(source.getW(i)) : 0
    const length2 = normal ? Math.fround(x * x + y * y + z * z) : 1
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z) ||
      !Number.isFinite(w) ||
      !Number.isFinite(length2) ||
      length2 <= 0
    ) {
      throw new MaterialError(
        'INVALID_ATTRIBUTE',
        path + '/' + i,
        [x, y, z, w],
        normal ? 'nonzero normal' : 'finite float32',
        'Check that mesh components are finite and normals have nonzero length.',
      )
    }
  }
}

function meshInputs(program: CompositionProgram, geometry: BufferGeometry) {
  const { requirements } = program.spec
  if (!geometry?.isBufferGeometry)
    throw new MaterialError(
      'INVALID_GEOMETRY',
      '/geometry',
      typeof geometry,
      'BufferGeometry',
      'Provide a BufferGeometry instance.',
    )
  const count = geometry.getAttribute('position')?.count
  const required = new Set(['position', ...requirements.attributes])
  if (requirements.semantics.includes('worldNormal')) required.add('normal')
  if (requirements.semantics.includes('meshUV')) required.add('uv')
  for (const stream of requirements.streams ?? []) required.add(stream.attribute)
  for (const key of required) {
    const source = geometry.getAttribute(key)
    const path = '/geometry/attributes/' + pointer(key)
    if (!source)
      throw new MaterialError(
        'MISSING_ATTRIBUTE',
        path,
        undefined,
        key,
        'The mesh lacks a required vertex attribute.',
      )
    const stream = requirements.streams?.find(s => s.attribute === key)
    const width = stream ? widths[stream.type] : key === 'uv' ? undefined : 3
    if (width ? source.itemSize !== width : ![2, 3, 4].includes(source.itemSize)) {
      throw new MaterialError(
        'INVALID_ATTRIBUTE',
        path + '/itemSize',
        source.itemSize,
        width ?? [2, 3, 4],
        'The attribute width must match the material declaration.',
      )
    }
    checkLayout(source, path, count, key === 'normal' && requirements.semantics.includes('worldNormal'))
  }
  const index = geometry.getIndex()
  if (
    index &&
    (index.itemSize !== 1 ||
      index.normalized ||
      index.count !== index.array?.length ||
      !(index.array instanceof Uint16Array || index.array instanceof Uint32Array) ||
      index.array.some(i => i >= count))
  ) {
    throw new MaterialError(
      'INVALID_GEOMETRY',
      '/geometry/index',
      index.count,
      count,
      'Indices must refer to existing vertices.',
    )
  }
  // Bind the actual borrowed attributes, including interleaved and normalized
  // values. Author-defined names never become shader identifiers.
  const vertex: Record<string, Node> = Object.create(null)
  const fragment: Record<string, Node> = Object.create(null)
  for (const { attribute, stage } of requirements.streams ?? []) {
    const node = readAttribute(geometry.getAttribute(attribute))
    if (stage !== 'fragment') vertex[attribute] = node
    if (stage !== 'vertex') fragment[attribute] = varying(node)
  }
  const uv = geometry.getAttribute('uv')
  const coordinates = uv && required.has('uv') ? (readAttribute(uv) as Node<'vec2'>).xy : vec2(0)
  return { vertex, fragment, coordinates, hasNormal: required.has('normal') }
}

function view(point: Node<'vec3'>) {
  const ortho = cameraProjectionMatrix.mul(vec4(0, 0, 0, 1)).w.equal(1)
  return ortho.select(
    cameraWorldMatrix.mul(vec4(0, 0, 1, 0)).xyz.normalize(),
    cameraPosition.sub(point).normalize(),
  )
}

/** Native, non-instanced Three mesh. The host owns geometry, input nodes,
 * transforms and bounds. Dynamic VFX draws use their own meshDirection. */
export function createCompositionMeshMaterial(
  program: CompositionProgram,
  geometry: BufferGeometry,
  settings: CompositionMeshOptions = {},
) {
  if (program.spec.domain === 'screen' || program.spec.domain === 'decal') {
    throw new MaterialError(
      'INVALID_DOMAIN',
      '/domain',
      program.spec.domain,
      ['surface', 'distortion'],
      'Use the appropriate screen or decal host.',
    )
  }
  if (!plain(settings))
    throw new MaterialError(
      'INVALID_PROGRAM_OPTIONS',
      '/options',
      typeof settings,
      options,
      'Provide a mesh draw options object.',
    )
  for (const key of Reflect.ownKeys(settings)) {
    const field = Object.getOwnPropertyDescriptor(settings, key)
    if (
      typeof key !== 'string' ||
      !options.includes(key) ||
      !field?.enumerable ||
      (!('value' in field) && !(key === 'sceneDepth' && isSceneBinding(settings)))
    ) {
      throw new MaterialError(
        'UNKNOWN_FIELD',
        '/options/' + pointer(String(key)),
        key,
        options,
        'Use only supported mesh draw options.',
      )
    }
  }
  const { vertex, fragment, coordinates, hasNormal } = meshInputs(program, geometry)
  const varyings: Record<string, Node> = Object.create(null)
  const { inputs = {}, time = float(0), tint = vec4(1), ...scene } = settings
  const meshPoint = (local: Node<'vec3'>) => modelWorldMatrix.mul(vec4(local, 1)).xyz
  const meshDirection = (local: Node<'vec3'>) => modelWorldMatrix.mul(vec4(local, 0)).xyz
  const initial = meshPoint(positionGeometry)
  const world = program.vertex?.({
    inputs,
    time,
    tint,
    varyings,
    streams: vertex,
    meshDirection,
    meshPoint,
    position: initial,
    normal: hasNormal ? modelNormalMatrix.mul(normalGeometry).normalize() : vec3(0, 0, 1),
    uv: coordinates,
    view: view(initial),
    depth: cameraViewMatrix.mul(vec4(initial, 1)).z.negate(),
  })
  const local =
    world && world !== initial
      ? positionLocal.add(modelWorldMatrixInverse.mul(vec4(world.sub(initial), 0)).xyz)
      : undefined
  const material = program.create({
    inputs,
    time,
    tint,
    varyings: Object.freeze(varyings),
    streams: fragment,
    position: positionWorld,
    normal: hasNormal ? normalWorldGeometry : vec3(0, 0, 1),
    uv: varying(coordinates),
    view: view(positionWorld),
    depth: positionView.z.negate(),
    screenUV,
    ...scene,
  })
  if (local) material.positionNode = local
  return material
}

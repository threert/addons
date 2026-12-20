import { deviceLimits, storageBackend } from './backend.ts'
import * as T from 'three/webgpu'
import {
  attribute,
  cameraProjectionMatrix,
  cameraProjectionMatrixInverse,
  cameraViewMatrix,
  cameraWorldMatrix,
  normalLocal,
  positionGeometry,
  positionView,
  positionWorld,
  screenUV,
  uniform,
  varying,
  vec3,
  vec4,
  wgslFn,
} from 'three/tsl'
import { materialCompatibility, outputDiagnostics } from '../compatibility.ts'
import { check, fail } from '../error.ts'
import type { EmitterProfile, MaterialBinding, MaterialOutput, MaterialProgramSpec } from '../types.ts'
import { bindingInterface } from '../execution/bindings.ts'
import type { StaticResources } from './assets.ts'
import type { RendererOptions } from './contracts.ts'
import type { MaterialContext } from './program.ts'
import { createAttributes, deviceCapabilities } from './compute.ts'
import { atlas, type MaterialAtlas } from './bindings/atlas.ts'
import { sidecar as createSidecar } from './bindings/sidecar.ts'
import {
  copyVertices,
  finishVaryings,
  meshStreams,
  streamTypes,
  validateVertices,
} from './bindings/streams.ts'
import type { MaterialRows } from './bindings/layout.ts'
import { matrixTag } from './multi/affine.ts'
import type { CurveTable } from './curves.ts'
import { claimMaterial, viewOf } from './material-view.ts'
import { ordinaryIdentities, registerOrdinaryMotion, type OrdinaryMotion } from './passes/particles.ts'
import { transmissionSampler } from './passes/transmission.ts'

import { releaseDrawResources } from './release.ts'

type SceneInputs = Pick<
  RendererOptions,
  'sceneColor' | 'sampleSceneDepth' | 'renderer' | 'mode' | 'particleMotion'
>
function streamLimits(options: SceneInputs, trail = false) {
  const limits = deviceLimits(options.renderer)
  return {
    maxVertexAttributes: limits?.maxVertexAttributes ?? 16,
    maxVertexBuffers: limits?.maxVertexBuffers ?? 8,
    maxVertexBufferArrayStride: limits?.maxVertexBufferArrayStride ?? 2048,
    // Reprojection interpolates the complete prior homogeneous clip point.
    maxInterStageShaderVariables:
      (limits?.maxInterStageShaderVariables ?? 16) - Number(!!options.particleMotion) * (trail ? 2 : 1),
    maxBufferSize: limits?.maxBufferSize ?? 268435456,
  }
}

/** Check the selected geometry and binding layout before creating a draw. */
export function preflightMaterial(
  spec: MaterialProgramSpec,
  output: MaterialOutput,
  geometry: T.BufferGeometry | undefined,
  options: SceneInputs,
  path: string,
  bindings?: Readonly<Record<string, MaterialBinding>>,
  resident = false,
) {
  if (geometry) check(geometry.isBufferGeometry, path, 'expected a particle BufferGeometry')
  const { diagnostics } = materialCompatibility(spec, {
    resident,
    ...bindingInterface(spec, bindings),
    output,
    attributes: geometry
      ? Object.keys(geometry.attributes).filter(name => geometry.getAttribute(name))
      : undefined,
    streams: geometry ? streamTypes(geometry) : undefined,
    vertices: geometry?.getAttribute('position')?.count,
    limits: geometry || resident ? streamLimits(options, output === 'trail') : undefined,
    scaleAttribute: options.mode === 'cpu' || options.mode === 'compute',
    sceneColor: typeof options.sceneColor === 'function',
    // The WebGPU viewport supplies positive eye depth unless explicitly replaced.
    sceneDepth: options.sampleSceneDepth === undefined || typeof options.sampleSceneDepth === 'function',
  })
  if (diagnostics.length) fail(path, diagnostics.map(d => d.message).join('. '))
  if (!geometry) return
  validateVertices(geometry, spec, output === 'mesh', path)
}

// Ordinary poses rotate a scaled point directly. Reconstructing a matrix
// from the quaternion changes subpixel coverage and costs extra operations.
const meshPoint = wgslFn<T.Node[]>(`
fn instancePoint(p:vec3f,x:vec3f,q:vec4f,z:vec3f,growth:vec3f)->vec3f {
  if(q.w==${matrixTag}.0){
    return mat3x3f(x*growth.x,q.xyz*growth.y,z*growth.z)*p;
  }
  let v=p*(z*growth);
  return v+2.*cross(q.xyz,cross(q.xyz,v)+q.w*v);
}`)
// Apply the inverse transpose by cofactors. A zero-area face has no
// well-defined normal. Keep a finite direction for displacement in that case.
export const meshNormal = wgslFn<T.Node[]>(`
fn instanceNormal(n:vec3f,a:vec3f,q:vec4f,c:vec3f,growth:vec3f)->vec3f {
  if(q.w!=${matrixTag}.0){
    let s=c*growth;
    var local=n;
    if(s.x!=s.y||s.x!=s.z){
      let scaled=s/max(1e-30,max(s.x,max(s.y,s.z)));
      let v=n*scaled.yzx*scaled.zxy;
      let l2=dot(v,v);
      if(l2>=1e-30){local=v*inverseSqrt(l2);}
    }
    return local+2.*cross(q.xyz,cross(q.xyz,local)+q.w*local);
  }
  let axes=mat3x3f(a*growth.x,q.xyz*growth.y,c*growth.z);
  let m=max(abs(axes[0]),max(abs(axes[1]),abs(axes[2])));
  let d=max(1e-30,max(m.x,max(m.y,m.z)));
  let x=axes[0]/d;
  let y=axes[1]/d;
  let z=axes[2]/d;
  let yz=cross(y,z);
  let v=yz*n.x+cross(z,x)*n.y+cross(x,y)*n.z;
  let l2=dot(v,v);
  if(l2<1e-30){return n;}
  return v*inverseSqrt(l2)*select(1.,-1.,dot(x,yz)<0.);
}`)
const billboard = wgslFn<T.Node[]>(`
fn cameraBillboard(pos:vec3f,extent:vec3f,pair:vec2f,basis:mat4x4f)->vec3f{
  let q=pos.xy*extent.xy;
  let v=q*pair.x+vec2f(-q.y,q.x)*pair.y;
  return basis[0].xyz*v.x+basis[1].xyz*v.y;
}`)
// A streak can run into the screen. Its true face normal is perpendicular
// to both its width and world velocity, including after a parent shear.
export const streakFrame = wgslFn<T.Node[]>(`
fn velocityFrame(velocity:vec3f,center:vec3f,basis:mat4x4f,projection:mat4x4f)->mat3x3f{
  let d=length(velocity);
  let z=basis[2].xyz;
  let eye=select(basis[3].xyz-center,z,projection[3].w!=0.);
  let screenV=velocity-eye*(dot(velocity,z)/max(dot(eye,z),1e-5));
  let ortho=cross(screenV,z);
  let span=length(ortho);
  let right=select(basis[0].xyz,ortho/max(span,1e-5),span>1e-5);
  let run=select(basis[1].xyz,velocity/max(d,1e-5),d>1e-5);
  let n=cross(right,run);
  let size=dot(n,n);
  return mat3x3f(right,run,select(z,n*inverseSqrt(max(1e-24,size)),size>1e-24));
}`)
export const streak = wgslFn<T.Node[]>(`
fn velocityStreak(corner:vec3f,extent:vec3f,velocity:vec3f,frame:mat3x3f,amount:vec2f)->vec3f{
  return frame[0]*corner.y*extent.x-frame[1]*(corner.x+.5)*(extent.x*amount.x+length(velocity)*amount.y);
}`)
export const tileUV = wgslFn<T.Node[]>(`
fn spriteUV(src:vec2f,frame:f32,grid:vec2f)->vec2f{
  let col=frame-floor(frame/grid.x)*grid.x;
  let row=grid.y-1.-floor(frame/grid.x);
  return (src+vec2f(col,row))/grid;
}`)

export const stride = 24
type DepthReference = Parameters<T.ViewportDepthTextureNode['getTextureForReference']>[0]

/** Three caches one copy per render target. Its template defaults to
 * depth24plus, while a scene pass can supply depth32float. Match the
 * actual attachment before the renderer allocates the destination. */
class TargetDepthNode extends T.ViewportDepthTextureNode {
  override getTextureForReference(reference?: DepthReference) {
    const copy = super.getTextureForReference(reference)
    if (!reference) return copy
    const source = reference.depthTexture
    const stencil = 'stencilBuffer' in reference && reference.stencilBuffer
    const type = source?.type ?? (stencil ? T.UnsignedInt248Type : T.UnsignedIntType)
    const format = source?.format ?? (stencil ? T.DepthStencilFormat : T.DepthFormat)
    if (copy.type !== type || copy.format !== format) {
      if (copy.version) copy.dispose()
      copy.type = type
      copy.format = format
      copy.needsUpdate = true
    }
    return copy
  }
}

function viewportSampler(owned: Set<T.DepthTexture>) {
  const map = new T.DepthTexture(1, 1)
  // Three creates one depth copy per target. Own the reflection and main
  // copies for as long as this material set is live, including hot replacement.
  owned.add(map)
  const clone = map.clone.bind(map)
  map.clone = () => {
    const copy = clone()
    owned.add(copy)
    return copy
  }
  const depth = new TargetDepthNode(screenUV, null, map)
  function sampleSceneDepth(coord: T.Node<'vec2'>) {
    const d = coord === screenUV ? depth.r : depth.sample(coord).r
    // WebGPU NDC Z is [0,1]. Inverting the current projection allows both
    // orthographic cameras and asymmetric perspective views.
    const pos = cameraProjectionMatrixInverse.mul(vec4(coord.x.mul(2).sub(1), coord.y.mul(-2).add(1), d, 1))
    return pos.z.negate().div(pos.w)
  }
  return sampleSceneDepth
}

/** Bind only the resources requested by this variant. Lazily allocate one
 * shared depth copy for the pass when a sampler isn't supplied by the host. */
export function surfaceContext() {
  const owned = new Set<T.DepthTexture>()
  let viewport: SceneInputs['sampleSceneDepth']
  function inputs(spec: MaterialProgramSpec, options: SceneInputs) {
    const r = spec.requirements,
      at = '/materials/' + spec.id + '/requirements/'
    function sampler<K extends 'float' | 'vec4'>(
      key: 'sceneColor' | 'sceneDepth',
      type: K,
      source: ((q: T.Node<'vec2'>) => T.Node<K>) | undefined,
    ) {
      check(typeof source === 'function', at + key, 'expected a ' + key + ' sampler')
      return (q: T.Node<'vec2'>) => {
        const node = source(q)
        check(node?.isNode, at + key, 'expected a TSL node from the ' + key + ' sampler')
        // Operator and texture nodes can defer their type until Three builds the graph.
        const known =
          node.nodeType ??
          ('isInputNode' in node && 'value' in node ? T.NodeUtils.getValueType(node.value) : null)
        check(!known || known === type, at + key, 'expected a ' + type + ' node from the ' + key + ' sampler')
        return node
      }
    }
    const sampleSceneDepth = r.sceneDepth
      ? sampler(
          'sceneDepth',
          'float',
          options.sampleSceneDepth === undefined
            ? (viewport ??= viewportSampler(owned))
            : options.sampleSceneDepth,
        )
      : undefined
    return {
      screenUV: r.semantics.includes('screenUV') ? screenUV : undefined,
      sceneColor: r.sceneColor
        ? sampler('sceneColor', 'vec4', options.sceneColor)
        : r.lighting === 'transmission'
          ? transmissionSampler(options.sceneColor, options.sampleSceneDepth)
          : undefined,
      sampleSceneDepth,
      sceneDepth: sampleSceneDepth?.(screenUV),
    }
  }
  return {
    inputs,
    dispose() {
      const textures = [...owned]
      owned.clear()
      releaseDrawResources(textures)
    },
  }
}

// A material/shape group owns one geometry and one interleaved instance stream. Geometry
// attributes are copied from the source so disposal never tears down shared library buffers.
function shapeGeometry(src: T.BufferGeometry, capacity: number, spec: MaterialProgramSpec) {
  const index = src.getIndex()
  if (!index || !src.hasAttribute('position')) throw Error('Particle geometry requires indices and positions')
  const geom = new T.InstancedBufferGeometry()
  geom.setIndex(index.clone())
  copyVertices(src, geom, spec)
  const data = new Float32Array(stride * capacity)
  const stream = new T.InstancedInterleavedBuffer(data, stride)
  stream.setUsage(T.StreamDrawUsage)
  for (const [i, n] of ['Center', 'Velocity', 'Rotation', 'Size', 'Tint', 'Config'].entries())
    geom.setAttribute('fx' + n, new T.InterleavedBufferAttribute(stream, 4, i * 4))
  geom.instanceCount = 0
  return { geom, stream, data }
}

function allocate(
  src: T.BufferGeometry,
  profile: EmitterProfile,
  capacity: number,
  curves: CurveTable,
  context: ReturnType<typeof surfaceContext>,
  options: RendererOptions,
  bindings: MaterialAtlas,
) {
  const { shape } = profile.output
  const { geom, stream, data } = shapeGeometry(src, capacity, bindings.program.spec)
  let attributes: ReturnType<typeof createAttributes> | undefined
  let mat: T.NodeMaterial | undefined
  function dispose() {
    releaseDrawResources([attributes, geom, mat])
  }
  try {
    const pos = attribute('fxCenter', 'vec4'),
      axis = attribute('fxRotation', 'vec4')
    const speed = attribute('fxVelocity', 'vec4'),
      initial = attribute('fxSize', 'vec4')
    const tint = attribute('fxTint', 'vec4'),
      cfg = attribute('fxConfig', 'vec4')
    const sidecar = createSidecar(geom, capacity, bindings.components)
    attributes = createAttributes({
      renderer: options.renderer,
      mode: options.mode,
      capacity,
      material: bindings.program.spec,
      bindingTextures: bindings.tables.length,
      vertices: geom.getAttribute('position').count,
      profile,
      curves,
      geometry: geom,
      position: pos,
      config: cfg,
    })
    const scale = attributes.scale
    const rgba = vec4(tint.xyz, tint.a.mul(scale.x.saturate()))
    const color = varying(rgba)
    const streams = meshStreams(geom, bindings.program.spec)
    const localUV = tileUV(streams.uv, initial.w, cfg.yz) as T.Node<'vec2'>
    const size = initial.xyz.mul(scale.yzw.max(0))
    const varyings: Record<string, T.Node> = Object.create(null)
    let transform: Pick<MaterialContext, 'meshPoint' | 'meshDirection'> | undefined
    let offset: T.Node, unit: T.Node<'vec3'>
    if (shape.kind === 'mesh') {
      const growth = scale.yzw.max(0)
      const direction = (local: T.Node<'vec3'>) =>
        meshPoint(local, speed.xyz, axis, initial.xyz, growth) as T.Node<'vec3'>
      transform = { meshDirection: direction, meshPoint: local => pos.xyz.add(direction(local)) }
      offset = direction(positionGeometry)
      unit = (meshNormal(normalLocal, speed.xyz, axis, initial.xyz, growth) as T.Node<'vec3'>).normalize()
    } else if (shape.kind === 'sprite') {
      unit = cameraWorldMatrix.mul(vec4(0, 0, 1, 0)).xyz.normalize()
      offset = billboard(positionGeometry, size, axis.xy, cameraWorldMatrix)
    } else if (shape.kind === 'stretched') {
      const frame = (
        streakFrame(speed.xyz, pos.xyz, cameraWorldMatrix, cameraProjectionMatrix) as T.Node<'mat3'>
      ).toVar()
      unit = frame.mul(vec3(0, 0, 1))
      offset = streak(
        positionGeometry,
        size,
        speed.xyz,
        frame,
        uniform(new T.Vector2(shape.length, shape.speed)),
      )
    } else throw Error('Unsupported instanced particle geometry')
    const position = pos.xyz.add(offset as T.Node<'vec3'>)
    const { program } = bindings
    const ports = bindings.graph(pos.w, cfg.x, sidecar, speed.w)
    const world =
      program.vertex?.({
        inputs: ports.vertex,
        streams: streams.vertex,
        varyings,
        ...transform,
        time: cfg.w,
        uv: localUV,
        tint: rgba,
        position,
        normal: unit,
        view: viewOf(position),
        depth: cameraViewMatrix.mul(vec4(position, 1)).z.negate(),
      }) ?? position
    finishVaryings(varyings, bindings, shape.kind, streamLimits(options).maxInterStageShaderVariables)
    const instance = program.create({
      inputs: ports.fragment,
      streams: streams.fragment,
      varyings,
      time: varying(cfg.w),
      uv: varying(localUV),
      tint: color,
      position: positionWorld,
      normal: varying(unit).normalize(),
      view: viewOf(positionWorld),
      depth: positionView.z.negate(),
      ...context.inputs(program.spec, options),
    })
    mat = claimMaterial(instance, program.spec)
    // Atlas widths are strictly positive. A negative width marks an
    // interval retired between update and presentation. Collapse all its
    // vertices *after* any authored displacement, including custom meshes.
    mat.positionNode = options.pool?.concurrency ? cfg.y.lessThan(0).select(vec3(0), world) : world
    const motion: OrdinaryMotion | undefined = options.particleMotion
      ? ordinaryIdentities(capacity)
      : undefined
    return {
      geom,
      stream,
      data,
      mat,
      attributes,
      sidecar,
      motion,
      capacity,
      queue: program.spec.render.queue,
      dispose,
    }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}

export function output(
  resources: StaticResources,
  profile: EmitterProfile,
  initialCapacity: number,
  curves: CurveTable,
  context: ReturnType<typeof surfaceContext>,
  options: RendererOptions,
  rows: MaterialRows,
) {
  const { shape, material } = profile.output
  const src = shape.kind === 'mesh' ? resources.meshes.get(shape.mesh) : resources.quad
  if (!src) throw Error('Missing particle geometry for ' + material)
  const bindings = atlas(rows, deviceCapabilities(options.renderer).maxTextureDimension2D ?? 8192)
  const create = (capacity: number, geometry: T.BufferGeometry) =>
    allocate(geometry, profile, capacity, curves, context, options, bindings)
  let active: ReturnType<typeof create>
  try {
    const { program, dynamic } = rows.layouts[0]
    const inputs = Object.fromEntries(dynamic.map(({ key }) => [key, program.spec.parameters[key].type]))
    const [issue] = outputDiagnostics(program.spec, {
      output: shape.kind,
      inputs,
      limits: streamLimits(options),
      varyingComponents: bindings.varyingComponents,
      scaleAttribute: options.mode === 'cpu' || options.mode === 'compute',
    })
    if (issue) fail('/materials/' + program.spec.id + issue.pointer, issue.message)
    active = create(initialCapacity, src)
  } catch (error) {
    return releaseDrawResources(bindings.tables, error)
  }
  const mesh = new T.Mesh(active.geom, active.mat)
  let detach = active.motion && registerOrdinaryMotion(mesh, active.motion)
  if (active.sidecar) mesh.onAfterRender = () => active.sidecar!.rendered()
  mesh.name = profile.output.material + ' | ' + profile.output.shape.kind
  mesh.frustumCulled = false
  mesh.renderOrder = active.queue
  mesh.visible = false
  let uploadedBytes = 0,
    refresh = false,
    disposed = false,
    resizing = false
  const resident: { first: number; end: number }[] = []
  function markResident(first: number, count: number) {
    const end = first + count
    if (
      !active.attributes.writable ||
      first < 0 ||
      end > active.capacity ||
      first < (resident.at(-1)?.end ?? 0)
    )
      throw RangeError('Invalid GPU particle destination')
    resident.push({ first, end })
  }
  // A rejected sibling draw can interrupt a frame between dispatch and
  // commit. A subsequent CPU assignment must then reclaim the touched slots.
  function abandonResident() {
    if (!resident.length) return
    refresh = true
    resident.length = 0
  }
  // Host staging writes can precede a sibling failure. The next draw must
  // reclaim every CPU-owned interval even if all staged values compare equal.
  function abort() {
    resident.length = 0
    active.motion?.abort()
    refresh = true
    uploadedBytes = 0
    active.stream.clearUpdateRanges()
    active.attributes.abort()
    active.sidecar?.abort()
    active.geom.instanceCount = 0
    mesh.visible = false
  }
  // Preserve mesh identity, layer masks and render order as the bounded pool grows.
  function resize(capacity: number) {
    if (disposed || resizing) throw Error('Cannot resize a disposed or resizing particle batch')
    if (active.capacity === capacity) return
    resizing = true
    try {
      // A material factory may synchronously retire its owning renderer.
      const next = create(capacity, active.geom)
      if (disposed) releaseDrawResources([next], Error('Particle batch disposed during allocation'))
      const previous = active
      mesh.geometry = next.geom
      mesh.material = next.mat
      detach?.()
      detach = next.motion && registerOrdinaryMotion(mesh, next.motion)
      active = next
      refresh = false
      resident.length = 0
      previous.dispose()
      if (disposed) throw Error('Particle batch disposed during resize')
    } finally {
      resizing = false
    }
  }
  let retired = 0
  function hide(first: number, end: number) {
    if (disposed || !mesh.visible || first >= end) return
    retired += end - first
    if (retired === active.geom.instanceCount) {
      mesh.visible = false
      active.geom.instanceCount = 0
      return
    }
    const { data, stream } = active
    for (let i = first; i < end; i++) data[i * stride + 21] = -1
    // A compute batch may have GPU-only neighbours. Never ask Three to
    // refresh the whole interleaved buffer from a partial CPU mirror.
    const backend = options.renderer && storageBackend(options.renderer)
    const buffer = backend?.has(stream) && backend.get(stream).buffer
    const offset = first * stride,
      length = (end - first) * stride
    if (backend && buffer) {
      backend.device.queue.writeBuffer(buffer, offset * 4, data, offset, length)
    } else {
      stream.addUpdateRange(offset, length)
      stream.needsUpdate = true
    }
    refresh = true
  }
  function commit(count: number, changed: boolean, phase: 'frame' | 'prewarm' = 'frame') {
    if (disposed) throw Error('Disposed particle batch')
    if (count > active.capacity || count < 0) throw Error('Particle buffer capacity exceeded')
    retired = 0
    active.geom.instanceCount = count
    mesh.visible = count > 0
    uploadedBytes = 0
    const hasResident = resident.length > 0
    // Only stage CPU-owned intervals. A CPU grant can reclaim a previous
    // compute slot even when the host mirror still contains identical values.
    if (count && (changed || refresh)) {
      active.stream.clearUpdateRanges()
      let start = 0
      function upload(end: number) {
        if (end <= start) return
        const length = (end - start) * stride
        active.stream.addUpdateRange(start * stride, length)
        uploadedBytes += length * Float32Array.BYTES_PER_ELEMENT
      }
      for (const range of resident) {
        upload(range.first)
        start = range.end
      }
      upload(count)
      if (uploadedBytes) active.stream.needsUpdate = true
    }
    resident.length = 0
    active.attributes.commit(active.data, count, changed || hasResident || refresh)
    // The warmup dispatch exercises opacity and size before a play exists.
    active.sidecar?.commit(phase === 'prewarm' ? 0 : count)
    if (phase === 'frame') active.motion?.commit()
    if (count) refresh = hasResident
  }
  return {
    mesh,
    resize,
    commit,
    abort,
    hide,
    markResident,
    abandonResident,
    program: bindings.program,
    bindingBytes: bindings.bytes,
    get sidecar() {
      return active.sidecar
    },
    get motion() {
      return active.motion
    },
    get uploadedBytes() {
      return uploadedBytes
    },
    get writable() {
      return active.attributes.writable
    },
    get data() {
      return active.data
    },
    get capacity() {
      return active.capacity
    },
    get plan() {
      return active.attributes.plan
    },
    get stats() {
      return active.attributes.stats
    },
    dispose() {
      if (disposed) return
      disposed = true
      releaseDrawResources([detach, () => mesh.removeFromParent(), active, ...bindings.tables])
    },
  }
}
export type Batch = ReturnType<typeof output>

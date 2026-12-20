import * as T from 'three/webgpu'
import {
  cameraProjectionMatrix,
  float,
  modelViewMatrix,
  textureLoad,
  uint,
  uvec2,
  varying,
  vec2,
  vec4,
  vertexIndex,
} from 'three/tsl'
import { check } from '../../error.ts'
import { deviceLimits } from '../backend.ts'
import { releaseDrawResources } from '../release.ts'
import { particleMotionFor, type ParticleMotion } from './particles.ts'
import { rowHistory, type RowHistory } from './rows.ts'

/** The atlas has one RGBA32F clip coordinate per vertex, including the
 * homogeneous W needed by perspective interpolation. One previous-row word
 * per submitted particle. Pools additionally keep packed batch/index pairs,
 * the last count and a constant row layout. */
export function historyLayout(capacity: number, vertices: number, pool: boolean, limit: number) {
  const at = '/frame/particleMotion'
  check(Number.isSafeInteger(capacity) && capacity > 0, at, 'expected a positive capacity')
  check(Number.isSafeInteger(vertices) && vertices > 0, at, 'expected a positive vertex count')
  check(Number.isSafeInteger(limit) && limit > 0, at, 'expected a positive texture dimension limit')
  const length = capacity * vertices
  check(
    Number.isSafeInteger(length) && length <= Math.min(limit * limit, 0xffff_ffff),
    at,
    'particle vertices exceed the WebGPU history texture limit',
  )
  const height = Math.ceil(length / limit),
    width = Math.ceil(length / height)
  const rowBytes = 4 * capacity + (pool ? 8 * (capacity + 1) + 16 : 0)
  return { capacity, vertices, width, height, rowBytes, bytes: width * height * 16 + rowBytes }
}

type Layout = ReturnType<typeof historyLayout>
type Mesh = T.Mesh<T.BufferGeometry, T.NodeMaterial>

function history(
  renderer: T.WebGPURenderer,
  mesh: Mesh,
  p: ParticleMotion,
  layout: Layout,
  rows: RowHistory,
) {
  const { width, height, vertices } = layout
  const { geometry, material } = mesh,
    position = material.positionNode
  const atlas = new T.RenderTarget(width, height, {
    type: T.FloatType,
    magFilter: T.NearestFilter,
    minFilter: T.NearestFilter,
    colorSpace: T.NoColorSpace,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  })
  atlas.texture.name = 'VFX clip history | ' + mesh.name
  const capture = new T.NodeMaterial()
  capture.name = atlas.texture.name
  const scene = new T.Scene()
  function dispose() {
    releaseDrawResources([() => scene.clear(), capture, atlas])
  }
  try {
    renderer.initRenderTarget(atlas)
    const { previous, canonical } = rows.lookup(p.index)
    const address = (row: T.Node<'uint'>) => {
      const vertex = 'pool' in p && p.trail ? vertexIndex.mod(uint(2)) : vertexIndex
      const id = row.mul(uint(vertices)).add(vertex)
      return uvec2(id.mod(uint(width)), id.div(uint(width)))
    }
    // A zero lookup means birth or an invalidated identity. Texture loads
    // stay in range, and a zero W invalidates the interpolated fragment.
    const found = previous.greaterThan(uint(0))
    const prior = found.select(previous.sub(uint(1)), uint(0))
    const sample = textureLoad(atlas.texture, address(prior))
    const priorClip = varying(found.select(sample, vec4(0)))
    // A new tip can share a triangle with a previously visible point. A
    // homogeneous zero alone interpolates to a plausible old position there.
    // Require valid correspondence from every contributing strip vertex.
    const clip =
      'pool' in p && p.trail
        ? varying(found.and(sample.w.greaterThan(0)).select(float(1), float(0)))
            .greaterThan(0.99999)
            .select(priorClip, vec4(0))
        : priorClip
    const center = vec2(address(canonical)).add(0.5).div(vec2(width, height))
    const local = position as T.Node<'vec3'>
    const current = cameraProjectionMatrix.mul(modelViewMatrix.mul(vec4(local, 1)))
    // Vertex storage writes are unavailable on WebGPU. A point per original
    // vertex reuses the source graph and the same direct or indirect draw.
    // Duplicate polygon indices write identical positions to the same texel.
    capture.vertexNode = vec4(center.mul(vec2(2, -2)).add(vec2(-1, 1)), float(0), float(1))
    capture.fragmentNode = varying(current)
    capture.fog = capture.toneMapped = capture.depthTest = capture.depthWrite = false
    capture.blending = T.NoBlending
    const points = new T.Points(geometry, capture)
    points.frustumCulled = points.matrixAutoUpdate = points.matrixWorldAutoUpdate = false
    points.layers.enableAll()
    scene.add(points)
    function record(camera: T.Camera) {
      points.matrixWorld.copy(mesh.matrixWorld)
      renderer.setRenderTarget(atlas)
      renderer.autoClear = true
      renderer.setClearColor(0, 0)
      renderer.render(scene, camera)
    }
    return { p, rows, clip, material, position, geometry, record, dispose, used: false, ready: false }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}

export type ParticleHistory = ReturnType<typeof history>

export function particleHistories(renderer: T.WebGPURenderer, budget: number) {
  const histories = new Map<T.Object3D, ParticleHistory>()
  const identities = new Map<object, RowHistory>()
  const limit = deviceLimits(renderer)!.maxTextureDimension2D
  function begin(camera: T.Camera, scenes: readonly { scene: T.Scene }[]) {
    const selected = new Map<Mesh, { p: ParticleMotion; layout: Layout }>()
    const owners = new Set<object>()
    let bytes = 0,
      pools = 0
    for (const { scene } of scenes)
      scene.traverseVisible(o => {
        if (!(o instanceof T.Mesh) || !o.layers.test(camera.layers) || selected.has(o)) return
        const p = particleMotionFor(o)
        if (!p || o.material.visible === false) return
        const at = '/frame/particleMotion'
        check(
          o.material instanceof T.NodeMaterial &&
            o.material.positionNode &&
            !o.material.vertexNode &&
            !o.material.depthNode &&
            !('displacementMap' in o.material && o.material.displacementMap),
          at,
          'expected a single particle positionNode without a depth override',
        )
        const pool = 'pool' in p,
          owner = pool ? (p.trail ?? p.pool) : p
        const capacity = pool ? (p.trail?.capacity ?? p.pool.capacity) : p.ids.length
        const vertices = pool && p.trail ? 2 : o.geometry.getAttribute('position')?.count
        const layout = historyLayout(capacity, vertices, pool, limit)
        bytes += layout.bytes - (owners.has(owner) ? layout.rowBytes : 0)
        owners.add(owner)
        check(
          bytes <= budget,
          '/passes/maxParticleHistoryBytes',
          'particle history requires at least ' + bytes + ' bytes',
        )
        if (pool) pools++
        selected.set(o, { p, layout })
      })
    // Drop absent and replaced draws before staging any new allocations.
    for (const [o, h] of histories) {
      const m = o as Mesh
      if (
        h.p !== selected.get(m)?.p ||
        h.geometry !== m.geometry ||
        h.material !== m.material ||
        h.position !== m.material.positionNode
      ) {
        histories.delete(o)
        h.dispose()
      }
    }
    for (const [owner, rows] of identities) {
      if (!owners.has(owner)) {
        identities.delete(owner)
        rows.dispose()
      } else rows.used = false
    }
    for (const [mesh, { p, layout }] of selected) {
      const owner = 'pool' in p ? (p.trail ?? p.pool) : p
      let rows = identities.get(owner)
      if (!rows) {
        rows = rowHistory(renderer, p, layout.capacity)
        identities.set(owner, rows)
      }
      let h = histories.get(mesh)
      if (!h) {
        h = history(renderer, mesh, p, layout, rows)
        histories.set(mesh, h)
      }
      h.used = false
    }
    return { particleHistoryBytes: bytes, poolDraws: pools }
  }
  function draw(object: T.Object3D) {
    const h = histories.get(object)
    if (h && !h.used) {
      h.rows.prepare(h.geometry instanceof T.InstancedBufferGeometry ? h.geometry.instanceCount : 0)
      h.used = true
    }
    return h
  }
  function capture(view: T.Camera) {
    let historyCaptures = 0,
      historyUploadedBytes = 0,
      historyDispatches = 0
    for (const [object, h] of histories) {
      if (h.used) {
        h.record(view)
        h.ready = true
        historyCaptures++
      } else {
        histories.delete(object)
        h.dispose()
      }
    }
    for (const [owner, rows] of identities) {
      if (!rows.used) {
        identities.delete(owner)
        rows.dispose()
        continue
      }
      historyUploadedBytes += rows.uploadedBytes
      if (rows.native) historyDispatches += 2
    }
    return {
      historyCaptures,
      historyUploadedBytes,
      historyDispatches,
      particleIdentityTables: identities.size,
    }
  }
  function dispose() {
    const retired = [...histories.values(), ...identities.values()]
    histories.clear()
    identities.clear()
    releaseDrawResources(retired)
  }
  return { begin, draw, capture, dispose }
}

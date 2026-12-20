import { releaseDrawResources } from './release.ts'
import * as T from 'three/webgpu'
import { seedOf } from '../model.ts'
import type { EffectProgram, Vec3, WindowSample } from '../types.ts'
import type { QualityFrame } from '../quality/index.ts'
import { layerRequest } from '../quality/protected.ts'
import type { DrawFrame, LampUniforms, RenderPlay, RendererOptions } from './contracts.ts'
import type { StaticResources } from './assets.ts'
import { groundBatch, type Ground } from './ground.ts'
import { arcBatch, type ArcJob } from './arcs.ts'
import { meshBatch, type Shape } from './meshes.ts'
import { lightPool } from './lights.ts'
import { shareLamps, type RankedLamp } from './adaptive-lights.ts'

interface MeshJob {
  ground?: Ground
  clearance: number
  id: string
  center: Vec3
  shape: Shape
  size: number
  tint: Vec3
  gain: number
  age: number
  focus: number
}

function capacity(n: number, max: number, label: string) {
  if (!Number.isSafeInteger(n) || n < 0 || n > max)
    throw RangeError('Invalid ' + label + ' capacity, expected 0 to ' + max)
  return n
}

function fade(s: WindowSample, t: number) {
  if (s.phase === 'live' || s.release === null || s.end === null) return 1
  const u = Math.min(1, Math.max(0, (t - s.release) / (s.end - s.release)))
  return 1 - u * u * (3 - 2 * u)
}

function granted<J extends { id: string }>(jobs: J[], q: QualityFrame, cap: number) {
  let n = 0
  for (const job of jobs) if (q.grant(job.id) && n < cap) jobs[n++] = job
  jobs.length = n
}

/** A single arc stream, one instance stream per declared primitive and a
 * fixed light pool serve all registered programs. All inputs are world-space. */
export function createWindows(
  _assets: StaticResources,
  programs: readonly EffectProgram[],
  options: RendererOptions = {},
) {
  // Worst-case arc storage is 96 KiB per simultaneous window.
  const limits = Object.freeze({
    lights: capacity(options.maxLights ?? 4, 128, 'light'),
    meshes: capacity(options.maxMeshes ?? 64, 65536, 'mesh'),
    arcs: capacity(options.maxArcs ?? 16, 1024, 'arc'),
  })
  const root = new T.Group()
  root.name = 'VFX windows'
  const shapes = new Set<Shape>(),
    projected = new Set<Shape>()
  let hasLights = false,
    hasArcs = false
  for (const program of programs)
    for (const layer of Object.values(program.layers)) {
      if (layer.type === 'mesh')
        (layer.settings?.surface ? projected : shapes).add(layer.settings?.shape ?? 'orb')
      if (layer.type === 'arc') hasArcs = true
      if (layer.type === 'light') hasLights = true
    }
  const batches = new Map<Shape, ReturnType<typeof meshBatch>>()
  if (limits.meshes) for (const shape of shapes) batches.set(shape, meshBatch(root, shape, limits.meshes))
  const surfaces = new Map<Shape, ReturnType<typeof groundBatch>>()
  if (limits.meshes)
    for (const shape of projected) surfaces.set(shape, groundBatch(root, shape, limits.meshes))
  const arcs = hasArcs && limits.arcs ? arcBatch(root, limits.arcs) : undefined
  const lights = lightPool(root, hasLights ? limits.lights : 0)
  const poolBytes = [...batches.values()].reduce((n, b) => n + b.poolBytes, arcs?.poolBytes ?? 0)
  const lamps: RankedLamp[] = [],
    solids: MeshJob[] = [],
    channels: ArcJob[] = []
  const rotation = new T.Quaternion(),
    v = new T.Vector3(),
    eye = new T.Vector3()
  let quality: QualityFrame | undefined, uniforms: LampUniforms | undefined
  let disposed = false

  function reset() {
    quality = undefined
    uniforms = undefined
    lamps.length = solids.length = channels.length = 0
  }

  function prepare(plays: readonly RenderPlay[], frame: DrawFrame, q: QualityFrame) {
    if (disposed) throw Error('Disposed window pass')
    reset()
    const view = frame.views?.[0]
    if (view) eye.setFromMatrixPosition(view.matrixWorld)
    for (const play of plays) {
      const {
        id: group,
        priority,
        program,
        frame: { time },
      } = play
      const prefix = group.length + ':' + group + ':'
      const size = play.scale ?? 1
      if (play.quaternion) rotation.fromArray(play.quaternion).normalize()
      else rotation.identity()
      function position(base: Vec3, offset?: Vec3): Vec3 {
        if (!offset) return base
        v.fromArray(offset).multiplyScalar(size).applyQuaternion(rotation)
        return [base[0] + v.x, base[1] + v.y, base[2] + v.z]
      }
      for (const s of play.frame.lights) {
        if (s.gain <= 0 || s.radius <= 0 || frame.visible?.(group, s.layer) === false) continue
        const id = 'light:' + prefix + s.id
        const center = position(s.position, s.offset)
        const d2 = view ? eye.distanceToSquared(v.fromArray(s.position)) : 0
        const rank = s.gain / (1 + d2)
        const request = layerRequest(q, play.id, s.layer, {
          id,
          kind: 'lights',
          group: play.qualityGroup ?? group,
          priority,
          count: 1,
          bounds: { center, radius: s.radius },
        })
        lamps.push({
          id,
          center,
          radius: s.radius,
          tint: s.tint,
          gain: s.gain,
          rank,
          priority: request.priority ?? 0,
        })
        q.request(request)
      }
      for (const s of play.frame.meshes) {
        if (s.scale <= 0 || s.gain <= 0 || frame.visible?.(group, s.layer) === false) continue
        const layer = program.layers[s.layer]
        if (layer.type !== 'mesh') throw Error('Invalid mesh layer ' + s.layer)
        const id = 'mesh:' + prefix + s.id
        const center = position(s.position, layer.settings?.offset)
        const shape = layer.settings?.shape ?? 'orb'
        const radius = s.scale * size
        const name = layer.settings?.surface
        const ground = name ? { view: play.frame.surfaces!, name } : undefined
        if (ground && !surfaces.get(shape)?.covered(ground, center, radius)) continue
        solids.push({
          id,
          ground,
          clearance: center[1] - s.position[1],
          center,
          shape,
          size: radius,
          age: time - s.start,
          focus: s.focus,
          tint: s.tint,
          gain: s.gain * fade(s, time),
        })
        q.request(
          layerRequest(q, play.id, s.layer, {
            id,
            kind: 'meshes',
            group: play.qualityGroup ?? group,
            priority,
            count: 1,
            bounds: ground
              ? undefined
              : { center, radius: shape === 'reticle' ? radius * Math.SQRT2 : radius },
          }),
        )
      }
      const canLink = play.frame.arcs.some(s => {
        const layer = program.layers[s.layer]
        return layer.type === 'arc' && layer.settings?.links
      })
      for (const s of play.frame.arcs) {
        if (s.progress <= 0 || s.width <= 0 || s.gain <= 0 || frame.visible?.(group, s.layer) === false)
          continue
        const layer = program.layers[s.layer]
        if (layer.type !== 'arc') throw Error('Invalid arc layer ' + s.layer)
        const [x, y, z] = s.from,
          [a, b, c] = s.to
        const span = Math.hypot(x - a, y - b, z - c)
        if (span < 1e-6) continue
        const id = 'arc:' + prefix + s.id
        const envelope = fade(s, time)
        const links = layer.settings?.links ?? false
        const width = s.width * size * (0.4 + 0.6 * envelope)
        const age = Math.min(time, s.release ?? time) - s.start
        const seed = ((play.seed ?? 0) ^ seedOf(s.id)) >>> 0
        const name = layer.settings?.surface
        const ground = name ? { view: play.frame.surfaces!, name } : undefined
        channels.push({
          id,
          group,
          ground,
          sample: s,
          width,
          age,
          seed,
          energy: s.gain * envelope,
          links,
          column: layer.settings?.shape === 'column',
        })
        // Bound displaced centreline, fork reach and each tapered half-width.
        // Linked strokes may reach another endpoint anywhere in the scene.
        const center: Vec3 = [(x + a) * 0.5, (y + b) * 0.5, (z + c) * 0.5]
        // Thin lines have a minimum angular width in the vertex shader.
        // Include every view, as well as endpoints a linked stroke can reach.
        const reach = span * 3
        let broadest = width * 3.45
        if (!canLink && frame.views)
          for (const camera of frame.views) {
            v.setFromMatrixPosition(camera.matrixWorld)
            const d = Math.hypot(center[0] - v.x, center[1] - v.y, center[2] - v.z)
            broadest = Math.max(broadest, (d + reach) * 0.0016)
          }
        const bounds = canLink || ground ? undefined : { center, radius: reach + broadest }
        q.request(
          layerRequest(q, play.id, s.layer, {
            id,
            kind: 'arcs',
            group: play.qualityGroup ?? group,
            priority,
            count: 1,
            bounds,
          }),
        )
      }
    }
    uniforms = frame.lamps
    quality = q
  }

  function render() {
    if (!quality) throw Error('Prepare window pass before rendering')
    const lightCandidates = lamps.length,
      meshCandidates = solids.length,
      arcCandidates = channels.length
    granted(lamps, quality, limits.lights)
    granted(solids, quality, limits.meshes)
    granted(channels, quality, limits.arcs)
    for (const s of solids) {
      if (s.ground)
        surfaces.get(s.shape)!.add(s.ground, s.center, s.size, s.clearance, s.age, s.focus, s.tint, s.gain)
      else batches.get(s.shape)!.add(s.center, s.size, s.age, s.focus, s.tint, s.gain)
    }
    const packedLights = lights.draw(lamps, uniforms && shareLamps(quality, lamps) ? undefined : uniforms)
    const strokes = arcs?.draw(channels)
    const stats = {
      lights: lamps.length,
      packedLights,
      lightCandidates,
      meshes: solids.length,
      meshCandidates,
      arcs: channels.length,
      arcCandidates,
      arcPairs: strokes?.arcPairs ?? 0,
      arcSegments: strokes?.arcSegments ?? 0,
      arcLinks: strokes?.arcLinks ?? 0,
      calls: strokes?.calls ?? 0,
      triangles: strokes?.triangles ?? 0,
      bytes: strokes?.bytes ?? 0,
      poolBytes,
    }
    for (const batch of batches.values()) {
      const costs = batch.finish()
      stats.calls += costs.calls
      stats.triangles += costs.triangles
      stats.bytes += costs.bytes
    }
    for (const batch of surfaces.values()) {
      const costs = batch.finish()
      stats.calls += costs.calls
      stats.triangles += costs.triangles
      stats.bytes += costs.bytes
      stats.poolBytes += batch.poolBytes
    }
    reset()
    return stats
  }

  function abort() {
    reset()
    for (const b of batches.values()) b.abort()
    for (const b of surfaces.values()) b.abort()
  }
  function dispose() {
    if (disposed) return
    disposed = true
    reset()
    const allocated = [...batches.values(), ...surfaces.values(), arcs, lights]
    batches.clear()
    surfaces.clear()
    releaseDrawResources([...allocated, () => root.removeFromParent()])
  }
  return { root, limits, prepare, render, abort, dispose }
}

import { releaseDrawResources } from './release.ts'
import * as T from 'three/webgpu'
import { evaluate } from '../model.ts'
import { outputsOf } from '../renderers/index.ts'
import type { BurstSample, EffectFrame, EffectProgram, ParticleOutput } from '../types.ts'
import type { TrailProfile } from '../trail.ts'
import { trailPoints as pointLimit } from '../execution/trails.ts'
import type { QualityFrame } from '../quality/index.ts'
import { columnLength, inverseBasis, rotationBasis, scaleBasis } from './multi/pose.ts'
import { compact, historyKey, stripPrograms, stripParameters, type StripSource } from './ribbons.ts'
import type { StaticResources } from './assets.ts'
import type { DrawFrame, RenderPlay, RendererOptions } from './contracts.ts'
import type { Pose, TrailAnchor, TrailParticle } from './particles.ts'

type Point = {
  at: number
  phase: number
  p: T.Vector3
  width: number
  r: number
  g: number
  b: number
  a: number
  distance: number
}
type History = { points: Point[]; death: number; span: number }
type Batch = {
  program: EffectProgram
  profile: TrailProfile
  source: StripSource
  parameters: EffectFrame['parameters']
  start: number
  now: number
  seen: number
  owner: number
  order: number
  items: Map<number, History>
  origin: T.Vector3
  basis: T.Matrix3
  inverse: T.Matrix3
  width: number
  visible: boolean
}
const clamp = (x: number) => Math.min(1, Math.max(0, x))

const keyOf = (play: string, burst: string, output: string) => historyKey(play, historyKey(burst, output))
/** The stable output name separates histories even when several strips share a material. */
export function createTrails(
  assets: StaticResources,
  programs: readonly EffectProgram[],
  options: RendererOptions = {},
  skip?: (program: EffectProgram, key: string) => boolean,
) {
  const capacity = options.maxTrails ?? 512
  if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity * pointLimit > 2 ** 20)
    throw RangeError('Invalid maxTrails')
  const root = new T.Group()
  root.name = 'Particle trails'
  const outputs: ParticleOutput[] = []
  for (const program of programs)
    for (const [key, layer] of Object.entries(program.layers)) {
      if (layer.type !== 'emitter' || skip?.(program, key)) continue
      for (const [, output] of outputsOf(layer.settings))
        if (output.shape.kind === 'trail') outputs.push(output)
    }
  const pool = stripPrograms('trail', root, assets, outputs, options)
  const { meshes, strips: surfaces, sources } = pool
  const batches = new Map<string, Batch>()
  const masked: { key: string; batch: Batch }[] = []
  // A renderer may enumerate the same actors in a different order next frame.
  // Hold their first-seen strip order until the actor actually leaves.
  const owners = new Map<string, { rank: number; seen: number }>()
  let rank = 0
  let count = 0,
    epoch = 0,
    clipped = 0,
    compactions = 0,
    hiddenSamples = 0
  const p = new T.Vector3(),
    axis = new T.Vector3()

  let mayReserve = true
  function reserve(pairs: number) {
    if (!mayReserve) throw Error('Reserve trail geometry once before drawing')
    if (!Number.isSafeInteger(pairs) || pairs < 0 || pairs > 2 ** 20)
      throw RangeError('Invalid trail pair capacity')
    mayReserve = false
    pool.reserve(pairs)
  }

  function prepare(plays: readonly RenderPlay[], _frame: DrawFrame, _quality: QualityFrame) {
    mayReserve = false
    epoch++
    if (surfaces.size) {
      for (const { id } of plays) {
        const owner = owners.get(id)
        if (owner) owner.seen = epoch
        else owners.set(id, { rank: rank++, seen: epoch })
      }
      for (const [id, owner] of owners) if (owner.seen !== epoch) owners.delete(id)
      if (!owners.size) rank = 0
    }
    clipped = compactions = hiddenSamples = 0
  }
  // Visibility affects submission only. Keep advancing a masked anchor,
  // including retained tails, until its owner disappears or rewinds.
  function prune() {
    masked.length = 0
    for (const [key, batch] of batches) {
      if (batch.seen !== epoch) {
        count -= batch.items.size
        batches.delete(key)
        continue
      }
      for (const [i, history] of batch.items) {
        const path = history.points
        const cutoff = batch.now - history.span
        while (path.length && path[0].at <= cutoff) path.shift()
        if (!path.length || (batch.profile.dieWithParticles && batch.now >= history.death)) {
          batch.items.delete(i)
          count--
        }
      }
      if (!batch.items.size) batches.delete(key)
      else if (!batch.visible) masked.push({ key, batch })
    }
  }
  // Visible samples always run first. They may reclaim masked histories
  // when maxTrails is exhausted, just as if those anchors were absent.
  function reclaim() {
    const last = masked.at(-1)
    if (!last) return false
    last.batch.items.delete(last.batch.items.keys().next().value!)
    count--
    if (!last.batch.items.size) {
      batches.delete(last.key)
      masked.pop()
    }
    return true
  }
  function* hiddenIndices(play: RenderPlay, burst: BurstSample, name: string) {
    let i = 0
    while (i < burst.count && count < capacity) yield i++
    if (i === burst.count) return
    // At saturation visit only existing paths, even for large emitters.
    const batch = batches.get(keyOf(play.id, burst.id, name))
    if (batch) for (const index of batch.items.keys()) if (index >= i) yield index
  }
  function transform(batch: Batch, { origin, rotation, scale, axes, affine }: Pose) {
    if (batch.profile.space !== 'local') return
    batch.origin.copy(origin)
    if (affine) batch.basis.copy(affine.basis)
    else scaleBasis(rotationBasis(batch.basis, rotation), axes.x * scale, axes.y * scale, axes.z * scale)
    inverseBasis(batch.inverse, batch.basis)
    batch.width = columnLength(batch.basis, 0)
  }
  // Local histories follow their anchor between particle death and last point expiry.
  const anchor: TrailAnchor = (play, burst, name, pose, order, visible) => {
    if (!batches.size) return
    const batch = batches.get(keyOf(play.id, burst.id, name))
    if (
      !batch ||
      batch.program !== play.program ||
      batch.start !== burst.start ||
      batch.now > play.frame.time
    )
      return
    batch.now = play.frame.time
    batch.parameters = play.frame.parameters
    batch.seen = epoch
    batch.order = order
    batch.visible = visible
    transform(batch, pose)
  }
  function retire(play: RenderPlay, burst: BurstSample, name: string, index: number, time: number) {
    if (!batches.size) return
    const batch = batches.get(keyOf(play.id, burst.id, name))
    if (!batch || batch.seen !== epoch) return
    const history = batch.items.get(index)
    if (history) history.death = Math.min(history.death, time)
  }
  const particle: TrailParticle = (
    play,
    burst,
    index,
    name,
    output,
    life,
    position,
    diameter,
    color,
    pose,
    order,
    phase,
    visible,
  ) => {
    if (pose.scale <= 0) return
    const key = keyOf(play.id, burst.id, name)
    let batch = batches.get(key)
    let history = batch?.items.get(index)
    if (!history && count >= capacity && (!visible || !reclaim())) {
      clipped++
      return
    }
    if (!visible) hiddenSamples++
    if (!batch) {
      const { shape, material } = output
      if (shape.kind !== 'trail') throw Error('Expected trail particle')
      const source = sources.get(output)
      if (!source) throw Error('Unregistered trail material ' + material)
      batch = {
        program: play.program,
        owner: owners.get(play.id)!.rank,
        profile: shape,
        source,
        parameters: play.frame.parameters,
        start: burst.start,
        now: play.frame.time,
        seen: epoch,
        order,
        visible,
        items: new Map(),
        origin: new T.Vector3(),
        basis: new T.Matrix3(),
        inverse: new T.Matrix3(),
        width: 1,
      }
      transform(batch, pose)
      batches.set(key, batch)
    }
    const { profile, now } = batch
    if (!history) {
      history = { points: [], death: batch.start + life, span: life * profile.lifetime }
      batch.items.set(index, history)
      count++
    }
    const local = profile.space === 'local'
    p.copy(position)
    if (local) p.sub(batch.origin).applyMatrix3(batch.inverse)
    const path = history.points
    // Keep the newest tip movable until it has travelled the minimum spacing.
    // Re-evaluating an unchanged timestamp updates this tip in place.
    let head = path.at(-1)
    const before = path.at(-2)
    if (
      !head ||
      (head.at < now &&
        (!before || head.p.distanceToSquared(before.p) >= Math.max(1e-16, profile.minVertexDistance ** 2)))
    ) {
      if (compact(path, pointLimit)) compactions++
      head = { at: now, phase, p: new T.Vector3(), width: 1, r: 1, g: 1, b: 1, a: 1, distance: 0 }
      path.push(head)
    }
    head.p.copy(p)
    head.at = now
    head.phase = phase
    head.width = profile.sizeAffectsWidth ? diameter / (local ? batch.width || 1 : 1) : 1
    head.r = color[0]
    head.g = color[1]
    head.b = color[2]
    head.a = color[3]
  }

  function write(batch: Batch, h: History) {
    const path = h.points
    const last = path.length - 1
    if (last < 1) return false
    const {
      profile,
      source: {
        batch: { strip },
      },
    } = batch
    // Arc length keeps the texture stable through acceleration, skipped frames
    // and coarsening when an individual path fills its point budget.
    let distance = 0
    path[last].distance = 0
    for (let i = last - 1; i >= 0; i--) {
      distance += path[i].p.distanceTo(path[i + 1].p)
      path[i].distance = distance
    }
    if (distance < 1e-7) return false
    const local = profile.space === 'local'
    const fade = clamp(1 - (batch.now - h.death) / h.span)
    for (let i = 0; i <= last; i++) {
      const point = path[i]
      const u = point.distance / distance
      p.copy(point.p)
      axis.subVectors(path[Math.min(last, i + 1)].p, path[Math.max(0, i - 1)].p).normalize()
      let width = point.width * Math.max(0, evaluate(profile.width, u))
      if (local) {
        p.applyMatrix3(batch.basis).add(batch.origin)
        axis.applyMatrix3(batch.basis).normalize()
        width *= batch.width
      }
      // Keep the phase at which this particle emitted the point. A retained
      // tail keeps its gradient after death, even when the owner is moving.
      strip.inputs![0] = point.phase
      strip.pair(p, p, u, point.r, point.g, point.b, point.a * fade, i > 0, axis, width * 0.5)
    }
    return true
  }

  function render() {
    let points = 0,
      retained = 0,
      submitted = 0,
      pairs = 0,
      calls = 0,
      bytes = 0
    let hiddenHistories = 0,
      hiddenPoints = 0,
      hiddenRetained = 0
    for (const s of surfaces.values()) s.required = 0
    for (const batch of batches.values())
      for (const history of batch.items.values()) {
        // Existing public counters describe the active output mask. Hidden
        // paths still occupy reclaimable slots but require no strip vertices.
        if (!batch.visible) {
          hiddenHistories++
          hiddenPoints += history.points.length
          if (batch.now >= history.death) hiddenRetained++
          continue
        }
        points += history.points.length
        batch.source.batch.required += history.points.length
        if (batch.now >= history.death) retained++
      }
    // A material that once handled the entire pool must not hold the
    // high-water mark forever as demand moves to other materials.
    let slots = 0
    for (const s of surfaces.values()) slots += Math.max(s.strip.slots, s.required)
    const trim = slots > capacity * pointLimit * 2 + 16 * surfaces.size
    for (const s of surfaces.values()) s.strip.begin(s.required, trim)
    // Hiding and then restoring an earlier transparent strip must not put
    // it after a sibling simply because its history was allocated later.
    const ordered = Array.from(batches.values()).sort((a, b) => a.owner - b.owner || a.order - b.order)
    for (const batch of ordered) {
      if (!batch.visible) continue
      stripParameters(batch.source, batch.now, batch.parameters)
      for (const history of batch.items.values()) if (write(batch, history)) submitted++
    }
    let uploadedBytes = 0,
      triangles = 0
    for (const { strip, bindings } of surfaces.values()) {
      strip.flush()
      pairs += strip.pairs
      bytes += strip.bytes + bindings.bytes
      uploadedBytes += strip.uploadedBytes
      triangles += strip.triangles
      if (strip.mesh.visible) calls++
    }
    return {
      pairs,
      submitted,
      calls,
      points,
      histories: count - hiddenHistories,
      capacity,
      clipped,
      retained,
      compactions,
      hiddenHistories,
      hiddenPoints,
      hiddenRetained,
      hiddenSamples,
      bytes,
      pointLimit,
      poolBytes: bytes,
      uploadedBytes,
      triangles,
    }
  }

  function dispose() {
    count = 0
    batches.clear()
    masked.length = 0
    owners.clear()
    releaseDrawResources([pool, () => root.removeFromParent()])
  }
  return {
    root,
    meshes,
    reserve,
    prepare,
    anchor,
    prune,
    retire,
    particle,
    hiddenIndices,
    render,
    dispose,
    limits: {},
  }
}

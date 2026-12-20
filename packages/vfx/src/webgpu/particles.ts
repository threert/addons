import { defaultMaxParticles, maxCandidates } from '../execution/limits.ts'
import * as T from 'three/webgpu'
import { sampleHistory } from '../history.ts'
import { sampleSweepTime } from '../motion.ts'
import { evaluate, mix, type RGBA } from '../model.ts'
import type { EffectProgram } from '../types.ts'
import type { ParticleValues } from '../data/types.ts'
import type { QualityFrame } from '../quality/index.ts'
import { layerRequest } from '../quality/protected.ts'
import type { StaticResources } from './assets.ts'
import type { DrawFrame, RendererOptions, RenderPlay } from './contracts.ts'
import { curveTable } from './curves.ts'
import { releaseDrawResources } from './release.ts'
import { output, stride, surfaceContext } from './output.ts'
import { createResident } from './resident/index.ts'
import { grantedPrefix } from './resident/lifetime.ts'
import { varyingLife } from '../execution/resident.ts'
import { createTransform } from './multi/transform.ts'
import { encodeMesh } from './multi/affine.ts'
import { createBatchSort, sortingCounters, sortView } from './sorting/index.ts'
import {
  columnLength,
  inverseBasis,
  maxStretch,
  rotationBasis,
  scaleBasis,
  simulationBasis,
} from './multi/pose.ts'
import {
  bound,
  planBindings,
  prewarmBatches,
  radiusOf,
  radiusOfPart,
  radiusOfParts,
  residentTargets,
  type Group,
  type Part,
} from './particles/bindings.ts'
import {
  ParticleJobs,
  type BatchEntry,
  type Entry,
  type Job,
  type Piece,
  type TrailHooks,
} from './particles/jobs.ts'
import { createMotionCache } from './particles/motion-cache.ts'

export type { Group } from './particles/bindings.ts'
export type { BatchEntry, Entry, Pose, TrailAnchor, TrailHooks, TrailParticle } from './particles/jobs.ts'

const bytesPerParticle = stride * Float32Array.BYTES_PER_ELEMENT

export function createParticles(
  assets: StaticResources,
  programs: readonly EffectProgram[],
  options: RendererOptions = {},
  trails?: TrailHooks,
  skip?: (program: EffectProgram, key: string) => boolean,
) {
  const limit = options.maxParticles ?? defaultMaxParticles
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > maxCandidates)
    throw RangeError('Invalid particle pool limit')
  const root = new T.Group()
  root.name = 'VFX | emitters'
  const { byProgram, profiles, rowsByKey, width } = planBindings(assets, programs, options, skip)
  const groups = new Map<string, Group>()
  const instanceLimit = Math.min(maxCandidates, limit * width)
  const table = curveTable(profiles)
  const resident = createResident(options, table)
  const context = surfaceContext()
  let disposed = false,
    started = false
  const motion = createMotionCache(limit)
  const { start, cursor } = motion
  const queue = new ParticleJobs()
  const { masked } = queue
  let step = 0,
    motionSamples = 0,
    distanceRefined = 0,
    preciseTests = 0,
    coarseVisible = 0,
    coarseCulled = 0
  let simulationSamples = 0
  let inFrame = false
  // Pool-backed draws own their own visibility. A cost-selected ordinary
  // draw can instead contain several independent play handles. Keep only
  // contiguous output ranges from the last presentation, not particle rows.
  type Slice = { group: Group; first: number; end: number }
  const ranges = options.pool?.concurrency ? new Map<string, Slice[]>() : undefined
  function stop(owner: string) {
    const list = ranges?.get(owner)
    if (!list || disposed) return
    ranges!.delete(owner)
    for (const { group, first, end } of list) group.batch.hide(first, end)
  }

  let pending = new Float32Array(0)
  let matrices = new Float32Array(0)
  let seeds = new Uint32Array(pending.buffer)
  const attributes = new Map<number, ParticleValues>()
  let camera: T.Camera | undefined
  let view: Float32Array | undefined
  let quality: QualityFrame | undefined
  let active = 0,
    used = 0,
    peak = 0,
    peakBytes = 0

  function dispose() {
    if (disposed) return
    disposed = true
    quality = undefined
    camera = undefined
    view = undefined
    attributes.clear()
    queue.dispose()
    motion.dispose()
    ranges?.clear()
    pending = new Float32Array(0)
    matrices = new Float32Array(0)
    seeds = new Uint32Array(pending.buffer)
    // Detach the registry before any user listener can re-enter disposal.
    const owners: ({ dispose(): void } | undefined)[] = []
    for (const g of groups.values()) owners.push(g.batch, g.sorting)
    groups.clear()
    byProgram.clear()
    releaseDrawResources([resident, () => root.removeFromParent(), ...owners, context, table])
  }
  try {
    const initialCapacity = Math.max(1, Math.min(64, Math.floor(limit / Math.max(1, profiles.length))))
    for (const layers of byProgram.values())
      for (const binding of layers.values())
        for (const b of binding.outputs) {
          const e = binding.layer.settings,
            o = b.output
          if (o.shape.kind === 'trail') {
            if (!trails) throw Error('Trail output requires a trail pass')
            b.radius = bound(o.shape.width) * 0.5
            continue
          }
          const key = b.key
          let g = groups.get(key)
          if (!g) {
            const batch = output(
              assets,
              o === e.output ? e : { ...e, output: o },
              initialCapacity,
              table,
              context,
              options,
              rowsByKey.get(key)!,
            )
            g = { batch, count: 0, requested: 0, dirty: false }
            groups.set(key, g)
            if (o.sort) {
              g.sorting = createBatchSort(batch, o.sort, b.uintSort, options.renderer)
              g.sorting.resize()
            }
            root.add(batch.mesh)
          }
          b.group = g
          b.radius = radiusOf(g.batch.mesh.geometry)
        }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }

  function reserve(count: number) {
    if (count * stride <= pending.length) return
    pending = new Float32Array(stride * Math.max(64, 2 ** Math.ceil(Math.log2(count))))
    seeds = new Uint32Array(pending.buffer)
  }

  function prewarm(copies = 1) {
    if (disposed || started) throw Error('Prewarm particles before the first frame')
    if (!Number.isSafeInteger(copies) || copies < 1) throw RangeError('Invalid particle prewarm count')
    return prewarmBatches(byProgram, groups, instanceLimit, resident, reserve, copies)
  }

  const v = new T.Vector3(),
    u = new T.Vector3(),
    q = new T.Quaternion()
  const basis = new T.Matrix3(),
    turn = new T.Matrix3(),
    unturn = new T.Matrix3(),
    localQ = new T.Quaternion()
  const center = new T.Vector3(),
    launchVelocity = new T.Vector3()
  const localTransform = createTransform()

  // Intersecting clusters are sampled in prepare. Accepted clusters wait until render,
  // when the allocator has chosen the exact visible ordinals that need motion.
  function sample(job: Job, piece: Piece, i: number, at: number, budget?: QualityFrame, refine = false) {
    const { play, bind, entry } = job
    const { layer, sampler } = bind
    const { sample: s, pose: transform } = piece
    const { origin, rotation: r, scale, axes } = transform
    const current = layer.simulation ? play.frame.simulation?.particle(s, i) : undefined
    if (layer.simulation && !current) {
      if (piece.anchor && layer.simulation.contact?.response === 'kill') {
        const death = piece.kills?.get(i) ?? play.frame.time
        for (const part of job.outputs) if (!part.group) trails!.retire(play, s, part.name, i, death)
      }
      return
    }
    const age = current?.age ?? play.frame.time - s.start
    const ordinal = Math.imul(s.index, s.count) + i
    const cell = start(layer, piece.seed, ordinal, current?.seed),
      init = cell.value
    const life = current?.life ?? init.life
    if (age >= life - 1e-10) return
    const affine = current?.frame || transform.affine
    let spin: number,
      phase: number | undefined,
      period = life,
      stretch = transform.extent
    if (current) {
      if (!job.historyOnly) simulationSamples++
      v.fromArray(current.position)
      u.fromArray(current.velocity)
      q.fromArray(current.rotation)
      if (affine) {
        let orientation = r
        if (current.frame) {
          orientation = simulationBasis(basis, current.frame)
          stretch = maxStretch(basis)
        } else basis.copy(transform.affine!.basis)
        localQ.copy(orientation).invert().multiply(q)
        basis.multiply(rotationBasis(turn, localQ))
        if (job.rotateVelocity) {
          // Separate the authored launch from subsequent world-space forces.
          // Only the component expressible in the local frame can be rotated.
          if (current.localVelocity)
            launchVelocity.fromArray(current.localVelocity).applyQuaternion(localQ.invert())
          else launchVelocity.setScalar(0)
          center.copy(launchVelocity).applyMatrix3(basis)
          center.subVectors(u, center).applyMatrix3(inverseBasis(unturn, basis))
          launchVelocity.add(center)
        }
      }
      spin = current.spin
      const sweep = layer.settings.motion.sweep
      if (sweep) {
        const t = sampleSweepTime(sweep, init.seed, life, age)
        phase = t.phase
        period = t.period
      }
    } else {
      const checkpoint =
        bind.complex && step ? cursor(cell, play.id, s.start, age, ordinal, job.historyOnly) : undefined
      const m = sampler.sample(init.seed, age, life, init.size[0], s.start, step, checkpoint, ordinal)
      if (!job.historyOnly) motionSamples++
      v.set(m.p[0], m.p[1], -m.p[2])
      u.set(m.v[0], m.v[1], -m.v[2])
      q.set(-m.q[0], -m.q[1], m.q[2], m.q[3])
      if (transform.affine) {
        const a = transform.affine.basis
        if (job.rotateVelocity) launchVelocity.copy(u).applyQuaternion(localQ.copy(q).invert())
        v.applyMatrix3(a)
        u.applyMatrix3(a)
        basis.multiplyMatrices(a, rotationBasis(turn, q))
      } else {
        v.multiply(axes).multiplyScalar(scale).applyQuaternion(r)
        u.multiply(axes).multiplyScalar(scale).applyQuaternion(r)
      }
      q.premultiply(r)
      if (s.history) {
        const anchor = sampleHistory(s.history, (m.phase ?? age / life) * (m.period ?? life))
        v.x += anchor[0]
        v.y += anchor[1]
        v.z += anchor[2]
      } else v.add(origin)
      spin = m.spin
      phase = m.phase
      period = m.period ?? life
    }
    const values = job.data?.particle(s, i, v.toArray())
    if (values) {
      v.x += values.offset[0]
      v.y += values.offset[1]
      v.z += values.offset[2]
    }
    const multiplier = values?.size ?? 1,
      size = affine ? multiplier : scale * multiplier,
      age01 = phase ?? age / life
    const sx = init.size[0] * size * (affine ? 1 : Math.abs(axes.x)) * (current?.stretchX ?? 1)
    const sy = init.size[1] * size * (affine ? 1 : Math.abs(axes.y)),
      sz = init.size[2] * size * (affine ? 1 : Math.abs(axes.z))
    if (budget) {
      // The broad phase encloses all parts. At an edge, test their actual
      // centres and record at most one rejection, even with several views.
      const extent = Math.max(sx, sy, sz) * (affine ? stretch : 1)
      const speed = u.length()
      let distance = Infinity
      for (let k = 0; k < job.outputs.length; k++) {
        const part = job.outputs[k],
          o = part.output
        const rotate = affine && o.shape.kind === 'stretched' && (o.rotation || o.hinge)
        const local = part.offsetBound || rotate ? localTransform(o, age01, values?.attributes) : undefined
        const velocity =
          rotate && local
            ? center
                .copy(launchVelocity)
                .applyQuaternion(local.rotation)
                .sub(launchVelocity)
                .applyMatrix3(basis)
                .add(u)
                .length()
            : speed
        const radius = radiusOfPart(part, extent, velocity, stretch)
        if (part.offsetBound && local) {
          center.copy(local.offset)
          if (affine) center.applyMatrix3(basis)
          else center.multiply(axes).applyQuaternion(q)
          center.multiplyScalar(size).add(v)
        } else center.copy(v)
        const { x, y, z } = center
        const d = refine
          ? budget.measure(x, y, z, radius)
          : distance === Infinity && k === job.outputs.length - 1
            ? budget.probe('particles', x, y, z, radius)
            : budget.distance(x, y, z, radius)
        distance = Math.min(distance, d)
        if (distance === 0) break
      }
      if (refine) {
        distanceRefined++
        job.distanceUpper = Math.min(job.distanceUpper, distance)
      } else {
        entry.alive++
        piece.entry.alive++
        preciseTests++
        if (distance === Infinity) {
          entry.culled++
          piece.entry.culled++
          return
        }
        job.distance = Math.min(job.distance, distance)
        used++
      }
    }
    // One immutable staging row per logical particle, regardless of output count.
    // Reuse the draw stream's atlas and config columns for shared metadata.
    const n = at * stride
    pending[n] = v.x
    pending[n + 1] = v.y
    pending[n + 2] = v.z
    pending[n + 3] = age01
    pending[n + 4] = u.x
    pending[n + 5] = u.y
    pending[n + 6] = u.z
    pending[n + 7] = Math.max(0, phase === undefined ? (age - step) / life : phase - step / period)
    // An affine row stores its orientation in the matrix. Reuse the vacant
    // quaternion columns for rotating a sibling's local velocity.
    if (affine && job.rotateVelocity) launchVelocity.toArray(pending, n + 8)
    else q.toArray(pending, n + 8)
    pending[n + 12] = sx
    pending[n + 13] = sy
    pending[n + 14] = sz
    // Negative ordinal codes mark rows with a full 3x3 particle frame.
    // Ordinary TRS launches pay no matrix allocation or extra upload.
    pending[n + 15] = affine ? -1 - i : i
    if (affine) {
      if ((at + 1) * 9 > matrices.length) {
        const grown = new Float32Array(Math.max(64, 2 ** Math.ceil(Math.log2(at + 1))) * 9)
        grown.set(matrices)
        matrices = grown
      }
      basis.toArray(matrices, at * 9)
    }
    const gain = s.gain * (values?.gain ?? 1)
    for (let k = 0; k < 3; k++)
      pending[n + 16 + k] = init.color[k] * (s.tint[k] * gain) * (values?.tint[k] ?? 1)
    pending[n + 19] = init.color[3]
    pending[n + 20] = Math.cos(spin)
    pending[n + 21] = -Math.sin(spin)
    pending[n + 22] = size
    seeds[n + 23] = cell.seed
    if (bind.attributes && values) attributes.set(at, values)
    return true
  }

  function classify(job: Job, budget: QualityFrame, unrestricted: boolean) {
    const { bind, pieces, play, entry } = job
    const profile = bind.layer.settings
    let outside = false,
      radius = 0
    if (bind.layer.simulation) return false
    const { origin, extent: scale } = pieces[0].pose
    // Full quality ignores the frustum. If grants depend on distance, the
    // allocator refines the contested slots before any device submission.
    const lazyFull = !unrestricted && budget.mode === 'full' && varyingLife(profile) && !job.data
    if (!unrestricted && !lazyFull) {
      if (!job.shared || job.data || budget.mode === 'full') return false
      const hull = bind.hull(Math.min(bind.layer.maxLife, job.maxAge), step)
      if (!hull) return false
      let historyExtent = 0
      for (const piece of pieces) historyExtent = Math.max(historyExtent, piece.sample.history?.extent ?? 0)
      radius =
        historyExtent +
        hull.radius * scale +
        radiusOfParts(job.outputs, bind.maxSize * scale, hull.speed * scale, scale)
      const state = budget.classify(origin.x, origin.y, origin.z, radius)
      if (state === 'intersect') return false
      outside = state === 'outside'
    }
    // The device maps each compacted slot to its original launch ordinal.
    // Host-only paths still stage the original ordinal in the pending row.
    const life = profile.lifetime,
      minimum = typeof life === 'number' ? life : life[0]
    const indexed = varyingLife(profile) && !job.data && !job.outputs.some(p => p.hasHostBinding)
    for (const piece of pieces) {
      const s = piece.sample,
        age = play.frame.time - s.start
      let alive = 0
      if (indexed && (!outside || age >= minimum - 1e-10))
        piece.survivors = resident.survivors(play, bind.layer, s, piece.seed)
      if (piece.survivors) alive = piece.survivors.alive
      else if (age < minimum - 1e-10) alive = s.count
      else if (age < bind.layer.maxLife - 1e-10) {
        const base = Math.imul(s.index, s.count)
        for (let i = 0; i < s.count; i++) {
          if (age >= start(bind.layer, piece.seed, base + i).value.life - 1e-10) continue
          if (!outside && s.count > 1) pending[(used + alive) * stride] = i
          alive++
        }
      }
      entry.alive += alive
      piece.entry.alive = alive
      if (outside) piece.entry.culled = alive
      else used += alive
      piece.end = used
    }
    if (outside) {
      entry.culled = entry.alive
      coarseCulled += entry.alive
      if (entry.alive) budget.probe('particles', origin.x, origin.y, origin.z, radius, entry.alive)
    } else {
      coarseVisible += entry.alive
      job.distance = unrestricted || lazyFull ? 0 : budget.lowerDistance
      job.distanceUpper = lazyFull ? Number.MAX_VALUE : unrestricted ? 0 : budget.upperDistance
    }
    return true
  }

  function indexOf(piece: Piece, at: number) {
    const n = piece.entry.alive
    if (piece.survivors) return piece.survivors.index.ordinal(at - piece.end + n, n)
    return n === piece.sample.count ? at - piece.end + n : pending[at * stride]
  }

  // A detail cluster straddling a distance threshold often needs only one
  // sample to prove its band. For a disputed final slot the allocator asks for
  // an exact minimum. Retain the prepared prefix so neither pass samples twice.
  function refineDistance(job: Job, budget: QualityFrame, bandOnly = false) {
    for (const piece of job.pieces) {
      while (job.staged < piece.end) {
        const at = job.staged++
        sample(job, piece, indexOf(piece, at), at, budget, true)
        if (bandOnly && budget.sameDetailBand(job.distance, job.distanceUpper)) return job.distance
      }
    }
    job.deferred = false
    job.distance = job.distanceUpper
    return job.distance
  }

  // An indivisible adaptive grant between plays follows the nearest active
  // world emitter anchor. Orbiting particles can change their thinning band
  // without trading that final slot back and forth between equal-priority plays.
  function rankDistance(job: Job, budget: QualityFrame) {
    let nearest = Infinity
    for (const piece of job.pieces) {
      if (piece.entry.alive === piece.entry.culled) continue
      const p = piece.pose.origin
      nearest = Math.min(nearest, budget.anchorDistance(p.x, p.y, p.z))
      if (job.shared) break
    }
    return nearest
  }

  function prepare(plays: readonly RenderPlay[], frame: DrawFrame, budget: QualityFrame) {
    if (disposed) throw Error('Particle pass has been disposed')
    started = true
    inFrame = true
    camera = frame.views?.[0]
    view = frame.sortCamera === undefined ? undefined : sortView(frame.sortCamera)
    resident.begin(frame)
    attributes.clear()
    simulationSamples = 0
    motionSamples = distanceRefined = preciseTests = coarseVisible = coarseCulled = 0
    step = frame.step
    motion.begin(step)
    quality = undefined
    active = plays.length
    used = 0
    const candidates = queue.collect(plays, frame, byProgram, skip, trails)
    reserve(candidates)
    const frameLimit = budget.limit('particles')
    const unrestricted =
      !frame.views?.length || (budget.mode === 'full' && (!frameLimit || candidates <= frameLimit))
    // Full quality does not frustum-cull. A single population has no
    // competing distance rank, even when a soft budget thins that population.
    const single =
      !unrestricted && budget.mode === 'full' && queue.visible.filter(j => j.pieces.length).length === 1
    for (const job of queue.visible) {
      if (!job.pieces.length) continue
      job.start = job.staged = used
      const e = job.bind.layer.settings
      const primary =
        job.outputs.some(p => p.output.shape.kind === 'mesh') || job.pieces[0].sample.count === 1
      const importance = e.importance ?? (primary ? 'primary' : 'detail')
      job.deferred = classify(job, budget, unrestricted || (single && varyingLife(e)))
      if (!job.deferred) {
        for (const piece of job.pieces) {
          for (let i = 0; i < piece.sample.count; i++) sample(job, piece, i, used, budget)
          piece.end = used
        }
      }
      job.count = used - job.start
      if (!job.count) continue
      if (
        job.deferred &&
        importance === 'detail' &&
        !budget.sameDetailBand(job.distance, job.distanceUpper)
      ) {
        refineDistance(job, budget, true)
      }
      const lazy = job.distanceUpper > job.distance
      const request = {
        kind: 'particles' as const,
        id: job.id,
        count: job.count,
        group: job.play.qualityGroup ?? job.play.id,
        priority: job.play.priority,
        importance,
        distance: job.distance,
        rankDistance: budget.mode === 'adaptive' ? rankDistance(job, budget) : undefined,
        distanceUpper: lazy ? job.distanceUpper : undefined,
        refineDistance: lazy ? () => refineDistance(job, budget) : undefined,
      }
      budget.request(layerRequest(budget, job.play.id, job.entry.layer, request))
    }
    quality = budget
  }

  function allocate(budget: QualityFrame) {
    let drawn = 0,
      instances = 0
    for (const g of groups.values()) g.requested = 0
    for (const job of queue.visible) {
      job.grant = job.count ? budget.grant(job.id) : 0
      drawn += job.grant
      if (job.grant > job.count || drawn > limit)
        throw RangeError('Particle grant exceeds available capacity')
      for (const part of job.outputs)
        if (part.group) {
          part.group.requested += job.grant
          instances += job.grant
        }
    }
    if (instances > instanceLimit) throw RangeError('Particle output instance limit exceeded')
    // Grow geometrically in the common case. When peak activity moves between materials,
    // reclaim idle buffers instead of retaining a full pool per historical high-water mark.
    function nextCapacity(g: Group) {
      return g.requested > g.batch.capacity
        ? Math.min(instanceLimit, 2 ** Math.ceil(Math.log2(g.requested)))
        : g.batch.capacity
    }
    let capacity = 0
    for (const g of groups.values()) capacity += nextCapacity(g)
    const trim = capacity > Math.min(maxCandidates, 2 * instanceLimit) + groups.size
    for (const g of groups.values()) {
      const batch = g.batch
      if (g.requested && g.sorting && g.sorting.sort.by !== 'attribute') view ??= sortView(camera)
      const target = trim ? Math.max(1, g.requested) : nextCapacity(g)
      g.dirty = g.count !== g.requested || target !== batch.capacity
      g.count = 0
      batch.resize(target)
      g.sorting?.resize()
    }
    camera = undefined
    return drawn
  }

  const row = new Float32Array(stride),
    inverse = new T.Quaternion()
  const trailColor: RGBA = [1, 1, 1, 1]
  function write(g: Group) {
    const data = g.batch.data
    const target = g.count++ * stride
    for (let k = 0; k < stride; k++) {
      const value = row[k]
      if (value !== data[target + k]) {
        g.dirty = true
        data[target + k] = value
      }
    }
  }

  // Never edit the staging row. Sibling outputs can share a material batch,
  // read different bindings and carry independent roll, atlas and curve rows.
  function emit(job: Job, piece: Piece, part: Part, at: number, historyBase = 0) {
    const n = at * stride,
      o = part.output,
      t = pending[n + 3],
      shape = o.shape
    const ordinal = pending[n + 15],
      affine = ordinal < 0
    const values = job.bind.attributes ? attributes.get(at) : undefined
    const local = part.local ? localTransform(o, t, values?.attributes) : undefined
    for (let k = 0; k < 20; k++) row[k] = pending[n + k]
    if (affine) basis.fromArray(matrices, 9 * at)
    if (local) {
      if (affine)
        v.copy(local.offset)
          .multiplyScalar(pending[n + 22])
          .applyMatrix3(basis)
      else {
        q.fromArray(pending, n + 8)
        v.copy(local.offset)
          .multiply(piece.pose.axes)
          .multiplyScalar(pending[n + 22])
          .applyQuaternion(q)
        if (shape.kind === 'mesh') q.multiply(local.rotation).toArray(row, 8)
        else if (shape.kind === 'stretched' && (o.rotation || o.hinge)) {
          inverse.copy(q).invert()
          u.fromArray(pending, n + 4)
            .applyQuaternion(inverse)
            .applyQuaternion(local.rotation)
            .applyQuaternion(q)
          u.toArray(row, 4)
        }
      }
      row[0] += v.x
      row[1] += v.y
      row[2] += v.z
      row[12] *= local.scale.x
      row[13] *= local.scale.y
      row[14] *= local.scale.z
      row[16] *= local.tint.x * local.gain
      row[17] *= local.tint.y * local.gain
      row[18] *= local.tint.z * local.gain
    }
    if (affine) {
      if (shape.kind === 'stretched' && local && (o.rotation || o.hinge)) {
        u.fromArray(pending, n + 8)
        v.copy(u).applyQuaternion(local.rotation).sub(u).applyMatrix3(basis)
        row[4] += v.x
        row[5] += v.y
        row[6] += v.z
      }
      if (local && (o.rotation || o.hinge)) basis.multiply(rotationBasis(turn, local.rotation))
      if (shape.kind === 'mesh') encodeMesh(row, scaleBasis(basis, row[12], row[13], row[14]))
      else {
        row[12] *= columnLength(basis, 0)
        row[13] *= columnLength(basis, 3)
        row[14] *= columnLength(basis, 6)
      }
    }
    if (shape.kind === 'trail') {
      const i = affine ? -1 - ordinal : ordinal,
        s = piece.sample
      const init = start(job.bind.layer, piece.seed, Math.imul(s.index, s.count) + i, seeds[n + 23]).value
      const curve = Array.isArray(o.size) ? o.size : o.size?.x
      const width = curve ? Math.max(0, evaluate(curve, t)) : 1
      if (shape.inheritParticleColor) {
        for (let k = 0; k < 4; k++) trailColor[k] = row[16 + k]
      } else {
        const gain = local?.gain ?? 1
        trailColor[0] = (local?.tint.x ?? 1) * gain
        trailColor[1] = (local?.tint.y ?? 1) * gain
        trailColor[2] = (local?.tint.z ?? 1) * gain
        trailColor[3] = 1
      }
      if (o.opacity) trailColor[3] *= Math.max(0, Math.min(1, evaluate(o.opacity, t)))
      trails!.particle(
        job.play,
        s,
        i,
        part.name,
        o,
        init.life,
        v.fromArray(row),
        row[12] * width,
        trailColor,
        piece.anchor!,
        piece.order + part.order,
        t,
        !job.historyOnly,
      )
      return
    }
    if (shape.kind !== 'mesh') {
      const c = pending[n + 20],
        s = pending[n + 21],
        roll = local?.roll ?? 0
      row[8] = roll ? c * Math.cos(roll) - s * Math.sin(roll) : c
      row[9] = roll ? s * Math.cos(roll) + c * Math.sin(roll) : s
      row[10] = 0
      row[11] = 1
    }
    const col = o.atlas?.columns ?? 1,
      rows = o.atlas?.rows ?? 1
    row[15] =
      o.atlas?.frame === 'random'
        ? Math.floor((mix(seeds[n + 23], 5) / 4294967296) * col * rows)
        : (o.atlas?.frame ?? 0)
    row[20] = part.row
    row[21] = col
    row[22] = rows
    const group = part.group!,
      frame = job.play.frame
    row[23] = frame.time
    if (historyBase) group.batch.motion!.ids[group.count] = historyBase + (affine ? -1 - ordinal : ordinal)
    group.sorting?.write(group.count, values?.attributes)
    if (part.hasHostBinding)
      group.batch.sidecar!.write(group.count, part.material, frame.parameters, values?.materials?.[part.name])
    write(group)
  }

  // A sibling pass can also reject the frame after this pass has committed.
  // Invalidate both application-side cursors and pending device writes so a
  // retry at the same clock can rebuild all CPU- and GPU-owned intervals.
  function abort() {
    if (disposed || !inFrame) return
    inFrame = false
    quality = undefined
    camera = undefined
    view = undefined
    queue.abort()
    ranges?.clear()
    attributes.clear()
    motion.releaseCursors(queue.times)
    resident.abort()
    for (const g of groups.values()) {
      g.count = g.requested = 0
      g.dirty = true
      g.batch.abort()
    }
  }
  function render() {
    if (!quality || disposed) throw Error('Particles must be prepared before rendering')
    const budget = quality
    quality = undefined
    try {
      const result = submit(budget)
      queue.commit()
      return result
    } catch (error) {
      try {
        abort()
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], 'Particle frame aborted')
      }
      throw error
    }
  }

  function dispatch(job: Job, piece: Piece, budget: QualityFrame, hasTrail: boolean, first: number) {
    const drawn = piece.entry.drawn
    if (!drawn || !options.renderer?.initialized) return false
    const { layer } = job.bind
    const adaptive = budget.mode === 'adaptive'
    // A camera-facing quad can use the complete launch matrix on the
    // device. Mesh axes, displaced pivots and hinged poses use the encoder.
    const affine = piece.pose.affine
    let reason =
      affine &&
      job.outputs.some(
        ({ output: o }) =>
          o.shape.kind === 'mesh' ||
          o.shape.kind === 'trail' ||
          !!(o.rotation || o.hinge || o.pivot || o.offset),
      )
        ? affine.reason
        : undefined
    if (!reason) {
      if (layer.simulation) reason = 'Host particle simulation'
      else if (job.data || job.outputs.some(p => p.output.sort?.by === 'attribute'))
        reason = 'Host particle data'
      else if (job.outputs.some(p => p.hasHostBinding)) reason = 'Host material binding'
      else if (hasTrail) reason = 'Trail heads require sampled history'
      else if (!piece.survivors && (job.grant !== job.count || drawn !== piece.sample.count)) {
        reason = adaptive
          ? 'Adaptive quality requires a partial burst'
          : 'Particle budget or lifetime requires a partial burst'
      } else if (!job.deferred || job.staged > piece.end - piece.entry.alive) {
        reason = adaptive
          ? 'Adaptive quality requires per-particle motion'
          : 'View selection requires per-particle motion'
      }
    }
    if (reason) return resident.fallback(reason, drawn)
    const selection = piece.survivors && {
      ...piece.survivors,
      first,
      drawn,
      total: job.count,
      grant: job.grant,
      base: piece.end - piece.entry.alive - job.start,
    }
    const targets = residentTargets(job.outputs, drawn, job.bind.outputs[0].row)
    return resident.submit(job.play, layer, piece.sample, piece.seed, piece.pose, targets, selection)
  }

  // Delay admission, pruning and appending history samples until all instance
  // buffers and compute passes accepted the frame. Reuse the staged parent
  // rows, without copying a separate set of data for every trail head.
  function updateTrails(heads: number) {
    if (!trails) return
    trails.prune()
    if (heads)
      for (const job of queue.visible) {
        const { grant, count } = job
        if (!grant || job.outputs.every(part => part.group)) continue
        let first = 0
        for (const piece of job.pieces) {
          const end = first + piece.entry.drawn
          for (const part of job.outputs)
            if (!part.group) {
              for (let k = first; k < end; k++) {
                const at = job.start + (grant === count ? k : Math.floor(((k + 0.5) * count) / grant))
                emit(job, piece, part, at)
              }
            }
          first = end
        }
      }
    // Masked histories use the first staging row after all visible outputs
    // have consumed it. They never enter culling, ranking or quality grants.
    if (masked.length) reserve(1)
    for (const job of masked)
      for (const piece of job.pieces)
        for (const part of job.outputs) {
          for (const i of trails.hiddenIndices(job.play, piece.sample, part.name)) {
            attributes.delete(0)
            if (sample(job, piece, i, 0)) emit(job, piece, part, 0)
          }
        }
    masked.length = 0
  }

  function submit(budget: QualityFrame) {
    ranges?.clear()
    const visible = allocate(budget)
    const entries: Entry[] = [],
      batches: BatchEntry[] = []
    let alive = 0,
      culled = 0,
      trailHeads = 0
    for (const job of queue.visible) {
      const { entry, bind, grant, count, outputs } = job
      if (ranges && grant) {
        const owner = job.play.qualityGroup ?? job.play.id
        let list = ranges.get(owner)
        if (!list) ranges.set(owner, (list = []))
        // Unsorted groups append a whole job contiguously. Several outputs
        // can target the same group, including in the same burst.
        for (const { group } of outputs)
          if (group && !group.sorting) {
            const last = list.find(s => s.group === group && s.first <= group.count && s.end >= group.count)
            if (last) last.end += grant
            else list.push({ group, first: group.count, end: group.count + grant })
          }
      }
      const full = count === grant
      const hasTrail = outputs.some(p => !p.group)
      let rank = 0
      // Spread a partial grant across all visible bursts in source order. Full grants
      // keep every ordinal and preserve the authored order of transparent submissions.
      for (const piece of job.pieces) {
        const b = piece.entry
        b.first = outputs[0].group?.count ?? trailHeads
        const first = rank
        rank = grantedPrefix(piece.end - job.start, count, grant)
        b.drawn = rank - first
        const gpu = dispatch(job, piece, budget, hasTrail, first)
        if (budget.trace && b.drawn) b.motion = gpu ? 'compute' : 'cpu'
        if (bind.outputs.length > 1) b.outputs = []
        for (const part of outputs) {
          const g = part.group
          b.outputs?.push({
            name: part.name,
            material: part.output.material,
            kind: part.output.shape.kind,
            first: g?.count ?? trailHeads,
            drawn: b.drawn,
          })
          const history = g?.batch.motion,
            s = piece.sample
          const base =
            history && b.drawn
              ? history.shot(job.play.id, s.layer, s.id, s.start, piece.seed, part.order, job.play.frame.time)
              : 0
          if (gpu) {
            if (history)
              for (let k = first; k < rank; k++) {
                const at = job.start + (full ? k : Math.floor(((k + 0.5) * count) / grant))
                history.ids[g!.count + k - first] = base + indexOf(piece, at)
              }
            g!.count += b.drawn
            continue
          }
          if (!g) {
            trailHeads += b.drawn
            if (part !== outputs[0] || !job.deferred) continue
          }
          for (let k = first; k < rank; k++) {
            const at = job.start + (full ? k : Math.floor(((k + 0.5) * count) / grant))
            if (part === outputs[0] && job.deferred && at >= job.staged)
              sample(job, piece, indexOf(piece, at), at)
            if (g) emit(job, piece, part, at, base)
          }
        }
        batches.push(b)
      }
      entry.drawn = rank
      alive += entry.alive
      culled += entry.culled
      entries.push(entry)
    }
    const gpu = resident.finish()
    const sorting = sortingCounters()
    let submitted = 0,
      calls = 0,
      triangles = 0,
      capacity = 0,
      uploadedBytes = 0
    const materialBindings = {
      groups: 0,
      instances: 0,
      hostInstances: 0,
      bytes: 0,
      uploadedBytes: 0,
      poolBytes: 0,
      tableBytes: 0,
    }
    for (const g of groups.values()) {
      const { batch, count, dirty } = g
      if (g.sorting) g.sorting.commit(count, dirty, view, sorting)
      else batch.commit(count, dirty)
      capacity += batch.capacity
      if (count) materialBindings.groups++
      materialBindings.instances += count
      materialBindings.tableBytes += batch.bindingBytes
      const sidecar = batch.sidecar
      if (sidecar) {
        materialBindings.hostInstances += count
        materialBindings.bytes += count * sidecar.components * 4
        materialBindings.uploadedBytes += sidecar.uploadedBytes
        materialBindings.poolBytes += sidecar.data.byteLength
      }
      if (!count) continue
      calls++
      triangles += (batch.mesh.geometry.getIndex()!.count / 3) * count
      submitted += count
      uploadedBytes += batch.uploadedBytes
    }
    updateTrails(trailHeads)
    attributes.clear()
    motion.releaseCursors(queue.times)
    const bytes = submitted * bytesPerParticle
    peak = Math.max(peak, visible)
    peakBytes = Math.max(peakBytes, bytes)
    return {
      instances: active,
      submitted,
      visible,
      alive,
      culled,
      budgeted: used - visible,
      trailHeads,
      gpu,
      sorting,
      simulationSamples,
      materialBindings,
      calls,
      triangles,
      bytes,
      uploadedBytes,
      capacity,
      poolBytes: capacity * bytesPerParticle,
      coarseVisible,
      coarseCulled,
      preciseTests,
      distanceRefined,
      motionSamples,
      motionSkipped: alive - motionSamples,
      motionCursors: motion.size,
      motionReused: motion.reused,
      stagingBytes: pending.byteLength + matrices.byteLength,
      peak,
      peakBytes,
      entries,
      batches,
    }
  }

  return { root, prewarm, prepare, render, abort, stop, dispose, groups, table, limits: { particles: limit } }
}
export type ParticlePass = ReturnType<typeof createParticles>
export type ParticleStats = ReturnType<ParticlePass['render']>

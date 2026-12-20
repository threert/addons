import * as T from 'three/webgpu'
import { maxCandidates } from '../../execution/limits.ts'
import { autoId } from '../../compiler.ts'
import { seedOf, type Output, type RGBA } from '../../model.ts'
import type { BurstSample, DataFrame, EffectProgram, EmitterProfile, Vec3 } from '../../types.ts'
import type { DrawFrame, RenderPlay } from '../contracts.ts'
import type { Survivors } from '../resident/lifetime.ts'
import { affinePose, type Affine } from '../multi/pose.ts'
import type { Binding, Part, ProgramBindings } from './bindings.ts'

/** Vector arguments are borrowed for the duration of a call. */
export type TrailAnchor = (
  play: RenderPlay,
  burst: BurstSample,
  name: string,
  pose: Pose,
  order: number,
  visible: boolean,
) => void
export type TrailParticle = (
  play: RenderPlay,
  burst: BurstSample,
  index: number,
  name: string,
  output: Output,
  life: number,
  position: T.Vector3,
  diameter: number,
  color: Readonly<RGBA>,
  pose: Pose,
  order: number,
  phase: number,
  visible: boolean,
) => void
export interface TrailHooks {
  anchor: TrailAnchor
  particle: TrailParticle
  hiddenIndices: (play: RenderPlay, burst: BurstSample, name: string) => Iterable<number>
  retire: (play: RenderPlay, burst: BurstSample, name: string, index: number, time: number) => void
  prune: () => void
}

export interface Pose {
  origin: T.Vector3
  rotation: T.Quaternion
  scale: number
  axes: T.Vector3
  extent: number
  affine?: Affine
}
interface Frozen extends Pose {
  start: number
  time: number
  profile: EmitterProfile
}
export interface Entry {
  slot: number
  asset: string
  layer: string
  alive: number
  drawn: number
  culled: number
}
export interface BatchEntry {
  /** first denotes the admitted range before an optional draw permutation. */
  id: string
  play: string
  layer: string
  event: string
  alive: number
  drawn: number
  culled: number
  first: number
  motion?: 'cpu' | 'compute'
  outputs?: { name: string; material: string; kind: Output['shape']['kind']; first: number; drawn: number }[]
}
export interface Piece {
  sample: BurstSample
  survivors?: Survivors
  order: number
  entry: BatchEntry
  end: number
  seed: number
  pose: Pose
  anchor?: Pose
  kills?: Map<number, number>
}
export interface Job {
  id: string
  historyOnly?: boolean
  play: RenderPlay
  data?: DataFrame
  bind: Binding
  outputs: Part[]
  rotateVelocity: boolean
  entry: Entry
  pieces: Piece[]
  shared: boolean
  deferred: boolean
  start: number
  staged: number
  count: number
  grant: number
  distance: number
  distanceUpper: number
  maxAge: number
}
const forward = new T.Vector3(0, 0, -1)
function pose(play: RenderPlay, s: BurstSample): Pose {
  const rotation = new T.Quaternion()
  const path = play.frame.simulation?.anchor(s)
  const world = path ?? s.transform
  const axes = world ? new T.Vector3(...world.scale) : new T.Vector3(1, 1, 1)
  const scale = path ? 1 : (play.scale ?? 1)
  if (world) rotation.fromArray(world.rotation)
  else if (s.direction) rotation.setFromUnitVectors(forward, new T.Vector3(...s.direction).normalize())
  const playback = !path && play.quaternion ? new T.Quaternion(...play.quaternion).normalize() : undefined
  if (playback) rotation.premultiply(playback)
  const affine = world && affinePose(world, rotation, scale, playback)
  const extent = affine?.extent ?? scale * Math.max(Math.abs(axes.x), Math.abs(axes.y), Math.abs(axes.z))
  return { origin: new T.Vector3(...(path?.position ?? s.position)), rotation, scale, axes, extent, affine }
}

/** Gather plays in submission order. Only a successful frame can publish new world anchors. */
export class ParticleJobs {
  visible: Job[] = []
  readonly masked: Job[] = []
  readonly times = new Map<string, number>()
  private anchors = new Map<string, Map<string, Frozen>>()
  private preparedAnchors: Map<string, Map<string, Frozen>> | undefined

  collect(
    plays: readonly RenderPlay[],
    frame: DrawFrame,
    byProgram: ProgramBindings,
    skip?: (program: EffectProgram, key: string) => boolean,
    trails?: TrailHooks,
  ) {
    this.visible = []
    this.masked.length = 0
    this.times.clear()
    const { visible: jobs, masked, times, anchors } = this
    const nextAnchors = new Map<string, Map<string, Frozen>>()
    let candidates = 0,
      frozenCount = 0,
      order = 0
    for (const [i, play] of plays.entries()) {
      const layers = byProgram.get(play.program)
      if (!layers) throw Error('Unregistered emitter program ' + play.program.definition.id)
      const id = play.id,
        asset = play.program.definition.id,
        slot = play.slot ?? i
      const byLayer = new Map<string, Job>()
      for (const [layer, bind] of layers) {
        const outputs =
          frame.visible?.(id, layer) === false
            ? []
            : bind.outputs.filter(
                p => p.output.visible !== false && frame.outputVisible?.(id, layer, p.name) !== false,
              )
        const hidden =
          outputs.length === bind.outputs.length
            ? []
            : bind.outputs.filter(p => !p.group && p.output.visible !== false && !outputs.includes(p))
        if (!outputs.length && !hidden.length) continue
        const entry = { slot, asset, layer, alive: 0, drawn: 0, culled: 0 }
        // Sibling data layouts do not deform this emitter. Custom frames
        // without a compiled layout conservatively keep exact probes.
        const data = !play.program.data || play.program.data.emitters[layer] ? play.frame.data : undefined
        const rotateVelocity = outputs.some(
          p => p.output.shape.kind === 'stretched' && (p.output.rotation || p.output.hinge),
        )
        const job: Job = {
          shared: true,
          deferred: false,
          id: 'particles/' + id.length + ':' + id + '/' + layer,
          play,
          data,
          bind,
          outputs,
          rotateVelocity,
          entry,
          pieces: [],
          start: 0,
          staged: 0,
          count: 0,
          grant: 0,
          distance: Infinity,
          distanceUpper: 0,
          maxAge: 0,
        }
        byLayer.set(layer, job)
        if (hidden.length) masked.push({ ...job, historyOnly: true, outputs: hidden, rotateVelocity: false })
      }
      let samePosition: Vec3 | undefined, sharedPose: Pose | undefined
      times.set(id, play.frame.time)
      const prior = anchors.get(id)
      const frozen = new Map<string, Frozen>()
      let kills: Map<string, Map<number, number>> | undefined
      if (play.frame.simulation?.stats.killed) {
        kills = new Map()
        for (const event of play.frame.simulation.events)
          if (event.kind === 'contact') {
            const id = event.burst.id
            let times = kills.get(id)
            if (!times) kills.set(id, (times = new Map()))
            times.set(event.index, event.time)
          }
      }
      for (const s of play.frame.bursts) {
        const binding = layers.get(s.layer)
        if (!binding && play.program.layers[s.layer]?.type === 'emitter' && skip?.(play.program, s.layer))
          continue
        if (!binding) throw Error('Unknown emitter ' + s.layer)
        const profile = binding.layer.settings
        const job = byLayer.get(s.layer)
        // A hidden layer can be shown again while its particles are still alive.
        // Retain the world transform from the first observed tick, even while hidden.
        let transform: Pose
        if (profile.space === 'world') {
          if (++frozenCount > maxCandidates) throw RangeError('Particle anchor limit exceeded')
          const old = prior?.get(s.id),
            time = play.frame.time
          const held =
            old && old.profile === profile && old.start === s.start && old.time <= time
              ? { ...old, time }
              : { ...pose(play, s), start: s.start, profile, time }
          frozen.set(s.id, held)
          transform = held
        } else {
          if (!job) continue
          if (s.direction || s.transform || binding.layer.simulation) transform = pose(play, s)
          else {
            if (!sharedPose || samePosition !== s.position) {
              samePosition = s.position
              sharedPose = pose(play, s)
            }
            transform = sharedPose
          }
        }
        if (!job) continue
        if (job.outputs.length) candidates += s.count
        if (
          !Number.isSafeInteger(s.count) ||
          s.count <= 0 ||
          s.count > maxCandidates ||
          candidates > maxCandidates
        ) {
          throw RangeError('Particle candidate limit exceeded')
        }
        const seed = ((play.seed ?? 0) ^ (s.eventId === autoId ? 0 : seedOf(s.eventId))) >>> 0
        let anchor: Pose | undefined
        for (const part of binding.outputs)
          if (!part.group && part.output.visible !== false) {
            anchor ??= profile.space === 'world' ? pose(play, s) : transform
            trails!.anchor(play, s, part.name, anchor, order + part.order, job.outputs.includes(part))
          }
        if (job.shared && job.pieces.length) {
          const first = job.pieces[0].pose
          if (
            first !== transform &&
            (first.extent !== transform.extent || !first.origin.equals(transform.origin))
          )
            job.shared = false
        }
        const entry = {
          id: s.id,
          play: id,
          layer: s.layer,
          event: s.eventId,
          alive: 0,
          drawn: 0,
          culled: 0,
          first: 0,
        }
        job.maxAge = Math.max(job.maxAge, play.frame.time - s.start)
        job.pieces.push({
          sample: s,
          order,
          entry,
          seed,
          pose: transform,
          anchor,
          end: 0,
          kills: kills?.get(s.id),
        })
        order += binding.outputs.length
      }
      if (frozen.size) nextAnchors.set(id, frozen)
      for (const job of byLayer.values()) if (job.outputs.length) jobs.push(job)
    }
    this.preparedAnchors = nextAnchors
    return candidates
  }

  commit() {
    this.visible = []
    this.anchors = this.preparedAnchors!
    this.preparedAnchors = undefined
  }

  abort() {
    this.preparedAnchors = undefined
    this.visible.length = this.masked.length = 0
    this.times.clear()
  }

  dispose() {
    this.abort()
    this.anchors.clear()
  }
}

import type {
  ArcSample,
  BurstSample,
  EffectFrame,
  EffectInstance,
  EffectProgram,
  LightSample,
  MeshSample,
  ParticleEvent,
  ParticlePose,
  ParticleValues,
  PathSampler,
  RibbonSample,
  SimulationStats,
  Value,
} from '../types.ts'
import { detached, fields, integer } from './json.ts'
import { explainError, type Diagnostic } from './errors.ts'

export interface SnapshotOptions {
  /** Maximum number of host particle rows across one frame and all of its children. */
  readonly samples?: number
  /** Maximum event payloads per root play frame, including children. Counts remain exact. */
  readonly eventLimit?: number
}
export interface ParticleSnapshot {
  readonly burst: string
  readonly layer: string
  readonly index: number
  readonly pose?: ParticlePose
  readonly data?: ParticleValues
  readonly error?: Diagnostic
}
export interface FrameSnapshot {
  readonly time: number
  readonly parameters?: Readonly<Record<string, Value>>
  readonly dataRevision?: number
  readonly paths?: Readonly<Record<string, ReturnType<typeof pathSummary>>>
  readonly bursts: readonly BurstSample[]
  readonly lights: readonly LightSample[]
  readonly ribbons: readonly (Omit<RibbonSample, 'path'> & {
    readonly path?: ReturnType<typeof pathSummary>
  })[]
  readonly arcs: readonly Omit<ArcSample, 'path'>[]
  readonly meshes: readonly MeshSample[]
  readonly simulation?: SimulationStats
  readonly eventCount: number
  readonly eventsTruncated: boolean
  readonly events: readonly (Omit<ParticleEvent, 'burst'> & { readonly burst: string })[]
  readonly particles: readonly ParticleSnapshot[]
  readonly parts: readonly {
    readonly id: string
    readonly key: string
    readonly eventId: string
    readonly state: 'playing' | 'draining'
    readonly frame: FrameSnapshot
  }[]
}

function pathSummary(p: PathSampler) {
  return { from: p.from, to: p.to, length: p.length, closed: p.closed, segmentDistances: p.segmentDistances }
}

/** A portable point-in-time view. Never retain the live frame's field,
 * surface or path callbacks. Only explicitly requested host rows are read.
 * Supply the program to skip analytic bursts when budgeting host samples. */
export function snapshotFrame(
  frame: EffectFrame,
  options: SnapshotOptions = {},
  program?: EffectProgram,
): FrameSnapshot {
  fields(options, '/diagnostics', ['samples', 'eventLimit'])
  const { samples = 0, eventLimit = 256 } = options
  let remaining = integer(samples, '/diagnostics/samples', 0, 65536)
  let available = integer(eventLimit, '/diagnostics/eventLimit', 0, 65536)
  function visit(f: EffectFrame, p?: EffectProgram): FrameSnapshot {
    const particles: ParticleSnapshot[] = []
    if ((f.simulation || f.data) && remaining)
      for (const b of f.bursts) {
        if (!remaining) break
        // Analytic bursts have no host rows. A large one must not consume the
        // entire budget before a following simulation or data emitter.
        if (p && !p.simulation?.layers[b.layer] && !p.data?.emitters[b.layer]) continue
        for (let i = 0; i < b.count && remaining; i++, remaining--) {
          const identity = { burst: b.id, layer: b.layer, index: i }
          try {
            const pose = f.simulation?.particle(b, i)
            const data = f.data?.particle(b, i, pose?.position)
            if (data || pose) particles.push({ ...identity, pose, data })
          } catch (error) {
            // Diagnostics must not make a hidden draw require a previously unused material input.
            particles.push({ ...identity, error: explainError(error) })
          }
        }
      }
    const source = f.simulation?.events ?? []
    const events = source.slice(0, available).map(({ burst, ...e }) => ({ ...e, burst: burst.id }))
    available -= events.length
    return {
      time: f.time,
      parameters: f.parameters,
      dataRevision: f.data?.revision,
      paths:
        f.paths && Object.fromEntries(Object.entries(f.paths).map(([name, p]) => [name, pathSummary(p)])),
      bursts: f.bursts,
      lights: f.lights,
      meshes: f.meshes,
      ribbons: f.ribbons.map(({ path, ...rest }) => ({ ...rest, path: path && pathSummary(path) })),
      arcs: f.arcs.map(({ path, ...rest }) => rest),
      particles,
      simulation: f.simulation?.stats,
      events,
      eventCount: source.length,
      eventsTruncated: events.length < source.length,
      parts: f.parts.map(({ frame, ...part }) => ({
        ...part,
        frame: visit(frame, p?.parts[part.key]?.program),
      })),
    }
  }
  return detached(visit(frame, program))
}

export function snapshotPlay(handle: EffectInstance, options: SnapshotOptions = {}) {
  return detached({
    effect: handle.program.definition.id,
    state: handle.state,
    hasWork: handle.hasWork,
    eventStats: handle.eventStats,
    subEmissions: handle.subEmissions,
    dataStats: handle.data?.stats,
    frame: snapshotFrame(handle.frame, options, handle.program),
  })
}
export type PlaySnapshot = ReturnType<typeof snapshotPlay>

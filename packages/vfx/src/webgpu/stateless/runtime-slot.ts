import type * as T from 'three/webgpu'
import { uniform } from 'three/tsl'
import { autoId, ticks } from '../../compiler.ts'
import { check } from '../../error.ts'
import { seedOf } from '../../model.ts'
import type { QualityFrame } from '../../quality/index.ts'
import { layerRequest } from '../../quality/protected.ts'
import { outputsOf } from '../../renderers/index.ts'
import { clock } from '../../stateless/clock.ts'
import type { StatelessLayer } from '../../stateless/plan.ts'
import type { BurstSample, EffectProgram } from '../../types.ts'
import type { StaticResources } from '../assets.ts'
import type { storageBackend } from '../backend.ts'
import type { DrawFrame, RendererOptions, RenderPlay } from '../contracts.ts'
import { releaseDrawResources } from '../release.ts'
import { grantedPrefix } from '../resident/lifetime.ts'
import type { SharedDraw, SharedLease } from './batch-draw.ts'
import { batchRadius } from './bounds.ts'
import { buildDraw } from './draw.ts'
import type { PlayOrder } from './play-order.ts'
import type { StatelessEntry, StatelessPassControls } from './runtime.ts'
import { createSelection } from './selection.ts'
import { createRows, writeLaunch, writeTiming } from './table.ts'

type Backend = NonNullable<ReturnType<typeof storageBackend>>
type Options = RendererOptions & { renderer: T.WebGPURenderer }
type Draw = ReturnType<typeof buildDraw>
type Rows = ReturnType<typeof createRows>
interface Batch {
  layer: StatelessLayer
  draws: Map<string, Draw>
  select?: ReturnType<typeof createSelection>
  shared?: SharedLease
  rows: Rows
  scratch: Float32Array
  samples: BurstSample[]
  sortDepth?: (samples: readonly BurstSample[]) => void
}
interface Layer {
  key: string
  capacity: number
  groups: Batch[]
  radius: ReturnType<typeof batchRadius>
  byTrack: Map<string, Batch>
}

/** Preserve the player's birth ordinal and inputs verbatim. Comparing the
 * encoded f32 words also avoids writes from fresh-but-equal parameter objects. */
function upload(batch: Batch, play: RenderPlay) {
  const { rows, layer, samples, scratch } = batch
  const { data } = rows,
    width = scratch.length,
    values = play.frame.parameters ?? {},
    offset = batch.shared?.offset ?? 0
  let first = samples.length,
    end = 0
  try {
    for (let i = 0; i < samples.length; i++) {
      const b = samples[i],
        birth = ticks(b.start),
        at = (i + offset) * width
      const seed = (play.seed ?? 0) ^ (b.eventId === autoId ? 0 : seedOf(b.eventId))
      writeLaunch(
        layer,
        scratch,
        seed,
        play.scale ?? 1,
        play.quaternion,
        b.position,
        b.direction,
        b.tint,
        b.gain,
        values,
      )
      writeTiming(scratch, 0, layer.hz, birth, birth, Math.imul(b.index, b.count))
      let changed = false
      for (let j = 0; j < width; j++) {
        if (!Number.isFinite(scratch[j]))
          check(false, '/frame/bursts', 'stateless launch exceeds device precision')
        if (scratch[j] !== data[at + j]) changed = true
      }
      if (!changed) continue
      data.set(scratch, at)
      first = Math.min(first, i)
      end = i + 1
    }
    if (end <= first) return 0
    return (batch.shared ?? rows).upload(offset + first, offset + end)
  } catch (error) {
    // A retried frame must not mistake unsubmitted bytes for GPU contents.
    if (end > first) data.fill(NaN, (offset + first) * width, (offset + end) * width)
    throw error
  }
}

function jobFor(layer: Layer, play: RenderPlay, index: number) {
  const outputs: StatelessEntry['outputs'] = Object.create(null)
  for (const name of layer.groups[0].layer.outputs) outputs[name] = { visible: false, grant: 0, calls: 0 }
  const entry: StatelessEntry = {
    play: play.id,
    asset: play.program.definition.id,
    layer: layer.key,
    capacity: layer.capacity,
    visible: false,
    requested: 0,
    grant: 0,
    bursts: 0,
    calls: 0,
    uploadedBytes: 0,
    dropped: 0,
    culled: 0,
    outputs,
    ...(layer.groups[0].shared && { batched: true, slot: index }),
  }
  return {
    layer,
    entry,
    id: 'pool/' + play.id.length + ':' + play.id + '/' + layer.key,
    enabled: new Set<string>(),
    tested: false,
    nearest: Infinity,
  }
}
type Job = ReturnType<typeof jobFor>

function gather(job: Job, play: RenderPlay, frame: DrawFrame, quality: QualityFrame, b: BurstSample) {
  const { layer, entry, enabled } = job
  const { key, byTrack } = layer
  if (!job.tested) {
    job.tested = true
    if (frame.visible?.(play.id, key) !== false)
      for (const name of Object.keys(entry.outputs)) {
        if (frame.outputVisible?.(play.id, key, name) !== false) enabled.add(name)
      }
  }
  if (!enabled.size) return
  const group = byTrack.get(b.track)
  check(
    group && group.layer.count === b.count && !b.transform && !b.history,
    '/frame/bursts',
    'unexpected stateless burst shape',
  )
  entry.requested += b.count
  const scale = play.scale ?? 1,
    radius = layer.radius(scale)
  check(
    Math.fround(scale) > 0 && Number.isFinite(Math.fround(radius + Math.hypot(...b.position))),
    '/frame/bursts',
    'stateless world bounds exceed device precision',
  )
  const d = quality.probe('particles', ...b.position, radius, b.count)
  if (d === Infinity) {
    entry.culled += b.count
    return
  }
  job.nearest = Math.min(job.nearest, quality.anchorDistance(...b.position))
  check(
    group.samples.length < group.layer.bursts,
    '/frame/bursts',
    'stateless group exceeds reserved launch slots',
  )
  group.samples.push(b)
}

function submit(job: Job, play: RenderPlay, quality: QualityFrame, now: number) {
  const { entry, enabled, layer } = job
  const total = entry.requested - entry.culled
  const grant = (entry.grant = total ? quality.grant(job.id) : 0)
  entry.dropped = total - grant
  let base = 0,
    first = 0
  for (const group of layer.groups) {
    const {
      samples,
      layer: { count },
      draws,
    } = group
    const end = base + samples.length * count
    const next = grantedPrefix(end, total, grant),
      instances = next - first
    if (instances) {
      group.sortDepth?.(samples)
      group.select?.update(total, grant, first, base)
      entry.uploadedBytes += upload(group, play)
      // Equally spaced ranks visit every row when at least one slot
      // per launch is available and distinct rows otherwise.
      entry.bursts += Math.min(instances, samples.length)
    }
    group.shared?.update(total, grant, first, base, instances, now, enabled)
    for (const name of group.layer.outputs) {
      const visible = instances > 0 && enabled.has(name)
      if (!group.shared) {
        const { mesh } = draws.get(name)!
        mesh.visible = visible
        mesh.geometry.instanceCount = visible ? instances : 0
      }
      if (visible) {
        const output = entry.outputs[name]
        output.visible = true
        output.calls++
        output.grant += instances
        entry.calls++
      }
    }
    samples.length = 0
    base = end
    first = next
  }
  entry.visible = entry.calls > 0
  return entry
}

export function createRuntimeSlot(
  root: T.Group,
  program: EffectProgram,
  index: number,
  plans: readonly StatelessLayer[],
  assets: StaticResources,
  backend: Backend,
  options: Options,
  controls?: StatelessPassControls,
  sharedDraws?: ReadonlyMap<StatelessLayer, SharedDraw>,
  order?: PlayOrder,
) {
  const time = uniform(0, 'uint')
  const layers = new Map<string, Layer>()
  const tables: Rows[] = [],
    draws: Draw[] = []
  function hide() {
    for (const { mesh } of draws) {
      mesh.visible = false
      mesh.geometry.instanceCount = 0
    }
    for (const layer of layers.values())
      for (const group of layer.groups) {
        group.shared?.hide()
        group.samples.length = 0
      }
  }
  function dispose() {
    releaseDrawResources([...draws, ...tables])
  }

  try {
    for (const layer of plans) {
      const { key } = layer
      const shared = sharedDraws?.get(layer)?.lease(index)
      const rows = shared?.rows ?? createRows(layer, backend)
      if (!shared) tables.push(rows)
      const group: Batch = {
        layer,
        rows,
        samples: [],
        draws: new Map(),
        shared,
        select: shared ? undefined : createSelection(),
        scratch: new Float32Array(layer.stride * 4),
      }
      const item: Layer = layers.get(key) ?? {
        key,
        capacity: 0,
        groups: [],
        byTrack: new Map(),
        radius: shared?.radius ?? batchRadius(layer, assets),
      }
      item.groups.push(group)
      item.capacity += layer.particles
      check(item.capacity <= 1048576, '/stateless', 'stateless selection exceeds exact ordinal range')
      for (const track of layer.tracks) item.byTrack.set(track.key, group)
      layers.set(key, item)
    }

    // Equal-depth transparent draws use Three's object id as a tiebreaker.
    // Keep every width of one authored output before the next output.
    for (const { groups } of layers.values()) {
      if (groups[0].shared) continue
      for (const [name, output] of outputsOf(groups[0].layer.emitter.settings)) {
        if (output.visible === false) continue
        for (const { layer, rows, select, draws: views } of groups) {
          const reserved = controls?.mesh(program, index, layer, name)
          const draw = buildDraw(
            layer,
            name,
            output,
            rows.buffer,
            time,
            { ...options, assets, program },
            select!.node,
            reserved,
          )
          draw.mesh.visible = false
          if (groups.length === 1 && layer.outputs.length === 1)
            groups[0].sortDepth = order?.register(draw.mesh)
          draws.push(draw)
          views.set(name, draw)
          root.add(draw.mesh)
        }
      }
    }

    function prepare(play: RenderPlay, frame: DrawFrame, quality: QualityFrame) {
      const now = clock(play.frame.time, '/frame/time')
      const jobs = new Map<string, Job>()
      for (const [key, layer] of layers) {
        for (const group of layer.groups) group.samples.length = 0
        jobs.set(key, jobFor(layer, play, index))
      }
      for (const burst of play.frame.bursts) {
        const job = jobs.get(burst.layer)
        if (!job || ticks(burst.start) > now || ticks(burst.end) <= now) continue
        gather(job, play, frame, quality, burst)
      }

      for (const { entry, layer, id, nearest } of jobs.values()) {
        const count = entry.requested - entry.culled
        if (count)
          quality.request(
            layerRequest(quality, play.id, layer.key, {
              id,
              kind: 'particles',
              count,
              group: play.qualityGroup ?? play.id,
              priority: play.priority,
              distance: nearest,
              importance:
                layer.groups[0].layer.emitter.settings.importance ??
                (entry.requested === 1 ? 'primary' : 'detail'),
            }),
          )
      }
      return () => {
        time.value = now >>> 0
        return Array.from(jobs.values(), job => submit(job, play, quality, now))
      }
    }
    return { prepare, hide, dispose }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}

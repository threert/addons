import { check } from '../../error.ts'
import { detached, fields, integer } from '../../diagnostics/json.ts'
import { decodeParticle, poolIssues, stageIssues } from '../diagnostics/pool.ts'
import { decodeStats } from '../pool/read.ts'
import { eventBytes, headerBytes } from '../pool/plan.ts'
import type { GpuParticleEvent } from '../pool/types.ts'
import type { ReadRegion, Storage } from './memory.ts'
import type { Collection, SavedFrame } from './target.ts'
import type { SimulationCacheReadOptions, SimulationCacheSnapshot } from './types.ts'

function event(bytes: ArrayBuffer, offset: number): GpuParticleEvent {
  const u = new Uint32Array(bytes, offset, 4),
    f = new Float32Array(bytes, offset, 16)
  const kind = ['birth', 'contact', 'death'] as const
  check(u[0] < kind.length, '/cache/events', 'invalid event kind')
  return {
    kind: kind[u[0]],
    batch: u[1],
    index: u[2],
    time: f[7],
    age: f[11],
    lifetime: f[15],
    position: [f[4], f[5], f[6]],
    velocity: [f[8], f[9], f[10]],
    normal: [f[12], f[13], f[14]],
  }
}

/** Collect only the requested prefixes. The command is submitted before the
 * first await, so a subsequent capture may safely reuse the same slot. */
export async function inspect(
  collection: Collection,
  storage: Storage,
  row: { slot: number; value: SavedFrame },
  options: SimulationCacheReadOptions,
): Promise<SimulationCacheSnapshot> {
  fields(options, '/cache/read', ['layer', 'samples', 'stageSamples', 'eventLimit'])
  const { samples = 8, stageSamples = 16, eventLimit = 8, layer } = options
  for (const [key, n] of Object.entries({ samples, stageSamples, eventLimit }))
    integer(n, '/cache/read/' + key, 0, 65536)
  check(
    layer === undefined || collection.layers.some(l => l.name === layer),
    '/cache/read/layer',
    'unknown cached layer',
  )
  const regions: ReadRegion[] = []
  let size = 0
  function reserve(source: number, length: number) {
    const offset = size
    if (length > 0) {
      check(collection.sources[source]?.buffer.size >= length, '/cache/read', 'invalid source region')
      regions.push({ source, size: length, offset })
      size += length
    }
    return offset
  }
  const selected = collection.layers.flatMap(({ name, state, pool, records, header, log, stages }, i) => {
    if (layer !== undefined && layer !== name) return []
    const saved = row.value.all[i]
    const { capacity, hz, layout } = pool
    const eventCapacity = state.plan.eventCapacity
    const count = Math.min(samples, capacity)
    const start = reserve(header, headerBytes)
    const first = reserve(records, count * layout.stride)
    const notes = reserve(log, Math.min(eventLimit, eventCapacity) * eventBytes)

    const plans = stages.map(({ stage, faults, banks }, j) => {
      const { plan } = stage.executor
      const at = reserve(faults, 8 * plan.sequence.length)
      const data = banks.map(({ key, indices, allocation }, k) => {
        const bank = saved.banks[j][k]
        const { length, format } = allocation
        const n = Math.min(length, stageSamples)
        return { key, bank, format, n, length, offset: reserve(indices[bank], 4 * n) }
      })
      return { plan, at, data, frame: saved.info.stageFrames[j] }
    })
    const extra = collection.sources[records].extra
    return [{ name, capacity, hz, layout, eventCapacity, count, start, first, notes, plans, extra }]
  })
  // A ribbon-only preview contains drawable buffers but no particle samples.
  if (!size) return detached({ version: 1 as const, entry: row.value.entry, readbackBytes: 0, layers: {} })
  return storage.inspect(row.slot, size, regions, bytes => {
    const layers = Object.fromEntries(
      selected.map(
        ({ name, capacity, hz, layout, eventCapacity, count, start, first, notes, plans, extra }) => {
          const stats = decodeStats(bytes.slice(start, start + headerBytes), eventCapacity)
          check(stats.alive <= capacity, '/cache/read', 'invalid GPU particle count')
          const particles = Array.from({ length: Math.min(count, stats.alive) }, (_, i) =>
            decodeParticle(bytes, layout, first + i * layout.stride, extra),
          )
          const pool = {
            version: 1 as const,
            kind: 'pool' as const,
            capacity,
            hz,
            stats,
            particles,
            truncated: stats.alive > count,
            readbackBytes: headerBytes + layout.stride * count,
            issues: poolIssues(stats),
          }
          const events = Array.from({ length: Math.min(eventLimit, stats.eventCount) }, (_, i) =>
            event(bytes, notes + i * eventBytes),
          )
          const issues = pool.issues.map(issue => ({ ...issue, layer: name }))
          const stages = plans.map(({ at, plan, data, frame }) => {
            const u = new Uint32Array(bytes, at, 2 * plan.sequence.length)
            const diagnostics = plan.sequence.map(({ id }, i) => ({
              id,
              invalidValues: u[2 * i],
              outOfBoundsWrites: u[2 * i + 1],
            }))
            for (const issue of stageIssues(diagnostics, plan, name)) issues.push({ ...issue, layer: name })
            const resources = Object.fromEntries(
              data.map(({ key, bank, format, n, length, offset }) => {
                const ArrayType =
                  format === 'f32' ? Float32Array : format === 'i32' ? Int32Array : Uint32Array
                return [
                  key,
                  {
                    bank,
                    format,
                    length,
                    values: Array.from(new ArrayType(bytes, offset, n)),
                    truncated: n < length,
                  },
                ]
              }),
            )
            return { frame, diagnostics, resources }
          })
          return [name, { pool, events, eventsTruncated: events.length < stats.eventCount, stages, issues }]
        },
      ),
    )
    return detached({ version: 1 as const, entry: row.value.entry, readbackBytes: size, layers })
  })
}

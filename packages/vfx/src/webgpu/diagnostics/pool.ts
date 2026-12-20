import { check, child } from '../../error.ts'
import { birthPhaseMask, birthPhaseShift, particleFlagsMask } from '../../execution/launch-phase.ts'
import type { VfxRenderer } from '../renderer.ts'
import type { Diagnostic } from '../../diagnostics/errors.ts'
import { detached, fields, integer } from '../../diagnostics/json.ts'
import type { Vec3 } from '../../types.ts'
import { headerBytes } from '../pool/plan.ts'
import { decodeStats } from '../pool/read.ts'
import { poolStates } from '../pool/state.ts'
import type { GpuParticleLayout, GpuParticlePool, GpuParticleStats } from '../pool/types.ts'
import type { GpuStageDiagnostics, GpuSimulationStages } from '../stages/types.ts'
import { authoredColumns, type AuthoredColumn } from './columns.ts'

export interface PoolSnapshotOptions {
  /** Number of compacted records to copy. Zero reads only the admission header. */
  readonly samples?: number
}

function sampleCount(options: PoolSnapshotOptions) {
  fields(options, '/diagnostics', ['samples'])
  const { samples = 8 } = options
  return integer(samples, '/diagnostics/samples', 0, 65536)
}

export function decodeParticle(
  bytes: ArrayBuffer,
  layout: GpuParticleLayout,
  first: number,
  extra: readonly AuthoredColumn[] = [],
) {
  const f = new Float32Array(bytes, first, layout.stride / 4),
    u = new Uint32Array(bytes, first, layout.stride / 4)
  const point = (i: number): Vec3 => [f[i], f[i + 1], f[i + 2]]
  const columns = (row: GpuParticleLayout['inputs']) =>
    Object.fromEntries(
      Object.entries(row).map(([name, column]) => {
        const offset = column.offset / 4
        return [
          name,
          column.type === 'uint'
            ? u[offset]
            : column.type === 'vec3'
              ? point(offset)
              : column.type === 'vec4'
                ? ([...point(offset), f[offset + 3]] as const)
                : f[offset],
        ]
      }),
    )
  const pa = layout.positionAge / 4,
    vl = layout.velocityLifetime / 4,
    identity = layout.identity / 4
  const base = layout.tintGain / 4
  const ns = layout.normalSize / 4,
    os = layout.offsetSize / 4,
    tg = layout.outputTintGain / 4
  const bits = u[identity + 3],
    birthPhase = (bits & birthPhaseMask) >>> birthPhaseShift
  return {
    batch: u[identity],
    index: u[identity + 1],
    birthTick: u[identity + 2],
    flags: bits & particleFlagsMask,
    ...(birthPhase > 0 && { birthPhase }),
    position: point(pa),
    age: f[pa + 3],
    velocity: point(vl),
    lifetime: f[vl + 3],
    normal: point(ns),
    tint: point(base),
    gain: f[base + 3],
    size: f[ns + 3],
    output: { offset: point(os), size: f[os + 3], tint: point(tg), gain: f[tg + 3] },
    attributes: columns(layout.attributes),
    inputs: columns(layout.inputs),
    ...(extra.length && {
      authored: Object.fromEntries(
        extra.map(({ name, start, length, integer }) => [
          name,
          Array.from((integer ? u : f).subarray(start, start + length)),
        ]),
      ),
    }),
  }
}

export function poolIssues(stats: GpuParticleStats): Diagnostic[] {
  const list: Diagnostic[] = []
  const target = { scope: 'renderer', severity: 'warning' } as const
  if (!stats.alive)
    list.push({
      ...target,
      code: 'no-live-particles',
      severity: 'info',
      pointer: '/pool/stats/alive',
      message: 'The device has no live particles in this frame.',
      fix:
        stats.killed || stats.expired
          ? 'Check the particle lifetime, kill commands and contact response.'
          : 'Check launch commands, activation time and channel or event inputs for this pool.',
    })
  if (stats.dropped)
    list.push({
      ...target,
      code: 'pool-overflow',
      pointer: '/pool/capacity',
      count: stats.dropped,
      message: 'The particle pool could not admit every requested birth.',
      fix: 'Inspect concurrent activations and lifetimes, then adjust the pool reservation.',
    })
  if (stats.eventOverflow)
    list.push({
      ...target,
      code: 'event-overflow',
      pointer: '/pool/eventCapacity',
      count: stats.eventOverflow,
      message: 'The device event queue overflowed.',
      fix: 'Increase eventCapacity or reduce concurrent event producers.',
    })
  if (stats.faults)
    list.push({
      ...target,
      code: 'pool-fault',
      pointer: '/pool',
      count: stats.faults,
      message: 'The device rejected invalid particle state.',
      fix: 'Inspect field inputs, arithmetic and the output range constraints.',
    })
  return list
}

/** Explicit, bounded readback. Copy the header and live prefix in one command
 * buffer so the snapshot remains valid across a following update or reset.
 * The diagnostics recorder never calls this on the synchronous draw path. */
export async function readPoolSnapshot(pool: GpuParticlePool, options: PoolSnapshotOptions = {}) {
  return capture(pool, sampleCount(options))
}

async function capture(pool: GpuParticlePool, samples: number) {
  const state = poolStates.get(pool)
  check(state && !pool.disposed, '/diagnostics/pool', 'expected a live particle pool')
  const { device, plan } = state
  const { layout, capacity, hz, buffers } = pool
  const count = Math.min(capacity, samples),
    size = headerBytes + layout.stride * count
  check(
    size <= device.limits.maxBufferSize,
    '/diagnostics/samples',
    'snapshot exceeds the device buffer size',
  )
  const staging = device.createBuffer({
    label: 'VFX diagnostics | particle snapshot',
    size,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  })
  try {
    const encoder = device.createCommandEncoder({ label: 'VFX diagnostics | particle snapshot' })
    encoder.copyBufferToBuffer(buffers.indirect, 0, staging, 0, headerBytes)
    if (count) encoder.copyBufferToBuffer(buffers.particles, 0, staging, headerBytes, size - headerBytes)
    device.queue.submit([encoder.finish()])
    await staging.mapAsync(GPUMapMode.READ)
    const bytes = staging.getMappedRange()
    const stats = decodeStats(bytes, plan.eventCapacity)
    check(stats.alive <= capacity, '/diagnostics/pool', 'invalid GPU particle count')
    const extra = authoredColumns(plan)
    const particles = Array.from({ length: Math.min(count, stats.alive) }, (_, i) =>
      decodeParticle(bytes, layout, headerBytes + i * layout.stride, extra),
    )
    return detached({
      version: 1 as const,
      kind: 'pool' as const,
      capacity,
      hz,
      stats,
      particles,
      truncated: stats.alive > count,
      readbackBytes: size,
      issues: poolIssues(stats),
    })
  } finally {
    staging.destroy()
  }
}

export type PoolSnapshot = Awaited<ReturnType<typeof readPoolSnapshot>>

export function stageIssues(
  rows: readonly GpuStageDiagnostics[],
  plan: GpuSimulationStages['plan'],
  layer: string,
  play?: string,
) {
  const issues: Diagnostic[] = []
  for (const [i, row] of rows.entries()) {
    const pointer = plan.sequence[i].pointer
    for (const kind of ['invalidValues', 'outOfBoundsWrites'] as const)
      if (row[kind]) {
        issues.push({
          scope: 'effect',
          code: 'stage-fault',
          severity: 'error',
          play,
          layer,
          pointer,
          count: row[kind],
          message:
            'Stage ' +
            row.id +
            ' reported ' +
            (kind === 'invalidValues' ? 'invalid values' : 'out-of-bounds writes') +
            ' since reset.',
          fix:
            kind === 'invalidValues'
              ? 'Inspect arithmetic in the registered kernel.'
              : 'Check the kernel address against the output extent.',
        })
      }
  }
  return issues
}

/** Read the live emitter slot and optional cumulative stage fault counters.
 * Submit both copies before awaiting either observation. */
export async function readEmitterSnapshot(
  graphics: VfxRenderer,
  play: string,
  layer: string,
  options: PoolSnapshotOptions = {},
) {
  const samples = sampleCount(options)
  check(graphics && !graphics.disposed, '/diagnostics/renderer', 'expected a live renderer')
  check(typeof play === 'string' && play.length, '/diagnostics/play', 'expected a play id')
  check(typeof layer === 'string' && layer.length, '/diagnostics/layer', 'expected an emitter name')
  const lifecycle = graphics.lifecycle
  const pool = lifecycle?.get(play, layer)
  check(lifecycle && pool, child('/layers', layer), 'no active device pool for this play and layer')
  const stages = lifecycle.stages(play, layer)
  const frame = stages?.frame
  const [snapshot, rows] = await Promise.all([capture(pool, samples), stages?.readDiagnostics()])
  const issues: Diagnostic[] = [...snapshot.issues]
  if (rows && stages) issues.push(...stageIssues(rows, stages.plan, layer, play))
  return detached({
    ...snapshot,
    play,
    layer,
    material: pool.spec.id,
    issues,
    stages: stages && { frame, rows, plan: stages.plan },
  })
}
export type EmitterSnapshot = Awaited<ReturnType<typeof readEmitterSnapshot>>

import { child } from '../../error.ts'
import { hostHint, type Diagnostic } from '../../diagnostics/errors.ts'
import { emitterIssues, idleIssues, outputIssues, renderIssues } from '../../diagnostics/visibility.ts'
import { outputPath, outputsOf } from '../../renderers/index.ts'
import type { EffectFrame, EffectProgram, MaterialOutput } from '../../types.ts'
import type { SimulationStagePlan } from '../../stages/types.ts'
import type { QualityKind, QualityRequestStats } from '../../quality/index.ts'
import type { DrawFrame, RenderPlay } from '../contracts.ts'
import type { DrawStats } from '../renderer.ts'

export interface LayerObservation {
  readonly play: string
  readonly effect: string
  readonly layer: string
  readonly pointer: string
  readonly kind: QualityKind
  readonly samples: number
  readonly source: 'batches' | 'pool-bound' | 'stateless' | 'windows'
  readonly requested: number
  readonly culled: number
  readonly budgeted: number
  readonly thinned: number
  /** The quality grant. Device-owned draws can contain fewer live particles. */
  readonly granted: number
  readonly outputs: readonly {
    readonly output: string
    readonly pointer: string
    readonly material: string
    readonly geometry: MaterialOutput
    readonly disabled: boolean
    readonly masked: boolean
  }[]
  readonly stages?: SimulationStagePlan
}

/** Wrap only configured masks. The host callback may be stateful, so never
 * probe it again to explain a missing layer. */
export function masks(source: DrawFrame) {
  const denied = new Set<string>()
  const frame = { ...source }
  if (source.visible)
    frame.visible = (play, layer) => {
      const visible = source.visible!(play, layer)
      if (visible === false) denied.add(JSON.stringify([play, layer]))
      return visible
    }
  if (source.outputVisible)
    frame.outputVisible = (play, layer, output) => {
      const visible = source.outputVisible!(play, layer, output)
      if (visible === false) denied.add(JSON.stringify([play, layer, output]))
      return visible
    }
  return { frame, masked: (...key: string[]) => denied.has(JSON.stringify(key)) }
}

const kinds = {
  emitter: 'particles',
  light: 'lights',
  ribbon: 'ribbons',
  mesh: 'meshes',
  arc: 'arcs',
} as const

export function visibility(
  plays: readonly RenderPlay[],
  stats: DrawStats,
  requests: readonly QualityRequestStats[],
  masked: (...key: string[]) => boolean,
  hidden: boolean,
) {
  const issues: Diagnostic[] = [],
    layers: LayerObservation[] = []
  if (!plays.length)
    issues.push({
      scope: 'runtime',
      code: 'no-play',
      severity: 'info',
      pointer: '/plays',
      message: 'No play was active when this frame was drawn.',
      fix: 'Start a prepared effect and check its duration and finish policy.',
    })
  if (hidden)
    issues.push({
      scope: 'renderer',
      code: 'hidden-root',
      severity: 'warning',
      pointer: '/root/visible',
      message: 'The renderer root or an ancestor is hidden.',
      fix: 'Enable visibility on the group and its scene ancestors.',
    })
  const grants = new Map(requests.map(r => [r.id, r]))
  const batches = new Map<string, { alive: number; culled: number; drawn: number }>()
  const key = (play: string, layer: string) => JSON.stringify([play, layer])
  const pools = new Map(stats.pool?.entries.map(e => [key(e.play, e.layer), e]))
  const direct = new Map(stats.stateless?.entries.map(e => [key(e.play, e.layer), e]))
  for (const b of stats.particles.batches) {
    const name = key(b.play, b.layer),
      t = batches.get(name) ?? { alive: 0, culled: 0, drawn: 0 }
    t.alive += b.alive
    t.culled += b.culled
    t.drawn += b.drawn
    batches.set(name, t)
  }
  function visit(play: string, program: EffectProgram, frame: EffectFrame) {
    const effect = program.definition.id
    type Sample = EffectFrame['bursts' | 'lights' | 'arcs' | 'ribbons' | 'meshes'][number]
    const byLayer = new Map<string, Sample[]>()
    for (const list of [frame.bursts, frame.lights, frame.arcs, frame.ribbons, frame.meshes])
      for (const row of list) {
        let rows = byLayer.get(row.layer)
        if (!rows) byLayer.set(row.layer, (rows = []))
        rows.push(row)
      }
    for (const [layer, l] of Object.entries(program.layers)) {
      const target = { effect, layer, play, severity: 'warning', scope: 'effect' } as const
      const kind = kinds[l.type],
        pointer = child('/layers', layer)
      const outputs: LayerObservation['outputs'][number][] = []
      const rows = byLayer.get(layer) ?? []
      const samples = rows.length
      const denied = masked(play, layer)
      const pool = pools.get(key(play, layer))
      const stateless = direct.get(key(play, layer))
      const plan = stats.pool?.plans.get(program)?.[layer]
      if (plan?.path === 'standard')
        issues.push({
          ...target,
          code: 'pool-fallback',
          severity: 'info',
          pointer: plan.pointer,
          scope: plan.pointer.startsWith('/pool') ? 'renderer' : 'effect',
          message: plan.reason,
          fix: hostHint(plan.reason),
        })
      if (!samples && !pool?.requested) {
        const binding = plan?.path === 'pool' ? plan.channelBurst : undefined
        for (const issue of idleIssues(program, layer, frame.time, binding)) issues.push({ ...issue, play })
      }
      if (denied)
        issues.push({
          ...target,
          code: 'layer-mask',
          scope: 'frame',
          pointer: '/visible',
          message: 'The layer visibility callback rejected this play.',
          fix: 'Review the visible callback for this play id and layer.',
        })
      if (samples && rows.every(s => s.gain <= 0))
        issues.push({
          ...target,
          code: 'zero-gain',
          pointer,
          message: 'Every live sample has zero gain.',
          fix: 'Inspect the gain input, envelope and live parameters.',
        })
      if (
        samples &&
        rows.every(
          s =>
            ('width' in s && s.width <= 0) ||
            ('scale' in s && s.scale <= 0) ||
            ('radius' in s && s.radius <= 0),
        )
      ) {
        issues.push({
          ...target,
          code: 'zero-size',
          pointer,
          message: 'The sampled width, scale or radius is zero.',
          fix: 'Increase the corresponding dimension or inspect the input binding.',
        })
      }
      if (l.type === 'emitter')
        for (const issue of emitterIssues(program, layer, l.settings)) issues.push({ ...issue, play })
      if (l.type === 'emitter')
        for (const [name, o] of outputsOf(l.settings)) {
          const blocked = masked(play, layer, name)
          outputs.push({
            output: name,
            pointer: outputPath(pointer + '/settings', name),
            material: o.material,
            geometry: o.shape.kind,
            disabled: o.visible === false,
            masked: blocked,
          })
          if (blocked)
            issues.push({
              ...target,
              output: name,
              scope: 'frame',
              code: 'output-mask',
              pointer: '/outputVisible',
              message: 'The host masked this particle output.',
              fix: 'Review the outputVisible callback for this output.',
            })
          for (const issue of outputIssues(program, layer, name, o)) issues.push({ ...issue, play })
        }
      if (l.type === 'ribbon' && l.settings) {
        outputs.push({
          output: 'main',
          pointer: pointer + '/settings',
          material: l.settings.material,
          geometry: 'ribbon',
          disabled: false,
          masked: false,
        })
        for (const issue of renderIssues(program, layer, 'main', l.settings.material))
          issues.push({ ...issue, play })
      }
      let requested = 0,
        culled = 0,
        granted = 0,
        thinned = 0
      if (l.type === 'emitter') {
        const b = batches.get(key(play, layer))
        const grant = grants.get(
          (pool || stateless ? 'pool/' : 'particles/') + play.length + ':' + play + '/' + layer,
        )
        requested = b?.alive ?? stateless?.requested ?? grant?.requested ?? 0
        culled = b?.culled ?? stateless?.culled ?? 0
        granted = b?.drawn ?? stateless?.grant ?? grant?.drawn ?? 0
        thinned = grant?.thinned ?? 0
        if (b && samples && !b.alive)
          issues.push({
            ...target,
            code: 'no-live-particles',
            pointer,
            message: 'The active burst contains no live particle heads.',
            fix: 'Inspect individual lifetime, contact kills and retained trail history.',
          })
      } else {
        for (const row of rows) {
          const grant = grants.get(l.type + ':' + play.length + ':' + play + ':' + row.id)
          if (!grant) continue
          requested += grant.requested
          culled += grant.culled
          granted += grant.drawn
        }
        if (samples && !requested && !denied && rows.some(s => s.gain > 0))
          issues.push({
            ...target,
            code: 'no-geometry',
            pointer,
            message: 'No quality request was made for the sampled window.',
            fix: 'Check dimensions, path length, progress, surface coverage and tint.',
          })
      }
      const budgeted = requested - culled - granted
      if (culled)
        issues.push({
          ...target,
          code: 'culled',
          scope: 'frame',
          pointer: '/views',
          count: culled,
          message: 'The supplied views rejected candidates.',
          fix: 'Check camera transforms and bounds or compare a full-quality draw.',
        })
      if (thinned)
        issues.push({
          ...target,
          code: 'thinned',
          scope: 'frame',
          pointer: '/quality',
          count: thinned,
          message: 'Adaptive quality reduced a distant detail layer.',
          fix: 'Review the detail importance, camera distance and detail scale.',
        })
      if (budgeted > thinned)
        issues.push({
          ...target,
          code: 'budget',
          count: budgeted - thinned,
          scope: 'frame',
          pointer: child('/budgets', kind),
          message: 'The effective budget reduced the visible request.',
          fix: 'Inspect the grant, renderer capacity, performance level and competing priorities.',
        })
      layers.push({
        play,
        effect,
        layer,
        pointer,
        kind,
        samples,
        requested,
        culled,
        granted,
        budgeted,
        thinned,
        outputs,
        source:
          l.type === 'emitter'
            ? pool
              ? 'pool-bound'
              : plan?.path === 'stateless'
                ? 'stateless'
                : 'batches'
            : 'windows',
        stages: program.simulation?.layers[layer]?.stagePlan,
      })
    }
    const active = new Set(frame.parts.map(p => p.key))
    for (const { key: part, rule, startUs } of Object.values(program.parts)) {
      if (active.has(part)) continue
      const pointer = child('/parts', part)
      const target = { effect, play, part, scope: 'effect', severity: 'info' } as const
      if (rule.on)
        issues.push({
          ...target,
          code: 'waiting-signal',
          pointer: pointer + '/on',
          message: 'This part opens on signal ' + rule.on + '.',
          fix: 'Check the signal payload, part start delay and release signals.',
        })
      else if (frame.time < startUs / 1e6)
        issues.push({
          ...target,
          code: 'before-start',
          pointer: pointer + '/start',
          message: 'This part starts at ' + startUs / 1e6 + ' seconds.',
          fix: 'Advance the parent clock or move the part start earlier.',
        })
      else
        issues.push({
          ...target,
          code: 'no-sample',
          pointer,
          message: 'No child is active for this part.',
          fix: 'Check the child duration, finish policy and release signals.',
        })
    }
    for (const part of frame.parts)
      visit(play.length + '@' + play + '/' + part.id, program.parts[part.key].program, part.frame)
  }
  for (const play of plays) visit(play.id, play.program, play.frame)
  for (const [reason, count] of Object.entries(stats.particles.gpu.fallbacks)) {
    issues.push({
      scope: 'renderer',
      code: 'host-work',
      severity: 'info',
      pointer: '/particles/gpu/fallbacks',
      message: reason,
      fix: hostHint(reason),
      count,
    })
  }
  if (stats.trails.clipped)
    issues.push({
      scope: 'renderer',
      code: 'trail-capacity',
      severity: 'warning',
      pointer: '/maxTrails',
      count: stats.trails.clipped,
      message: 'The trail history pool reached capacity.',
      fix: 'Inspect retained trails and the maxTrails limit.',
    })
  return { issues, layers }
}

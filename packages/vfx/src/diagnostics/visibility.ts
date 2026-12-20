import { child } from '../error.ts'
import type { GpuChannelBinding } from '../channels/index.ts'
import { outputPath } from '../renderers/index.ts'
import type { Curve, EffectProgram, EmitterProfile, ParticleOutput, Span } from '../types.ts'
import type { Diagnostic } from './errors.ts'

const zeroSpan = (s: Span) => s === 0 || (Array.isArray(s) && s.every(value => value === 0))
// A cubic can have a positive interior even if both endpoints are zero.
const zeroCurve = (c: Curve) =>
  c.every(
    (key, i) =>
      key[1] === 0 && (key.length === 2 || ((!i || key[2] === 0) && (i === c.length - 1 || key[3] === 0))),
  )

export function emitterIssues(program: EffectProgram, layer: string, settings: EmitterProfile): Diagnostic[] {
  const pointer = child('/layers', layer) + '/settings'
  const target = { effect: program.definition.id, layer, severity: 'warning', scope: 'effect' } as const
  const issues: Diagnostic[] = []
  const { startSize: s, startColor: c } = settings
  if (typeof s === 'number' || Array.isArray(s) ? zeroSpan(s) : [s.x, s.y, s.z].every(zeroSpan))
    issues.push({
      ...target,
      code: 'zero-size',
      pointer: pointer + '/startSize',
      message: 'All initial particle sizes are zero.',
      fix: 'Set a positive size and check the output size curve.',
    })
  if (Array.isArray(c) ? c[3] === 0 : c.from[3] === 0 && c.to[3] === 0)
    issues.push({
      ...target,
      code: 'zero-opacity',
      pointer: pointer + '/startColor',
      message: 'Initial particle tint has zero alpha.',
      fix: 'Increase startColor alpha if the material reads particle opacity.',
    })
  return issues
}

/** A shader may ignore supplied tint or opacity. Zero input is a warning. */
export function outputIssues(
  program: EffectProgram,
  layer: string,
  name: string,
  output: ParticleOutput,
): Diagnostic[] {
  const pointer = outputPath(child('/layers', layer) + '/settings', name)
  const context = {
    effect: program.definition.id,
    layer,
    output: name,
    material: output.material,
    severity: 'warning',
  } as const
  const issues: Diagnostic[] = []
  function warn(code: Diagnostic['code'], path: string, message: string, fix: string) {
    issues.push({ ...context, code, scope: 'effect', pointer: pointer + path, message, fix })
  }
  if (output.visible === false)
    warn(
      'hidden-output',
      '/visible',
      'The output is disabled in the definition.',
      'Set visible to true, then check the host output mask.',
    )
  const gain = output.gain
  if (gain === 0 || (Array.isArray(gain) && zeroCurve(gain)))
    warn('zero-gain', '/gain', 'The output gain is zero.', 'Use a positive gain or animate the gain curve.')
  if (output.opacity && zeroCurve(output.opacity))
    warn(
      'zero-opacity',
      '/opacity',
      'The opacity curve stays at zero.',
      'Set at least one positive opacity key and inspect material coverage.',
    )
  if (output.scale === 0 || (Array.isArray(output.scale) && output.scale.every(x => x === 0)))
    warn('zero-size', '/scale', 'The output scale is zero.', 'Increase the output scale.')
  const s = output.size
  if (s && (Array.isArray(s) ? zeroCurve(s) : [s.x, s.y, s.z].every(zeroCurve)))
    warn(
      'zero-size',
      '/size',
      'The size curve stays at zero.',
      'Increase at least one size key and check the initial particle size.',
    )
  return [...issues, ...renderIssues(program, layer, name, output.material)]
}

export function renderIssues(
  program: EffectProgram,
  layer: string,
  output: string,
  material: string,
): Diagnostic[] {
  const render = program.materialPlan?.specs[material]?.render
  const target = {
    effect: program.definition.id,
    layer,
    output,
    material,
    scope: 'material',
    severity: 'warning',
  } as const
  const issues: Diagnostic[] = []
  if (render?.colorWrite === false)
    issues.push({
      ...target,
      code: 'no-color-write',
      pointer: '/render/colorWrite',
      message: 'Color writes are disabled for this program.',
      fix: 'Enable colorWrite for a color pass or inspect the intended depth pass.',
    })
  if (render?.depthTest === 'never')
    issues.push({
      ...target,
      code: 'depth-never',
      pointer: '/render/depthTest',
      message: 'The depth test rejects every fragment.',
      fix: 'Choose a depth comparison that permits this pass.',
    })
  return issues
}

export function idleIssues(
  program: EffectProgram,
  layer: string,
  time?: number,
  binding?: GpuChannelBinding,
): Diagnostic[] {
  const target = { effect: program.definition.id, layer, scope: 'effect', severity: 'info' } as const
  const tracks = Object.values(program.tracks).filter(t => t.rule.layer === layer)
  if (!tracks.length)
    return [
      {
        ...target,
        code: 'no-track',
        severity: 'warning',
        pointer: child('/layers', layer),
        message: 'No timeline track targets this layer.',
        fix: 'Add a burst or window track that references this layer.',
      },
    ]
  const issues: Diagnostic[] = []
  for (const { key, rule, startUs } of tracks) {
    const pointer = child('/timeline', key)
    if (rule.on && binding?.track === key) {
      const { channel, source } = binding
      issues.push({
        ...target,
        track: key,
        channel,
        code: 'waiting-signal',
        pointer: pointer + '/on',
        message:
          'This burst accepts signal ' +
          rule.on +
          ' or device channel ' +
          channel +
          (source ? ' from ' + source : '') +
          '.',
        fix:
          'Check the published rows, source filter and channel frame boundary, or send ' +
          rule.on +
          ' with its declared payload.',
      })
    } else if (rule.on)
      issues.push({
        ...target,
        track: key,
        code: 'waiting-signal',
        pointer: pointer + '/on',
        message: 'This track opens on signal ' + rule.on + '.',
        fix:
          'Send ' +
          rule.on +
          ' with its declared payload and a new event id. Check the event time and track duration.',
      })
    else if (time !== undefined) {
      if (time < startUs / 1e6)
        issues.push({
          ...target,
          track: key,
          code: 'before-start',
          pointer: pointer + '/start',
          message: 'This track starts at ' + startUs / 1e6 + ' seconds.',
          fix: 'Advance the play clock or move the track start earlier.',
        })
      else
        issues.push({
          ...target,
          track: key,
          code: 'no-sample',
          pointer,
          message: 'No sample is active at this play time.',
          fix: 'Inspect the track interval, particle lifetime, stop mode and release signals.',
        })
    }
  }
  return issues
}

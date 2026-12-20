import { check, child } from '../../error.ts'
import { eventSchedule, eventTiming, timingIssue } from '../../execution/event-schedule.ts'
import type { EffectProgram } from '../../types.ts'
import type { GpuEventBurstResolver, GpuParticleEventRoute } from './types.ts'

/** Lower existing particle signals and timeline listeners to device edges.
 * Inputs, parameters and the play transform stay with the launch resolver.
 * The GPU provides the event point and normal only after resolving that template. */
export function eventRoutes(
  program: EffectProgram,
  resolve: GpuEventBurstResolver,
): readonly GpuParticleEventRoute[] {
  check(typeof resolve === 'function', '/events/resolve', 'expected a burst resolver')
  const routes: GpuParticleEventRoute[] = []
  for (const [source, layer] of Object.entries(program.simulation?.layers ?? {})) {
    const signals = { birth: layer.onBirth, contact: layer.contact?.signal, death: layer.onDeath }
    for (const kind of ['birth', 'contact', 'death'] as const) {
      const signal = signals[kind]
      if (!signal) continue
      check(
        !program.partListeners[signal]?.length && !program.forwarded[signal]?.length,
        child('/signals', signal),
        'GPU particle signals require local emitter listeners',
      )
      for (const track of program.listeners[signal] ?? []) {
        const { rule } = track,
          path = child('/timeline', track.key)
        check(rule.kind === 'burst', path + '/kind', 'GPU particle signals require burst listeners')
        const timing = eventTiming(program, track)
        const issue = timingIssue(track, timing)
        if (issue) check(false, issue.pointer, issue.reason)
        const target = rule.layer,
          emitter = program.layers[target]
        check(emitter.type === 'emitter', path + '/layer', 'expected an emitter target')
        const position = emitter.inputs?.position
        const inheritPosition = !!(
          typeof position === 'object' &&
          'event' in position &&
          position.event === 'point'
        )
        routes.push(
          Object.freeze({
            source,
            target,
            kind,
            inheritPosition,
            ...((track.startUs || track.periodUs) && { [eventSchedule]: Object.freeze(timing) }),
            burst: () => ({ ...resolve(track, kind, source, signal), count: rule.count }),
          }),
        )
      }
    }
  }
  return Object.freeze(routes)
}

import { tether } from '../author/fixtures.ts'
import { VfxPlayer, compileEffect } from '../../src/index.ts'
import { arcProgram } from '../fixtures/samples/arc.ts'

export function invoke(player: VfxPlayer) {
  const h = player.play(arcProgram, { bindings: { aim: [1, 0, 2] } })
  h.sendEvent('fire', { id: 'bolt', data: { point: [1, 0, 2] } })
  // @ts-expect-error Automatic opening has no host event ID.
  h.sendEvent('fire', { id: 'extra', sourceEventId: 'bogus', data: { point: [1, 0, 2] } })
  // @ts-expect-error The endpoint is a point in world space.
  h.sendEvent('fire', { id: 'badPoint', data: { point: 0.8 } })
  // @ts-expect-error A signal is distinct from a layer name.
  h.sendEvent('guide', { id: 'wrongName' })
}

export function bind(player: VfxPlayer) {
  // @ts-expect-error A live aim binding is required.
  player.play(arcProgram)
  // @ts-expect-error A live aim binding is required even when parameters are present.
  player.play(arcProgram, { parameters: { width: 0.04 } })
  // @ts-expect-error A named binding must match the definition.
  player.play(arcProgram, { bindings: { hand: [0, 0, 0] } })
  const play = player.play(arcProgram, { bindings: { aim: [0, 0, 1] }, parameters: { width: 0.04 } })
  play.setParameter('width', 0.2)
  // @ts-expect-error A scalar parameter cannot take a vector.
  play.setParameter('width', [1, 2, 3])
  // @ts-expect-error The parameter name must be declared.
  play.setParameter('opacity', 0.2)

  const beam = compileEffect(tether())
  const bindings = { hand: [0, 0, 0] as const, target: () => [2, 0, 0] as const }
  const p = player.play(beam, { bindings, parameters: { thickness: 0.1, branches: 4, tone: [0, 1, 1] } })
  p.setParameter('tone', [1, 1, 0])
  p.setParameter('branches', 7)
  // @ts-expect-error Read-once parameters can only be set at play time.
  p.setParameter('thickness', 0.3)
  // @ts-expect-error Tone is a linear RGB triple.
  player.play(beam, { bindings, parameters: { tone: 1 } })
  // @ts-expect-error Unregistered initial parameter.
  player.play(beam, { bindings, parameters: { radius: 0.55 } })
  // @ts-expect-error The compiler accepts object definitions only.
  compileEffect('{"id":"runtime"}')
  const data: object = { id: 'runtime' }
  const dynamic = player.play(compileEffect(data), { parameters: { key: 0.9 } })
  dynamic.setParameter('key', 0.9)
}

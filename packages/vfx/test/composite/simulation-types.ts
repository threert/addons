import type { EffectDefinition } from '../../src/index.ts'
import { prepareSimulation } from '../../src/webgpu/composite/simulation.ts'

async function typedSimulation(host: Parameters<typeof prepareSimulation>[1]) {
  const definition = {
    id: 'Impact',
    bindings: { tip: { type: 'point3', space: 'world', missing: 'freeze' } },
    signals: { hit: { at: 'point3', strength: 'ratio' } },
    params: {
      gain: { type: 'float', unit: 'ratio', read: 'live', default: 1, range: [0, 1] },
      tint: { type: 'color', space: 'linear-srgb', read: 'once', default: [1, 1, 1] },
    },
    layers: { flash: { type: 'mesh', inputs: { position: { binding: 'tip' } } } },
    timeline: { flash: { kind: 'window', layer: 'flash', duration: 0.1, on: 'hit' } },
  } satisfies EffectDefinition
  const simulation = await prepareSimulation({ definition }, host)
  const play = simulation.play({
    seed: 24,
    origin: [1, 2, 3],
    bindings: { tip: () => [0, 1, 0] },
    parameters: { tint: [1, 0.5, 0.25] },
  })
  play.setParameter('gain', 0.5)
  play.sendEvent('hit', { id: 'swing', data: { at: [2, 4, 0], strength: 1 } })
  // @ts-expect-error A declared world binding must be supplied.
  simulation.play({})
  // @ts-expect-error The initial tint is a color.
  simulation.play({ bindings: { tip: [1, 0, 0] }, parameters: { tint: 2 } })
  // @ts-expect-error A one-time parameter cannot be changed.
  play.setParameter('tint', [1, 2, 3])
  // @ts-expect-error A scalar parameter cannot accept a vector.
  play.setParameter('gain', [1, 2, 3])
  // @ts-expect-error Unknown signal.
  play.sendEvent('release', { id: 'swing' })
  // @ts-expect-error Missing strength.
  play.sendEvent('hit', { id: 'swing', data: { at: [2, 4, 0] } })
  return simulation.dispose()
}
void typedSimulation

import { check } from '../../error.ts'
import { freeze, snapshot } from '../../source.ts'
import { stateOf } from './state.ts'
import type { GpuChannels, GpuChannelSubscription } from './types.ts'
import type { GpuParticleBurst } from '../pool/types.ts'

// Each pool keeps a watermark, independent of particle count, ring capacity
// and all other subscribers. A failed submission leaves this cursor intact.
export function channelCursor(
  registry: GpuChannels,
  subscription: GpuChannelSubscription,
  eventCapacity: number,
) {
  const state = stateOf(registry),
    path = '/pool/subscribe/burst'
  const burst = subscription.burst
  const fixed =
    typeof burst === 'function'
      ? undefined
      : freeze(
          (snapshot({ pool: { subscribe: { burst } } }).pool as { subscribe: { burst: GpuParticleBurst } })
            .subscribe.burst,
        )
  const resolve = typeof burst === 'function' ? burst : () => fixed!
  let generation = -1,
    through = 0
  return {
    fixed,
    reset() {
      generation = -1
    },
    checkpoint(from?: { generation: number; through: number }) {
      const saved = from ?? { generation, through }
      return {
        state: saved,
        restore() {
          generation = saved.generation
          through = saved.through
        },
      }
    },
    prepare(final: boolean) {
      state.live()
      check(registry.active, '/gpuChannels', 'expected an open device channel epoch')
      const epoch = registry.epoch,
        previous = generation === state.generation ? through : 0
      const command = { template: resolve(), eventCapacity, path }
      const consume = final && epoch > previous
      return {
        command,
        previous,
        consume,
        commit() {
          if (consume) {
            generation = state.generation
            through = epoch
          }
        },
      }
    },
  }
}

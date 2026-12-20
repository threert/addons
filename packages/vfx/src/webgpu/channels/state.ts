import { check } from '../../error.ts'
import type { Ring } from '../../channels/layout.ts'
import type { GpuChannels } from './types.ts'
import type { GpuParticlePool } from '../pool/types.ts'
import type { ChannelOwners } from './owners.ts'
export { header, prefix, type Ring } from '../../channels/layout.ts'

export interface ChannelClock {
  epoch: number
  time: number
  current: 0 | 1
  generation: number
  elapsed: number
  remainder: number
}
export interface ChannelState {
  readonly owners: ChannelOwners
  checkpoint(from?: ChannelClock): {
    readonly state: ChannelClock
    restore(): void
  }
  readonly banks: readonly [GPUBuffer, GPUBuffer]
  readonly control: GPUBuffer
  readonly rings: ReadonlyMap<string, Ring>
  readonly current: 0 | 1
  readonly generation: number
  readonly publishers: number
  readonly registry: GpuChannels
  readonly sources: string[]
  source(name: string): number
  publisher(): number
  live(): void
}
export const states = new WeakMap<object, ChannelState>()
export function channelSlot(
  registry: GpuChannels | undefined,
  layers: ReadonlyMap<string, { pool: GpuParticlePool }>,
  active: boolean,
) {
  if (!registry) return
  const state = states.get(registry)
  if (active) stateOf(registry)
  if (state && !registry.disposed) state.owners.slot(layers, active)
}
export function stateOf(registry: GpuChannels, device?: GPUDevice) {
  const s = states.get(registry)
  check(s, '/gpuChannels', 'expected a GPU channel registry')
  s.live()
  check(
    !device || device === registry.device,
    '/gpuChannels',
    'registry and pool must belong to the same device',
  )
  return s
}

// Split seconds and microseconds keep long-running clocks independent of f32.
export const alive = `
fn expired(sec:u32,us:u32,lifeSec:u32,lifeUs:u32)->bool {
  let borrow=select(0u,1u,clock.y<us);
  let seconds=clock.x-sec-borrow;
  let micros=clock.y+borrow*1000000u-us;
  return seconds>lifeSec || (seconds==lifeSec && micros>=lifeUs);
}`

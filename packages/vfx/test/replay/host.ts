import type { EventInfo, Vec3 } from '../../src/index.ts'
import type { VfxRuntime } from '@threert/vfx/webgpu'
import type { DrawFrame } from '@threert/vfx/webgpu/runtime'

type Pose = Record<'leftHilt' | 'leftEdge' | 'rightHilt' | 'rightEdge' | 'hand', Vec3>
export interface Tick {
  dt: number
  pose: Pose
  edge: number
  events: Array<{ name: 'swing' | 'hitLeft' | 'hitRight' | 'fire'; info: EventInfo }>
}
export interface Recording {
  seeds: { swords: number; charge: number }
  ticks: Tick[]
}

// The host records inputs and owns the camera and draw loop. Live and replay use the same call order.
export function start(world: VfxRuntime, seeds: Recording['seeds']) {
  const recording: Recording = { seeds: { ...seeds }, ticks: [] }
  let pose: Pose
  const swords = world.play('pairedSwords', {
    seed: seeds.swords,
    bindings: {
      leftHilt: () => pose.leftHilt,
      leftEdge: () => pose.leftEdge,
      rightHilt: () => pose.rightHilt,
      rightEdge: () => pose.rightEdge,
    },
  })
  const charge = world.play('FX_Qigong', { seed: seeds.charge, bindings: { hand: () => pose.hand } })

  function step(tick: Tick, frame?: Partial<DrawFrame>) {
    pose = tick.pose
    swords.setParameter('edge', tick.edge)
    for (const { name, info } of tick.events) {
      const target = name === 'fire' ? charge : swords
      if (!target.sendEvent(name, info)) throw Error('Rejected event ' + info.id)
    }
    const stats = world.update(tick.dt, frame)
    recording.ticks.push(structuredClone(tick))
    return stats
  }
  function clear() {
    swords.stop('kill')
    charge.stop('kill')
    return world.update(0)
  }
  return { recording, swords, charge, step, clear }
}

// Generate poses, events and time steps once. Replay consumes the recorded values.
export function* live(): Generator<Tick> {
  for (let i = 0; i < 41; i++) {
    const a = i * 0.19,
      s = Math.sin(a),
      c = Math.cos(a)
    const pose: Tick['pose'] = {
      leftHilt: [-1.6 + 0.16 * c, -0.65, 0.12 * s],
      leftEdge: [-1.7 + 0.81 * s, 0.6 + 0.5 * c, 0.22 * c],
      rightHilt: [-0.85 - 0.08 * s, -0.45, 0.2 * c],
      rightEdge: [-0.8 + 0.76 * c, 0.78 - 0.52 * s, 0.25 * s],
      hand: [1.35 + 0.45 * c, 0.4 * s, -0.16 * c],
    }
    const events: Tick['events'] = []
    if ([0, 17, 33].includes(i)) events.push({ name: 'swing', info: { id: 'swing' + i } })
    if ([4, 8, 21, 23, 37].includes(i)) {
      const left = i !== 8 && i !== 23
      events.push({
        name: left ? 'hitLeft' : 'hitRight',
        info: { id: 'hit' + i, data: { point: left ? pose.leftEdge : pose.rightEdge, normal: [0, 1, 0] } },
      })
    }
    if (i === 28) events.push({ name: 'fire', info: { id: 'release', data: { point: pose.hand } } })
    yield { dt: [16666, 10001, 23333, 16700, 13300][i % 5] / 1e6, pose, edge: 0.09 + 0.05 * s, events }
  }
}

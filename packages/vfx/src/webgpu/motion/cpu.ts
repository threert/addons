import { Object3D, type Mesh, type InstancedMesh } from 'three/webgpu'
import { check } from '../../error.ts'
import { mix } from '../../model.ts'
import { DEFAULT_SIMULATION_HZ } from '../../timing.ts'
import type { MotionDriver, MotionOptions, SampleMotion, SimulatedMotion } from './types.ts'

function finite(value: number) {
  return Number.isFinite(Math.fround(value))
}

export function cpuDriver<S>(
  target: Mesh,
  instances: InstancedMesh | undefined,
  count: number,
  source: SampleMotion | SimulatedMotion<S>,
  { seed, params }: Required<MotionOptions>,
): MotionDriver {
  // Stage every instance before publishing, including when a callback throws.
  const pose = new Object3D()
  const staging = instances ? new Float32Array(count * 16) : undefined
  const solver = 'simulate' in source ? source.simulate : undefined
  const hz = solver?.hz ?? DEFAULT_SIMULATION_HZ
  const budget = solver?.maxSteps ?? 4096
  const states: S[] = []
  let tick = 0,
    failed = false
  const ctx = {
    time: 0,
    dt: 0,
    index: 0,
    count,
    seed,
    params,
    step: 0,
    alpha: 0,
    random(stream = 0) {
      check(
        Number.isInteger(stream) && stream >= 0 && stream <= 0xffffffff,
        '/motion/random',
        'expected uint stream',
      )
      return (mix(mix(seed, ctx.index), stream) >>> 8) / 16777216
    },
  }
  function write(time: number, dt: number, restart: boolean) {
    const raw = time * hz
    const end = solver ? Math.floor(raw + Number.EPSILON * 8 * Math.max(1, raw)) : 0
    if (solver) {
      check(restart || !failed, '/motion/simulate', 'reset after a failed state callback')
      check(end - (restart ? 0 : tick) <= budget, '/motion/maxSteps', 'fixed step budget exceeded')
      failed = true
      if (restart) {
        tick = ctx.step = ctx.time = ctx.dt = ctx.alpha = 0
        for (let i = 0; i < count; i++) {
          ctx.index = i
          states[i] = solver.create(ctx)
          check(!(states[i] instanceof Promise), '/motion/create', 'expected synchronous instance state')
        }
      }
      ctx.dt = 1 / hz
      ctx.alpha = 0
      while (tick < end) {
        ctx.step = ++tick
        ctx.time = tick / hz
        for (let i = 0; i < count; i++) {
          ctx.index = i
          const result: unknown = solver.step(states[i], ctx)
          check(!(result instanceof Promise), '/motion/step', 'expected a synchronous step')
        }
      }
    }
    ctx.time = time
    ctx.dt = dt
    ctx.alpha = solver ? Math.max(0, raw - tick) : 0
    ctx.step = tick
    for (let i = 0; i < count; i++) {
      ctx.index = i
      pose.position.set(0, 0, 0)
      pose.rotation.set(0, 0, 0, 'XYZ')
      pose.scale.setScalar(1)
      const result: unknown = source.sample(ctx, pose, states[i])
      check(
        result === undefined,
        '/motion/sample',
        'set the target transform synchronously without returning a value',
      )
      const q = pose.quaternion
      check(
        q.lengthSq() > 0 && Number.isFinite(q.lengthSq()),
        '/motion/quaternion',
        'expected a finite nonzero quaternion',
      )
      q.normalize()
      if (instances)
        check(
          Math.min(pose.scale.x, pose.scale.y, pose.scale.z) >= 0,
          '/motion/scale',
          'negative instance scale is unsupported',
        )
      pose.updateMatrix()
      check(pose.matrix.elements.every(finite), '/motion/sample', 'expected a finite transform')
      if (staging) pose.matrix.toArray(staging, i * 16)
    }
    if (instances && staging) {
      instances.instanceMatrix.array.set(staging)
      instances.instanceMatrix.clearUpdateRanges()
      instances.instanceMatrix.needsUpdate = true
      instances.boundingSphere = instances.boundingBox = null
    } else {
      target.position.copy(pose.position)
      target.quaternion.copy(pose.quaternion)
      target.scale.copy(pose.scale)
      target.updateMatrix()
    }
    failed = false
  }
  return {
    write,
    dispose() {
      states.length = 0
    },
  }
}

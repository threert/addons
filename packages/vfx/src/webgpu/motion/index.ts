import { Object3D, type Mesh, type InstancedMesh } from 'three/webgpu'
import { check } from '../../error.ts'
import { DEFAULT_SIMULATION_HZ } from '../../timing.ts'
import { scalar, point } from '../../data/values.ts'
import { composeTransform } from '../../spatial/transform.ts'
import { captureTree, locate } from '../anchors/pose.ts'
import type { Vec3 } from '../../types.ts'
import { cpuDriver } from './cpu.ts'
import { gpuDriver } from './gpu.ts'
import type {
  MotionDefinition,
  MotionPlayer,
  MotionOptions,
  MotionMode,
  MotionDriver,
  SampleMotion,
  SimulatedMotion,
  GpuMotion,
} from './types.ts'

export type {
  MotionDefinition,
  MotionPlayer,
  MotionOptions,
  MotionMode,
  MotionContext,
  SampleMotion,
  SimulatedMotion,
  GpuMotion,
  GpuMotionContext,
  GpuMotionPose,
} from './types.ts'

type Spec<S> = SampleMotion | SimulatedMotion<S> | GpuMotion
const bound = new WeakSet<Mesh>()
function validate<S>(source: Spec<S>): MotionMode {
  check(source && typeof source === 'object', '/motion', 'expected a motion definition')
  if ('gpu' in source) {
    check(
      typeof source.gpu === 'function' && !('sample' in source) && !('simulate' in source),
      '/motion/gpu',
      'expected a single GPU callback',
    )
    return 'gpu'
  }
  check(typeof source.sample === 'function', '/motion/sample', 'expected a sample callback')
  if (!('simulate' in source)) return 'sample'
  const solver = source.simulate
  check(
    typeof solver?.create === 'function' && typeof solver.step === 'function',
    '/motion/simulate',
    'expected create and step callbacks',
  )
  const { hz = DEFAULT_SIMULATION_HZ, maxSteps = 4096 } = solver
  check(Number.isInteger(hz) && hz > 0 && hz <= 10000, '/motion/hz', 'expected an integer from 1 to 10000')
  check(
    Number.isSafeInteger(maxSteps) && maxSteps > 0 && maxSteps <= 1000000,
    '/motion/maxSteps',
    'expected an integer from 1 to 1000000',
  )
  return 'simulate'
}

function bind<S>(
  target: Mesh,
  source: Spec<S>,
  mode: MotionMode,
  { seed = 0, params = {} }: MotionOptions = {},
): MotionPlayer {
  check(target?.isMesh && !bound.has(target), '/motion/target', 'expected an unbound mesh')
  check(
    Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff,
    '/motion/seed',
    'expected an unsigned 32-bit seed',
  )
  check(
    params && typeof params === 'object' && !Array.isArray(params),
    '/motion/params',
    'expected a parameter map',
  )
  const instances =
    'isInstancedMesh' in target && target.isInstancedMesh ? (target as InstancedMesh) : undefined
  const count = instances?.count ?? 1
  const attribute = instances?.instanceMatrix
  check(
    Number.isInteger(count) && count >= 0 && count <= (attribute?.count ?? 1),
    '/motion/count',
    'expected active instances within capacity',
  )
  const validateParams = () => {
    for (const key in params) if (Object.hasOwn(params, key)) scalar(params[key], `/motion/params/${key}`)
  }
  validateParams()
  const config = { seed, params }
  let driver: MotionDriver
  bound.add(target)
  try {
    driver =
      'gpu' in source
        ? gpuDriver(target, count, !!instances, source, config)
        : cpuDriver(target, instances, count, source, config)
  } catch (error) {
    bound.delete(target)
    throw error
  }
  let disposed = false,
    time = 0,
    correction = 0,
    busy = false,
    segment = 0
  function active() {
    check(!disposed && !busy, '/motion', 'disposed or reentrant motion player')
    check(
      !instances || (instances.count === count && instances.instanceMatrix === attribute),
      '/motion/count',
      'rebind after resizing instances',
    )
  }
  function advance(next: number, restart = false) {
    active()
    check(Number.isFinite(next) && next >= 0 && next <= 1e9, '/motion/time', 'expected seconds in [0, 1e9]')
    validateParams()
    busy = true
    try {
      const rewind = restart || next < time
      driver.write(next, rewind ? 0 : next - time, rewind)
      time = next
      if (rewind) segment++
    } finally {
      busy = false
    }
  }
  function anchor(index = 0, offset: Vec3 = [0, 0, 0]) {
    active()
    check(mode !== 'gpu', '/motion/anchor', 'vertex motion has no CPU pose. Use a CPU sampler for anchors.')
    check(
      Number.isInteger(index) && index >= 0 && index < count,
      '/motion/anchor',
      'instance index out of bounds',
    )
    const local = point(offset, '/motion/offset')
    const proxy = new Object3D()
    proxy.matrixAutoUpdate = false
    const parent = { object: target, offset: local },
      child = { object: proxy, offset: local }
    return () => {
      active()
      const capture = captureTree()
      let pose = capture(parent, '/motion/target')!.world
      if (instances) {
        instances.getMatrixAt(index, proxy.matrix)
        pose = composeTransform(pose, capture(child, '/motion/instance')!.world)
      }
      return locate(pose, local, segment)
    }
  }
  function dispose() {
    if (disposed) return
    check(!busy, '/motion', 'cannot dispose while evaluating motion')
    disposed = true
    bound.delete(target)
    driver.dispose()
  }
  try {
    advance(0, true)
  } catch (error) {
    dispose()
    throw error
  }
  return {
    mode,
    count,
    get time() {
      return time
    },
    get disposed() {
      return disposed
    },
    update(dt) {
      check(Number.isFinite(dt) && dt >= 0, '/motion/dt', 'expected nonnegative seconds')
      // Preserve exact tick boundaries over long runs of fractional frame deltas.
      if (dt === 0) return advance(time)
      const corrected = dt - correction
      const next = time + corrected
      const error = next - time - corrected
      advance(next)
      correction = error
    },
    seek(next) {
      advance(next)
      correction = 0
    },
    reset() {
      advance(0, true)
      correction = 0
    },
    anchor,
    dispose,
  }
}

/** Each binding owns its clock, uniforms and simulation state. CPU transforms
 * are absolute. GPU transforms compose after any existing instance matrices. */
export function defineMotion<S>(source: SimulatedMotion<S>): MotionDefinition
export function defineMotion(source: SampleMotion): MotionDefinition
export function defineMotion(source: GpuMotion): MotionDefinition
export function defineMotion<S>(source: Spec<S>): MotionDefinition {
  const mode = validate(source)
  return Object.freeze({
    mode,
    bind: (target: Mesh, options?: MotionOptions) => bind(target, source, mode, options),
  })
}

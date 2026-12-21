import { checkTransform } from '../transform.ts'
import { Group, Matrix4, Vector3, Quaternion, type Object3D, type Mesh } from 'three/webgpu'
import { check, child } from '../../error.ts'
import { id, record } from '../../source.ts'
import type { Vec3, EventInfo } from '../../types.ts'
import type { LayerWindow } from './timeline.ts'
import { createAnchorRuntime, type LayerAnchor, type AnchorSample } from '../links/index.ts'
import type { GeometryCache } from '../geometry/index.ts'
import { detachGroup, releaseDrawResources } from '../release.ts'
import { createComponent } from './component.ts'
import type { AuthoredEffect, EffectContext, EffectInputs, LayerFrame } from './definition.ts'
import { isRequiredInput } from './inputs.ts'
import type { PreparedSimulation, SimulationPlay } from './simulation.ts'

export type EffectStart<I extends EffectInputs = EffectInputs, R extends keyof I = never> = {
  seed?: number
  origin?: Vec3
  /** Launch transform in the parent's local coordinates. */
  parent?: Object3D
  quaternion?: readonly [number, number, number, number]
  scale?: number
  params?: Readonly<Record<string, number>>
  teleportDistance?: number
} & ([R] extends [never] ? { inputs?: Readonly<Partial<I>> } : { inputs: Readonly<Partial<I> & Pick<I, R>> })
export interface EffectHandle<I extends EffectInputs = EffectInputs> {
  readonly root: Group
  readonly elapsed: number
  readonly disposed: boolean
  layer(id: string): Object3D
  sample(ref: LayerAnchor): AnchorSample
  setParameter(name: string, value: number): void
  setInput<K extends keyof I & string>(name: K, value: I[K]): void
  /** Continue once from holdAt, skipping any remaining lead-in. */
  resume(): void
  signal(name: string, data?: EventInfo['data']): void
  /** Drain over a number of seconds. The default cancels immediately. */
  stop(seconds?: number): void
  dispose(): void
}
// Capture the occurrence before the host reuses a vector for the next hit.
function snapshotData(data: NonNullable<EventInfo['data']>) {
  record(data, '/signal/data')
  const values: NonNullable<EventInfo['data']> = Object.create(null)
  for (const [key, value] of Object.entries(data)) {
    const path = child('/signal/data', key)
    if (typeof value === 'number') {
      check(Number.isFinite(value), path, 'expected a finite number')
      values[key] = value
    } else {
      check(value && typeof value === 'object', path, 'expected a point')
      const xyz = 'x' in value ? [value.x, value.y, value.z] : value
      check(
        Array.isArray(xyz) &&
          xyz.length === 3 &&
          Number.isFinite(xyz[0]) &&
          Number.isFinite(xyz[1]) &&
          Number.isFinite(xyz[2]),
        path,
        'expected a finite point',
      )
      values[key] =
        'x' in value
          ? Object.freeze({ x: value.x, y: value.y, z: value.z })
          : Object.freeze([value[0], value[1], value[2]] as const)
    }
  }
  return Object.freeze({ ...values })
}

// Particle simulations live outside the play hierarchy. Snapshot the world pose at
// each emission cycle. Moving emitters follow live world-space anchors.
function simulationPose(root: Group) {
  root.updateWorldMatrix(true, false)
  const p = new Vector3(),
    q = new Quaternion(),
    s = new Vector3()
  root.matrixWorld.decompose(p, q, s)
  const uniform = new Matrix4().compose(p, q, new Vector3().setScalar(s.x))
  check(
    s.x > 0 && uniform.elements.every((v, i) => Math.abs(v - root.matrixWorld.elements[i]) <= 1e-5 * s.x),
    '/parent',
    'simulation requires a positive uniform world scale without shear',
  )
  return { origin: p.toArray(), quaternion: q.toArray(), scale: s.x }
}

export function startPlay(
  effect: AuthoredEffect,
  host: Group,
  cache: GeometryCache,
  simulation: PreparedSimulation | undefined,
  options: EffectStart,
  onStop: () => void,
  view: Pick<EffectContext, 'renderer' | 'camera' | 'pipeline' | 'resources'>,
) {
  const seed = options.seed ?? 0,
    origin = options.origin ?? ([0, 0, 0] as const)
  check(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff, '/seed', 'expected an unsigned seed')
  checkTransform({ scale: options.scale, quaternion: options.quaternion })
  check(options.parent === undefined || options.parent?.isObject3D, '/parent', 'expected a Three.js parent')
  check(
    Array.isArray(origin) && origin.length === 3 && origin.every(Number.isFinite),
    '/origin',
    'expected a finite position',
  )
  const params = { ...effect.params }
  // Only copy the bindings. Values remain live, host-owned references.
  const inputs = { ...effect.inputs }
  if (options.inputs !== undefined) {
    record(options.inputs, '/inputs')
    for (const [key, value] of Object.entries(options.inputs)) {
      id(key, child('/inputs', key))
      check(!effect.inputs || Object.hasOwn(effect.inputs, key), child('/inputs', key), 'unknown input')
      inputs[key] = value
    }
  }
  for (const [key, value] of Object.entries(effect.inputs ?? {})) {
    if (isRequiredInput(value))
      check(
        inputs[key] !== undefined && !isRequiredInput(inputs[key]),
        child('/inputs', key),
        'required play input',
      )
  }
  function setParameter(name: string, value: number) {
    check(
      Object.hasOwn(params, name) && typeof value === 'number' && Number.isFinite(Math.fround(value)),
      child('/params', name),
      'expected a declared finite float',
    )
    params[name] = value
  }
  for (const [k, v] of Object.entries(options.params ?? {})) setParameter(k, v)
  const root = new Group()
  root.name = effect.id
  root.position.fromArray(origin)
  if (options.quaternion) root.quaternion.fromArray(options.quaternion)
  if (options.scale !== undefined) root.scale.setScalar(options.scale)
  const anchors = createAnchorRuntime({ teleportDistance: options.teleportDistance })
  const windows = new Map<string, LayerWindow>()
  const signals = new Map<string, { time: number; data?: EventInfo['data'] }>()
  const scheduled = (effect.timeline ?? []).filter(c => 'signal' in c).sort((a, b) => a.at - b.at)
  for (const cue of effect.timeline ?? []) if ('layer' in cue) windows.set(cue.layer, cue)
  const nodes = new Map<string, Object3D>(),
    cleanup: (() => void)[] = [],
    steps: ((time: number, dt: number, elapsedDelta: number, release: number) => void)[] = []
  const hold = effect.holdAt
  let resumedAt: number | undefined
  let elapsed = 0,
    cycle = 0,
    cycleNumber = 1,
    end = hold === undefined ? effect.duration : Infinity,
    releaseStart: number | undefined,
    simulationStart = 0,
    correction = 0,
    disposed = false,
    serial = 0,
    cursor = 0
  let sim: SimulationPlay | undefined
  const launchEvents: [string, EventInfo][] = []
  function fire(name: string, time: number, data?: EventInfo['data']) {
    id(name, '/signal')
    if (data !== undefined) data = snapshotData(data)
    if (simulation && Object.hasOwn(effect.simulation?.definition.signals ?? {}, name)) {
      const info = { id: 'event' + ++serial, time: time - simulationStart, data }
      if (!sim) launchEvents.push([name, info])
      else if (sim.state === 'playing') sim.sendEvent(name, info)
    }
    signals.set(name, { time, data })
  }
  function live() {
    check(!disposed, '/play', 'play disposed')
  }
  function release() {
    if (disposed) return
    disposed = true
    onStop()
    releaseDrawResources([sim, () => detachGroup(root), anchors, ...cleanup.reverse(), () => nodes.clear()])
  }
  function emit(name: string, data?: EventInfo['data']) {
    live()
    fire(name, elapsed, data)
  }
  const sample = (a: LayerAnchor) => anchors.sample(a)
  const since = (key: string) => elapsed - (signals.get(key)?.time ?? -Infinity)
  const signalData = (key: string) => signals.get(key)?.data
  // Only materialize frames delivered to callbacks. Each recipient may retain its frame.
  function frame(time: number, dt: number, release: number, sample: LayerFrame['sample']): LayerFrame {
    return { time, dt, elapsed, seed, params, inputs, release, since, signalData, sample, emit }
  }
  function tick(dt: number) {
    live()
    const previous = elapsed
    if (dt > 0) {
      const delta = dt - correction
      const next = elapsed + delta
      correction = next - elapsed - delta
      elapsed = Number.isFinite(end) && next >= end - Number.EPSILON * end ? end : next
    }
    anchors.begin(elapsed)
    // A held timeline pauses its pose clock. The host clock, live inputs and signals keep advancing.
    const waiting = hold !== undefined && resumedAt === undefined
    const poseClock = hold === undefined ? elapsed : (releaseStart ?? elapsed)
    const time = waiting
      ? Math.min(poseClock, hold)
      : elapsed === end && releaseStart === undefined
        ? effect.duration
        : poseClock - cycle
    const epsilon = Number.EPSILON * elapsed
    while (
      releaseStart === undefined &&
      cursor < scheduled.length &&
      scheduled[cursor].at <= (waiting ? time : time + epsilon)
    ) {
      const cue = scheduled[cursor++]
      const at = Math.max(resumedAt ?? 0, cycle + cue.at)
      fire(cue.signal, cue.at === effect.duration ? end : Math.min(elapsed, at))
    }
    const release = releaseStart === undefined ? 0 : (elapsed - releaseStart) / (end - releaseStart)
    const elapsedDelta = elapsed - previous
    const poseDelta =
      hold === undefined
        ? elapsedDelta
        : releaseStart !== undefined
          ? 0
          : waiting
            ? Math.max(0, time - previous)
            : elapsedDelta
    for (const step of steps) {
      step(time, poseDelta, elapsedDelta, release)
      if (disposed) return
    }
    const values = effect.simulation?.parameters?.(frame(time, poseDelta, release, sample))
    if (values && sim?.state === 'playing') {
      for (const [k, v] of Object.entries(values)) sim.setParameter(k, v)
    }
    return values
  }
  try {
    const parent = options.parent ?? host
    parent.add(root)
    const context = { ...view, seed, params, inputs }
    for (const plan of effect.order) {
      const { layer, id: name, dependsOn } = plan
      const item = createComponent(layer, cache, context)
      cleanup.push(() => item.dispose())
      check(
        item.object?.isObject3D && !item.object.parent,
        child('/layers', name),
        'expected a fresh unattached object',
      )
      const wrapper = new Group()
      root.add(wrapper)
      wrapper.add(item.object)
      nodes.set(name, item.object)
      anchors.register(name, item.object)
      const win = windows.get(name)
      const reads = new Set(dependsOn.map(d => (typeof d === 'string' ? d : d.layer)))
      const read = (ref: LayerAnchor) => {
        check(reads.has(ref.layer), child('/layers', name), 'declare dependency on ' + ref.layer)
        return sample(ref)
      }
      steps.push((poseTime, poseDelta, elapsedDelta, release) => {
        const local = (win?.on ? since(win.on) : poseTime) - (win?.start ?? 0)
        const epsilon = Number.EPSILON * elapsed
        const time = Math.abs(local) <= epsilon ? 0 : local
        wrapper.visible = time >= 0 && time + epsilon < (win?.duration ?? Infinity)
        if (wrapper.visible) {
          // A signal window follows the age of its event even while the pose is held.
          const delta = win?.on ? elapsedDelta : poseDelta
          item.update?.(frame(time, Math.min(time, delta), release, read))
          // An empty dynamic range still needs the next update, but no draw.
          if (
            (layer.kind === 'mesh' || layer.kind === 'instances') &&
            !item.object.children.length &&
            (item.object as Mesh).geometry.drawRange.count === 0
          )
            wrapper.visible = false
        }
      })
    }
    const bindings = Object.fromEntries(
      Object.entries(effect.simulation?.anchors ?? {}).map(([name, ref]) => [
        name,
        () => sample(ref).position,
      ]),
    )
    function begin() {
      const parameters = tick(0)
      if (simulation && !sim && !disposed) {
        sim = simulation.play({ seed, ...simulationPose(root), bindings, parameters })
        for (const [name, info] of launchEvents) sim.sendEvent(name, info)
        launchEvents.length = 0
      }
    }
    function finish() {
      if (disposed) return
      if (!effect.loop || releaseStart !== undefined) return release()
      cycle = elapsed
      // Multiplication avoids accumulating a fractional period over long runs.
      end = ++cycleNumber * effect.duration
      check(Number.isFinite(end) && end > cycle, '/duration', 'loop clock exhausted')
      correction = 0
      cursor = 0
      anchors.reset()
      // An explicitly continuous emitter keeps its particles and absolute clock.
      const definition = effect.simulation?.definition
      if (definition?.finish !== 'manual' || definition.duration !== undefined) {
        const prior = sim
        sim = undefined
        simulationStart = cycle
        prior?.dispose()
      }
      begin()
    }
    // Without a shared simulation, only this play needs its end and restart ticks.
    function advanceLoop(dt: number) {
      let advanced = 0
      do {
        const step = Math.min(dt - advanced, end - elapsed)
        let restarting = false
        try {
          tick(step)
          if (disposed || elapsed !== end) return
          restarting = true
          finish()
        } catch (error) {
          if (restarting || elapsed === end) releaseDrawResources([release], error)
          throw error
        }
        advanced += step
      } while (!disposed && dt - advanced > Number.EPSILON * Math.max(dt, elapsed))
    }
    begin()
    const handle: EffectHandle = {
      root,
      get elapsed() {
        return elapsed
      },
      get disposed() {
        return disposed
      },
      layer(key) {
        live()
        const object = nodes.get(key)
        check(object, child('/layers', key), 'unknown layer')
        return object
      },
      sample,
      setParameter(k, v) {
        live()
        setParameter(k, v)
      },
      setInput(key, value) {
        live()
        check(Object.hasOwn(inputs, key), child('/inputs', key), 'unknown input')
        if (isRequiredInput(effect.inputs?.[key]))
          check(value !== undefined && !isRequiredInput(value), child('/inputs', key), 'required play input')
        inputs[key] = value
      },
      resume() {
        if (disposed || hold === undefined || resumedAt !== undefined || releaseStart !== undefined) return
        const deadline = elapsed + (effect.duration - hold)
        check(Number.isFinite(deadline) && deadline > elapsed, '/holdAt', 'timeline exhausted')
        resumedAt = elapsed
        cycle = elapsed - hold
        correction = 0
        end = deadline
      },
      signal: emit,
      stop(seconds = 0) {
        check(Number.isFinite(seconds) && seconds >= 0, '/stop', 'expected nonnegative seconds')
        if (disposed) return
        if (!seconds) return release()
        if (releaseStart !== undefined || (!effect.loop && elapsed === end)) return
        const deadline = Math.min(effect.loop || hold !== undefined ? Infinity : end, elapsed + seconds)
        check(Number.isFinite(deadline) && deadline > elapsed, '/stop', 'invalid release deadline')
        sim?.stop('drain', deadline - elapsed)
        releaseStart = elapsed
        end = deadline
      },
      dispose: release,
    }
    return {
      handle,
      tick,
      finish,
      advanceLoop,
      get remaining() {
        return end - elapsed
      },
    }
  } catch (error) {
    releaseDrawResources([release], error)
  }
}

import { Group, type Object3D, type Mesh, type Camera, type WebGPURenderer } from 'three/webgpu'
import { check, child } from '../../error.ts'
import { id } from '../../source.ts'
import type { Vec3, EventInfo } from '../../types.ts'
import type { LayerWindow } from './timeline.ts'
import { createAnchorRuntime, type LayerAnchor, type AnchorSample } from '../links/index.ts'
import type { GeometryCache } from '../geometry/index.ts'
import { detachGroup, releaseDrawResources } from '../release.ts'
import { createComponent } from './component.ts'
import type { AuthoredEffect, LayerFrame } from './definition.ts'
import type { PreparedSimulation, SimulationPlay } from './simulation.ts'

export interface EffectStart {
  seed?: number
  origin?: Vec3
  params?: Readonly<Record<string, number>>
  teleportDistance?: number
}
export interface EffectHandle {
  readonly root: Group
  readonly elapsed: number
  readonly disposed: boolean
  layer(id: string): Object3D
  sample(ref: LayerAnchor): AnchorSample
  setParameter(name: string, value: number): void
  signal(name: string, data?: EventInfo['data']): void
  dispose(): void
}
export function startPlay(
  effect: AuthoredEffect,
  host: Group,
  cache: GeometryCache,
  simulation: PreparedSimulation | undefined,
  options: EffectStart,
  onStop: () => void,
  renderer?: WebGPURenderer,
  camera?: Camera,
) {
  const seed = options.seed ?? 0,
    origin = options.origin ?? ([0, 0, 0] as const)
  check(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff, '/seed', 'expected an unsigned seed')
  check(origin.length === 3 && origin.every(Number.isFinite), '/origin', 'expected a finite position')
  const params = { ...effect.params }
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
  root.position.set(...origin)
  const anchors = createAnchorRuntime({ teleportDistance: options.teleportDistance })
  const windows = new Map<string, LayerWindow>()
  const signals = new Map<string, number>(),
    first = new Map<string, number>()
  const scheduled = (effect.timeline ?? []).filter(c => 'signal' in c).sort((a, b) => a.at - b.at)
  for (const cue of effect.timeline ?? []) if ('layer' in cue) windows.set(cue.layer, cue)
  const nodes = new Map<string, Object3D>(),
    cleanup: (() => void)[] = [],
    steps: ((frame: LayerFrame) => void)[] = []
  let elapsed = 0,
    correction = 0,
    disposed = false,
    serial = 0,
    cursor = 0
  let sim: SimulationPlay | undefined
  const launchEvents: [string, EventInfo][] = []
  function fire(name: string, time: number, data?: EventInfo['data']) {
    id(name, '/signal')
    if (simulation && Object.hasOwn(effect.simulation?.definition.signals ?? {}, name)) {
      const info = { id: 'event' + ++serial, time, data }
      if (!sim) launchEvents.push([name, info])
      else if (sim.state === 'playing') sim.sendEvent(name, info)
    }
    signals.set(name, time)
    if (!first.has(name)) first.set(name, time)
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
  const since = (key: string) => elapsed - (signals.get(key) ?? -Infinity)
  function tick(dt: number) {
    live()
    const delta = dt - correction
    const next = elapsed + delta
    correction = next - elapsed - delta
    elapsed = Math.min(next, effect.duration)
    anchors.begin(elapsed)
    while (cursor < scheduled.length && scheduled[cursor].at <= elapsed) {
      const cue = scheduled[cursor++]
      fire(cue.signal, cue.at)
    }
    const frame = { time: elapsed, dt, elapsed, seed, params, since, sample, emit }
    for (const step of steps) step(frame)
    const inputs = effect.simulation?.parameters?.(frame)
    if (inputs && sim?.state === 'playing') {
      for (const [k, v] of Object.entries(inputs)) sim.setParameter(k, v)
    }
    return inputs
  }
  try {
    host.add(root)
    for (const plan of effect.order) {
      const { layer, id: name, dependsOn } = plan
      const item = createComponent(layer, cache, seed, params, renderer, camera)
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
      steps.push(frame => {
        const start = (win?.on ? (first.get(win.on) ?? Infinity) : 0) + (win?.start ?? 0)
        const time = elapsed - start
        wrapper.visible = time >= 0 && time < (win?.duration ?? Infinity)
        if (wrapper.visible) {
          item.update?.({ ...frame, time, dt: Math.min(time, frame.dt), sample: read })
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
    const parameters = tick(0)
    if (simulation) {
      const bindings = Object.fromEntries(
        Object.entries(effect.simulation?.anchors ?? {}).map(([name, ref]) => [
          name,
          () => sample(ref).position,
        ]),
      )
      sim = simulation.play({ seed, origin, bindings, parameters })
      for (const [name, info] of launchEvents) sim.sendEvent(name, info)
      launchEvents.length = 0
    }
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
      signal: emit,
      dispose: release,
    }
    return { handle, tick }
  } catch (error) {
    releaseDrawResources([release], error)
  }
}

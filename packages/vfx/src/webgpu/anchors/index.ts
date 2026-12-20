import { check, child } from '../../error.ts'
import { id, record } from '../../source.ts'
import { micros } from '../../data/values.ts'
import { DEFAULT_SIMULATION_HZ } from '../../timing.ts'
import type { Point, Vec3, WorldTransform } from '../../types.ts'
import {
  captureTree,
  interpolateTree,
  locate,
  sameChain,
  source,
  type BoneKey,
  type LiveAnchorObject,
  type LiveAnchorSource,
  type Source,
} from './pose.ts'

export type { LiveAnchorObject, LiveAnchorSource } from './pose.ts'
export { anchorTrail, type AnchorTrailOptions } from './trail.ts'
export type LiveAnchorSources<K extends string = string> = Readonly<Record<K, LiveAnchorSource>>
export interface LiveAnchorOptions {
  /** Uniform clock samples per second, in addition to authored keys. Default 120. */
  readonly hz?: number
  /** Upper bound on synchronous callbacks per advance. Default 32. */
  readonly maxSteps?: number
  /** Captured poses retained for interpolation. Default 64. */
  readonly capacity?: number
  /** Optional jump threshold, in world metres between captures. */
  readonly teleportDistance?: number
}
export interface LiveAnchorFrame<K extends string = string> {
  readonly time: number
  readonly poses: Readonly<Record<K, WorldTransform | null>>
  /** Names starting a new motion segment exactly at this key. */
  readonly cuts: readonly K[]
}
type Step<K extends string, T> = (dt: number, frame: LiveAnchorFrame<K>) => T
export interface LiveAnchors<K extends string = string> {
  readonly bindings: Readonly<Record<K, () => WorldTransform | null>>
  readonly current: LiveAnchorFrame<K>
  readonly latest: LiveAnchorFrame<K>
  readonly oldest: LiveAnchorFrame<K>
  readonly size: number
  /** Record an absolute time without advancing the consumer. Equal times replace. */
  capture(time: number): LiveAnchorFrame<K>
  /** Pure read, clamped to the available history. */
  sample(time: number): LiveAnchorFrame<K>
  /** A live pose delayed on the playback cursor, clamped to its current segment. */
  delayed(name: K, seconds: number): () => WorldTransform | null
  /** Submit all retained keys and grid times up to the requested absolute time. */
  advanceTo<T>(time: number, consume: Step<K, T>): T
  /** Capture at latest.time + dt and consume up to this new pose. */
  advance<T>(dt: number, consume: Step<K, T>): T
  /** Affected anchors start new segments at the next capture. */
  rebind(changes: Partial<LiveAnchorSources<K>>): void
  /** No names means cut all anchors. */
  cut(...names: K[]): void
  /** Clear retained poses and start new segments with the current sources. */
  reset(time?: number): LiveAnchorFrame<K>
}

/** Map local points on one rigid weapon to arbitrarily named effect bindings. */
export function weaponAnchors<K extends string>(
  object: LiveAnchorObject,
  offsets: Readonly<Record<K, Point>>,
): LiveAnchorSources<K> {
  record(offsets, '/anchors/offsets')
  const out: Record<string, LiveAnchorSource> = Object.create(null)
  for (const name of Object.keys(offsets) as K[]) {
    id(name, child('/anchors/offsets', name))
    out[name] = Object.freeze(source({ object, offset: offsets[name] }, child('/anchors/offsets', name)))
  }
  return Object.freeze(out)
}

type Entry = { bone: BoneKey | null; offset: Vec3; segment: number }
type Key<K extends string> = { us: number; frame: LiveAnchorFrame<K>; entries: Record<K, Entry> }
const table = <K extends string, V>() => Object.create(null) as Record<K, V>
function frame<K extends string>(
  us: number,
  poses: Record<K, WorldTransform | null>,
  cuts: K[],
): LiveAnchorFrame<K> {
  return Object.freeze({ time: us / 1e6, poses: Object.freeze(poses), cuts: Object.freeze(cuts) })
}
function option(value: number, key: string, lo: number, hi: number) {
  check(
    Number.isSafeInteger(value) && value >= lo && value <= hi,
    '/anchors/' + key,
    'expected an integer in [' + lo + ', ' + hi + ']',
  )
  return value
}

/** Bound work even on a multi-second hitch. Keep the final sample, then cuts,
 * then authored poses. Only use the remaining budget for interpolation. */
function sampleTimes<K extends string>(
  keys: Key<K>[],
  start: number,
  end: number,
  hz: number,
  budget: number,
) {
  const ticks = new Set<number>([end])
  const breaks: number[] = [],
    authored: number[] = []
  for (const key of keys)
    if (key.us > start && key.us < end) (key.frame.cuts.length ? breaks : authored).push(key.us)
  function choose(values: number[]) {
    const n = Math.min(values.length, budget - ticks.size)
    for (let i = 0; i < n; i++) ticks.add(values[Math.floor(((i + 0.5) * values.length) / n)])
  }
  choose(breaks)
  choose(authored)
  const room = budget - ticks.size
  if (room && end > start) {
    const first = Math.floor((start * hz) / 1e6) + 1
    const count = Math.max(0, Math.ceil((end * hz) / 1e6) - first)
    // Generate at most twice the budget rather than scanning a large time gap.
    const candidates: number[] = [],
      n = Math.min(count, 2 * budget)
    for (let i = 0; i < n; i++) {
      const index = first + Math.floor(((i + 0.5) * count) / n)
      const us = Math.round((index * 1e6) / hz)
      if (us > start && us < end && !ticks.has(us)) candidates.push(us)
    }
    choose(candidates)
  }
  return [...ticks].sort((a, b) => a - b)
}

/** One rig owns one playback cursor and a bounded buffer of detached poses.
 * Use one advance callback for all effects sharing the simulation clock. */
export function createLiveAnchors<K extends string>(
  initial: LiveAnchorSources<K>,
  options: LiveAnchorOptions = {},
): LiveAnchors<K> {
  record(initial, '/anchors/sources')
  record(options as unknown, '/anchors', ['hz', 'capacity', 'maxSteps', 'teleportDistance'])
  const names = Object.keys(initial) as K[]
  check(names.length, '/anchors/sources', 'expected at least one source')
  const hz = option(options.hz ?? DEFAULT_SIMULATION_HZ, 'hz', 1, 1000000)
  const capacity = option(options.capacity ?? 64, 'capacity', 2, 4096)
  const maxSteps = option(options.maxSteps ?? 32, 'maxSteps', 1, 4096)
  const threshold = options.teleportDistance
  check(
    threshold === undefined || (Number.isFinite(threshold) && threshold > 0),
    '/anchors/teleportDistance',
    'expected a positive distance in metres',
  )
  const sources = table<K, Source>(),
    bindings = table<K, () => WorldTransform | null>()
  const pending = new Set<K>(),
    keys: Key<K>[] = []
  let cursor = 0,
    clock = 0,
    busy = false,
    current: LiveAnchorFrame<K>
  function available() {
    check(!busy, '/anchors', 'cannot change an active sampling pass')
  }
  for (const name of names) {
    const p = child('/anchors/sources', name)
    id(name, p)
    sources[name] = source(initial[name], p)
    bindings[name] = () => current.poses[name]
  }

  function store(time: number, reset = false) {
    available()
    const us = micros(time, '/anchors/time')
    const previous = keys.at(-1)
    check(
      reset || !previous || us >= previous.us,
      '/anchors/time',
      'capture time went backwards, use reset to start a new recording',
    )
    const entries = table<K, Entry>(),
      poses = table<K, WorldTransform | null>(),
      cuts: K[] = []
    const read = captureTree()
    busy = true
    try {
      for (const name of names) {
        const src = sources[name],
          before = previous?.entries[name],
          prior = previous?.frame.poses[name]
        const bone = read(src, child('/anchors/sources', name))
        let segment = before?.segment ?? 0
        const pose = bone ? locate(bone.world, src.offset, segment) : null
        const jump =
          threshold !== undefined &&
          pose &&
          prior &&
          Math.hypot(
            pose.position[0] - prior.position[0],
            pose.position[1] - prior.position[1],
            pose.position[2] - prior.position[2],
          ) > threshold
        if (before && (reset || pending.has(name) || !sameChain(before.bone, bone) || jump)) {
          cuts.push(name)
          segment++
        }
        entries[name] = { bone, segment, offset: src.offset }
        poses[name] = pose && pose.segment !== segment ? Object.freeze({ ...pose, segment }) : pose
      }
    } finally {
      busy = false
    }
    const captured = { us, entries, frame: frame(us, poses, cuts) }
    if (reset) keys.length = 0
    else if (previous?.us === us) keys.pop()
    if (keys.length === capacity) keys.shift()
    keys.push(captured)
    pending.clear()
    clock = time
    if (reset || !previous) {
      current = captured.frame
      cursor = us
    }
    return captured.frame
  }

  function leftIndex(us: number) {
    let i = 0,
      j = keys.length - 1
    if (us <= keys[i].us) return i
    if (us >= keys[j].us) return j
    while (j - i > 1) {
      const mid = (i + j) >>> 1
      if (keys[mid].us <= us) i = mid
      else j = mid
    }
    return i
  }
  function interpolate(a: Key<K>, b: Key<K>, read: ReturnType<typeof interpolateTree>, name: K) {
    const left = a.entries[name],
      right = b.entries[name]
    return left.segment === right.segment && left.bone && right.bone
      ? locate(read(left.bone, right.bone), left.offset, left.segment)
      : a.frame.poses[name]
  }
  function at(us: number): LiveAnchorFrame<K> {
    const i = leftIndex(us),
      a = keys[i],
      b = keys[i + 1]
    if (!b || us <= a.us) return a.frame
    const read = interpolateTree((us - a.us) / (b.us - a.us)),
      poses = table<K, WorldTransform | null>()
    for (const name of names) poses[name] = interpolate(a, b, read, name)
    return frame(us, poses, [])
  }
  function delayed(name: K, seconds: number) {
    check(Object.hasOwn(sources, name), child('/anchors/sources', name), 'unknown anchor')
    const delay = micros(seconds, '/anchors/delay')
    return () => {
      const pose = current.poses[name]
      if (!delay || !pose) return pose
      const us = cursor - delay,
        i = leftIndex(us),
        a = keys[i],
        b = keys[i + 1]
      if (a.us > cursor) return pose
      if (a.entries[name].segment !== pose.segment) {
        // Clamp old trail samples to the most recent break. Do not pull the
        // old weapon back into a newly bound spline as the cursor advances.
        const first = keys.find(k => k.us <= cursor && k.entries[name].segment === pose.segment)
        return first?.frame.poses[name] ?? pose
      }
      if (!b || us <= a.us) return a.frame.poses[name]
      return interpolate(a, b, interpolateTree((us - a.us) / (b.us - a.us)), name)
    }
  }

  function advanceTo<T>(time: number, consume: Step<K, T>): T {
    available()
    const end = micros(time, '/anchors/time')
    check(typeof consume === 'function', '/anchors/consume', 'expected a synchronous step callback')
    check(
      end >= cursor && end <= keys.at(-1)!.us,
      '/anchors/time',
      'expected a time between the cursor and latest capture',
    )
    check(
      cursor >= keys[0].us,
      '/anchors/capacity',
      'unconsumed poses were evicted, reset or increase capacity',
    )
    const times = sampleTimes(keys, cursor, end, hz, maxSteps)
    let last!: T
    busy = true
    try {
      for (const us of times) {
        const dt = (us - cursor) / 1e6
        current = at(us)
        cursor = us
        last = consume(dt, current)
      }
    } finally {
      busy = false
    }
    return last
  }

  store(0)
  return {
    bindings: Object.freeze(bindings),
    get current() {
      return current
    },
    get latest() {
      return keys.at(-1)!.frame
    },
    get oldest() {
      return keys[0].frame
    },
    get size() {
      return keys.length
    },
    capture: time => store(time),
    sample: time => at(micros(time, '/anchors/time')),
    reset: (time = 0) => store(time, true),
    delayed,
    advanceTo,
    advance(dt, consume) {
      micros(dt, '/anchors/dt')
      check(typeof consume === 'function', '/anchors/consume', 'expected a synchronous step callback')
      return advanceTo(store(clock + dt).time, consume)
    },
    cut(...selected) {
      available()
      for (const name of selected)
        check(Object.hasOwn(sources, name), child('/anchors/sources', name), 'unknown anchor')
      for (const name of selected.length ? selected : names) pending.add(name)
    },
    rebind(changes) {
      available()
      record(changes, '/anchors/sources', names)
      const updates = Object.keys(changes).map(
        k => [k as K, source(changes[k as K]!, child('/anchors/sources', k))] as const,
      )
      for (const [name, src] of updates) {
        sources[name] = src
        pending.add(name)
      }
    },
  }
}

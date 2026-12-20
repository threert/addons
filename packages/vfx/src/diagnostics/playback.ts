import { check, child, EffectError, fail } from '../error.ts'
import {
  ParameterCollection,
  CollectionError,
  type ParameterLayout,
  type ParameterValues,
} from '../collection.generated.ts'
import { VfxPlayer } from '../player.ts'
import { snapshot, freeze } from '../source.ts'
import { worldTransform } from '../spatial/transform.ts'
import { compileSurfaces } from '../surfaces/runtime.ts'
import type {
  ChannelInput,
  EffectInstance,
  EffectProgram,
  EventInfo,
  FieldSource,
  PlayOptions,
  Point,
  StopMode,
  SurfaceGeometry,
  Value,
  WorldPose,
} from '../types.ts'
import { compareSnapshots, type ComparisonOptions } from './compare.ts'
import { fields, integer } from './json.ts'
import { snapshotPlay, type PlaySnapshot } from './snapshot.ts'

type Poses = Readonly<Record<string, Point | WorldPose | null>>
type Geometry = Readonly<Record<string, SurfaceGeometry>>
export type PlaybackCommand =
  | { readonly op: 'globals'; readonly values: Partial<ParameterValues> }
  | { readonly op: 'resetParameter'; readonly name: string }
  | { readonly op: 'parameter'; readonly name: string; readonly value: Value }
  | { readonly op: 'event'; readonly name: string; readonly info: EventInfo }
  | { readonly op: 'channel'; readonly name: string; readonly message: ChannelInput }
  | { readonly op: 'fields'; readonly sources: readonly FieldSource[] }
  | { readonly op: 'stop'; readonly mode: StopMode; readonly maxTail?: number }
  | { readonly op: 'dispose' }

export interface PlaybackStep {
  readonly dt: number
  /** Updated before commands. Null exercises the binding's missing policy. */
  readonly bindings?: Poses
  /** Replacements must be declared dynamic host surfaces. */
  readonly surfaces?: Geometry
  readonly commands?: readonly PlaybackCommand[]
}
export interface PlaybackScript {
  /** The declarations and their defaults travel with a replay. */
  readonly globals?: ParameterLayout
  readonly play?: Omit<PlayOptions, 'bindings' | 'surfaces' | 'createOutput'> & {
    readonly bindings?: Poses
    readonly surfaces?: Geometry
  }
  readonly frames: readonly PlaybackStep[]
  /** Maximum host particle samples per play frame. Defaults to 8. */
  readonly samples?: number
  readonly eventLimit?: number
}
export interface PlaybackReport {
  readonly version: 1
  readonly effect: string
  readonly script: PlaybackScript
  readonly frames: readonly {
    /** Event/channel deduplication results, null for commands with no return value. */
    readonly accepted: readonly (boolean | null)[]
    readonly play: PlaySnapshot
  }[]
}

function location<T>(fn: () => T, path: string, base = '', fallback = path): T {
  try {
    return fn()
  } catch (error) {
    if (error instanceof CollectionError) fail(path + error.pointer.slice(base.length), error.expected)
    if (error instanceof EffectError) {
      if (path === '/play' && /^\/(?:layers|parts|timeline)\//.test(error.pointer)) throw error
      const matches = error.pointer === base || error.pointer.startsWith(base + '/')
      fail(matches ? path + error.pointer.slice(base.length) : fallback, error.expected)
    }
    throw error
  }
}

function command(h: EffectInstance, c: PlaybackCommand, path: string, globals?: ParameterCollection) {
  fields(c, path)
  if (c.op === 'parameter' || c.op === 'resetParameter' || c.op === 'event' || c.op === 'channel')
    check(typeof c.name === 'string' && c.name.length, path + '/name', 'expected a nonempty name')
  switch (c.op) {
    case 'globals':
      fields(c, path, ['op', 'values'])
      check(globals, path + '/values', 'script has no global declarations')
      location(() => globals.update(c.values), path + '/values', '/values')
      break
    case 'resetParameter':
      fields(c, path, ['op', 'name'])
      check(Object.hasOwn(h.program.definition.params ?? {}, c.name), path + '/name', 'unknown parameter')
      location(() => h.resetParameter(c.name), path + '/name', child('/parameters', c.name), path)
      break
    case 'parameter':
      fields(c, path, ['op', 'name', 'value'])
      check(Object.hasOwn(h.program.definition.params ?? {}, c.name), path + '/name', 'unknown parameter')
      location(() => h.setParameter(c.name, c.value), path + '/value', child('/parameters', c.name), path)
      break
    case 'event':
      fields(c, path, ['op', 'name', 'info'])
      check(Object.hasOwn(h.program.definition.signals ?? {}, c.name), path + '/name', 'undeclared signal')
      return location(() => h.sendEvent(c.name, c.info), path + '/info', child('/events', c.name), path)
    case 'channel':
      fields(c, path, ['op', 'name', 'message'])
      check(
        h.data && Object.hasOwn(h.program.definition.data?.channels ?? {}, c.name),
        path + '/name',
        'undeclared channel',
      )
      return location(
        () => h.data!.send(c.name, c.message),
        path + '/message',
        child('/data/channels', c.name),
        path,
      )
    case 'fields':
      fields(c, path, ['op', 'sources'])
      check(h.data, path, 'effect has no data declarations')
      check(Array.isArray(c.sources), path + '/sources', 'expected an array of field sources')
      location(() => h.data!.setFields(c.sources), path + '/sources', '/data/fields', path)
      break
    case 'stop':
      fields(c, path, ['op', 'mode', 'maxTail'])
      check(c.mode === 'drain' || c.mode === 'kill', path + '/mode', 'expected drain or kill')
      if (c.maxTail !== undefined)
        check(
          c.mode === 'drain' && Number.isFinite(c.maxTail) && c.maxTail >= 0,
          path + '/maxTail',
          'expected a nonnegative drain limit',
        )
      location(() => h.stop(c.mode, c.maxTail), path)
      break
    case 'dispose':
      fields(c, path, ['op'])
      h.dispose()
      break
    default:
      fail(path + '/op', 'unknown playback command')
  }
  return null
}

/** Execute JSON on a fresh player. The compiled program may be shared, while
 * clocks, occurrence histories, callbacks and retained data belong to this run. */
export function runPlayback(program: EffectProgram, input: PlaybackScript): PlaybackReport {
  const script = snapshot(input) as unknown as PlaybackScript
  fields(script, '', ['play', 'frames', 'samples', 'eventLimit', 'globals'])
  const { play = {}, frames, samples = 8, eventLimit = 256 } = script
  integer(samples, '/samples', 0, 65536)
  integer(eventLimit, '/eventLimit', 0, 65536)
  check(Array.isArray(frames) && frames.length, '/frames', 'expected a nonempty array of frame steps')
  fields(play, '/play', [
    'origin',
    'seed',
    'scale',
    'quaternion',
    'parameters',
    'bindings',
    'surfaces',
    'data',
    'eventHistory',
    'maxSubEmissions',
  ])
  const { bindings = {}, surfaces = {}, ...options } = play
  const poses = new Map<string, Point | WorldPose | null>()
  const geometry = new Map<string, SurfaceGeometry>()
  function bind(input: Poses, path: string) {
    fields(input, path, Object.keys(program.definition.bindings ?? {}))
    for (const [key, v] of Object.entries(input)) {
      if (v !== null) {
        if (v && typeof v === 'object' && 'x' in v) fields(v, child(path, key), ['x', 'y', 'z'])
        worldTransform(v, child(path, key))
      }
      poses.set(key, v)
    }
  }
  function supply(input: Geometry, path: string, initial: boolean) {
    fields(input, path)
    for (const [key, v] of Object.entries(input)) {
      const declaration = program.surfaces?.definitions[key],
        at = child(path, key)
      check(
        declaration?.kind === 'host' && (initial || declaration.dynamic),
        at,
        initial ? 'expected a host surface' : 'expected a dynamic host surface',
      )
      fields(v, at)
      check((v.kind as string) !== 'host', at + '/kind', 'expected surface geometry')
      geometry.set(key, v)
    }
    // A dynamic provider may never run, e.g. if this step stops the play.
    // Validate its data at the script location even in that case.
    if (Object.keys(input).length) location(() => compileSurfaces(input), path, '/surfaces')
  }
  bind(bindings, '/play/bindings')
  supply(surfaces, '/play/surfaces', true)
  const globals =
    script.globals === undefined
      ? undefined
      : location(() => new ParameterCollection(script.globals!), '/globals', '/globals')
  const player = new VfxPlayer({ globals })
  try {
    const handle = location(
      () =>
        player.play(program, {
          ...options,
          bindings: Object.fromEntries([...poses.keys()].map(k => [k, () => poses.get(k)])),
          surfaces: Object.fromEntries([...geometry.keys()].map(k => [k, () => geometry.get(k)!])),
        }),
      '/play',
    )
    const states = frames.map((frame: PlaybackStep, i: number) => {
      const path = child('/frames', i)
      fields(frame, path, ['dt', 'bindings', 'surfaces', 'commands'])
      check(
        Number.isFinite(frame.dt) && frame.dt >= 0 && Number.isSafeInteger(Math.round(frame.dt * 1e6)),
        path + '/dt',
        'expected a nonnegative delta in seconds',
      )
      if (frame.bindings !== undefined) bind(frame.bindings, path + '/bindings')
      if (frame.surfaces !== undefined) supply(frame.surfaces, path + '/surfaces', false)
      const commands = frame.commands === undefined ? [] : frame.commands
      check(Array.isArray(commands), path + '/commands', 'expected an array of commands')
      const accepted = commands.map((c, j) => command(handle, c, child(path + '/commands', j), globals))
      player.update(frame.dt)
      return { accepted, play: snapshotPlay(handle, { samples, eventLimit }) }
    })
    return freeze({ version: 1, effect: program.definition.id, script, frames: states } as const)
  } finally {
    player.dispose()
  }
}

/** Re-run a captured script against this revision and compare observations,
 * excluding the reference script itself from the diff. */
export function comparePlayback(
  program: EffectProgram,
  reference: PlaybackReport,
  options: ComparisonOptions = {},
) {
  fields(reference, '/expected', ['version', 'effect', 'script', 'frames'])
  check(reference.version === 1, '/expected/version', 'unsupported playback report version')
  check(
    reference.effect === program.definition.id,
    '/expected/effect',
    'expected a report for ' + program.definition.id,
  )
  check(Array.isArray(reference.frames), '/expected/frames', 'expected playback observations')
  const actual = runPlayback(program, reference.script)
  return compareSnapshots({ frames: reference.frames }, { frames: actual.frames }, options)
}
